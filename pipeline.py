"""
StrokeVision - CV Processing Pipeline (v3)
Connects selectable PoseAnalyzer, FSM ActionRecognizer, CourtHomography, and Visualizer
"""

import asyncio
import base64
import time
from typing import AsyncGenerator, Optional

import cv2

from action_recognizer import ActionRecognizer
from court_homography import CourtHomography
from form_coach import FormCoach
from pose_analyzer import PoseAnalyzer
from visualizer import Visualizer


class Pipeline:
    """Video analysis pipeline with non-blocking threaded inference and court projection."""

    def __init__(self, model_tier: str = "full", sport: str = "badminton"):
        self.pose_analyzer = PoseAnalyzer(model_tier=model_tier)
        self.action_recognizer = ActionRecognizer(sport=sport)
        self.homography = CourtHomography(sport=sport)
        self.form_coach = FormCoach()
        self.visualizer = Visualizer()
        self.is_running = False
        self.is_paused = False
        self.angle_sequence: list[dict] = []

    def set_court_corners(self, normalized_points: list[list[float]]) -> bool:
        return self.homography.set_corners(normalized_points)

    def clear_court_corners(self):
        self.homography.clear()

    def _process_single_frame(self, frame, target_w: int, target_h: int,
                              timestamp_ms: int, video_fps: float, writer=None) -> tuple[str, Optional[dict], Optional[dict]]:
        if frame.shape[1] != target_w:
            frame = cv2.resize(frame, (target_w, target_h))

        frame_rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        pose_result = self.pose_analyzer.process_frame(frame_rgb, timestamp_ms=timestamp_ms, fps=video_fps)

        action_result = None
        if pose_result:
            if pose_result.get("joint_angles"):
                self.angle_sequence.append(dict(pose_result["joint_angles"]))
            wrist_speed = pose_result["biomechanics"].get("wrist_speed", 0.0)
            action_result = self.action_recognizer.update(
                pose_result["keypoints"],
                pose_result["joint_angles"],
                wrist_speed_ms=wrist_speed,
            )
            if action_result and action_result.get("is_new_action"):
                action_result["form_feedback"] = self.form_coach.evaluate(
                    action_result["action"],
                    self.action_recognizer.sport,
                    pose_result["joint_angles"],
                    pose_result["biomechanics"],
                    peak_speed_ms=action_result.get("peak_speed", 0.0),
                )
            if self.homography.is_calibrated and "foot_pos" in pose_result:
                fp = pose_result["foot_pos"]
                self.homography.project_point(fp["x"], fp["y"], target_w, target_h)

        rendered = self.visualizer.render_frame(frame, pose_result, action_result)
        if writer is not None:
            writer.write(rendered)
        _, buffer = cv2.imencode(".jpg", rendered, [cv2.IMWRITE_JPEG_QUALITY, 82])
        frame_base64 = base64.b64encode(buffer).decode("utf-8")
        return frame_base64, pose_result, action_result

    async def process_video(self, video_path: str,
                            target_fps: int = 20,
                            skip_frames: int = 1, output_video_path: Optional[str] = None) -> AsyncGenerator[dict, None]:
        """Process video off the event loop and yield per-frame analysis results."""
        cap = cv2.VideoCapture(video_path)
        if not cap.isOpened():
            yield {"error": f"Cannot open video: {video_path}"}
            return

        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        video_fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
        frame_width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        frame_height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))

        max_width = 960
        if frame_width > max_width:
            scale = max_width / frame_width
            target_w = max_width
            target_h = int(frame_height * scale)
        else:
            target_w = frame_width
            target_h = frame_height

        self.is_running = True
        self.is_paused = False
        self.pose_analyzer.reset()
        self.action_recognizer.reset()
        self.homography.reset_trajectory()
        self.visualizer.reset()
        self.angle_sequence.clear()

        frame_count = 0
        frame_interval = 1.0 / target_fps
        target_w -= target_w % 2
        target_h -= target_h % 2
        writer = None
        if output_video_path:
            fourcc = cv2.VideoWriter_fourcc(*"mp4v")
            out_fps = max(video_fps / max(skip_frames, 1), 1.0)
            writer = cv2.VideoWriter(output_video_path, fourcc, out_fps, (target_w, target_h))

        try:
            while self.is_running:
                while self.is_paused and self.is_running:
                    await asyncio.sleep(0.05)
                if not self.is_running:
                    break
                ret, frame = await asyncio.to_thread(cap.read)
                if not ret:
                    break

                frame_count += 1
                if frame_count % skip_frames != 0:
                    continue

                start_time = time.time()
                timestamp_ms = int((frame_count / video_fps) * 1000)

                t0 = time.perf_counter()
                frame_base64, pose_result, action_result = await asyncio.to_thread(
                    self._process_single_frame,
                    frame, target_w, target_h, timestamp_ms, video_fps, writer,
                )

                progress = frame_count / total_frames if total_frames > 0 else 0.0
                calibrated = self.homography.is_calibrated
                heatmap_data = (
                    self.homography.get_court_trajectory()
                    if calibrated
                    else self.pose_analyzer.get_foot_trajectory()
                )

                yield {
                    "frame_base64": frame_base64,
                    "frame_number": frame_count,
                    "total_frames": total_frames,
                    "fps": round(video_fps, 1),
                    "width": target_w,
                    "height": target_h,
                    "model_tier": self.pose_analyzer.model_tier,
                    "runtime_backend": getattr(self.pose_analyzer, "runtime_backend", "CPU"),
                    "live_fps": round(1.0 / max(time.perf_counter() - t0, 1e-3), 1),
                    "pose": self._sanitize_pose(pose_result),
                    "action": action_result,
                    "progress": round(min(progress, 1.0), 3),
                    "heatmap_data": heatmap_data,
                    "court_calibrated": calibrated,
                    "distance_m": self.homography.distance_m,
                }

                elapsed = time.time() - start_time
                sleep_time = max(0.0, frame_interval - elapsed)
                if sleep_time > 0:
                    await asyncio.sleep(sleep_time)
        finally:
            cap.release()
            if writer is not None:
                writer.release()
            self.is_running = False

    def _sanitize_pose(self, pose_result: Optional[dict]) -> Optional[dict]:
        if not pose_result:
            return None
        return {
            "keypoints": pose_result["keypoints"],
            "joint_angles": pose_result["joint_angles"],
            "biomechanics": pose_result["biomechanics"],
            "center_of_mass": pose_result["center_of_mass"],
            "confidence": pose_result["confidence"],
        }

    def pause(self):
        self.is_paused = True

    def resume(self):
        self.is_paused = False

    def stop(self):
        self.is_paused = False
        self.is_running = False

    def close(self):
        self.stop()
        self.pose_analyzer.close()
