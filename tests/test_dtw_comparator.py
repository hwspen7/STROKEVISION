import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from dtw_comparator import DTWComparator, TRACKED_JOINTS


def _make_sequence(length: int, offset_joint: str | None = None, offset_deg: float = 0.0) -> list[dict]:
    seq = []
    for i in range(length):
        t = i / max(length - 1, 1)
        frame = {
            "right_elbow": 100.0 + 55.0 * math.sin(math.pi * t),
            "left_elbow": 145.0 + 15.0 * math.sin(math.pi * t),
            "right_knee": 135.0 - 25.0 * math.sin(math.pi * t),
            "left_knee": 138.0 - 20.0 * math.sin(math.pi * t),
            "right_shoulder": 60.0 + 80.0 * math.sin(math.pi * t),
            "left_shoulder": 45.0 + 30.0 * math.sin(math.pi * t),
        }
        if offset_joint:
            frame[offset_joint] += offset_deg
        seq.append(frame)
    return seq


def test_short_sequences_return_none():
    comp = DTWComparator()
    assert comp.compare(_make_sequence(4), _make_sequence(10)) is None
    assert comp.compare(_make_sequence(10), _make_sequence(3)) is None


def test_identical_sequences_exact_match():
    comp = DTWComparator()
    seq = _make_sequence(30)
    res = comp.compare(seq, seq)
    assert res is not None
    assert res["similarity"] == 100
    assert res["overall_mae_deg"] == 0.0
    assert len(res["joint_stats"]) == len(TRACKED_JOINTS)


def test_time_warped_sequence_high_similarity():
    comp = DTWComparator()
    fast = _make_sequence(24)
    slow = _make_sequence(40)
    res = comp.compare(fast, slow)
    assert res is not None
    assert res["similarity"] >= 90


def test_single_joint_divergence_detected():
    comp = DTWComparator()
    ref = _make_sequence(30)
    cur = _make_sequence(30, offset_joint="right_elbow", offset_deg=40.0)
    res = comp.compare(cur, ref)
    assert res is not None
    assert res["top_joint"] == "right_elbow"
    assert res["similarity"] < 90
    for joint in TRACKED_JOINTS:
        assert len(res["curves"][joint]["current"]) <= 60
        assert len(res["curves"][joint]["reference"]) <= 60
