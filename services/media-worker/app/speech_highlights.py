"""Rank transcribed speech ranges using topical cues, complete sentences and speech density."""
import re

WORDS = re.compile(r"\b[\w'-]+\b", re.UNICODE)
CUE = re.compile(r"\b(how|why|what|because|but|first|finally|remember|important|example|tip)\b", re.I)


def rank_segments(segments, duration):
    ranked = []
    for i, first in enumerate(segments):
        start = max(0.0, first["start"] - 0.2)
        end = first["end"]
        lines = []
        recognized = []
        for part in segments[i:]:
            if part["end"] - start > 28:
                break
            if lines and part["start"] - end > 3.5:
                break
            end = part["end"]
            lines.append(part["text"].strip())
            recognized.extend(part.get("words", []))
            if end - start >= 12 and lines[-1].endswith((".", "?", "!")):
                break
        text = " ".join(lines)
        length = min(duration - start, end - start + 0.25)
        words = WORDS.findall(text)
        if length < 1 or len(words) < 8:
            continue
        score = min(len(words), 40) / 40 + min(len(words) / length, 3) / 3
        score += min(len(CUE.findall(text)), 4) * 0.18 + (0.25 if text.endswith((".", "?", "!")) else 0)
        offset = round(start, 3)
        clip_duration = min(round(length, 3), duration - offset)
        caption_words = []
        previous_end = 0
        for word in recognized:
            text_word = word["text"].strip()
            word_start = max(previous_end, round(word["start"] - offset, 3))
            word_end = min(clip_duration, round(word["end"] - offset, 3))
            if not text_word or word_end <= word_start:
                continue
            caption_words.append({"text": text_word, "start": word_start, "end": word_end})
            previous_end = word_end
        if caption_words:
            measured_text = " ".join(word["text"] for word in caption_words)
            if len(measured_text) <= 5000:
                text = measured_text
            else:
                caption_words = []
        ranked.append((score, {"start": offset, "duration": clip_duration, "transcript": text[:5000], "captionWords": caption_words}))
    results = []
    for _, candidate in sorted(ranked, key=lambda item: item[0], reverse=True):
        start = candidate["start"]
        end = start + candidate["duration"]
        if any(min(end, item["start"] + item["duration"]) - max(start, item["start"]) > min(candidate["duration"], item["duration"]) / 2 for item in results):
            continue
        results.append(candidate)
        if len(results) == 4:
            break
    return results


def main():
    import json
    import subprocess
    import sys
    import numpy as np
    from faster_whisper import WhisperModel
    from .ffmpeg import ffmpeg_bin, probe
    from .paths import safe, whisper_model

    model_path = whisper_model()
    if not model_path.is_dir():
        raise ValueError("Configure an existing local Whisper model directory.")
    path = str(safe(sys.argv[1]))
    info = probe(path)
    if not info.get("has_audio"):
        print("[]")
        return
    sample_rate = 16000
    decoded = subprocess.run(
        [ffmpeg_bin(), "-v", "error", "-i", path, "-map", "0:a:0", "-t", "180",
         "-ac", "1", "-ar", str(sample_rate), "-f", "f32le", "-"],
        check=True, capture_output=True, timeout=60,
    ).stdout
    audio = np.frombuffer(decoded, dtype="<f4")
    if audio.size == 0:
        print("[]")
        return
    duration = audio.size / sample_rate
    model = WhisperModel(str(model_path), device="cpu", compute_type="int8", cpu_threads=2, local_files_only=True)
    segments, _ = model.transcribe(audio, beam_size=1, vad_filter=True, word_timestamps=True)
    rows = [
        {"start": row.start, "end": min(row.end, duration), "text": row.text,
         "words": [{"start": word.start, "end": word.end, "text": word.word} for word in (row.words or [])
                   if word.start is not None and word.end is not None]}
        for row in segments if row.start < duration
    ]
    print(json.dumps(rank_segments(rows, duration)))


if __name__ == "__main__":
    main()
