"""Real render tests: synthesize media with ffmpeg, render, probe the output."""
import os
import subprocess
import tempfile
from pathlib import Path

import pytest

os.environ["STORAGE_DIR"] = tempfile.mkdtemp(prefix="navitara_test_")

from app import captions, render  # noqa: E402
from app.ffmpeg import ffmpeg_bin, probe  # noqa: E402
from app.paths import STORAGE, safe  # noqa: E402


def ff(*args):
    subprocess.run([ffmpeg_bin(), "-y", "-hide_banner", "-loglevel", "error", *args], check=True)


@pytest.fixture(scope="module")
def assets():
    d = STORAGE / "assets"
    d.mkdir(parents=True, exist_ok=True)
    ff("-f", "lavfi", "-i", "testsrc=size=640x360:rate=25:duration=4", "-pix_fmt", "yuv420p", str(d / "clip.mp4"))
    ff("-f", "lavfi", "-i", "color=c=blue:s=800x600:d=1", "-frames:v", "1", str(d / "img.png"))
    ff("-f", "lavfi", "-i", "sine=frequency=440:duration=3", str(d / "voice1.mp3"))
    ff("-f", "lavfi", "-i", "sine=frequency=330:duration=3", str(d / "voice2.mp3"))
    ff("-f", "lavfi", "-i", "sine=frequency=110:duration=10", str(d / "music.mp3"))
    return d


def test_safe_blocks_traversal():
    with pytest.raises(ValueError):
        safe("../../etc/passwd")
    with pytest.raises(ValueError):
        safe("")
    assert safe("a/b.mp4").is_relative_to(STORAGE)


def test_caption_text_is_sanitised():
    ass, n = captions.build_ass(1280, 720, [{
        "start": 0, "duration": 3, "words": captions.estimate_words("hello {\\an8} world", 3),
        "on_screen_text": "Title {\\b1}", "card": False}], "karaoke")
    assert "{\\an8}" not in ass and "\\b1" not in ass
    assert n >= 2


def test_render_with_audio_and_captions(assets):
    prog = []
    res = render.render({
        "output": "renders/t1/final.mp4", "aspect": "16:9", "resolution": "720p", "preview": True,
        "caption_style": "karaoke", "watermark": "NAVITARA",
        "narration": [{"path": "assets/voice1.mp3"}, {"path": "assets/voice2.mp3"}],
        "music": {"path": "assets/music.mp3", "volume": 0.2},
        "scenes": [
            {"duration": 3, "media": {"path": "assets/clip.mp4", "kind": "video"},
             "narration_text": "This is the first scene of the video", "on_screen_text": "Hello", "transition": "fade"},
            {"duration": 3, "media": {"path": "assets/img.png", "kind": "image"},
             "narration_text": "And this one uses a Ken Burns image", "transition": "fade"},
        ],
    }, lambda s, p: prog.append((s, p)))
    info = probe(str(safe(res["output"])))
    assert info["has_video"] and info["has_audio"]
    assert (info["width"], info["height"]) == (1280, 720)
    assert 5.0 < info["duration"] < 6.6  # 3+3 minus 0.5 crossfade
    assert res["thumbnail"] and safe(res["thumbnail"]).exists()
    assert prog and prog[-1][0] == "final"


def test_narration_pinned_to_later_scene(assets):
    """Only scene 2 has narration; it must start at scene 2, and a None `start` must not crash."""
    res = render.render({
        "output": "renders/t5/final.mp4", "preview": True, "caption_style": "classic",
        "narration": [{"path": "assets/voice1.mp3", "scene": 1, "start": None}],
        "scenes": [{"duration": 3, "transition": "none", "media": {"path": "assets/clip.mp4", "kind": "video"}},
                   {"duration": 3, "transition": "none", "narration_text": "second scene only"}],
    }, lambda s, p: None)
    assert probe(str(safe(res["output"])))["has_audio"]


