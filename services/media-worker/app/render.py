"""Scene-based CPU renderer. All FFmpeg calls use argument lists (no shell) and sandboxed paths."""
import json
import os
import re
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Callable, Optional

from .captions import build_ass, estimate_words
from .ffmpeg import ffmpeg_bin, probe, thumbnail
from .paths import safe

RES = {
    ("16:9", "4k"): (3840, 2160), ("9:16", "4k"): (2160, 3840), ("1:1", "4k"): (2160, 2160),
    ("16:9", "720p"): (1280, 720), ("16:9", "1080p"): (1920, 1080),
    ("9:16", "720p"): (720, 1280), ("9:16", "1080p"): (1080, 1920),
    ("1:1", "720p"): (720, 720), ("1:1", "1080p"): (1080, 1080),
}
TRANSITIONS = {"fade", "fadeblack", "wipeleft", "slideleft", "circleopen", "dissolve", "none"}
FPS = 30
XFADE = 0.5
_TIME = re.compile(r"time=(\d+):(\d+):(\d+(?:\.\d+)?)")


class Cancelled(Exception):
    pass


def esc_filter_path(p: Path) -> str:
    """Escape a path for use inside an ffmpeg filter argument (Windows drive colon etc.)."""
    s = p.as_posix().replace("\\", "/")
    return s.replace(":", r"\:").replace("'", r"\'")


def run_ffmpeg(args: list[str], total: float, on_progress: Optional[Callable[[float], None]],
               cancel: Optional[threading.Event]) -> None:
    if cancel is not None and cancel.is_set():
        raise Cancelled()
    cmd = [ffmpeg_bin(), "-y", "-hide_banner", "-nostats", "-loglevel", "error", "-progress", "pipe:1", *args]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    err_chunks: list[str] = []
    t = threading.Thread(target=lambda: err_chunks.append(proc.stderr.read()), daemon=True)
    t.start()
    try:
        for line in proc.stdout:
            if cancel is not None and cancel.is_set():
                raise Cancelled()
            if line.startswith("out_time_ms=") and on_progress and total > 0:
                try:
                    on_progress(min(1.0, int(line.split("=")[1]) / 1_000_000 / total))
                except ValueError:
                    pass
        proc.wait()
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.wait()  # release file handles before temp-dir cleanup (matters on Windows)
        t.join(timeout=2)
        proc.stdout.close()
        if not t.is_alive():
            proc.stderr.close()
    if proc.returncode != 0:
        raise RuntimeError("ffmpeg failed: " + "".join(err_chunks)[-800:])


def scene_clip(sc: dict, idx: int, w: int, h: int, tmp: Path, preview: bool,
               on_progress, cancel) -> Path:
    """Render one scene to a silent, fixed-fps, fixed-size clip of exactly `duration` seconds."""
    dur = sc["duration"]
    out = tmp / f"scene_{idx:03d}.mp4"
    media = sc.get("media")
    enc = ["-c:v", "libx264", "-preset", "ultrafast" if preview else "veryfast",
           "-crf", "30" if preview else "21", "-pix_fmt", "yuv420p", "-r", str(FPS), "-an"]
    frames = max(1, int(round(dur * FPS)))
    scale = f"scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},setsar=1"
    if media and media.get("path"):
        src = safe(media["path"])
        if not src.exists():
            raise FileNotFoundError(f"media missing for scene {idx + 1}")
        if media.get("kind") == "image":
            # Ken Burns: slow zoom on an oversampled image (zoompan needs a larger working size)
            vf = (f"scale={w * 2}:{h * 2}:force_original_aspect_ratio=increase,crop={w * 2}:{h * 2},"
                  f"zoompan=z='min(zoom+0.0006,1.18)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={w}x{h}:fps={FPS},setsar=1")
            args = ["-loop", "1", "-i", str(src), "-vf", vf, "-frames:v", str(frames), *enc, str(out)]
        else:
            vf = f"{scale},fps={FPS}"
            phase = sc.get("cinematic_phase")
            if phase is not None:
                # Cool, muted shadows give way to warmer and brighter highlights.
                vf += (f",eq=contrast=1.09:brightness={-0.035 + 0.06 * phase:.3f}:"
                       f"saturation={0.77 + 0.25 * phase:.3f},"
                       f"colorbalance=bs={0.07 * (1 - phase):.3f}:rh={0.08 * phase:.3f}:bh={-0.07 * phase:.3f}")
            args = ["-stream_loop", "-1", "-ss", f"{media.get('in_point', 0):.3f}", "-i", str(src), "-vf", vf, "-t", f"{dur:.3f}", *enc, str(out)]
    else:
        # No media: branded gradient-ish card so the scene is never blank
        color = sc.get("color", "0x0D111C")
        args = ["-f", "lavfi", "-i", f"color=c={color}:s={w}x{h}:r={FPS}:d={dur:.3f}",
                "-vf", "format=yuv420p", *enc, str(out)]
    run_ffmpeg(args, dur, on_progress, cancel)
    return out


