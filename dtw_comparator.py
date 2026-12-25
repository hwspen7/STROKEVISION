"""
StrokeVision - Dynamic Time Warping (DTW) Motion Comparator
Aligns two 3D joint-angle time series with a Sakoe-Chiba band and quantifies per-joint deviations
"""

import math
from typing import Optional

import numpy as np


TRACKED_JOINTS = [
    "right_elbow",
    "left_elbow",
    "right_knee",
    "left_knee",
    "right_shoulder",
    "left_shoulder",
]

JOINT_LABELS = {
    "right_elbow": "Right Elbow",
    "left_elbow": "Left Elbow",
    "right_knee": "Right Knee",
    "left_knee": "Left Knee",
    "right_shoulder": "Right Shoulder",
    "left_shoulder": "Left Shoulder",
}


def _to_matrix(sequence: list[dict], max_len: int = 160) -> np.ndarray:
    if not sequence:
        return np.zeros((0, len(TRACKED_JOINTS)), dtype=np.float32)

    rows = []
    for frame in sequence:
        rows.append([float(frame.get(j, 120.0)) for j in TRACKED_JOINTS])
    mat = np.array(rows, dtype=np.float32)

    if len(mat) > max_len:
        idx = np.linspace(0, len(mat) - 1, max_len).astype(int)
        mat = mat[idx]
    return mat


def _banded_dtw(a: np.ndarray, b: np.ndarray) -> list[tuple[int, int]]:
    """Compute Sakoe-Chiba banded multivariate DTW optimal warping path."""
    n, m = len(a), len(b)
    band = max(14, abs(n - m) + int(0.22 * max(n, m)))
    inf = 1e12
    dp = np.full((n + 1, m + 1), inf, dtype=np.float64)
    dp[0, 0] = 0.0

    for i in range(1, n + 1):
        j_start = max(1, i - band)
        j_end = min(m, i + band)
        ai = a[i - 1]
        for j in range(j_start, j_end + 1):
            cost = float(np.mean(np.abs(ai - b[j - 1])))
            dp[i, j] = cost + min(dp[i - 1, j], dp[i, j - 1], dp[i - 1, j - 1])

    # Backtrack warping path
    i, j = n, m
    path: list[tuple[int, int]] = []
    while i > 0 and j > 0:
        path.append((i - 1, j - 1))
        prev = [
            (dp[i - 1, j - 1], i - 1, j - 1),
            (dp[i - 1, j], i - 1, j),
            (dp[i, j - 1], i, j - 1),
        ]
        _, i, j = min(prev, key=lambda x: x[0])
    path.reverse()
    return path


class DTWComparator:
    """Compares a current player sequence against a saved reference sequence via DTW."""

    def compare(self, current_seq: list[dict], reference_seq: list[dict]) -> Optional[dict]:
        mat_cur = _to_matrix(current_seq)
        mat_ref = _to_matrix(reference_seq)
        if len(mat_cur) < 5 or len(mat_ref) < 5:
            return None

        path = _banded_dtw(mat_cur, mat_ref)
        if not path:
            return None

        aligned_cur = np.array([mat_cur[i] for i, _ in path], dtype=np.float32)
        aligned_ref = np.array([mat_ref[j] for _, j in path], dtype=np.float32)
        diffs = np.abs(aligned_cur - aligned_ref)

        joint_stats = []
        for idx, j_key in enumerate(TRACKED_JOINTS):
            j_diff = diffs[:, idx]
            mae = float(np.mean(j_diff))
            max_idx = int(np.argmax(j_diff))
            max_dev = float(j_diff[max_idx])
            phase_pct = int(round((max_idx / max(len(path) - 1, 1)) * 100))
            signed_delta = float(aligned_cur[max_idx, idx] - aligned_ref[max_idx, idx])
            joint_stats.append({
                "joint": j_key,
                "label": JOINT_LABELS[j_key],
                "mae_deg": round(mae, 1),
                "max_deg": round(max_dev, 1),
                "phase_pct": phase_pct,
                "signed_delta": round(signed_delta, 1),
            })

        overall_mae = float(np.mean([s["mae_deg"] for s in joint_stats]))
        similarity = int(round(max(0.0, min(100.0, 100.0 * math.exp(-overall_mae / 30.0)))))

        # Sort to surface the largest biomechanical divergence
        worst = max(joint_stats, key=lambda x: x["mae_deg"])
        direction = "more extended" if worst["signed_delta"] > 0 else "more bent"
        if similarity >= 90:
            insight = f"Very close temporal match ({similarity}%). Minor {worst['mae_deg']} deg average delta on {worst['label']}."
        else:
            insight = (
                f"Largest divergence on {worst['label']} (avg {worst['mae_deg']} deg, "
                f"peak {worst['max_deg']} deg {direction} around {worst['phase_pct']}% of the motion)."
            )

        # Downsample aligned curves to 60 points for clean canvas overlay
        sample_idx = np.linspace(0, len(path) - 1, min(60, len(path))).astype(int)
        curves = {}
        for idx, j_key in enumerate(TRACKED_JOINTS):
            curves[j_key] = {
                "current": [round(float(aligned_cur[k, idx]), 1) for k in sample_idx],
                "reference": [round(float(aligned_ref[k, idx]), 1) for k in sample_idx],
            }

        return {
            "similarity": similarity,
            "overall_mae_deg": round(overall_mae, 1),
            "top_joint": worst["joint"],
            "insight": insight,
            "joint_stats": joint_stats,
            "curves": curves,
            "aligned_frames": len(path),
        }
