import json

from app import main, paths


def test_saved_job_reports_interruption_only_after_ownership_ends(tmp_path, monkeypatch):
    monkeypatch.setattr(paths, "STORAGE", tmp_path)
    job_id = "a" * 32
    directory = tmp_path / ".worker-jobs"
    directory.mkdir()
    record = {"id": job_id, "state": "queued", "progress": 0, "stage": "queued"}
    (directory / f"{job_id}.json").write_text(json.dumps(record), encoding="utf-8")
    with (directory / f"{job_id}.lock").open("x+b") as owner:
        owner.write(b"0")
        owner.flush()
        assert main._try_job_lock(owner)
        assert main._saved_outcome(job_id)["state"] == "queued"
    assert main._saved_outcome(job_id)["state"] == "failed"


def test_saved_ready_render_publishes_idempotently(tmp_path, monkeypatch):
    monkeypatch.setattr(paths, "STORAGE", tmp_path)
    job_id = "b" * 32
    directory = tmp_path / ".worker-jobs"
    staging = directory / "staging"
    staging.mkdir(parents=True)
    (directory / f"{job_id}.lock").write_bytes(b"0")
    payload = b"disposable render"
    staged = staging / f"{job_id}.mp4"
    staged.write_bytes(payload)
    record = {"id": job_id, "state": "ready", "final_output": "renders/test.mp4",
              "result": {"thumbnail": None, "size_bytes": len(payload)}}
    (directory / f"{job_id}.json").write_text(json.dumps(record), encoding="utf-8")
    for _ in range(2):
        outcome = main._saved_outcome(job_id)
        assert outcome["state"] == "completed"
        assert (tmp_path / outcome["result"]["output"]).read_bytes() == payload
    assert not staged.exists()
