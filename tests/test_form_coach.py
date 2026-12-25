import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from form_coach import FormCoach


def test_non_stroke_returns_none():
    coach = FormCoach()
    for state in ("ready", "moving", ""):
        assert coach.evaluate(state, "badminton", {}, {}) is None


def test_sport_specific_serve_power_targets():
    coach = FormCoach()
    angles = {"right_elbow": 115.0, "left_elbow": 165.0}
    bio = {"knee_bend": 36.0, "body_lean": 10.0, "symmetry_score": 90.0, "wrist_speed": 6.2}
    badminton_res = coach.evaluate("serve", "badminton", angles, bio, peak_speed_ms=6.2)
    tennis_res = coach.evaluate("serve", "tennis", angles, bio, peak_speed_ms=6.2)
    assert badminton_res is not None and tennis_res is not None
    assert badminton_res["breakdown"]["power"] > tennis_res["breakdown"]["power"]


def test_strong_smash_scores_high_grade():
    coach = FormCoach()
    angles = {"right_elbow": 162.0, "left_elbow": 150.0}
    bio = {"knee_bend": 28.0, "body_lean": 11.0, "symmetry_score": 92.0, "wrist_speed": 10.2}
    res = coach.evaluate("smash", "badminton", angles, bio, peak_speed_ms=10.2)
    assert res is not None
    assert 84 <= res["score"] <= 99
    assert res["grade"] in ("A", "A+")
    assert set(res["breakdown"].keys()) == {"power", "extension", "leg_load", "balance"}


def test_poor_form_surfaces_capped_tips():
    coach = FormCoach()
    angles = {"right_elbow": 85.0, "left_elbow": 120.0}
    bio = {"knee_bend": 8.0, "body_lean": 32.0, "symmetry_score": 60.0, "wrist_speed": 2.5}
    res = coach.evaluate("forehand", "tennis", angles, bio, peak_speed_ms=2.5)
    assert res is not None
    assert 40 <= res["score"] < 80
    assert 1 <= len(res["tips"]) <= 3


def test_drop_shot_excessive_speed_tip():
    coach = FormCoach()
    angles = {"right_elbow": 140.0, "left_elbow": 145.0}
    bio = {"knee_bend": 25.0, "body_lean": 10.0, "symmetry_score": 88.0, "wrist_speed": 8.0}
    res = coach.evaluate("drop", "badminton", angles, bio, peak_speed_ms=8.0)
    assert res is not None
    assert any("deceleration" in tip.lower() for tip in res["tips"])