def transition_overlaps(durations: list[float], transitions: list[str]) -> list[float]:
    return [
        XFADE if transition in TRANSITIONS and transition != "none" and min(a, b) > 1.1 else 0.0
        for a, b, transition in zip(durations, durations[1:], transitions)
    ]


def join_clips(clips: list[Path], durations: list[float], transitions: list[str], overlaps: list[float],
               out: Path, preview: bool, on_progress, cancel) -> float:
    """Assemble cuts and crossfades while preserving the timeline's per-boundary overlaps."""
    total = sum(durations) - sum(overlaps)
    if len(clips) == 1:
        clips[0].replace(out)
        return total
    if not any(overlaps):
        lst = out.parent / "concat.txt"
        lst.write_text("".join(f"file '{c.as_posix()}'\n" for c in clips), encoding="utf-8")
        run_ffmpeg(["-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", str(out)],
                   total, on_progress, cancel)
        return total

    args = [arg for clip in clips for arg in ("-i", str(clip))]
    enc = ["-c:v", "libx264", "-preset", "ultrafast" if preview else "veryfast",
           "-crf", "30" if preview else "21", "-pix_fmt", "yuv420p", "-r", str(FPS), "-an"]
    parts, groups = [], []
    last, group_duration = "[0:v]", durations[0]
    for index, overlap in enumerate(overlaps, start=1):
        current = f"[{index}:v]"
        if overlap:
            label = f"[transition{index}]"
            parts.append(f"{last}{current}xfade=transition={transitions[index - 1]}:"
                         f"duration={overlap}:offset={group_duration - overlap:.3f}{label}")
            last = label
            group_duration += durations[index] - overlap
        else:
            groups.append(last)
            last, group_duration = current, durations[index]
    groups.append(last)
    if len(groups) > 1:
        group_labels = []
        for index, group in enumerate(groups):
            label = f"[group{index}]"
            parts.append(f"{group}format=yuv420p,setsar=1,settb=AVTB,setpts=PTS-STARTPTS{label}")
            group_labels.append(label)
        last = "[joined]"
        parts.append(f"{''.join(group_labels)}concat=n={len(groups)}:v=1:a=0{last}")

    run_ffmpeg([*args, "-filter_complex", ";".join(parts), "-map", last, *enc, str(out)], total, on_progress, cancel)
    return total


