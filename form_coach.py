"""
StrokeVision - Biomechanical Form Scoring & Coaching Engine
Scores each detected stroke (0-100) across Power, Extension, Leg Load, and Balance with concrete cues
"""

from typing import Optional


def _clamp(val: float, lo: float = 0.0, hi: float = 100.0) -> int:
    return int(round(max(lo, min(hi, val))))


def _range_score(val: float, opt_lo: float, opt_hi: float, tol: float) -> int:
    if opt_lo <= val <= opt_hi:
        return 96
    dist = (opt_lo - val) if val < opt_lo else (val - opt_hi)
    return _clamp(96.0 - (dist / max(tol, 1e-3)) * 55.0, 35.0, 98.0)


def _grade_from_score(score: int) -> str:
    if score >= 92:
        return "A+"
    if score >= 84:
        return "A"
    if score >= 76:
        return "B+"
    if score >= 66:
        return "B"
    return "C"


class FormCoach:
    """Sport-aware biomechanical evaluator for badminton and tennis strokes."""

    POWER_TARGETS_MS = {
        "tennis": {
            "serve": 8.5,
            "smash": 9.5,
            "forehand": 7.5,
            "backhand": 7.0,
            "lob": 5.5,
            "drop": 4.2,
        },
        "badminton": {
            "serve": 6.0,
            "smash": 10.0,
            "forehand": 7.5,
            "backhand": 7.0,
            "lob": 6.5,
            "drop": 4.5,
        },
    }

    def evaluate(self, action: str, sport: str, joint_angles: dict,
                 biomechanics: dict, peak_speed_ms: float = 0.0) -> Optional[dict]:
        """Evaluate a completed stroke and return structured score, grade, breakdown, and tips."""
        if action in ("ready", "moving", ""):
            return None

        sport_key = sport if sport in self.POWER_TARGETS_MS else "badminton"
        r_elbow = float(joint_angles.get("right_elbow", 120.0))
        l_elbow = float(joint_angles.get("left_elbow", 145.0))
        knee_bend = float(biomechanics.get("knee_bend", 25.0))
        body_lean = float(biomechanics.get("body_lean", 12.0))
        symmetry = float(biomechanics.get("symmetry_score", 85.0))
        speed_val = max(float(peak_speed_ms or 0.0), float(biomechanics.get("wrist_speed", 0.0)))

        tips: list[str] = []

        # 1. Power / Acceleration score
        target_ms = self.POWER_TARGETS_MS[sport_key].get(action, 7.0)
        if action == "drop":
            power_score = _range_score(speed_val, 2.5, 5.5, tol=4.0)
            if speed_val > 6.5:
                tips.append("Soften wrist deceleration for tighter net clearance on drops.")
        else:
            ratio = speed_val / max(target_ms, 1.0)
            power_score = _clamp(52.0 + ratio * 44.0, 40.0, 99.0)
            if ratio < 0.72:
                tips.append(f"Accelerate wrist snap faster into contact (peak {speed_val:.1f} vs {target_ms:.1f} m/s target).")

        # 2. Extension / Lever mechanics score
        if action == "serve":
            toss_score = _range_score(l_elbow, 145.0, 180.0, tol=40.0)
            hit_score = _range_score(r_elbow, 65.0, 145.0, tol=45.0)
            ext_score = int(round(0.45 * toss_score + 0.55 * hit_score))
            if l_elbow < 140.0:
                tips.append("Keep your toss arm straighter (150-175 deg) for a repeatable ball toss.")
            if r_elbow < 58.0:
                tips.append("Avoid over-folding the hitting elbow; keep the backswing fluid.")
        elif action == "smash":
            ext_score = _range_score(r_elbow, 138.0, 178.0, tol=45.0)
            if r_elbow < 130.0:
                tips.append("Reach higher with a straighter hitting elbow at overhead contact.")
        elif action in ("forehand", "backhand"):
            ext_score = _range_score(r_elbow, 110.0, 168.0, tol=45.0)
            if r_elbow < 102.0:
                tips.append("Create more spacing from the torso; avoid a cramped elbow at impact.")
        else:
            ext_score = _range_score(r_elbow, 115.0, 172.0, tol=45.0)

        # 3. Leg Load / Kinetic Chain score
        if action == "serve":
            leg_score = _range_score(knee_bend, 22.0, 58.0, tol=30.0)
            if knee_bend < 18.0:
                tips.append("Load your knees deeper (25-55 deg bend) to generate upward serve drive.")
            elif knee_bend > 72.0:
                tips.append("Keep knee load compact so upward leg drive stays explosive.")
        elif action in ("forehand", "backhand", "lob"):
            leg_score = _range_score(knee_bend, 16.0, 52.0, tol=28.0)
            if knee_bend < 14.0:
                tips.append("Lower your center of gravity with slightly deeper knee bend before contact.")
        else:
            leg_score = _range_score(knee_bend, 12.0, 48.0, tol=30.0)

        # 4. Balance & Posture score
        lean_score = _range_score(body_lean, 4.0, 22.0, tol=18.0)
        balance_score = int(round(0.6 * lean_score + 0.4 * _clamp(symmetry, 45.0, 100.0)))
        if body_lean > 26.0:
            tips.append(f"Excessive trunk lean ({body_lean:.0f} deg); stabilize your core upright through impact.")

        # Weighted overall score
        if action == "serve":
            total = int(round(0.28 * power_score + 0.30 * ext_score + 0.24 * leg_score + 0.18 * balance_score))
        elif action == "smash":
            total = int(round(0.36 * power_score + 0.30 * ext_score + 0.16 * leg_score + 0.18 * balance_score))
        else:
            total = int(round(0.30 * power_score + 0.28 * ext_score + 0.22 * leg_score + 0.20 * balance_score))

        total = _clamp(total, 40, 99)
        grade = _grade_from_score(total)

        if not tips:
            tips.append("Clean mechanics across extension, leg load, and core balance.")

        if total >= 86:
            summary = "Strong kinetic chain and clean contact mechanics."
        elif total >= 74:
            summary = "Solid fundamentals with minor room to tighten form."
        else:
            summary = "Focus on leg load and cleaner arm extension through impact."

        return {
            "score": total,
            "grade": grade,
            "summary": summary,
            "tips": tips[:3],
            "breakdown": {
                "power": power_score,
                "extension": ext_score,
                "leg_load": leg_score,
                "balance": balance_score,
            },
        }
