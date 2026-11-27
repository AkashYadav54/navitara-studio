"""Media worker HTTP API (called only by the NestJS API, never by the browser)."""
import json
import logging
import os
import re
import subprocess
from array import array
import threading
import uuid
from pathlib import Path
from typing import Literal, Optional

from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

from . import render as renderer
from .ffmpeg import ffmpeg_bin, ffmpeg_version, probe
from .highlights import suggest
from .paths import STORAGE, safe

app = FastAPI(title="NAVITARA Media Worker", version="0.1.0")
TOKEN = os.environ.get("WORKER_TOKEN", "")

JOBS: dict[str, dict] = {}
CANCELS: dict[str, threading.Event] = {}
LOCK = threading.Lock()
MAX_CONCURRENT = int(os.environ.get("MAX_CONCURRENT_RENDERS", "1"))
SLOTS = threading.Semaphore(MAX_CONCURRENT)  # keep a laptop CPU usable


def auth(x_worker_token: Optional[str]):
    if TOKEN and x_worker_token != TOKEN:
        raise HTTPException(401, "invalid worker token")


class MediaRef(BaseModel):
    in_point: float = Field(default=0, ge=0, le=14400)
    path: str
    kind: str = Field(pattern="^(video|image)$")


class CaptionWordRef(BaseModel):
    text: str = Field(min_length=1, max_length=100)
    start: float = Field(ge=0, le=600)
    end: float = Field(gt=0, le=600)


class SceneIn(BaseModel):
    cinematic_phase: Optional[float] = Field(default=None, ge=0, le=1)
    color: str = Field(default="0x0D111C", pattern=r"^0x[0-9A-Fa-f]{6}$")
    caption_words: list[CaptionWordRef] = Field(default_factory=list, max_length=1000)
    duration: float = Field(gt=0, le=600)
    media: Optional[MediaRef] = None
    on_screen_text: Optional[str] = Field(default=None, max_length=300)
    narration_text: Optional[str] = Field(default=None, max_length=5000)
    transition: Optional[str] = "fade"
    card: bool = False


class AudioRef(BaseModel):
    volume: float = Field(default=1, ge=0, le=1)
    path: str
    source_in: Optional[float] = Field(default=None, ge=0, le=14400)
    source_duration: Optional[float] = Field(default=None, gt=0, le=600)
    scene: Optional[int] = None
    start: Optional[float] = None


class MusicRef(BaseModel):
    path: str
    volume: float = Field(default=0.18, ge=0, le=1)


class OverlayRef(BaseModel):
    start: float = Field(ge=0, le=7200)
    duration: float = Field(ge=0.1, le=7200)
    text: str = Field(min_length=1, max_length=150)
    position: Literal["top", "center", "bottom"]


class TimedAudioRef(BaseModel):
    path: str
    start: float = Field(ge=0, le=7200)
    source_in: float = Field(ge=0, le=7200)
    source_duration: float = Field(ge=0.1, le=7200)
    volume: float = Field(ge=0, le=1)


