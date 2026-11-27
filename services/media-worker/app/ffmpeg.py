"""Locate ffmpeg and run small helper commands (probe, thumbnail)."""
import os
import re
import shutil
import subprocess
from functools import lru_cache


@lru_cache(maxsize=1)
def ffmpeg_bin() -> str:
    env = os.environ.get("FFMPEG_BIN")
    if env and os.path.exists(env):
        return env
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception as exc:  # pragma: no cover
        raise RuntimeError("ffmpeg not found. Install ffmpeg or `pip install imageio-ffmpeg`.") from exc


def ffmpeg_version() -> str:
    out = subprocess.run([ffmpeg_bin(), "-version"], capture_output=True, text=True, timeout=15).stdout
    return out.splitlines()[0] if out else "unknown"


_DUR = re.compile(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)")
_VID = re.compile(r"Video:.*?,\s*(\d{2,5})x(\d{2,5})")


def probe(path: str) -> dict:
    """ffprobe is not bundled with imageio-ffmpeg, so parse `ffmpeg -i` output."""
    res = subprocess.run([ffmpeg_bin(), "-hide_banner", "-i", path], capture_output=True, text=True, timeout=30)
    text = res.stderr
    dur = _DUR.search(text)
    vid = _VID.search(text)
    duration = None
    if dur:
        duration = int(dur.group(1)) * 3600 + int(dur.group(2)) * 60 + float(dur.group(3))
    return {
        "duration": duration,
        "width": int(vid.group(1)) if vid else None,
        "height": int(vid.group(2)) if vid else None,
        "has_video": vid is not None,
        "has_audio": "Audio:" in text,
    }


def thumbnail(src: str, dst: str, at: float = 1.0) -> None:
    subprocess.run(
        [ffmpeg_bin(), "-y", "-hide_banner", "-loglevel", "error", "-ss", f"{at:.2f}", "-i", src,
         "-frames:v", "1", "-vf", "scale=640:-2", dst],
        check=True, capture_output=True, timeout=60,
    )
