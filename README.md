<div align="center">

<img src="assets/logo.svg" alt="StrokeVision Logo" width="84" height="84" />

<h1>StrokeVision</h1>

<p>Local-first 3D biomechanics and stroke analysis system for badminton and tennis footage.</p>

<p>
  <a href="https://www.python.org/"><img src="https://img.shields.io/badge/Python-3.10%2B-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python" /></a>
  <a href="https://fastapi.tiangolo.com/"><img src="https://img.shields.io/badge/FastAPI-WebSocket-009688?style=flat-square&logo=fastapi&logoColor=white" alt="FastAPI" /></a>
  <a href="https://developers.google.com/mediapipe"><img src="https://img.shields.io/badge/MediaPipe-3D%20Pose-0097A7?style=flat-square" alt="MediaPipe" /></a>
  <a href="https://opencv.org/"><img src="https://img.shields.io/badge/OpenCV-Video%20Pipeline-5C3EE8?style=flat-square&logo=opencv&logoColor=white" alt="OpenCV" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-C8FF00?style=flat-square" alt="License" /></a>
</p>

<p><img src="assets/demo.gif" alt="StrokeVision Demo" width="820" /></p>

<p><a href="assets/demo.mp4">Download full HD demo video (MP4)</a></p>

</div>

## Overview

StrokeVision turns raw match and training videos into frame-accurate biomechanical telemetry on your local machine without cloud uploads. A thread-safe MediaPipe 3D pose pipeline streams full-frame skeletal geometry over WebSockets into a four-phase stroke finite state machine (`IDLE -> WINDUP -> IMPACT -> FOLLOW`), computing real-time joint angles, physical wrist velocity (`m/s`), bipolar whip acceleration (`m/s^2`), kinetic chain timing, and 0-100 stroke form scores.

Every session supports live runtime switching across `LITE`, `FULL`, and `HEAVY` pose models, in-place `Pause / Resume` playback, click-to-inspect stroke keyframes, Sakoe-Chiba multivariate Dynamic Time Warping (DTW) comparison against saved reference clips, and one-click export of both the full annotated MP4 video and a self-contained HTML Tactical Report with 2x HiDPI telemetry charts.

## Architecture

```mermaid
flowchart LR
    A["Video File / Demo"] --> B["Pipeline (asyncio + Thread Worker)"]
    B --> C["PoseAnalyzer (MediaPipe 3D)"]
    C --> D["ActionRecognizer (4-Phase FSM)"]
    C --> E["Visualizer (Skeleton + Trail)"]
    D --> F["FormCoach (0-100 Scoring)"]
    C --> G["DTWComparator (Sakoe-Chiba)"]
    E --> H["VideoWriter (Annotated MP4)"]
    D & E & F --> I["FastAPI WebSocket (/ws/analyze)"]
    I --> J["Web Analysis Interface (5-Tab Deck + Export)"]
```

| Module | Responsibility |
| --- | --- |
| `main.py` | FastAPI server, WebSocket streaming lifecycle, pause/resume control, DTW reference endpoints, and MP4 download route |
| `pipeline.py` | Off-loop video decoding, resolution normalization, threaded frame inference, and synchronized `cv2.VideoWriter` MP4 recording |
| `pose_analyzer.py` | Thread-safe MediaPipe PoseLandmarker (`RunningMode.IMAGE`) with `LITE`, `FULL`, and `HEAVY` tiers, 3D world-space angles, and biomechanics |
| `action_recognizer.py` | Sport-aware four-phase stroke state machine with serve-cycle locking, velocity gating, and stroke classification |
| `form_coach.py` | Four-axis biomechanical stroke evaluator (`Power`, `Extension`, `Leg Load`, `Balance`) with letter grades and targeted coaching cues |
| `dtw_comparator.py` | Sakoe-Chiba banded multivariate DTW alignment across six joint-angle trajectories with per-joint MAE diagnostics |
| `visualizer.py` | Clean broadcast overlay rendering with visibility-aware occluded limbs, anti-overlap angle callouts, and fading wrist trails |
| `dashboard.js` | Real-time joint gauges and unified five-tab telemetry canvas (`WAVE`, `RADAR`, `CHAIN`, `ACCEL`, `TREND`) with 2x HiDPI report snapshots |
| `app.js` | WebSocket client, live model switching, keyframe replay modal, DTW comparison modal, and MP4 export |
| `report.js` | Self-contained HTML Tactical Report generator with 2x HiDPI chart snapshots and balanced row layout |

