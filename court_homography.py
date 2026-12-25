"""
StrokeVision - Court Homography Module
Projects 2D camera foot coordinates onto a top-down metric court plane
"""

import math
from typing import Optional

import cv2
import numpy as np


COURT_DIMENSIONS_M = {
    "tennis": (10.97, 11.885),
    "badminton": (6.10, 6.70),
}


class CourtHomography:
    """Computes perspective transform from 4 camera court corners to top-down court space."""

    def __init__(self, sport: str = "badminton"):
        self.sport = sport
        self._matrix: Optional[np.ndarray] = None
        self._corners_norm: list[list[float]] = []
        self._court_points: list[dict] = []
        self._distance_m: float = 0.0

    @property
    def is_calibrated(self) -> bool:
        return self._matrix is not None

    @property
    def distance_m(self) -> float:
        return round(self._distance_m, 1)

    def set_sport(self, sport: str):
        self.sport = sport if sport in COURT_DIMENSIONS_M else "badminton"

    def set_corners(self, normalized_points: list[list[float]]) -> bool:
        """Set 4 normalized image corners [TL, TR, BR, BL] in range [0, 1]."""
        if not normalized_points or len(normalized_points) != 4:
            return False
        src = np.array(normalized_points, dtype=np.float32)
        dst = np.array(
            [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
            dtype=np.float32,
        )
        self._matrix = cv2.getPerspectiveTransform(src, dst)
        self._corners_norm = [[float(p[0]), float(p[1])] for p in normalized_points]
        self._court_points.clear()
        self._distance_m = 0.0
        return True

    def clear(self):
        self._matrix = None
        self._corners_norm = []
        self._court_points.clear()
        self._distance_m = 0.0

    def reset_trajectory(self):
        self._court_points.clear()
        self._distance_m = 0.0

    def project_point(self, x_px: float, y_px: float, width: int, height: int) -> Optional[dict]:
        """Project a pixel foot coordinate into normalized top-down court space [0, 1]."""
        if self._matrix is None or width <= 0 or height <= 0:
            return None
        pt = np.array([[[x_px / width, y_px / height]]], dtype=np.float32)
        mapped = cv2.perspectiveTransform(pt, self._matrix)[0][0]
        cx = float(np.clip(mapped[0], -0.15, 1.15))
        cy = float(np.clip(mapped[1], -0.15, 1.15))

        if self._court_points:
            prev = self._court_points[-1]
            court_w, court_h = COURT_DIMENSIONS_M.get(self.sport, (6.10, 6.70))
            dx_m = (cx - prev["x"]) * court_w
            dy_m = (cy - prev["y"]) * court_h
            step_m = math.hypot(dx_m, dy_m)
            if 0.04 <= step_m <= 1.5:
                self._distance_m += step_m

        point = {"x": round(cx, 4), "y": round(cy, 4)}
        self._court_points.append(point)
        if len(self._court_points) > 120:
            self._court_points = self._court_points[-120:]
        return point

    def get_court_trajectory(self) -> list[dict]:
        return list(self._court_points)
