"""
StrokeVision - Unified Pose Analyzer (v4)
Supports YOLO11-Pose + Equipment Detection as primary engine with MediaPipe IMAGE fallback
"""

import logging
import math
import threading
from collections import deque
from pathlib import Path
from typing import Optional

import mediapipe as mp
import numpy as np

logger = logging.getLogger(__name__)
from mediapipe.tasks import python
from mediapipe.tasks.python import vision



MODEL_FILES = {
    "heavy": "pose_landmarker_heavy.task",
    "full": "pose_landmarker_full.task",
    "lite": "pose_landmarker_lite.task",
}


def list_available_models(models_dir: Optional[Path] = None) -> list[str]:
    base = models_dir or (Path(__file__).resolve().parent / "models")
    available = []
    for tier in ("lite", "full", "heavy"):
        if (base / MODEL_FILES[tier]).exists():
            available.append(tier)
    return available


class MediaPipePoseEngine:
    """Wraps MediaPipe PoseLandmarker in full-frame IMAGE mode with 3D biomechanics."""

    SKELETON_CONNECTIONS = [
        (11, 12), (11, 23), (12, 24), (23, 24),
        (11, 13), (13, 15),
        (12, 14), (14, 16),
        (23, 25), (25, 27),
        (24, 26), (26, 28),
    ]

    LANDMARK_NAMES = {
        0: "nose",
        11: "left_shoulder", 12: "right_shoulder",
        13: "left_elbow", 14: "right_elbow",
        15: "left_wrist", 16: "right_wrist",
        23: "left_hip", 24: "right_hip",
        25: "left_knee", 26: "right_knee",
        27: "left_ankle", 28: "right_ankle",
    }

    JOINT_ANGLES = {
        "left_elbow": (11, 13, 15),
        "right_elbow": (12, 14, 16),
        "left_shoulder": (13, 11, 23),
        "right_shoulder": (14, 12, 24),
        "left_knee": (23, 25, 27),
        "right_knee": (24, 26, 28),
        "left_hip": (11, 23, 25),
        "right_hip": (12, 24, 26),
    }

    def __init__(self, model_tier: str = "full",
                 min_detection_confidence: float = 0.45,
                 min_tracking_confidence: float = 0.45,
                 history_size: int = 30):
        models_dir = Path(__file__).resolve().parent / "models"
        preferred = model_tier.lower() if model_tier else "full"
        fallback_order = [preferred] + [t for t in ("full", "heavy", "lite") if t != preferred]

        model_path = None
        resolved_tier = "lite"
        for tier in fallback_order:
            filename = MODEL_FILES.get(tier)
            if not filename:
                continue
            candidate = models_dir / filename
            if candidate.exists():
                model_path = candidate
                resolved_tier = tier
                break

        if model_path is None:
            raise FileNotFoundError(f"No MediaPipe pose model found in {models_dir}.")

        self.model_tier = resolved_tier
        self._model_path = str(model_path)
        self._min_det = min_detection_confidence
        self._min_trk = min_tracking_confidence
        logger.info("Loaded MediaPipe model: %s (tier=%s)", model_path.name, self.model_tier)
        self.landmarker = self._create_landmarker()

        self.history_size = history_size
        self.keypoint_history: deque = deque(maxlen=history_size)
        self.world_history: deque = deque(maxlen=history_size)
        self.center_of_mass_history: deque = deque(maxlen=history_size * 2)
        self.foot_history: deque = deque(maxlen=history_size * 4)
        self.est_distance_m = 0.0
        self.frame_count = 0
        self._lock = threading.Lock()
        self._closed = False

    def _create_landmarker(self):
        base_options = python.BaseOptions(model_asset_path=self._model_path)
        options = vision.PoseLandmarkerOptions(
            base_options=base_options,
            running_mode=vision.RunningMode.IMAGE,
            min_pose_detection_confidence=self._min_det,
            min_pose_presence_confidence=self._min_trk,
            min_tracking_confidence=self._min_trk,
            num_poses=1,
        )
        return vision.PoseLandmarker.create_from_options(options)

    def process_frame(self, frame_rgb: np.ndarray, timestamp_ms: Optional[int] = None,
                      fps: float = 30.0) -> Optional[dict]:
        h, w = frame_rgb.shape[:2]
        mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=frame_rgb)
        results = self.landmarker.detect(mp_image)

        if not results.pose_landmarks or len(results.pose_landmarks) == 0:
            return None

        landmarks = results.pose_landmarks[0]
        world_lms = (
            results.pose_world_landmarks[0]
            if results.pose_world_landmarks and len(results.pose_world_landmarks) > 0
            else None
        )
        self.frame_count += 1

        keypoints = []
        kp_dict = {}
        world_dict = {}
        for lm_id, name in self.LANDMARK_NAMES.items():
            lm = landmarks[lm_id]
            x_px = lm.x * w
            y_px = lm.y * h
            keypoints.append({
                "id": lm_id,
                "name": name,
                "x": round(x_px, 1),
                "y": round(y_px, 1),
                "z": round(lm.z, 3),
                "visibility": round(lm.visibility, 2),
            })
            kp_dict[lm_id] = (x_px, y_px, lm.z, lm.visibility)
            if world_lms is not None:
                wlm = world_lms[lm_id]
                world_dict[lm_id] = (wlm.x, wlm.y, wlm.z)

        joint_angles = {}
        for angle_name, (a_id, b_id, c_id) in self.JOINT_ANGLES.items():
            if world_dict and a_id in world_dict and b_id in world_dict and c_id in world_dict:
                angle = self._calculate_angle_3d(world_dict[a_id], world_dict[b_id], world_dict[c_id])
            elif a_id in kp_dict and b_id in kp_dict and c_id in kp_dict:
                angle = self._calculate_angle_2d(kp_dict[a_id][:2], kp_dict[b_id][:2], kp_dict[c_id][:2])
            else:
                continue
            joint_angles[angle_name] = round(angle, 1)

        lh, rh = kp_dict[23], kp_dict[24]
        ls, rs = kp_dict[11], kp_dict[12]
        com_x = (lh[0] + rh[0]) * 0.35 + (ls[0] + rs[0]) * 0.15
        com_y = (lh[1] + rh[1]) * 0.35 + (ls[1] + rs[1]) * 0.15
        center_of_mass = {"x": round(com_x, 1), "y": round(com_y, 1)}
        self.center_of_mass_history.append(center_of_mass)

        la, ra = kp_dict[27], kp_dict[28]
        foot_pos = {
            "x": round((la[0] + ra[0]) * 0.5, 1),
            "y": round((la[1] + ra[1]) * 0.5, 1),
        }
        if self.foot_history:
            prev_fp = self.foot_history[-1]
            torso_px = math.hypot((ls[0] + rs[0]) * 0.5 - (lh[0] + rh[0]) * 0.5, (ls[1] + rs[1]) * 0.5 - (lh[1] + rh[1]) * 0.5)
            mpp = (0.52 / torso_px) if torso_px > 25.0 else 0.004
            step_m = math.hypot(foot_pos["x"] - prev_fp["x"], foot_pos["y"] - prev_fp["y"]) * mpp
            if 0.03 <= step_m <= 0.85:
                self.est_distance_m += step_m
        self.foot_history.append(foot_pos)

        self.keypoint_history.append(kp_dict)
        if world_dict:
            self.world_history.append(world_dict)

        biomechanics = self._compute_biomechanics(kp_dict, world_dict, joint_angles, fps)
        avg_vis = float(np.mean([kp["visibility"] for kp in keypoints]))

        return {
            "keypoints": keypoints,
            "skeleton": self.SKELETON_CONNECTIONS,
            "joint_angles": joint_angles,
            "biomechanics": biomechanics,
            "center_of_mass": center_of_mass,
            "foot_pos": foot_pos,
            "confidence": round(avg_vis, 2),
            "frame_number": self.frame_count,
            "model_tier": self.model_tier,
        }

    def _calculate_angle_3d(self, a: tuple, b: tuple, c: tuple) -> float:
        ba = np.array(a) - np.array(b)
        bc = np.array(c) - np.array(b)
        denom = float(np.linalg.norm(ba) * np.linalg.norm(bc))
        if denom < 1e-6:
            return 0.0
        cosine = np.clip(float(np.dot(ba, bc)) / denom, -1.0, 1.0)
        return float(np.degrees(np.arccos(cosine)))

    def _calculate_angle_2d(self, a: tuple, b: tuple, c: tuple) -> float:
        ba = np.array([a[0] - b[0], a[1] - b[1]])
        bc = np.array([c[0] - b[0], c[1] - b[1]])
        denom = float(np.linalg.norm(ba) * np.linalg.norm(bc))
        if denom < 1e-6:
            return 0.0
        cosine = np.clip(float(np.dot(ba, bc)) / denom, -1.0, 1.0)
        return float(np.degrees(np.arccos(cosine)))

    def _compute_biomechanics(self, kp_dict: dict, world_dict: dict,
                              joint_angles: dict, fps: float) -> dict:
        bio = {
            "wrist_speed": 0.0,
            "wrist_speed_unit": "m/s",
            "body_lean": 0.0,
            "knee_bend": 0.0,
            "symmetry_score": 100.0,
        }

        if len(self.world_history) >= 2 and 16 in world_dict and 15 in world_dict:
            prev_w = self.world_history[-2]
            if 16 in prev_w and 15 in prev_w:
                r_dist = float(np.linalg.norm(np.array(world_dict[16]) - np.array(prev_w[16])))
                l_dist = float(np.linalg.norm(np.array(world_dict[15]) - np.array(prev_w[15])))
                bio["wrist_speed"] = round(min(max(r_dist, l_dist) * max(fps, 1.0), 35.0), 1)
        elif len(self.keypoint_history) >= 2:
            prev = self.keypoint_history[-2]
            r_speed = math.hypot(kp_dict[16][0] - prev[16][0], kp_dict[16][1] - prev[16][1])
            l_speed = math.hypot(kp_dict[15][0] - prev[15][0], kp_dict[15][1] - prev[15][1])
            bio["wrist_speed"] = round(max(r_speed, l_speed) * 0.05, 1)

        mid_shoulder = ((kp_dict[11][0] + kp_dict[12][0]) / 2, (kp_dict[11][1] + kp_dict[12][1]) / 2)
        mid_hip = ((kp_dict[23][0] + kp_dict[24][0]) / 2, (kp_dict[23][1] + kp_dict[24][1]) / 2)
        dx = mid_shoulder[0] - mid_hip[0]
        dy = mid_hip[1] - mid_shoulder[1]
        if abs(dy) > 1e-6:
            bio["body_lean"] = round(abs(math.degrees(math.atan2(dx, dy))), 1)

        l_knee = joint_angles.get("left_knee", 180.0)
        r_knee = joint_angles.get("right_knee", 180.0)
        bio["knee_bend"] = round(180.0 - min(l_knee, r_knee), 1)

        angle_diffs = []
        for left_k, right_k in [("left_knee", "right_knee"), ("left_hip", "right_hip")]:
            if left_k in joint_angles and right_k in joint_angles:
                angle_diffs.append(abs(joint_angles[left_k] - joint_angles[right_k]))
        if angle_diffs:
            bio["symmetry_score"] = round(max(0.0, 100.0 - float(np.mean(angle_diffs)) * 1.2), 1)

        return bio

    def get_trajectory(self) -> list[dict]:
        return list(self.center_of_mass_history)

    def get_foot_trajectory(self) -> list[dict]:
        return list(self.foot_history)

    def reset(self):
        self.keypoint_history.clear()
        self.world_history.clear()
        self.center_of_mass_history.clear()
        self.foot_history.clear()
        self.est_distance_m = 0.0
        self.frame_count = 0

    def close(self):
        with self._lock:
            if not self._closed:
                self._closed = True
                self.landmarker.close()


class PoseAnalyzer:
    """MediaPipe PoseLandmarker facade supporting lite, full, and heavy tiers."""

    def __init__(self, model_tier: str = "full"):
        tier = (model_tier or "full").lower()
        mp_tier = tier if tier in ("lite", "full", "heavy") else "full"
        self._engine = MediaPipePoseEngine(model_tier=mp_tier)
        self.model_tier = self._engine.model_tier
        self.runtime_backend = "MediaPipe-" + self.model_tier.upper()

    def process_frame(self, frame_rgb: np.ndarray, timestamp_ms: Optional[int] = None,
                      fps: float = 30.0) -> Optional[dict]:
        return self._engine.process_frame(frame_rgb, timestamp_ms=timestamp_ms, fps=fps)

    def get_trajectory(self) -> list[dict]:
        return self._engine.get_trajectory()

    def get_foot_trajectory(self) -> list[dict]:
        return self._engine.get_foot_trajectory()

    @property
    def est_distance_m(self) -> float:
        return round(getattr(self._engine, "est_distance_m", 0.0), 1)

    def reset(self):
        self._engine.reset()

    def close(self):
        self._engine.close()
