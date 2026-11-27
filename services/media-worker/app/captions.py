"""ASS caption generation: word-by-word karaoke captions + on-screen text."""
import re
from typing import Iterable

ACCENT = "&H00D4B606&"  # #06B6D4 as BGR
WHITE = "&H00FFFFFF&"


def clean(text: str) -> str:
    """Strip ASS override syntax from user/LLM text (text goes in a file, never a shell)."""
    text = re.sub(r"[{}\\]", "", text or "")
    return re.sub(r"\s+", " ", text).strip()


def ts(seconds: float) -> str:
    seconds = max(0.0, seconds)
    cs = int(round(seconds * 100))
    h, rem = divmod(cs, 360000)
    m, rem = divmod(rem, 6000)
    s, c = divmod(rem, 100)
    return f"{h}:{m:02d}:{s:02d}.{c:02d}"


def estimate_words(text: str, duration: float) -> list[dict]:
    """Proportional word timing when no ASR timestamps are available."""
    words = clean(text).split(" ")
    words = [w for w in words if w]
    if not words or duration <= 0:
        return []
    weights = [len(w) + 2 for w in words]
    total = sum(weights)
    out, t = [], 0.0
    for w, wt in zip(words, weights):
        d = duration * wt / total
        out.append({"text": w, "start": t, "end": t + d})
        t += d
    return out


def header(w: int, h: int, style: str) -> str:
    portrait = h > w
    fs = int(h * (0.036 if portrait else 0.05))
    margin_v = int(h * (0.2 if portrait else 0.08))
    primary = ACCENT if style == "karaoke" else WHITE
    return (
        "[Script Info]\nScriptType: v4.00+\n"
        f"PlayResX: {w}\nPlayResY: {h}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, "
        "Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, "
        "MarginL, MarginR, MarginV, Encoding\n"
        f"Style: Cap,Arial,{fs},{primary},{WHITE},&H00000000&,&H80000000&,-1,0,0,0,100,100,0,0,1,3,1,2,40,40,{margin_v},1\n"
        f"Style: Title,Arial,{int(fs * 1.15)},{WHITE},{WHITE},&H00000000&,&H80000000&,-1,0,0,0,100,100,0,0,1,3,1,8,40,40,{int(h * 0.07)},1\n"
        f"Style: Mark,Arial,{int(h * 0.022)},&H66FFFFFF&,&H66FFFFFF&,&H00000000&,&H00000000&,-1,0,0,0,100,100,0,0,1,1,0,9,30,30,30,1\n"
        f"Style: Card,Arial,{int(fs * 1.9)},{WHITE},{WHITE},&H00000000&,&H80000000&,-1,0,0,0,100,100,0,0,1,3,2,5,80,80,40,1\n\n"
        "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )


def build_ass(w: int, h: int, scenes: Iterable[dict], style: str, watermark: str = "", overlays: Iterable[dict] = ()) -> tuple[str, int]:
    """scenes: dicts with start, duration, words, on_screen_text, card. Returns (ass, event_count)."""
    scenes_list = list(scenes)
    lines = [header(w, h, style)]
    events = 0
    group = 3 if h > w else 5
    for sc in scenes_list:
        base, dur = sc["start"], sc["duration"]
        text = clean(sc.get("on_screen_text") or "")
        if text:
            if sc.get("card"):
                lines.append(f"Dialogue: 1,{ts(base)},{ts(base + dur)},Card,,0,0,0,,{{\\fad(300,300)}}{text}\n")
            else:
                end = base + min(3.5, dur)
                lines.append(f"Dialogue: 1,{ts(base)},{ts(end)},Title,,0,0,0,,{{\\fad(300,300)}}{text}\n")
            events += 1
        if style == "none" or sc.get("card"):
            continue
        words = sc.get("words") or []
        for i in range(0, len(words), group):
            chunk = words[i:i + group]
            start = base + chunk[0]["start"]
            end = base + chunk[-1]["end"]
            if style == "karaoke":
                parts = []
                for j, wd in enumerate(chunk):
                    nxt = chunk[j + 1]["start"] if j + 1 < len(chunk) else wd["end"]
                    cs = max(1, int(round((nxt - wd["start"]) * 100)))
                    parts.append(f"{{\\kf{cs}}}{clean(wd['text'])}")
                body = " ".join(parts)
            else:
                body = " ".join(clean(wd["text"]) for wd in chunk)
            lines.append(f"Dialogue: 0,{ts(start)},{ts(end)},Cap,,0,0,0,,{body}\n")
            events += 1
    alignments = {"top": 8, "center": 5, "bottom": 2}
    for overlay in overlays:
        text = clean(overlay["text"])
        if not text:
            continue
        start = overlay["start"]
        end = start + overlay["duration"]
        alignment = alignments.get(overlay["position"], 8)
        lines.append(f"Dialogue: 2,{ts(start)},{ts(end)},Title,,0,0,0,,{{\\an{alignment}}}{text}\n")
        events += 1
    mark = clean(watermark)
    if mark:
        end_all = max([s["start"] + s["duration"] for s in scenes_list] or [1])
        lines.append(f"Dialogue: 2,{ts(0)},{ts(end_all)},Mark,,0,0,0,,{mark}\n")
        events += 1
    return "".join(lines), events