def test_render_vertical_no_media_no_transition(assets):
    res = render.render({
        "output": "renders/t2/final.mp4", "aspect": "9:16", "preview": True, "caption_style": "none",
        "scenes": [{"duration": 2, "transition": "none", "on_screen_text": "Card", "card": True},
                   {"duration": 2, "transition": "none", "media": {"path": "assets/clip.mp4", "kind": "video"}}],
    }, lambda s, p: None)
    info = probe(str(safe(res["output"])))
    assert (info["width"], info["height"]) == (720, 1280)
    assert not info["has_audio"]
    assert 3.5 < info["duration"] < 4.5


def test_missing_media_fails_cleanly(assets):
    with pytest.raises(FileNotFoundError):
        render.render({"output": "renders/t3/f.mp4", "preview": True,
                       "scenes": [{"duration": 2, "media": {"path": "nope.mp4", "kind": "video"}}]},
                      lambda s, p: None)


@pytest.mark.parametrize("cancel_before_render", [True, False])
def test_cancel(assets, cancel_before_render):
    import threading
    event = threading.Event()
    if cancel_before_render:
        event.set()

    def cancel_on_progress(_stage, _progress):
        event.set()

    with pytest.raises(render.Cancelled):
        render.render({"output": "renders/t4/f.mp4", "preview": True,
                       "scenes": [{"duration": 5, "media": {"path": "assets/clip.mp4", "kind": "video"}}]},
                      cancel_on_progress, event)
    assert not safe("renders/t4/f.mp4").exists()


def test_trimmed_portrait_retains_source_audio(assets):
    from app.highlights import suggest
    source = assets / "combined.mp4"
    ff("-i", str(assets / "clip.mp4"), "-i", str(assets / "voice1.mp3"), "-c:v", "copy", "-c:a", "aac", "-shortest", str(source))
    selections = suggest("assets/combined.mp4")
    duration = float(probe(str(source))["duration"])
    assert selections["candidates"]
    assert all(0 <= row["start"] and row["start"] + row["duration"] <= duration for row in selections["candidates"])

    result = render.render({
        "output": "renders/clip/final.mp4", "aspect": "9:16", "preview": True, "caption_style": "none",
        "scenes": [{"duration": 1.5, "media": {"path": "assets/combined.mp4", "kind": "video", "in_point": 0.8}}],
        "narration": [{"path": "assets/combined.mp4", "scene": 0, "source_in": 0.8, "source_duration": 1.5, "volume": 0.6}],
    }, lambda *_: None)
    info = probe(str(safe(result["output"])))
    assert info["has_audio"] and info["has_video"]
    assert (info["width"], info["height"]) == (720, 1280)
    assert abs(info["duration"] - 1.5) < 0.2


def test_speech_ranking_selects_complete_nonredundant_ranges():
    from app.speech_highlights import rank_segments
    rows = [
        {"start": 0.2, "end": 5.2, "text": "How do you make a good clip from a recording?"},
        {"start": 5.3, "end": 13.1, "text": "First, listen for a complete idea with a beginning and an ending."},
        {"start": 35.0, "end": 39.5, "text": "But wait there is another important tip about selecting footage."},
        {"start": 39.6, "end": 48.1, "text": "Finally, check that the visuals support the spoken story."},
    ]
    candidates = rank_segments(rows, 60)
    assert len(candidates) == 2
    assert all(c["transcript"].endswith((".", "?")) and c["start"] + c["duration"] <= 60 for c in candidates)


def test_independent_audio_and_text_timing(assets):
    ass, count = captions.build_ass(720, 1280, [], "none", overlays=[
        {"start": 0.4, "duration": 0.9, "position": "center", "text": "Layer {\\an8}"},
    ])
    assert count == 1 and "0:00:00.40,0:00:01.30" in ass and r"{\an5}" in ass and r"{\an8}" not in ass
    result = render.render({
        "output": "renders/tracks/final.mp4", "preview": True,
        "scenes": [{"duration": 2, "transition": "none"}],
        "overlays": [{"start": 0.4, "duration": 0.9, "position": "center", "text": "Independent text"}],
        "timed_audio": [{"path": "assets/voice1.mp3", "start": 0.55, "source_in": 0.4, "source_duration": 0.65, "volume": 0.4}],
    }, lambda *_: None)
    assert probe(str(safe(result["output"])))["has_audio"]


