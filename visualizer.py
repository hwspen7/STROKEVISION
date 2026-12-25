"""
StrokeVision - Broadcast Visualization Module (v4)
Renders occluded-continuous skeleton, racket swing arc trail, ball tracker, and clean joint angles
"""

import cv2
import numpy as np
from typing import Optional


class Visualizer:
    """Render clean broadcast-grade overlays onto video frames."""

    LIMB_COLORS = {
        (11, 12): (235, 240, 245),
        (11, 23): (215, 222, 230),
        (12, 24): (215, 222, 230),
        (23, 24): (200, 208, 218),
        (11, 13): (248, 189, 56),
        (13, 15): (248, 189, 56),
        (12, 14): (0, 255, 200),
        (14, 16): (0, 255, 200),
        (23, 25): (210, 218, 226),
        (25, 27): (185, 194, 204),
        (24, 26): (11, 158, 245),
        (26, 28): (11, 158, 245),
    }

    KEYPOINT_COLOR = (0, 255, 200)
    KEYPOINT_RING = (15, 18, 24)
    RACKET_COLOR = (0, 255, 200)
    BALL_COLOR = (56, 235, 255)

    def __init__(self):
        self.trajectory_points = []
        self.max_trajectory = 60

    def render_frame(self, frame: np.ndarray, analysis: Optional[dict],
                     action_result: Optional[dict]) -> np.ndarray:
        """Overlay clean skeleton, racket arc, ball tracker, trajectory, and joint angles."""
        overlay = frame.copy()

        if analysis:
            self._draw_racket_and_ball(overlay, analysis)
            self._draw_trajectory(overlay, analysis.get("center_of_mass"))
            self._draw_skeleton(overlay, analysis)
            self._draw_keypoints(overlay, analysis["keypoints"])
            self._draw_joint_angles(overlay, analysis)

        return overlay

    def _draw_racket_and_ball(self, frame: np.ndarray, analysis: dict):
        # Racket swing arc trail (tapered neon curve)
        racket_trail = []
        if len(racket_trail) > 1:
            n = len(racket_trail)
            for i in range(1, n):
                alpha = i / n
                p1 = (int(racket_trail[i - 1]["x"]), int(racket_trail[i - 1]["y"]))
                p2 = (int(racket_trail[i]["x"]), int(racket_trail[i]["y"]))
                if (p2[0] - p1[0]) ** 2 + (p2[1] - p1[1]) ** 2 > 85 ** 2:
                    continue
                color = (
                    int(248 * (1 - alpha) + 0 * alpha),
                    int(189 * (1 - alpha) + 255 * alpha),
                    int(56 * (1 - alpha) + 200 * alpha),
                )
                thickness = max(1, int(alpha * 4))
                cv2.line(frame, p1, p2, color, thickness, cv2.LINE_AA)

        # Racket minimal corner brackets
        rbox = analysis.get("racket_box")
        if rbox and len(rbox) == 4:
            x1, y1, x2, y2 = [int(v) for v in rbox]
            corner = max(8, min(18, (x2 - x1) // 4, (y2 - y1) // 4))
            c = self.RACKET_COLOR
            for (cx, cy, dx, dy) in [
                (x1, y1, corner, corner),
                (x2, y1, -corner, corner),
                (x1, y2, corner, -corner),
                (x2, y2, -corner, -corner),
            ]:
                cv2.line(frame, (cx, cy), (cx + dx, cy), self.KEYPOINT_RING, 4, cv2.LINE_AA)
                cv2.line(frame, (cx, cy), (cx, cy + dy), self.KEYPOINT_RING, 4, cv2.LINE_AA)
                cv2.line(frame, (cx, cy), (cx + dx, cy), c, 2, cv2.LINE_AA)
                cv2.line(frame, (cx, cy), (cx, cy + dy), c, 2, cv2.LINE_AA)
            cv2.putText(frame, "RACKET", (x1, max(16, y1 - 6)),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.42, self.KEYPOINT_RING, 3, cv2.LINE_AA)
            cv2.putText(frame, "RACKET", (x1, max(16, y1 - 6)),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.42, c, 1, cv2.LINE_AA)

        # Ball trajectory tail + ring
        ball_trail = analysis.get("ball_trail") or []
        if len(ball_trail) > 1:
            n = len(ball_trail)
            for i in range(1, n):
                alpha = i / n
                p1 = (int(ball_trail[i - 1]["x"]), int(ball_trail[i - 1]["y"]))
                p2 = (int(ball_trail[i]["x"]), int(ball_trail[i]["y"]))
                if (p2[0] - p1[0]) ** 2 + (p2[1] - p1[1]) ** 2 > 110 ** 2:
                    continue
                cv2.line(frame, p1, p2, self.BALL_COLOR, max(1, int(alpha * 3)), cv2.LINE_AA)

        bpos = analysis.get("ball_pos")
        if bpos:
            pt = (int(bpos["x"]), int(bpos["y"]))
            cv2.circle(frame, pt, 8, self.KEYPOINT_RING, 3, cv2.LINE_AA)
            cv2.circle(frame, pt, 8, self.BALL_COLOR, 2, cv2.LINE_AA)
            spd = bpos.get("speed_kmh", 0.0)
            if spd >= 8.0:
                tag = f"{spd:.0f} km/h"
                cv2.putText(frame, tag, (pt[0] + 10, max(16, pt[1] - 6)),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.42, self.KEYPOINT_RING, 3, cv2.LINE_AA)
                cv2.putText(frame, tag, (pt[0] + 10, max(16, pt[1] - 6)),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.42, self.BALL_COLOR, 1, cv2.LINE_AA)
            spd = bpos.get("speed_kmh", 0.0)
            if spd >= 8.0:
                tag = f"{spd:.0f} km/h"
                cv2.putText(frame, tag, (pt[0] + 10, max(16, pt[1] - 6)),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.42, self.KEYPOINT_RING, 3, cv2.LINE_AA)
                cv2.putText(frame, tag, (pt[0] + 10, max(16, pt[1] - 6)),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.42, self.BALL_COLOR, 1, cv2.LINE_AA)

    def _draw_skeleton(self, frame: np.ndarray, analysis: dict):
        """Draw continuous anti-aliased skeleton limbs (keeps occluded limbs visible down to 0.25)."""
        kp_map = {kp["id"]: kp for kp in analysis["keypoints"]}

        for (a, b) in analysis.get("skeleton", []):
            if a in kp_map and b in kp_map:
                pa = kp_map[a]
                pb = kp_map[b]
                min_vis = min(pa["visibility"], pb["visibility"])
                if min_vis >= 0.25:
                    pt1 = (int(pa["x"]), int(pa["y"]))
                    pt2 = (int(pb["x"]), int(pb["y"]))
                    color = self.LIMB_COLORS.get((a, b), (220, 225, 230))
                    if min_vis >= 0.50:
                        cv2.line(frame, pt1, pt2, self.KEYPOINT_RING, 5, cv2.LINE_AA)
                        cv2.line(frame, pt1, pt2, color, 2, cv2.LINE_AA)
                    else:
                        ghost = frame.copy()
                        cv2.line(ghost, pt1, pt2, color, 2, cv2.LINE_AA)
                        cv2.addWeighted(ghost, 0.32, frame, 0.68, 0, frame)

    def _draw_keypoints(self, frame: np.ndarray, keypoints: list):
        for kp in keypoints:
            if kp["visibility"] >= 0.25:
                pt = (int(kp["x"]), int(kp["y"]))
                r_outer = 6 if kp["visibility"] >= 0.50 else 4
                r_inner = 4 if kp["visibility"] >= 0.50 else 3
                cv2.circle(frame, pt, r_outer, self.KEYPOINT_RING, -1, cv2.LINE_AA)
                cv2.circle(frame, pt, r_inner, self.KEYPOINT_COLOR, -1, cv2.LINE_AA)
                cv2.circle(frame, pt, 1, (255, 255, 255), -1, cv2.LINE_AA)

    def _draw_trajectory(self, frame: np.ndarray, center_of_mass: Optional[dict]):
        if center_of_mass:
            self.trajectory_points.append(
                (int(center_of_mass["x"]), int(center_of_mass["y"]))
            )
            if len(self.trajectory_points) > self.max_trajectory:
                self.trajectory_points = self.trajectory_points[-self.max_trajectory:]

        if len(self.trajectory_points) > 1:
            n = len(self.trajectory_points)
            for i in range(1, n):
                alpha = i / n
                color = (
                    int(56 * (1 - alpha) + 0 * alpha),
                    int(189 * (1 - alpha) + 255 * alpha),
                    int(248 * (1 - alpha) + 200 * alpha),
                )
                thickness = max(1, int(alpha * 3))
                cv2.line(frame, self.trajectory_points[i - 1],
                         self.trajectory_points[i], color, thickness, cv2.LINE_AA)

    def _draw_joint_angles(self, frame: np.ndarray, analysis: dict):
        kp_map = {kp["id"]: kp for kp in analysis["keypoints"]}
        angle_positions = {
            "right_elbow": 14,
            "left_elbow": 13,
            "right_knee": 26,
            "left_knee": 25,
        }
        placed = []
        ordered = sorted(
            [(name, lid) for name, lid in angle_positions.items() if name in analysis["joint_angles"] and lid in kp_map],
            key=lambda x: kp_map[x[1]]["visibility"],
            reverse=True,
        )
        for name, landmark_id in ordered:
            kp = kp_map[landmark_id]
            if kp["visibility"] >= 0.48:
                pt = (int(kp["x"]) + 10, int(kp["y"]) - 6)
                if any((pt[0] - p[0]) ** 2 + (pt[1] - p[1]) ** 2 < 28 ** 2 for p in placed):
                    continue
                placed.append(pt)
                label = f"{analysis['joint_angles'][name]:.0f}"
                cv2.putText(frame, label, pt, cv2.FONT_HERSHEY_SIMPLEX, 0.45,
                            self.KEYPOINT_RING, 3, cv2.LINE_AA)
                cv2.putText(frame, label, pt, cv2.FONT_HERSHEY_SIMPLEX, 0.45,
                            (245, 248, 250), 1, cv2.LINE_AA)

    def reset(self):
        self.trajectory_points.clear()