class VisualPosition(BaseModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class CropEdgesRef(BaseModel):
    top: float = Field(default=0, ge=0, le=0.45)
    right: float = Field(default=0, ge=0, le=0.45)
    bottom: float = Field(default=0, ge=0, le=0.45)
    left: float = Field(default=0, ge=0, le=0.45)


class VisualLayerRef(BaseModel):
    crop_edges: Optional[CropEdgesRef] = None
    opacity: float = Field(default=1, ge=0, le=1)
    monochrome: bool = False
    crop_x: float = Field(default=0.5, ge=0, le=1)
    crop_y: float = Field(default=0.5, ge=0, le=1)
    crop_zoom: float = Field(default=1, ge=1, le=3)
    rotation: int = Field(default=0, ge=0, le=359)
    position: Optional[VisualPosition] = None
    path: str
    kind: Literal["image", "video"]
    start: float = Field(ge=0, le=7200)
    duration: float = Field(ge=0.1, le=7200)
    source_in: float = Field(ge=0, le=7200)
    width: float = Field(ge=0.15, le=0.8)
    corner: Literal["top-left", "top-right", "bottom-left", "bottom-right", "center"]


class RenderIn(BaseModel):
    timed_visuals: list[VisualLayerRef] = Field(default_factory=list, max_length=8)
    overlays: list[OverlayRef] = Field(default_factory=list, max_length=30)
    timed_audio: list[TimedAudioRef] = Field(default_factory=list, max_length=12)
    output: str
    aspect: str = Field(default="16:9", pattern="^(16:9|9:16|1:1)$")
    resolution: str = Field(default="720p", pattern="^(720p|1080p|4k)$")
    preview: bool = False
    caption_style: str = Field(default="karaoke", pattern="^(karaoke|classic|none)$")
    watermark: str = Field(default="", max_length=60)
    narration: list[AudioRef] = []
    music: Optional[MusicRef] = None
    scenes: list[SceneIn] = Field(min_length=1, max_length=200)


class HighlightIn(BaseModel):
    path: str


@app.post("/highlights")
def highlights(body: HighlightIn, x_worker_token: Optional[str] = Header(default=None)):
    auth(x_worker_token)
    if not SLOTS.acquire(timeout=10):
        raise HTTPException(503, "The media worker is busy. Retry after the current render.")
    try:
        return suggest(body.path)
    except (ValueError, FileNotFoundError) as error:
        raise HTTPException(400, str(error))
    finally:
        SLOTS.release()


@app.get("/health")
def health():
    try:
        v = ffmpeg_version()
        ok = True
    except Exception as e:
        v, ok = str(e), False
    return {"status": "ok" if ok else "degraded", "ffmpeg": v, "storage": str(STORAGE)}


def _try_job_lock(handle):
    handle.seek(0)
    try:
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return False
    return True


def _record_outcome(job_id: str, *, required=False, **outcome):
    job = {**JOBS[job_id], **outcome}
    temporary = None
    try:
        target = safe(f".worker-jobs/{job_id}.json")
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_suffix(f".{uuid.uuid4().hex}.partial")
        temporary.write_text(json.dumps(job), encoding="utf-8")
        temporary.replace(target)
    except (OSError, ValueError):
        logging.getLogger(__name__).exception("Could not save render outcome for %s", job_id)
        if required:
            raise
    finally:
        JOBS[job_id] = job
        if temporary is not None:
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                logging.getLogger(__name__).warning("Could not remove temporary render outcome for %s", job_id)


def _publish_render(job_id: str, final_output: str, result: dict):
    target = safe(final_output)
    target.parent.mkdir(parents=True, exist_ok=True)
    staged = safe(f".worker-jobs/staging/{job_id}.mp4")
    if result.get("thumbnail"):
        thumb = Path(final_output).with_suffix(".jpg").as_posix()
        staged_thumb = staged.with_suffix(".jpg")
        if staged_thumb.is_file():
            staged_thumb.replace(safe(thumb))
        if not safe(thumb).is_file():
            raise OSError("Render thumbnail unavailable")
        result = {**result, "thumbnail": thumb}
    if staged.is_file():
        staged.replace(target)
    if not target.is_file() or target.stat().st_size != result["size_bytes"]:
        raise OSError("Render output unavailable")
    return {**result, "output": final_output}


def _saved_outcome(job_id: str):
    if not re.fullmatch(r"[a-f0-9]{32}", job_id):
        return None
    try:
        job = json.loads(safe(f".worker-jobs/{job_id}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(job, dict) or job.get("id") != job_id:
        return None
    if job.get("state") in ("completed", "failed", "cancelled"):
        return job
    if job.get("state") not in ("queued", "ready"):
        return None
    try:
        with safe(f".worker-jobs/{job_id}.lock").open("r+b") as ownership:
            if not _try_job_lock(ownership):
                return job
            latest = json.loads(safe(f".worker-jobs/{job_id}.json").read_text(encoding="utf-8"))
            if latest.get("state") in ("completed", "failed", "cancelled"):
                return latest
            if latest.get("state") == "ready":
                result = _publish_render(job_id, latest["final_output"], latest["result"])
                return {"id": job_id, "state": "completed", "progress": 1.0, "stage": "final", "result": result}
            return {**job, "state": "failed", "error": "The media worker stopped before recording the render outcome."}
    except (OSError, ValueError, AttributeError, KeyError, TypeError):
        return None


def _run_owned(job_id: str, payload: dict, cancel: threading.Event, ownership):
    with ownership:
        _run(job_id, payload, cancel)


def _run(job_id: str, payload: dict, cancel: threading.Event):
    with SLOTS:
        if cancel.is_set():
            _record_outcome(job_id, state="cancelled")
            return
        JOBS[job_id].update(state="running")
        weights = {"scenes": (0.0, 0.45), "join": (0.45, 0.55), "final": (0.55, 1.0)}

        def on_progress(stage: str, p: float):
            a, b = weights.get(stage, (0, 1))
            JOBS[job_id]["progress"] = round(a + (b - a) * max(0.0, min(1.0, p)), 4)
            JOBS[job_id]["stage"] = stage

        try:
            final_output = payload["output"]
            staging_output = f".worker-jobs/staging/{job_id}.mp4"
            result = renderer.render({**payload, "output": staging_output}, on_progress, cancel)
            if cancel.is_set():
                raise renderer.Cancelled()
            _record_outcome(job_id, required=True, state="ready", final_output=final_output, result=result)
            result = _publish_render(job_id, final_output, result)
            _record_outcome(job_id, state="completed", progress=1.0, result=result)
        except renderer.Cancelled:
            _record_outcome(job_id, state="cancelled")
        except Exception as e:  # noqa: BLE001
            _record_outcome(job_id, state="failed", error=str(e)[:900])


@app.post("/render", status_code=202)
def start_render(body: RenderIn, x_worker_token: Optional[str] = Header(default=None)):
    auth(x_worker_token)
    try:
        safe(body.output)
        for s in body.scenes:
            if s.media:
                safe(s.media.path)
        for v in body.timed_visuals:
            safe(v.path)
        for a in [*body.narration, *body.timed_audio]:
            safe(a.path)
        if body.music:
            safe(body.music.path)
    except ValueError as e:
        raise HTTPException(400, str(e))
    job_id = uuid.uuid4().hex
    cancel = threading.Event()
    lock_path = safe(f".worker-jobs/{job_id}.lock")
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    ownership = lock_path.open("x+b")
    ownership.write(b"0")
    ownership.flush()
    if not _try_job_lock(ownership):
        ownership.close()
        raise HTTPException(503, "Could not claim render ownership")
    with LOCK:
        JOBS[job_id] = {"id": job_id, "state": "queued", "progress": 0.0, "stage": "queued"}
        CANCELS[job_id] = cancel
    try:
        _record_outcome(job_id, required=True, state="queued")
        threading.Thread(target=_run_owned, args=(job_id, body.model_dump(), cancel, ownership), daemon=True).start()
    except Exception:
        ownership.close()
        with LOCK:
            JOBS.pop(job_id, None)
            CANCELS.pop(job_id, None)
        raise
    return {"id": job_id}


@app.get("/jobs/{job_id}")
def job_status(job_id: str, x_worker_token: Optional[str] = Header(default=None)):
    auth(x_worker_token)
    job = JOBS.get(job_id) or _saved_outcome(job_id)
    if not job:
        raise HTTPException(404, "unknown job")
    return job


@app.post("/jobs/{job_id}/cancel")
def cancel_job(job_id: str, x_worker_token: Optional[str] = Header(default=None)):
    auth(x_worker_token)
    ev = CANCELS.get(job_id)
    if not ev:
        raise HTTPException(404, "unknown job")
    ev.set()
    return {"id": job_id, "cancelling": True}


class ProbeIn(BaseModel):
    path: str


@app.post("/probe")
def probe_media(body: ProbeIn, x_worker_token: Optional[str] = Header(default=None)):
    auth(x_worker_token)
    try:
        p = safe(body.path)
    except ValueError as e:
        raise HTTPException(400, str(e))
    if not p.exists():
        raise HTTPException(404, "file not found")
    return probe(str(p))


class MotionTimingIn(ProbeIn):
    duration: float = Field(ge=1, le=7200)
    shots: int = Field(ge=1, le=30)


@app.post("/motion-timing")
def motion_timing(body: MotionTimingIn, x_worker_token: Optional[str] = Header(default=None)):
    auth(x_worker_token)
    if body.shots == 1:
        return {"cuts": []}
    if not SLOTS.acquire(timeout=5):
        raise HTTPException(503, "The media worker is busy")
    try:
        samples = array("h")
        samples.frombytes(subprocess.run(
            [ffmpeg_bin(), "-nostdin", "-v", "error", "-i", str(safe(body.path)),
             "-vn", "-ac", "1", "-ar", "4000", "-t", str(body.duration), "-f", "s16le", "pipe:1"],
            capture_output=True, check=True, timeout=120,
        ).stdout)
        # 40 ms windows. Positive energy changes tend to mark audible attacks.
        window = 160
        energy = [sum(abs(sample) for sample in samples[i:i + window]) / window
                  for i in range(0, len(samples), window)]
        attacks = [max(0, value - previous) for previous, value in zip(energy, energy[1:])]
        cuts = []
        spacing = body.duration / body.shots
        radius = min(0.65, spacing / 4)
        for index in range(1, body.shots):
            target = index * spacing
            positions = range(max(0, round((target - radius) / 0.04) - 1),
                              min(len(attacks), round((target + radius) / 0.04)))
            peak = max(positions, key=lambda i: attacks[i], default=None)
            cuts.append(round((peak + 1) * 0.04 if peak is not None and attacks[peak] > 20 else target, 3))
        return {"cuts": cuts}
    except (ValueError, subprocess.CalledProcessError) as error:
        raise HTTPException(400, "Could not analyze the recording") from error
    except subprocess.TimeoutExpired as error:
        raise HTTPException(503, "Recording analysis timed out") from error
    finally:
        SLOTS.release()


@app.post("/extract-audio")
def extract_audio(body: ProbeIn, x_worker_token: Optional[str] = Header(default=None)):
    auth(x_worker_token)
    try:
        source = safe(body.path)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    if not source.is_file():
        raise HTTPException(404, "Source media not found")
    if not SLOTS.acquire(timeout=5):
        raise HTTPException(503, "The media worker is busy")
    try:
        try:
            audio = subprocess.run(
                [ffmpeg_bin(), "-nostdin", "-v", "error", "-i", str(source),
                 "-map", "0:a:0", "-vn", "-t", "7200", "-c:a", "libmp3lame",
                 "-b:a", "128k", "-f", "mp3", "pipe:1"],
                capture_output=True, check=True, timeout=120,
            ).stdout
        except subprocess.CalledProcessError as error:
            raise HTTPException(400, "Could not read an audio track from the video") from error
        except subprocess.TimeoutExpired as error:
            raise HTTPException(503, "Audio extraction timed out") from error
        return Response(content=audio, media_type="audio/mpeg")
    finally:
        SLOTS.release()
