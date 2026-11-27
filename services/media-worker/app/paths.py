"""Storage-root path sandbox. Every path coming from the API is resolved here."""
import os
from pathlib import Path

STORAGE = Path(os.environ.get("STORAGE_DIR", str(Path(__file__).resolve().parents[3] / "storage"))).resolve()


def safe(rel: str) -> Path:
    """Resolve a storage-relative path; reject anything that escapes the storage root."""
    if not rel or "\x00" in rel:
        raise ValueError("invalid path")
    p = (STORAGE / rel).resolve()
    if p != STORAGE and not p.is_relative_to(STORAGE):
        raise ValueError("path escapes storage root")
    return p

def whisper_model() -> Path:
    configured = os.environ.get("NAVITARA_WHISPER_MODEL")
    return Path(configured).resolve() if configured else STORAGE / "models" / "whisper-tiny-en"