@pytest.mark.parametrize("rotation", [0, 45, 90])
def test_picture_in_picture_starts_at_expected_time(assets, rotation):
    result = render.render({
        "output": "renders/layers/final.mp4", "preview": True, "caption_style": "none",
        "scenes": [{"duration": 2, "transition": "none"}],
        "timed_visuals": [{"path": "assets/img.png", "kind": "image", "start": 0.5,
                            "duration": 0.9, "source_in": 0, "width": 0.3, "corner": "top-left",
                            "position": {"x": 0.2, "y": 0.25}, "rotation": rotation}],
    }, lambda *_: None)
    path = str(safe(result["output"]))
    width, height = render.RES[("16:9", "720p")]
    def blue_channel(at, fraction=0.36, horizontal=0.3125):
        x = int(width * horizontal) // 2 * 2
        y = int(height * fraction) // 2 * 2
        output = subprocess.run(
            [ffmpeg_bin(), "-v", "error", "-ss", at, "-i", path, "-vf",
             f"crop=2:2:{x}:{y},format=rgb24", "-frames:v", "1", "-f", "rawvideo", "-"],
            capture_output=True, check=True,
        ).stdout
        return output[2]
    assert blue_channel("0.9") > blue_channel("0.1") + 100
    if rotation == 45:
        assert blue_channel("0.9", 0.14, 0.155) < 100
    else:
        assert (blue_channel("0.9", 0.64) > blue_channel("0.1", 0.64) + 100) == (rotation == 90)


@pytest.mark.parametrize("crop_x, blue_expected", [(0.5, True), (0, False)])
def test_crop_zoom_uses_the_selected_source_region(assets, crop_x, blue_expected):
    ff("-f", "lavfi", "-i", "color=c=red:s=800x600:d=1", "-vf",
       "drawbox=x=200:y=150:w=400:h=300:color=blue:t=fill", "-frames:v", "1", str(assets / "crop.png"))
    result = render.render({
        "output": "renders/crop/final.mp4", "preview": True, "caption_style": "none",
        "scenes": [{"duration": 1, "transition": "none"}],
        "timed_visuals": [{"path": "assets/crop.png", "kind": "image", "start": 0,
                           "duration": 1, "source_in": 0, "width": 0.5, "corner": "center", "crop_zoom": 2, "crop_x": crop_x}],
    }, lambda *_: None)
    width, height = render.RES[("16:9", "720p")]
    x = int(width * 0.28) // 2 * 2
    y = height // 4 * 2
    output = subprocess.run(
        [ffmpeg_bin(), "-v", "error", "-ss", "0.4", "-i", str(safe(result["output"])),
         "-vf", f"crop=2:2:{x}:{y},format=rgb24", "-frames:v", "1", "-f", "rawvideo", "-"],
        capture_output=True, check=True,
    ).stdout
    assert (output[2] > output[0] + 100) if blue_expected else (output[0] > output[2] + 100)


def test_recognized_word_times_are_relative_to_selected_clip():
    from app.speech_highlights import rank_segments

    tokens = "First listen carefully for the exact moment your idea begins".split()
    words = [{"text": token, "start": 4.3 + index * 0.3, "end": 4.5 + index * 0.3}
             for index, token in enumerate(tokens)]
    [candidate] = rank_segments([{"start": 4.3, "end": 7.5, "text": " ".join(tokens), "words": words}], 30)
    assert candidate["start"] == 4.1
    assert candidate["captionWords"][0] == {"text": "First", "start": 0.2, "end": 0.4}
    ass, count = captions.build_ass(720, 1280,
        [{"start": 0, "duration": candidate["duration"], "words": candidate["captionWords"]}], "classic")
    assert count and "0:00:00.20" in ass


