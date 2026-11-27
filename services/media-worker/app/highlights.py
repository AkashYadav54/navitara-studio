"""Bounded local visual-change suggestions for uploaded video."""
import json
import re
import subprocess
import sys

from .ffmpeg import ffmpeg_bin, probe
from .paths import safe, whisper_model

PTS = re.compile(r"pts_time:([0-9.]+)")


def suggest(path: str) -> dict:
    source = safe(path)
    info = probe(source)
    duration = float(info.get("duration") or 0)
    if not info.get("has_video") or duration < 1:
        raise ValueError("Choose a video that is at least one second long.")
    if info.get("has_audio") and whisper_model().is_dir():
        try:
            analysis = subprocess.run(
                [sys.executable, "-m", "app.speech_highlights", path],
                capture_output=True, text=True, encoding="utf-8", timeout=90, check=True,
            )
            speech = json.loads(analysis.stdout)
            if speech:
                return {"method": "speech", "candidates": speech}
        except (subprocess.TimeoutExpired, subprocess.CalledProcessError, ValueError):
            pass
    window = min(duration, 300)
    clip_length = min(20, duration)
    cmd = [
        ffmpeg_bin(), "-hide_banner", "-nostats", "-loglevel", "info", "-t", str(window), "-i", str(source),
        "-an", "-vf", "scale=320:-2,fps=3,select=gt(scene\\,0.38),showinfo",
        "-f", "null", "-",
    ]
    starts = []
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=20, check=True)
        for pts in PTS.findall(result.stderr):
            start = round(max(0, min(float(pts) - 1, duration - clip_length)), 3)
            if all(abs(start - prior) >= min(12, clip_length) for prior in starts):
                starts.append(start)
            if len(starts) == 4:
                break
    except (subprocess.TimeoutExpired, subprocess.CalledProcessError):
        pass
    found_cuts = bool(starts)
    if not starts:
        latest = max(0, min(window, duration - clip_length))
        starts = sorted({round(latest * fraction, 3) for fraction in (0, 0.5, 1)})

    return {
        "method": "visual_changes" if found_cuts else "spaced_samples",
        "candidates": [
            {"start": start, "duration": min(round(clip_length, 3), duration - start)} for start in starts
        ],
    }
