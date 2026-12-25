"""
StrokeVision - Action Recognition Module (v4)
Impulse-gated Finite State Machine (FSM) with early serve-prep suppression and peak-velocity capture
"""

import math
from collections import deque


class ActionRecognizer:
    """
    4-Phase Finite State Machine for racket sports:
      IDLE -> WINDUP -> IMPACT (velocity peak) -> FOLLOW (refractory cooldown)
    Suppresses slow pre-serve arm prep (< 5.8 m/s) and locks into Serve cycle on toss-arm rise.
    """

    ACTIONS = {
        "serve": {"name": "Serve", "icon": "SRV", "color": "#38BDF8"},
        "smash": {"name": "Smash", "icon": "SMH", "color": "#F43F5E"},
        "forehand": {"name": "Forehand", "icon": "FHD", "color": "#C8FF00"},
        "backhand": {"name": "Backhand", "icon": "BHD", "color": "#F59E0B"},
        "lob": {"name": "Lob", "icon": "LOB", "color": "#A855F7"},
        "drop": {"name": "Drop", "icon": "DRP", "color": "#2DD4BF"},
        "ready": {"name": "Ready", "icon": "RDY", "color": "#6E788C"},
        "moving": {"name": "Moving", "icon": "MOV", "color": "#EAB308"},
    }

    SPORT_PARAMS = {
        "tennis": {
            "swing_start_n": 0.15,
            "swing_peak_n": 0.22,
            "min_rally_speed_ms": 6.8,
            "cooldown_frames": 24,
            "serve_lock_frames": 42,
        },
        "badminton": {
            "swing_start_n": 0.14,
            "swing_peak_n": 0.20,
            "min_rally_speed_ms": 6.8,
            "cooldown_frames": 18,
            "serve_lock_frames": 34,
        },
    }

    def __init__(self, window_size: int = 24, sport: str = "badminton"):
        self.window_size = window_size
        self.sport = sport
        self.keypoint_buffer: deque = deque(maxlen=window_size)
        self.action_history: list = []
        self.action_counts: dict = {k: 0 for k in self.ACTIONS}

        self.phase = "IDLE"
        self.last_action = "ready"
        self.last_confidence = 0.55
        self.last_action_frame = -30
        self.frame_count = 0

        self._serve_lock_until = -1
        self._serve_emitted_in_cycle = False
        self._serve_peak_speed = 0.0

        self._swing_frames: list[dict] = []
        self._swing_peak_spd_n = 0.0
        self._swing_peak_ms = 0.0
        self._swing_peak_snapshot = None
        self._decel_streak = 0
        self._cooldown_until = -1

    def _params(self) -> dict:
        return self.SPORT_PARAMS.get(self.sport, self.SPORT_PARAMS["badminton"])

    def update(self, keypoints: list, joint_angles: dict, wrist_speed_ms: float = 0.0) -> dict:
        self.frame_count += 1
        kp_map = {kp["name"]: kp for kp in keypoints}
        self.keypoint_buffer.append(kp_map)

        if len(self.keypoint_buffer) < 5:
            return self._make_result("ready", 0.50, False, 0.0)

        scale = self._torso_scale(kp_map)
        rvx, rvy, rspd = self._smooth_velocity("right_wrist", 3)
        lvx, lvy, lspd = self._smooth_velocity("left_wrist", 3)
        r_vx_n, r_vy_n, r_spd_n = rvx / scale, rvy / scale, rspd / scale
        l_vx_n, l_vy_n, l_spd_n = lvx / scale, lvy / scale, lspd / scale

        params = self._params()

        # 1. Serve Trophy Pose / Overhead Contact -> Lock Serve Cycle
        serve_signal = self._detect_serve_pose(kp_map, joint_angles, scale, r_vy_n)
        if serve_signal:
            self._serve_lock_until = self.frame_count + params["serve_lock_frames"]
            self._serve_peak_speed = max(self._serve_peak_speed, wrist_speed_ms)
            self._swing_frames.clear()
            self._swing_peak_spd_n = 0.0
            self._swing_peak_ms = 0.0

            if not self._serve_emitted_in_cycle:
                self.phase = "IMPACT" if serve_signal == "overhead" else "WINDUP"
                conf = min(0.95, 0.80 + max(r_spd_n, l_spd_n) * 1.1)
                self._emit_stroke("serve", conf, max(wrist_speed_ms, self._serve_peak_speed))
                self._serve_emitted_in_cycle = True
                return self._make_result("serve", conf, True, round(self._serve_peak_speed, 1))
            else:
                self.phase = "FOLLOW" if serve_signal == "overhead" else "WINDUP"
                return self._make_result("serve", max(0.79, self.last_confidence), False, round(self._serve_peak_speed, 1))

        if self.frame_count <= self._serve_lock_until:
            self._serve_peak_speed = max(self._serve_peak_speed, wrist_speed_ms)
            if self.action_history and self.action_history[-1]["action"] == "serve":
                self.action_history[-1]["peak_speed"] = round(self._serve_peak_speed, 1)
            self.phase = "FOLLOW"
            return self._make_result("serve", 0.78, False, round(self._serve_peak_speed, 1))
        else:
            self._serve_emitted_in_cycle = False
            self._serve_peak_speed = 0.0

        # Early serve-prep suppression: if toss arm is actively rising above chest/shoulder, hold rally detection
        lw = kp_map.get("left_wrist")
        rs, ls = kp_map.get("right_shoulder"), kp_map.get("left_shoulder")
        if lw and rs and ls:
            mid_sy = (rs["y"] + ls["y"]) * 0.5
            if lw["y"] < mid_sy + 0.08 * scale and l_vy_n < -0.025:
                self._swing_frames.clear()
                self.phase = "WINDUP"
                return self._make_result("ready", 0.62, False, 0.0)

        # 2. Refractory cooldown after a completed stroke
        if self.frame_count <= self._cooldown_until:
            self.phase = "FOLLOW"
            return self._make_result(self.last_action, self.last_confidence, False, 0.0)

        # 3. Active rally swing FSM: IDLE -> WINDUP -> IMPACT -> FOLLOW
        if self.phase in ("IDLE", "FOLLOW"):
            self.phase = "IDLE"
            if r_spd_n >= params["swing_start_n"]:
                self.phase = "WINDUP"
                self._swing_frames = []
                self._swing_peak_spd_n = r_spd_n
                self._swing_peak_ms = wrist_speed_ms
                self._decel_streak = 0
                snap = self._capture_snapshot(kp_map, joint_angles, scale, r_vx_n, r_vy_n, r_spd_n, wrist_speed_ms)
                self._swing_frames.append(snap)
                self._swing_peak_snapshot = snap
        elif self.phase == "WINDUP":
            snap = self._capture_snapshot(kp_map, joint_angles, scale, r_vx_n, r_vy_n, r_spd_n, wrist_speed_ms)
            self._swing_frames.append(snap)

            if r_spd_n >= self._swing_peak_spd_n:
                self._swing_peak_spd_n = r_spd_n
                self._swing_peak_ms = max(self._swing_peak_ms, wrist_speed_ms)
                self._swing_peak_snapshot = snap
                self._decel_streak = 0
            else:
                self._decel_streak += 1

            if (self._decel_streak >= 2 and len(self._swing_frames) >= 3) or len(self._swing_frames) >= 12:
                passes_speed = (
                    self._swing_peak_spd_n >= params["swing_peak_n"]
                    and (self._swing_peak_ms == 0.0 or self._swing_peak_ms >= params["min_rally_speed_ms"])
                )
                if passes_speed and self._swing_peak_snapshot is not None:
                    stroke, conf = self._classify_swing_window(self._swing_frames, self._swing_peak_snapshot)
                    if stroke not in ("ready", "moving"):
                        self.phase = "IMPACT"
                        self._emit_stroke(stroke, conf, self._swing_peak_ms)
                        self._cooldown_until = self.frame_count + params["cooldown_frames"]
                        emitted_peak = round(self._swing_peak_ms, 1)
                        self._swing_frames.clear()
                        return self._make_result(stroke, conf, True, emitted_peak)

                self._swing_frames.clear()
                self.phase = "IDLE"
        elif self.phase == "IMPACT":
            self.phase = "FOLLOW"

        # 4. Background footwork / ready state
        body_spd_n = self._body_speed() / scale
        if body_spd_n > 0.025:
            conf = min(0.85, 0.58 + body_spd_n * 3.0)
            self.last_action = "moving"
            self.last_confidence = conf
            return self._make_result("moving", conf, False, 0.0)

        self.last_action = "ready"
        self.last_confidence = 0.55
        return self._make_result("ready", 0.55, False, 0.0)

    def _detect_serve_pose(self, kp: dict, angles: dict, scale: float, r_vy_n: float) -> str:
        rw, lw = kp.get("right_wrist"), kp.get("left_wrist")
        rs, ls = kp.get("right_shoulder"), kp.get("left_shoulder")
        rh, lh = kp.get("right_hip"), kp.get("left_hip")
        nose = kp.get("nose")
        if not all([rw, lw, rs, ls, nose]):
            return ""

        mid_sy = (rs["y"] + ls["y"]) * 0.5
        mid_hy = ((rh["y"] + lh["y"]) * 0.5) if (rh and lh) else (mid_sy + scale)
        r_elbow = angles.get("right_elbow", 90.0)
        l_elbow = angles.get("left_elbow", 90.0)
        r_shoulder = angles.get("right_shoulder", 90.0)

        toss_left_trophy = (
            lw["y"] < nose["y"] - 0.08 * scale
            and l_elbow > 135
            and rw["y"] < mid_hy + 0.05 * scale
            and 40 <= r_elbow <= 145
        )
        toss_right_trophy = (
            rw["y"] < nose["y"] - 0.08 * scale
            and r_elbow > 135
            and lw["y"] < mid_hy + 0.05 * scale
            and 40 <= l_elbow <= 145
        )
        overhead_serve = (
            rw["y"] < nose["y"] - 0.12 * scale
            and r_elbow > 135
            and r_shoulder > 115
            and r_vy_n > 0.025
        )
        if overhead_serve:
            return "overhead"
        if toss_left_trophy or toss_right_trophy:
            return "trophy"
        return ""

    def _capture_snapshot(self, kp: dict, angles: dict, scale: float,
                          r_vx_n: float, r_vy_n: float, r_spd_n: float,
                          wrist_speed_ms: float) -> dict:
        rw = kp.get("right_wrist", {"x": 0.0, "y": 0.0})
        lw = kp.get("left_wrist", {"x": 0.0, "y": 0.0})
        rs = kp.get("right_shoulder", {"x": 0.0, "y": 0.0})
        ls = kp.get("left_shoulder", {"x": 0.0, "y": 0.0})
        rh = kp.get("right_hip")
        lh = kp.get("left_hip")
        nose = kp.get("nose", {"x": 0.0, "y": 0.0})

        mid_sx = (rs["x"] + ls["x"]) * 0.5
        mid_sy = (rs["y"] + ls["y"]) * 0.5
        mid_hy = ((rh["y"] + lh["y"]) * 0.5) if (rh and lh) else (mid_sy + scale)

        return {
            "rw_x": rw["x"],
            "rw_y": rw["y"],
            "lw_y": lw["y"],
            "nose_y": nose["y"],
            "mid_sx": mid_sx,
            "mid_sy": mid_sy,
            "mid_hy": mid_hy,
            "scale": scale,
            "vx_n": r_vx_n,
            "vy_n": r_vy_n,
            "spd_n": r_spd_n,
            "speed_ms": wrist_speed_ms,
            "r_elbow": angles.get("right_elbow", 90.0),
        }

    def _classify_swing_window(self, frames: list[dict], peak: dict) -> tuple[str, float]:
        scale = peak["scale"]
        start = frames[0]
        net_dx_n = (peak["rw_x"] - start["rw_x"]) / scale
        net_dy_n = (peak["rw_y"] - start["rw_y"]) / scale
        net_disp = math.hypot(net_dx_n, net_dy_n)

        if net_disp < 0.28:
            return "ready", 0.55

        if peak["lw_y"] < peak["mid_sy"] - 0.06 * scale:
            return "ready", 0.55

        # 1. Smash
        if (
            peak["rw_y"] < peak["mid_sy"] - 0.24 * scale
            and peak["vy_n"] > 0.10
            and peak["spd_n"] > 0.20
        ):
            conf = min(0.96, 0.78 + peak["vy_n"] * 1.0)
            return "smash", conf

        # 2. Lob
        if (
            start["rw_y"] > start["mid_hy"] - 0.15 * scale
            and peak["vy_n"] < -0.09
            and net_dy_n < -0.28
        ):
            conf = min(0.91, 0.72 + abs(peak["vy_n"]) * 1.1)
            return "lob", conf

        # 3. Drop
        if (
            peak["rw_y"] < peak["mid_sy"] - 0.08 * scale
            and 0.03 < peak["vy_n"] <= 0.085
            and peak["r_elbow"] > 110
        ):
            return "drop", 0.72

        # 4. Forehand vs Backhand
        in_rally_zone = (peak["mid_sy"] - 0.18 * scale) <= peak["rw_y"] <= (peak["mid_hy"] + 0.25 * scale)
        if in_rally_zone and abs(net_dx_n) > 0.28 and abs(peak["vx_n"]) > 0.13:
            offset_x = (peak["rw_x"] - peak["mid_sx"]) / scale
            if offset_x > 0.20 and peak["vx_n"] > 0.10:
                conf = min(0.93, 0.74 + abs(peak["vx_n"]) * 1.0)
                return "forehand", conf
            if offset_x < -0.10 and peak["vx_n"] < -0.10:
                conf = min(0.91, 0.72 + abs(peak["vx_n"]) * 1.0)
                return "backhand", conf

        return "ready", 0.55

    def _emit_stroke(self, action: str, confidence: float, peak_speed_ms: float):
        self.last_action = action
        self.last_confidence = confidence
        self.last_action_frame = self.frame_count
        self.action_counts[action] = self.action_counts.get(action, 0) + 1
        self.action_history.append({
            "action": action,
            "frame": self.frame_count,
            "confidence": round(confidence, 2),
            "peak_speed": round(peak_speed_ms, 1),
        })

    def _torso_scale(self, kp: dict) -> float:
        ls, rs = kp.get("left_shoulder"), kp.get("right_shoulder")
        lh, rh = kp.get("left_hip"), kp.get("right_hip")
        if all([ls, rs, lh, rh]):
            sx = (ls["x"] + rs["x"]) * 0.5
            sy = (ls["y"] + rs["y"]) * 0.5
            hx = (lh["x"] + rh["x"]) * 0.5
            hy = (lh["y"] + rh["y"]) * 0.5
            dist = math.hypot(sx - hx, sy - hy)
            if dist > 20.0:
                return dist
        return 120.0

    def _smooth_velocity(self, name: str, span: int = 3) -> tuple[float, float, float]:
        if len(self.keypoint_buffer) <= span:
            return 0.0, 0.0, 0.0
        curr = self.keypoint_buffer[-1].get(name)
        prev = self.keypoint_buffer[-1 - span].get(name)
        if not curr or not prev:
            return 0.0, 0.0, 0.0
        vx = (curr["x"] - prev["x"]) / span
        vy = (curr["y"] - prev["y"]) / span
        return vx, vy, math.hypot(vx, vy)

    def _body_speed(self) -> float:
        if len(self.keypoint_buffer) < 4:
            return 0.0
        c_lh, c_rh = self.keypoint_buffer[-1].get("left_hip"), self.keypoint_buffer[-1].get("right_hip")
        p_lh, p_rh = self.keypoint_buffer[-4].get("left_hip"), self.keypoint_buffer[-4].get("right_hip")
        if not all([c_lh, c_rh, p_lh, p_rh]):
            return 0.0
        cx, cy = (c_lh["x"] + c_rh["x"]) * 0.5, (c_lh["y"] + c_rh["y"]) * 0.5
        px, py = (p_lh["x"] + p_rh["x"]) * 0.5, (p_lh["y"] + p_rh["y"]) * 0.5
        return math.hypot(cx - px, cy - py) / 3.0

    def _make_result(self, action: str, confidence: float, is_new: bool, peak_speed: float) -> dict:
        action_info = self.ACTIONS.get(action, self.ACTIONS["ready"])
        return {
            "action": action,
            "action_info": action_info,
            "confidence": round(confidence, 2),
            "phase": self.phase,
            "peak_speed": round(peak_speed, 1),
            "is_new_action": is_new,
            "action_counts": dict(self.action_counts),
            "action_history": self.action_history[-20:],
        }

    def reset(self):
        self.keypoint_buffer.clear()
        self.action_history.clear()
        self.action_counts = {k: 0 for k in self.ACTIONS}
        self.phase = "IDLE"
        self.last_action = "ready"
        self.last_confidence = 0.55
        self.last_action_frame = -30
        self.frame_count = 0
        self._serve_lock_until = -1
        self._serve_emitted_in_cycle = False
        self._serve_peak_speed = 0.0
        self._swing_frames.clear()
        self._swing_peak_spd_n = 0.0
        self._swing_peak_ms = 0.0
        self._swing_peak_snapshot = None
        self._decel_streak = 0
        self._cooldown_until = -1