def test_theme_color_survives_worker_validation_and_mp4_export(assets):
    from app.main import SceneIn

    scene = SceneIn(duration=1, transition="none", color="0x3D1721")
    result = render.render({
        "output": "renders/theme/final.mp4", "preview": True,
        "caption_style": "none", "scenes": [scene.model_dump()],
    }, lambda *_: None)
    output = subprocess.run(
        [ffmpeg_bin(), "-v", "error", "-i", str(safe(result["output"])), "-vf",
         "crop=2:2:20:20,format=rgb24", "-frames:v", "1", "-f", "rawvideo", "-"],
        capture_output=True, check=True,
    ).stdout
    assert output[0] > output[1] + 20


def test_independent_crop_and_layer_effects_in_mp4(assets):
    ff("-f", "lavfi", "-i", "color=c=red:s=800x600:d=1", "-frames:v", "1", str(assets / "effects.png"))
    result = render.render({
        "output": "renders/effects/final.mp4", "preview": True, "caption_style": "none",
        "scenes": [{"duration": 1, "transition": "none"}],
        "timed_visuals": [{"path": "assets/effects.png", "kind": "image", "start": 0,
                           "duration": 1, "source_in": 0, "width": 0.5, "corner": "center",
                           "crop_edges": {"right": 0.4}, "opacity": 0.5, "monochrome": True}],
    }, lambda *_: None)
    width, height = render.RES[("16:9", "720p")]

    def pixel(fraction):
        x = int(width * fraction) // 2 * 2
        output = subprocess.run(
            [ffmpeg_bin(), "-v", "error", "-ss", "0.4", "-i", str(safe(result["output"])),
             "-vf", f"crop=2:2:{x}:{height // 2},format=rgb24", "-frames:v", "1", "-f", "rawvideo", "-"],
            capture_output=True, check=True,
        ).stdout
        return output[:3]

    center = pixel(0.5)
    assert 22 < center[0] < 70 and max(center) - min(center) < 16
    assert pixel(0.26)[0] < center[0] - 15


def test_mixed_cuts_and_fades_keep_export_timing_and_preview_audio(assets):
    scenes = [
        {"duration": 2, "transition": "fade", "color": "0xFF0000"},
        {"duration": 2, "transition": "none", "color": "0x0000FF"},
        {"duration": 2, "transition": "none", "color": "0x00FF00"},
    ]
    job = {
        "resolution": "720p", "scenes": scenes, "caption_style": "none",
        "narration": [{"path": "assets/voice1.mp3", "scene": 0}],
        "music": {"path": "assets/music.mp3", "volume": 0.2},
    }
    paths = []
    for preview in (True, False):
        result = render.render({**job, "preview": preview, "output": f"renders/mixed/{preview}.mp4"}, lambda *_: None)
        assert result["duration"] == pytest.approx(5.5, abs=0.1)
        assert result["has_audio"]
        paths.append(str(safe(result["output"])))

    def pixel(path, at):
        output = subprocess.run(
            [ffmpeg_bin(), "-v", "error", "-ss", at, "-i", path, "-vf",
             "crop=2:2:20:20,format=rgb24", "-frames:v", "1", "-f", "rawvideo", "-"],
            capture_output=True, check=True,
        ).stdout
        return output[:3]

    for path in paths:
        fade = pixel(path, "1.75")
        assert fade[0] > 70 and fade[2] > 70
        before_cut = pixel(path, "3.4")
        after_cut = pixel(path, "3.6")
        assert before_cut[2] > 200 and before_cut[1] < 30
        assert after_cut[1] > 200 and after_cut[2] < 30

    def audio_hash(path):
        return subprocess.run(
            [ffmpeg_bin(), "-v", "error", "-i", path, "-map", "0:a:0",
             "-c:a", "pcm_s16le", "-f", "hash", "-"], capture_output=True, check=True,
        ).stdout

    assert audio_hash(paths[0]) == audio_hash(paths[1])