def render(job: dict, on_progress: Callable[[str, float], None], cancel: Optional[threading.Event] = None) -> dict:
    """
    job = {
      output: "renders/<id>/final.mp4", aspect, resolution, preview, caption_style, watermark,
      narration: [{path, start?}], music: {path, volume}|None,
      scenes: [{duration, media:{path,kind}|None, on_screen_text, narration_text, transition, card}]
    }
    """
    w, h = RES[(job.get("aspect", "16:9"), "720p" if job.get("preview") else job.get("resolution", "720p"))]
    preview = bool(job.get("preview"))
    scenes = job["scenes"]
    if not scenes:
        raise ValueError("no scenes")
    out_path = safe(job["output"])
    out_path.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="navitara_") as td:
        tmp = Path(td)
        n = len(scenes)
        clips, durs, trans = [], [], []
        for i, sc in enumerate(scenes):
            sc = {**sc, "duration": max(1.0, float(sc["duration"]))}
            clips.append(scene_clip(sc, i, w, h, tmp, preview,
                                    lambda p, i=i: on_progress("scenes", (i + p) / n), cancel))
            durs.append(sc["duration"])
            trans.append(sc.get("transition") or "fade")
            scenes[i] = sc
        on_progress("scenes", 1.0)

        silent = tmp / "joined.mp4"
        overlaps = transition_overlaps(durs, trans)
        total = join_clips(clips, durs, trans, overlaps, silent, preview,
                           lambda p: on_progress("join", p), cancel)

        starts, acc = [], 0.0
        for index, duration in enumerate(durs):
            starts.append(acc)
            acc += duration - (overlaps[index] if index < len(overlaps) else 0)

        ass_scenes = []
        for sc, st in zip(scenes, starts):
            words = sc.get("caption_words") or estimate_words(sc.get("narration_text") or "", sc["duration"])
            ass_scenes.append({"start": st, "duration": sc["duration"], "words": words,
                               "on_screen_text": sc.get("on_screen_text"), "card": sc.get("card")})
        ass, _ = build_ass(w, h, ass_scenes, job.get("caption_style", "karaoke"), job.get("watermark", ""), job.get("overlays", []))
        ass_file = tmp / "subs.ass"
        ass_file.write_text(ass, encoding="utf-8")

        # audio inputs
        inputs: list[str] = ["-i", str(silent)]
        filters: list[str] = []
        labels: list[str] = []
        k = 1
        narr = [*(job.get("narration") or []), *(job.get("timed_audio") or [])]
        for pos, nv in enumerate(narr):
            p = safe(nv["path"])
            if not p.exists():
                continue
            # `scene` pins the narration to a scene; otherwise it is matched by position
            si = nv.get("scene")
            st = starts[si if si is not None and 0 <= si < len(starts) else min(pos, len(starts) - 1)]
            if nv.get("start") is not None:
                st = float(nv["start"])
            source_in = nv.get("source_in")
            trim = ""
            if source_in is not None:
                if not probe(p).get("has_audio"):
                    continue
                inputs += ["-ss", f"{float(source_in):.3f}"]
                trim = f"atrim=duration={float(nv['source_duration']):.3f},asetpts=PTS-STARTPTS,"
            inputs += ["-i", str(p)]
            ms = int(st * 1000)
            volume = float(nv.get("volume", 1))
            filters.append(f"[{k}:a]aresample=44100,{trim}volume={volume:.3f},adelay={ms}|{ms},apad[n{k}]")
            labels.append(f"[n{k}]")
            k += 1
        voice_mix = None
        if labels:
            filters.append(f"{''.join(labels)}amix=inputs={len(labels)}:normalize=0:duration=longest[voice]")
            voice_mix = "[voice]"
        music = job.get("music")
        has_music = bool(music and music.get("path") and safe(music["path"]).exists())
        if has_music:
            inputs += ["-stream_loop", "-1", "-i", str(safe(music["path"]))]
            vol = float(music.get("volume", 0.18))
            if voice_mix:  # audio ducking: music lowers while narration is present
                filters.append(f"[{k}:a]aresample=44100,volume={vol}[m]")
                filters.append("[voice]asplit=2[vmain][vkey]")
                filters.append("[m][vkey]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[mduck]")
                filters.append("[vmain][mduck]amix=inputs=2:normalize=0:duration=longest[aout0]")
            else:
                filters.append(f"[{k}:a]aresample=44100,volume={vol}[aout0]")
        elif voice_mix:
            filters.append("[voice]anull[aout0]")
        has_audio = any("[aout0]" in f for f in filters)
        if has_audio:  # loudness normalisation to ~ -16 LUFS (YouTube-friendly), trim to video length
            filters.append(f"[aout0]loudnorm=I=-16:TP=-1.5:LRA=11,atrim=0:{total:.3f}[aout]")

        crf = "30" if preview else "20"
        fc = list(filters)
        base = "[0:v]"
        input_index = k + int(has_music)
        margin = int(w * 0.03)
        placements = {
            "top-left": (str(margin), str(margin)), "top-right": (f"W-w-{margin}", str(margin)),
            "bottom-left": (str(margin), f"H-h-{margin}"), "bottom-right": (f"W-w-{margin}", f"H-h-{margin}"),
            "center": ("(W-w)/2", "(H-h)/2"),
        }
        for idx, layer in enumerate(job.get("timed_visuals", [])):
            source = safe(layer["path"])
            if not source.is_file():
                raise FileNotFoundError("A timeline visual is missing.")
            duration = float(layer["duration"])
            start = float(layer["start"])
            if start >= total:
                continue
            if layer["kind"] == "image":
                inputs += ["-loop", "1"]
            else:
                inputs += ["-ss", f"{float(layer['source_in']):.3f}"]
            inputs += ["-i", str(source)]
            width = max(2, int(w * float(layer["width"])) // 2 * 2)
            height = max(2, int(h * 0.8) // 2 * 2)
            position = layer.get("position")
            if position is None:
                x, y = placements[layer["corner"]]
            else:
                x = f"(W-w)*{float(position['x']):.5f}"
                y = f"(H-h)*{float(position['y']):.5f}"
            zoom = float(layer.get("crop_zoom", 1))
            edges = layer.get("crop_edges") or {}
            left, right = float(edges.get("left", 0)), float(edges.get("right", 0))
            top, bottom = float(edges.get("top", 0)), float(edges.get("bottom", 0))
            visible_w, visible_h = (1 - left - right) / zoom, (1 - top - bottom) / zoom
            crop_x = (1 - 1 / zoom) * float(layer.get("crop_x", 0.5)) + left / zoom
            crop_y = (1 - 1 / zoom) * float(layer.get("crop_y", 0.5)) + top / zoom
            crop = (f"crop='min(iw,max(2,trunc(iw*{visible_w:.6f}/2)*2))':"
                    f"'min(ih,max(2,trunc(ih*{visible_h:.6f}/2)*2))':"
                    f"x=iw*{crop_x:.6f}:y=ih*{crop_y:.6f}:exact=1,"
                    if visible_w < 1 or visible_h < 1 else "")
            opacity = float(layer.get("opacity", 1))
            alpha = f"colorchannelmixer=aa={opacity:.6f},format=yuva420p," if opacity < 1 else ""
            monochrome = "hue=s=0," if layer.get("monochrome") else ""
            angle = int(layer.get("rotation", 0))
            rotation = {0: "", 90: "transpose=clock,", 180: "hflip,vflip,", 270: "transpose=cclock,"}.get(angle)
            if rotation is None:
                radians = f"{angle}*PI/180"
                rotation = (f"format=yuva420p,rotate={radians}:ow=ceil(rotw({radians})/2)*2:"
                            f"oh=ceil(roth({radians})/2)*2:c=none,")
            name = f"[layer{idx}]"
            out = f"[composite{idx}]"
            fc.append(
                f"[{input_index}:v]trim=duration={duration:.3f},{crop}{rotation}"
                f"scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2,"
                f"setsar=1,{monochrome}format=yuva420p,{alpha}setpts=PTS-STARTPTS+{start:.3f}/TB{name}"
            )
            fc.append(f"{base}{name}overlay=x={x}:y={y}:eof_action=pass:repeatlast=0:enable='between(t,{start:.3f},{start + duration:.3f})'{out}")
            input_index += 1
            base = out
        fc.append(f"{base}ass=filename='{esc_filter_path(ass_file)}'[vout]")
        args = [*inputs, "-filter_complex", ";".join(fc), "-map", "[vout]"]
        if has_audio:
            args += ["-map", "[aout]", "-c:a", "aac", "-b:a", "160k"]
        args += ["-c:v", "libx264", "-preset", "ultrafast" if preview else "medium", "-crf", crf,
                 "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-t", f"{total:.3f}", str(out_path)]
        run_ffmpeg(args, total, lambda p: on_progress("final", p), cancel)

    thumb = out_path.with_suffix(".jpg")
    try:
        thumbnail(str(out_path), str(thumb), min(1.0, total / 2))
    except Exception:
        thumb = None
    info = probe(str(out_path))
    return {
        "output": job["output"],
        "thumbnail": (str(Path(job["output"]).with_suffix(".jpg")).replace("\\", "/") if thumb else None),
        "duration": info["duration"] or total,
        "width": info["width"], "height": info["height"],
        "size_bytes": out_path.stat().st_size,
        "has_audio": info["has_audio"],
    }