## Telemetry Deck and Sport Profiles

The right-hand telemetry deck provides five non-overlapping analytical views sharing a unified axis, legend, and typography standard. All five charts are automatically captured at 2x Retina resolution when exporting an HTML Tactical Report.

| Tab | Signal | Analytical Purpose |
| --- | --- | --- |
| `WAVE` | Wrist speed (`m/s`) with auto-scaling Y-axis and `6.8 m/s` gate | Tracks swing velocity peaks and marks exact stroke trigger timestamps |
| `RADAR` | Latest stroke four-axis polygon against an `80` target ring | Evaluates `Power`, `Extension`, `Leg Load`, and `Balance` at a glance |
| `CHAIN` | Normalized `LEG`, `ARM`, and `SNAP` timing curves (`0-100%`) | Visualizes proximal-to-distal kinetic chain sequencing across each swing |
| `ACCEL` | Bipolar wrist acceleration and braking (`m/s^2`) | Separates explosive whip acceleration (`+`) from follow-through deceleration (`-`) |
| `TREND` | Per-stroke score bars paired with a dual-axis peak speed line | Tracks form consistency and velocity drop-off across multi-stroke rallies |

Switching between `Badminton` and `Tennis` in the top navigation bar adjusts both action-recognition timing (`cooldown_frames`, `serve_lock_frames`, and velocity thresholds) and biomechanical power benchmarks (`Serve` target `6.0 m/s` for badminton vs `8.5 m/s` for tennis, `Smash` target `10.0 m/s` vs `9.5 m/s`).

## Quick Start

### 1. Environment Setup

```powershell
git clone https://github.com/hwspen7/STROKEVISION.git
cd STROKEVISION
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

### 2. MediaPipe Pose Models

Pre-packaged models in `models/` are ready to run out of the box. Fresh copies of any tier (`LITE | FULL | HEAVY`) are available from Google Storage:

| Tier | File | Official Download |
| --- | --- | --- |
| Lite | `models/pose_landmarker_lite.task` | [pose_landmarker_lite.task](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task) |
| Full (Default) | `models/pose_landmarker_full.task` | [pose_landmarker_full.task](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task) |
| Heavy | `models/pose_landmarker_heavy.task` | [pose_landmarker_heavy.task](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/latest/pose_landmarker_heavy.task) |

### 3. Run the System

```powershell
uvicorn main:app --host 127.0.0.1 --port 8000
```

Open `http://127.0.0.1:8000` in Chrome or Edge. Drop any `.mp4`, `.mov`, `.avi`, or `.webm` clip onto the ingest card, or launch the bundled demo directly from `Browse Demo Clips`.

## API Reference

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/ws/analyze` | `WS` | Real-time video analysis stream supporting `start`, `pause`, `resume`, and `stop` commands |
| `/api/models` | `GET` | Lists installed MediaPipe model tiers in `models/` and the active default tier |
| `/api/demos` | `GET` | Lists local demo clips in `demo_videos/` |
| `/api/upload` | `POST` | Uploads a local video file to `uploads/` for analysis |
| `/api/reference/list` | `GET` | Lists saved DTW reference motion templates in `reference_templates/` |
| `/api/reference/save` | `POST` | Persists the current session's 3D joint-angle sequence as a reusable DTW baseline |
| `/api/reference/compare` | `POST` | Runs Sakoe-Chiba multivariate DTW alignment against a saved reference template |
| `/api/export/video/{session_id}` | `GET` | Downloads the completed annotated MP4 recording for the given session |

## License

Released under the [MIT License](LICENSE).
