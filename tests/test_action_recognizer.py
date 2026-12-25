import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from action_recognizer import ActionRecognizer


def _pose_frame(rw_x: float, rw_y: float, lw_y: float = 310.0) -> list[dict]:
    return [
        {"name": "nose", "x": 480.0, "y": 140.0, "visibility": 0.99},
        {"name": "left_shoulder", "x": 430.0, "y": 200.0, "visibility": 0.99},
        {"name": "right_shoulder", "x": 530.0, "y": 200.0, "visibility": 0.99},
        {"name": "left_elbow", "x": 410.0, "y": 260.0, "visibility": 0.99},
        {"name": "right_elbow", "x": 560.0, "y": 235.0, "visibility": 0.99},
        {"name": "left_wrist", "x": 410.0, "y": lw_y, "visibility": 0.99},
        {"name": "right_wrist", "x": rw_x, "y": rw_y, "visibility": 0.99},
        {"name": "left_hip", "x": 445.0, "y": 330.0, "visibility": 0.99},
        {"name": "right_hip", "x": 515.0, "y": 330.0, "visibility": 0.99},
    ]


def test_warmup_returns_ready():
    rec = ActionRecognizer(sport="badminton")
    angles = {"right_elbow": 130.0, "left_elbow": 140.0, "right_shoulder": 60.0}
    for _ in range(4):
        res = rec.update(_pose_frame(580.0, 270.0), angles, wrist_speed_ms=0.5)
        assert res["action"] == "ready"
        assert res["is_new_action"] is False


def test_sport_params_differ():
    bad = ActionRecognizer(sport="badminton")._params()
    ten = ActionRecognizer(sport="tennis")._params()
    assert bad["cooldown_frames"] < ten["cooldown_frames"]
    assert bad["serve_lock_frames"] < ten["serve_lock_frames"]
    assert bad["min_rally_speed_ms"] > 0 and ten["min_rally_speed_ms"] > 0


def test_fast_swing_emits_stroke_and_resets():
    rec = ActionRecognizer(sport="badminton")
    angles = {"right_elbow": 150.0, "left_elbow": 140.0, "right_shoulder": 95.0}
    emitted = []

    for _ in range(6):
        emitted.append(rec.update(_pose_frame(560.0, 270.0), angles, wrist_speed_ms=0.4))

    trajectory = [
        (600.0, 255.0, 4.5),
        (660.0, 230.0, 7.8),
        (730.0, 195.0, 9.6),
        (745.0, 190.0, 5.0),
        (750.0, 190.0, 2.2),
        (752.0, 192.0, 1.0),
        (752.0, 192.0, 0.5),
    ]
    for rx, ry, spd in trajectory:
        emitted.append(rec.update(_pose_frame(rx, ry), angles, wrist_speed_ms=spd))

    new_events = [e for e in emitted if e["is_new_action"]]
    assert len(new_events) == 1
    assert sum(rec.action_counts.values()) == 1

    rec.reset()
    assert rec.phase == "IDLE"
    assert rec.frame_count == 0
    assert rec.action_history == []
    assert sum(rec.action_counts.values()) == 0
