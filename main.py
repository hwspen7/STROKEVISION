"""
StrokeVision - FastAPI Application Entry (v3)
Provides REST API, model discovery, court calibration, and WebSocket analysis stream
"""

import asyncio
import json
import uuid
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, WebSocket, WebSocketDisconnect, UploadFile, File, Body
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, FileResponse

from dtw_comparator import DTWComparator
from pipeline import Pipeline
from pose_analyzer import list_available_models

BASE_DIR = Path(__file__).resolve().parent
UPLOAD_DIR = BASE_DIR / "uploads"
DEMO_DIR = BASE_DIR / "demo_videos"
REF_DIR = BASE_DIR / "reference_templates"

EXPORT_DIR = BASE_DIR / "exports"
EXPORT_DIR.mkdir(exist_ok=True)
UPLOAD_DIR.mkdir(exist_ok=True)
DEMO_DIR.mkdir(exist_ok=True)
REF_DIR.mkdir(exist_ok=True)

app = FastAPI(title="StrokeVision", version="3.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

active_pipelines: dict[str, Pipeline] = {}
session_videos: dict[str, str] = {}
session_sequences: dict[str, list[dict]] = {}
dtw_comparator = DTWComparator()


@app.get("/api/models")
async def get_models():
    """List installed MediaPipe PoseLandmarker model tiers."""
    available = list_available_models(BASE_DIR / "models")
    default_tier = "full" if "full" in available else (available[-1] if available else "lite")
    return {"models": available, "default": default_tier}


@app.get("/api/reference/list")
async def list_references():
    """List saved DTW reference templates."""
    items = []
    for f in sorted(REF_DIR.glob("*.json"), key=lambda x: x.stat().st_mtime, reverse=True):
        try:
            meta = json.loads(f.read_text(encoding="utf-8"))
            items.append({
                "id": f.stem,
                "name": meta.get("name", f.stem),
                "sport": meta.get("sport", "tennis"),
                "frames": len(meta.get("sequence", [])),
            })
        except Exception:
            continue
    return {"references": items}


@app.post("/api/reference/save")
async def save_reference(payload: dict = Body(...)):
    """Save the current session's 3D joint-angle sequence as a reusable DTW reference."""
    session_id = payload.get("session_id", "")
    name = (payload.get("name") or "Reference Motion").strip()[:48]
    sport = payload.get("sport", "tennis")

    seq = session_sequences.get(session_id)
    if not seq and session_id in active_pipelines:
        seq = list(active_pipelines[session_id].angle_sequence)
    if not seq or len(seq) < 5:
        return JSONResponse(status_code=400, content={"error": "No pose sequence captured yet. Let the video run first."})

    ref_id = f"ref_{str(uuid.uuid4())[:6]}"
    out = REF_DIR / f"{ref_id}.json"
    out.write_text(json.dumps({"name": name, "sport": sport, "sequence": seq}), encoding="utf-8")
    return {"id": ref_id, "name": name, "sport": sport, "frames": len(seq)}


@app.post("/api/reference/compare")
async def compare_reference(payload: dict = Body(...)):
    """Compare current session against a saved reference template using DTW."""
    session_id = payload.get("session_id", "")
    template_id = payload.get("template_id", "")

    seq = session_sequences.get(session_id)
    if not seq and session_id in active_pipelines:
        seq = list(active_pipelines[session_id].angle_sequence)
    if not seq or len(seq) < 5:
        return JSONResponse(status_code=400, content={"error": "Current session has too few frames. Play the video first."})

    ref_file = REF_DIR / f"{template_id}.json"
    if not ref_file.exists():
        return JSONResponse(status_code=404, content={"error": "Reference template not found."})

    ref_data = json.loads(ref_file.read_text(encoding="utf-8"))
    result = dtw_comparator.compare(seq, ref_data.get("sequence", []))
    if not result:
        return JSONResponse(status_code=400, content={"error": "Insufficient pose data to align sequences."})

    result["reference_name"] = ref_data.get("name", template_id)
    return result


@app.get("/api/demos")
async def list_demos():
    """List all available demo videos."""
    demos = []
    for ext in ["*.mp4", "*.avi", "*.mov", "*.webm"]:
        for f in DEMO_DIR.glob(ext):
            demos.append({
                "id": f.stem,
                "name": f.stem.replace("_", " ").replace("-", " ").title(),
                "filename": f.name,
                "size_mb": round(f.stat().st_size / (1024 * 1024), 1),
            })
    return {"demos": demos}


@app.post("/api/upload")
async def upload_video(file: UploadFile = File(...)):
    """Upload a video file."""
    allowed = {".mp4", ".avi", ".mov", ".webm", ".mkv"}
    ext = Path(file.filename).suffix.lower()
    if ext not in allowed:
        return JSONResponse(
            status_code=400,
            content={"error": f"Unsupported format: {ext}. Allowed: {allowed}"},
        )

    file_id = str(uuid.uuid4())[:8]
    save_path = UPLOAD_DIR / f"{file_id}{ext}"
    with open(save_path, "wb") as f:
        content = await file.read()
        f.write(content)

    return {
        "id": file_id,
        "filename": file.filename,
        "path": str(save_path),
        "size_mb": round(len(content) / (1024 * 1024), 1),
    }



@app.get("/api/export/video/{session_id}")
async def export_analyzed_video(session_id: str):
    """Download the annotated MP4 video for a completed session."""
    pipe = active_pipelines.get(session_id)
    if pipe and pipe.is_running:
        return JSONResponse(
            status_code=409,
            content={"error": "Wait for the video to finish analyzing before exporting the full MP4."},
        )
    path_str = session_videos.get(session_id)
    if not path_str or not Path(path_str).exists():
        matches = sorted(EXPORT_DIR.glob(f"*{session_id}*.mp4"), key=lambda x: x.stat().st_mtime, reverse=True)
        if matches:
            path_str = str(matches[0])
    if not path_str or not Path(path_str).exists():
        return JSONResponse(
            status_code=404,
            content={"error": "No analyzed video ready for this session yet."},
        )
    return FileResponse(
        path_str,
        media_type="video/mp4",
        filename=f"strokevision_analyzed_{session_id}.mp4",
    )


@app.websocket("/ws/analyze")
async def websocket_analyze(websocket: WebSocket):
    """WebSocket real-time analysis endpoint with model selection and court homography."""
    await websocket.accept()
    session_id = str(uuid.uuid4())[:8]
    pipeline: Optional[Pipeline] = None
    stream_task: Optional[asyncio.Task] = None
    saved_court_corners: Optional[list[list[float]]] = None

    async def run_stream(active_pipeline: Pipeline, video_path: str):
        run_tag = str(uuid.uuid4())[:6]
        out_path = EXPORT_DIR / f"strokevision_{session_id}_{run_tag}.mp4"
        session_videos[session_id] = str(out_path)
        for old_f in sorted(EXPORT_DIR.glob("*.mp4"), key=lambda x: x.stat().st_mtime, reverse=True)[5:]:
            try:
                old_f.unlink()
            except Exception:
                pass
        try:
            async for result in active_pipeline.process_video(
                video_path,
                target_fps=20,
                skip_frames=1,
                output_video_path=str(out_path),
            ):
                if "error" in result:
                    await websocket.send_json({"type": "error", "message": result["error"]})
                    return
                await websocket.send_json({"type": "frame", "data": result})

            session_sequences[session_id] = list(active_pipeline.angle_sequence)
            if active_pipeline.is_running is False:
                await websocket.send_json({"type": "complete", "session_id": session_id})
        except asyncio.CancelledError:
            pass
        except Exception as exc:
            try:
                await websocket.send_json({"type": "error", "message": str(exc)})
            except Exception:
                pass

    try:
        while True:
            msg = await websocket.receive_text()
            data = json.loads(msg)
            msg_type = data.get("type")

            if msg_type == "start":
                if pipeline:
                    pipeline.stop()
                if stream_task and not stream_task.done():
                    stream_task.cancel()
                    try:
                        await stream_task
                    except asyncio.CancelledError:
                        pass
                if pipeline:
                    pipeline.close()
                    pipeline = None

                video_path = None
                if data.get("source") == "demo":
                    demo_id = data.get("id", "")
                    for ext in [".mp4", ".avi", ".mov", ".webm"]:
                        candidate = DEMO_DIR / f"{demo_id}{ext}"
                        if candidate.exists():
                            video_path = str(candidate)
                            break
                elif data.get("source") == "upload":
                    video_path = data.get("path", "")

                if not video_path or not Path(video_path).exists():
                    await websocket.send_json({"type": "error", "message": f"Video not found: {video_path}"})
                    continue

                sport = data.get("sport", "badminton")
                model_tier = data.get("model", "full")
                pipeline = Pipeline(model_tier=model_tier, sport=sport)
                if saved_court_corners:
                    pipeline.set_court_corners(saved_court_corners)
                active_pipelines[session_id] = pipeline

                await websocket.send_json({
                    "type": "started",
                    "session_id": session_id,
                    "video": video_path,
                    "model": pipeline.pose_analyzer.model_tier,
                })
                stream_task = asyncio.create_task(run_stream(pipeline, video_path))

            elif msg_type == "calibrate_court":
                points = data.get("points")
                if isinstance(points, list) and len(points) == 4:
                    saved_court_corners = points
                    if pipeline:
                        pipeline.set_court_corners(points)
                    await websocket.send_json({"type": "court_calibrated", "calibrated": True})

            elif msg_type == "reset_court":
                saved_court_corners = None
                if pipeline:
                    pipeline.clear_court_corners()
                await websocket.send_json({"type": "court_calibrated", "calibrated": False})

            elif msg_type == "pause":
                if pipeline:
                    pipeline.pause()
                await websocket.send_json({"type": "paused", "session_id": session_id})

            elif msg_type == "resume":
                if pipeline:
                    pipeline.resume()
                await websocket.send_json({"type": "resumed", "session_id": session_id})

            elif msg_type == "stop":
                if pipeline:
                    session_sequences[session_id] = list(pipeline.angle_sequence)
                    pipeline.stop()
                if stream_task and not stream_task.done():
                    stream_task.cancel()
                await websocket.send_json({"type": "stopped", "session_id": session_id})

    except WebSocketDisconnect:
        pass
    except Exception as exc:
        try:
            await websocket.send_json({"type": "error", "message": str(exc)})
        except Exception:
            pass
    finally:
        if pipeline:
            pipeline.stop()
        if stream_task and not stream_task.done():
            stream_task.cancel()
            try:
                await stream_task
            except asyncio.CancelledError:
                pass
        if pipeline:
            if pipeline.angle_sequence:
                session_sequences[session_id] = list(pipeline.angle_sequence)
            pipeline.close()
        active_pipelines.pop(session_id, None)


@app.get("/demo_videos/{filename}")
async def serve_demo_video(filename: str):
    path = DEMO_DIR / filename
    if path.exists():
        return FileResponse(path)
    return JSONResponse(status_code=404, content={"error": "not found"})


@app.get("/")
async def index():
    return FileResponse(str(BASE_DIR / "index.html"))


STATIC_ASSETS = {
    "style.css",
    "particles.js",
    "skeleton-renderer.js",
    "dashboard.js",
    "app.js",
}


@app.get("/{filename}")
async def serve_static_asset(filename: str):
    if filename in STATIC_ASSETS:
        asset_path = BASE_DIR / filename
        if asset_path.exists():
            return FileResponse(str(asset_path))
    return JSONResponse(status_code=404, content={"error": "not found"})


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
