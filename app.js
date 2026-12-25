/**
 * StrokeVision - Main Application (v3)
 * WebSocket stream, model selector, FSM phase telemetry, and 4-point court calibration
 */

(function () {
    'use strict';

    const $ = (id) => document.getElementById(id);

    const heroSection = $('hero-section');
    const analysisSection = $('analysis-section');
    const videoCanvas = $('video-canvas');
    const videoOverlay = $('video-overlay');
    const progressFill = $('progress-fill');
    const statusDot = $('status-dot');
    const statusText = $('status-text');
    const actionIcon = $('action-icon');
    const actionName = $('action-name');
    const phaseBadge = $('action-phase');
    const confidenceFill = $('confidence-fill');
    const confidenceText = $('confidence-text');
    const actionCard = $('action-card');
    const timelineContainer = $('timeline-container');
    const uploadInput = $('video-upload');
    const demoBtn = $('demo-btn');
    const btnCompare = $('btn-compare');
    const btnExportMenu = $('btn-export-menu');
    const exportMenu = $('export-menu');
    const btnExport = $('btn-export');
    const btnReplay = $('btn-replay');
    const btnStop = $('btn-stop');
    const btnBack = $('btn-back');
    const modelSwitcher = $('model-switcher');
    const btnCalibrate = $('btn-calibrate-court');
    const calibBanner = $('calib-banner');
    const runtimeBadge = $('runtime-badge');

    const videoCtx = videoCanvas.getContext('2d');

    let ws = null;
    let isAnalyzing = false;
    let isPaused = false;
    let dashboard = null;
    let currentSport = 'badminton';
    let currentModel = 'full';
    let lastSource = null;
    let frameImage = new Image();
    let lastActionColor = '#C8FF00';
    let lastFrameDataUrl = '';
    let lastPoseSnapshot = null;
    let currentSessionId = '';
    let sessionStrokes = [];
    let sessionPeakSpeed = 0;
    let sessionSymmetrySum = 0;
    let sessionSymmetryCount = 0;
    let lastDtwResult = null;

    let isCalibrating = false;
    let calibPoints = [];
    let isCourtCalibrated = false;

    function init() {
        dashboard = new Dashboard();
        bindEvents();
        loadAvailableModels();
        setupExportDropdown();
        setStatus('ready', 'Ready');
    }

    async function loadAvailableModels() {
        if (!modelSwitcher) return;
        try {
            const resp = await fetch('/api/models');
            const data = await resp.json();
            const tiers = (data.models && data.models.length) ? data.models : ['full'];
            currentModel = data.default || tiers[0];

            modelSwitcher.innerHTML = tiers.map(tier => `
                <button class="model-btn ${tier === currentModel ? 'active' : ''}" data-model="${tier}" type="button">
                    ${tier.toUpperCase()}
                </button>
            `).join('');

            modelSwitcher.querySelectorAll('.model-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const nextModel = btn.dataset.model;
                    if (nextModel === currentModel) return;
                    currentModel = nextModel;
                    modelSwitcher.querySelectorAll('.model-btn').forEach(b => b.classList.remove('active'));
                    btn.classList.add('active');
                    if (lastSource) {
                        startAnalysis(lastSource.source, lastSource.demoId, lastSource.uploadPath);
                    }
                });
            });
        } catch (err) {
            console.warn('Model discovery failed:', err);
        }
    }

    function bindEvents() {
        document.querySelectorAll('.nav-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                currentSport = btn.dataset.sport;
                if (dashboard) dashboard.setSport(currentSport);
            });
        });

        if (uploadInput) uploadInput.addEventListener('change', handleUpload);

        if (demoBtn) {
            demoBtn.addEventListener('click', async () => {
                try {
                    const resp = await fetch('/api/demos');
                    const data = await resp.json();
                    if (data.demos && data.demos.length === 1) {
                        startAnalysis('demo', data.demos[0].id);
                        return;
                    }
                    if (data.demos && data.demos.length > 1) {
                        const sel = $('demo-selector');
                        const grid = $('demo-grid');
                        if (sel && grid) {
                            grid.innerHTML = data.demos.map(d => `
                                <div class="demo-card" data-demo-id="${d.id}">
                                    <div class="demo-card-name">${d.name}</div>
                                    <div class="demo-card-size">${d.size_mb} MB</div>
                                </div>
                            `).join('');
                            grid.querySelectorAll('.demo-card').forEach(card => {
                                card.addEventListener('click', () => startAnalysis('demo', card.dataset.demoId));
                            });
                            sel.style.display = sel.style.display === 'none' ? 'block' : 'none';
                            return;
                        }
                        startAnalysis('demo', data.demos[0].id);
                        return;
                    }
                } catch (err) {
                    console.warn('Demo load failed:', err);
                }
                uploadInput.click();
            });
        }

        if (btnCompare) btnCompare.addEventListener('click', openDtwModal);
        if (btnReplay) btnReplay.addEventListener('click', replayAnalysis);
        if (btnStop) btnStop.addEventListener('click', togglePauseResume);
        if (btnBack) btnBack.addEventListener('click', goBack);
        const navBrand = document.querySelector('.nav-brand');
        if (navBrand) navBrand.addEventListener('click', goBack);

        if (btnCalibrate) {
            btnCalibrate.addEventListener('click', toggleCourtCalibration);
        }

        if (videoCanvas) videoCanvas.addEventListener('click', handleCanvasClick);
    }

    function toggleCourtCalibration() {
        if (isCourtCalibrated && !isCalibrating) {
            isCourtCalibrated = false;
            calibPoints = [];
            btnCalibrate.textContent = 'Calibrate';
            btnCalibrate.classList.remove('active');
            if (ws && ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'reset_court' }));
            }
            return;
        }

        isCalibrating = !isCalibrating;
        calibPoints = [];
        if (isCalibrating) {
            btnCalibrate.textContent = 'Cancel';
            btnCalibrate.classList.add('active');
            videoCanvas.classList.add('calibrating');
            if (calibBanner) {
                calibBanner.textContent = 'Click 4 court corners: Top-Left -> Top-Right -> Bottom-Right -> Bottom-Left (0/4)';
                calibBanner.classList.add('visible');
            }
        } else {
            finishCalibrationUI(false);
        }
    }

    function finishCalibrationUI(calibrated) {
        isCalibrating = false;
        isCourtCalibrated = calibrated;
        videoCanvas.classList.remove('calibrating');
        if (calibBanner) calibBanner.classList.remove('visible');
        if (btnCalibrate) {
            btnCalibrate.textContent = calibrated ? 'Reset Court' : 'Calibrate';
            btnCalibrate.classList.toggle('active', calibrated);
        }
    }

    function handleCanvasClick(e) {
        if (!isCalibrating || !videoCanvas.width || !videoCanvas.height) return;
        const rect = videoCanvas.getBoundingClientRect();
        const scale = Math.min(rect.width / videoCanvas.width, rect.height / videoCanvas.height);
        const drawnW = videoCanvas.width * scale;
        const drawnH = videoCanvas.height * scale;
        const offsetX = (rect.width - drawnW) / 2;
        const offsetY = (rect.height - drawnH) / 2;

        const nx = (e.clientX - rect.left - offsetX) / drawnW;
        const ny = (e.clientY - rect.top - offsetY) / drawnH;
        if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return;

        calibPoints.push([Number(nx.toFixed(4)), Number(ny.toFixed(4))]);
        drawCalibrationOverlay();

        if (calibBanner) {
            calibBanner.textContent = `Court corners selected (${calibPoints.length}/4)`;
        }

        if (calibPoints.length === 4) {
            if (ws && ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'calibrate_court', points: calibPoints }));
            }
            finishCalibrationUI(true);
        }
    }

    function drawCalibrationOverlay() {
        if (!calibPoints.length || !videoCanvas.width || !videoCanvas.height) return;
        const w = videoCanvas.width;
        const h = videoCanvas.height;

        videoCtx.save();
        videoCtx.strokeStyle = '#C8FF00';
        videoCtx.fillStyle = '#C8FF00';
        videoCtx.lineWidth = 2;

        videoCtx.beginPath();
        calibPoints.forEach((pt, idx) => {
            const x = pt[0] * w;
            const y = pt[1] * h;
            if (idx === 0) videoCtx.moveTo(x, y);
            else videoCtx.lineTo(x, y);
        });
        if (calibPoints.length === 4) videoCtx.closePath();
        videoCtx.stroke();

        calibPoints.forEach((pt, idx) => {
            const x = pt[0] * w;
            const y = pt[1] * h;
            videoCtx.beginPath();
            videoCtx.arc(x, y, 5, 0, Math.PI * 2);
            videoCtx.fill();
            videoCtx.font = 'bold 12px monospace';
            videoCtx.fillText(String(idx + 1), x + 8, y - 6);
        });
        videoCtx.restore();
    }

    function setStatus(type, text) {
        if (statusDot) {
            statusDot.className = 'status-dot';
            if (type === 'processing') statusDot.classList.add('processing');
            else if (type === 'active') statusDot.classList.add('active');
        }
        if (statusText) statusText.textContent = text;
    }

    async function handleUpload(e) {
        const file = e.target.files[0];
        if (!file) return;

        setStatus('processing', 'Uploading...');
        const formData = new FormData();
        formData.append('file', file);

        try {
            const resp = await fetch('/api/upload', { method: 'POST', body: formData });
            const data = await resp.json();
            if (data.error) {
                alert(data.error);
                setStatus('ready', 'Ready');
                return;
            }
            startAnalysis('upload', null, data.path);
        } catch (err) {
            alert('Upload failed: ' + err.message);
            setStatus('ready', 'Ready');
        }
    }

    function startAnalysis(source, demoId, uploadPath) {
        lastSource = { source, demoId, uploadPath };
        if (ws) {
            ws.close();
            ws = null;
        }

        heroSection.style.display = 'none';
        analysisSection.style.display = 'block';
        videoOverlay.classList.remove('hidden');

        dashboard.reset();
        timelineContainer.innerHTML = '';
        sessionStrokes = [];
        sessionPeakSpeed = 0;
        sessionSymmetrySum = 0;
        sessionSymmetryCount = 0;
        lastDtwResult = null;
        progressFill.style.width = '0%';
        isAnalyzing = true;
        setPauseButtonState(false);
        setExportEnabled(false);

        setStatus('processing', 'Connecting...');
        const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WebSocket(`${protocol}//${location.host}/ws/analyze`);

        ws.onopen = () => {
            setStatus('processing', 'Analyzing...');
            const msg = {
                type: 'start',
                source,
                sport: currentSport,
                model: currentModel,
            };
            if (source === 'demo') msg.id = demoId;
            if (source === 'upload') msg.path = uploadPath;
            ws.send(JSON.stringify(msg));

            if (isCourtCalibrated && calibPoints.length === 4) {
                ws.send(JSON.stringify({ type: 'calibrate_court', points: calibPoints }));
            }
        };

        ws.onmessage = (event) => {
            const msg = JSON.parse(event.data);
            handleWSMessage(msg);
        };

        ws.onerror = (err) => {
            console.error('WebSocket error:', err);
            setStatus('ready', 'Connection Error');
        };

        ws.onclose = () => {
            if (isAnalyzing) {
                setStatus('active', 'Complete');
                isAnalyzing = false;
            }
        };
    }

    function handleWSMessage(msg) {
        switch (msg.type) {
            case 'started':
                currentSessionId = msg.session_id || '';
                videoOverlay.classList.add('hidden');
                setStatus('processing', 'Analyzing...');
                break;
            case 'frame':
                renderFrame(msg.data);
                break;
            case 'complete':
                setPauseButtonState(false);
                setExportEnabled(true);
                setStatus('active', 'Complete');
                isAnalyzing = false;
                break;
            case 'stopped':
                setStatus('ready', 'Stopped');
                isAnalyzing = false;
                break;
            case 'error':
                setStatus('ready', `Error: ${msg.message}`);
                isAnalyzing = false;
                break;
        }
    }

    function renderFrame(data) {
        if (!data.frame_base64) return;

        progressFill.style.width = `${data.progress * 100}%`;
        if (runtimeBadge && data.runtime_backend) {
            runtimeBadge.textContent = `${data.runtime_backend} · ${data.live_fps || '--'} FPS`;
        }

        frameImage.onload = () => {
            videoCanvas.width = frameImage.naturalWidth;
            videoCanvas.height = frameImage.naturalHeight;
            videoCtx.drawImage(frameImage, 0, 0);
            if (isCalibrating && calibPoints.length > 0) {
                drawCalibrationOverlay();
            }
        };
        lastFrameDataUrl = 'data:image/jpeg;base64,' + data.frame_base64;
        lastPoseSnapshot = data.pose || null;
        frameImage.src = lastFrameDataUrl;

        if (data.action) {
            updateActionDisplay(data.action);
            dashboard.updateStats(data.action.action_counts);
        }

        if (data.pose) {
            dashboard.updateAngles(data.pose.joint_angles);
            dashboard.updateBiomechanics(data.pose.biomechanics);
            if (dashboard.updateContactPose) dashboard.updateContactPose(data.pose.keypoints);
            const wsVal = Number(data.pose.biomechanics?.wrist_speed || 0);
            if (wsVal > sessionPeakSpeed) sessionPeakSpeed = wsVal;
        }
        if (data.pose && data.pose.biomechanics && data.pose.biomechanics.symmetry_score > 0) {
            sessionSymmetrySum += Number(data.pose.biomechanics.symmetry_score);
            sessionSymmetryCount += 1;
        }

        if (data.frame_number % 6 === 0 && data.heatmap_data) {
            dashboard.updateHeatmap(
                data.heatmap_data,
                data.width,
                data.height,
                Boolean(data.court_calibrated),
                Number(data.distance_m || 0)
            );
        }
    }

    function updateActionDisplay(actionData) {
        const info = actionData.action_info;

        actionIcon.textContent = info.icon;
        actionName.textContent = info.name;
        if (phaseBadge) {
            phaseBadge.textContent = actionData.phase || 'IDLE';
            phaseBadge.dataset.phase = (actionData.phase || 'IDLE').toLowerCase();
        }

        const pct = Math.round(actionData.confidence * 100);
        confidenceFill.style.width = `${pct}%`;
        confidenceText.textContent = `${pct}%`;

        if (info.color !== lastActionColor) {
            actionCard.style.borderColor = info.color;
            actionIcon.style.color = info.color;
            actionIcon.style.borderColor = info.color;
            confidenceFill.style.background = info.color;
            lastActionColor = info.color;
        }

        if (actionData.is_new_action) {
            dashboard.recordStrokeEvent(actionData);
            addTimelineItem(actionData);
        }
    }

    function addTimelineItem(actionData) {
        const info = actionData.action_info;
        const item = document.createElement('div');
        item.className = 'timeline-item';
        item.style.borderColor = info.color;
        item.style.color = info.color;
        item.style.background = info.color + '14';
        const speedStr = actionData.peak_speed > 0 ? ` · ${actionData.peak_speed.toFixed(1)} m/s` : '';
        const fb = actionData.form_feedback;
        const scoreStr = fb ? ` · ${fb.score}pts` : '';
        item.textContent = `${info.icon} · ${info.name}${speedStr}${scoreStr}`;
        item.title = 'Click to inspect impact keyframe';
        item.style.cursor = 'pointer';
        const snapImg = lastFrameDataUrl;
        const snapAngles = lastPoseSnapshot && lastPoseSnapshot.joint_angles ? { ...lastPoseSnapshot.joint_angles } : {};
        const snapBio = lastPoseSnapshot && lastPoseSnapshot.biomechanics ? { ...lastPoseSnapshot.biomechanics } : {};
        sessionStrokes.push({ info, actionData, img: snapImg, angles: snapAngles, bio: snapBio });
        item.addEventListener('click', () => openKeyframeModal(info, actionData, snapImg, snapAngles, snapBio));
        timelineContainer.appendChild(item);

        timelineContainer.scrollLeft = timelineContainer.scrollWidth;

        actionCard.classList.remove('flash');
        void actionCard.offsetWidth;
        actionCard.classList.add('flash');
    }


    function openKeyframeModal(info, actionData, imgSrc, angles, bio) {
        let modal = document.getElementById('keyframe-modal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'keyframe-modal';
            modal.className = 'keyframe-modal';
            modal.innerHTML = `
                <div class="keyframe-dialog">
                    <div class="keyframe-header">
                        <span id="kf-title"></span>
                        <button type="button" class="calib-btn" id="kf-close">Close</button>
                    </div>
                    <img id="kf-img" alt="Stroke keyframe" />
                    <div class="keyframe-metrics" id="kf-metrics"></div>
                    <div class="kf-coach" id="kf-coach"></div>
                </div>
            `;
            document.body.appendChild(modal);
            modal.addEventListener('click', (e) => {
                if (e.target === modal || e.target.id === 'kf-close') {
                    modal.classList.remove('visible');
                }
            });
        }
        const titleEl = document.getElementById('kf-title');
        const imgEl = document.getElementById('kf-img');
        const metricsEl = document.getElementById('kf-metrics');
        titleEl.textContent = `${info.icon} · ${info.name}  (${Math.round(actionData.confidence * 100)}%)`;
        titleEl.style.color = info.color;
        imgEl.src = imgSrc || '';
        const peak = actionData.peak_speed > 0 ? `${actionData.peak_speed.toFixed(1)} m/s` : '--';
        const rElbow = angles.right_elbow !== undefined ? `${Math.round(angles.right_elbow)}°` : '--';
        const lElbow = angles.left_elbow !== undefined ? `${Math.round(angles.left_elbow)}°` : '--';
        const rKnee = angles.right_knee !== undefined ? `${Math.round(angles.right_knee)}°` : '--';
        const ballSpd = bio.ball_speed_kmh > 0 ? `${bio.ball_speed_kmh.toFixed(0)} km/h` : '--';
        metricsEl.innerHTML = `
            <span>Peak Wrist: <b>${peak}</b></span>
            <span>Ball Speed: <b>${ballSpd}</b></span>
            <span>R Elbow: <b>${rElbow}</b></span>
            <span>L Elbow: <b>${lElbow}</b></span>
            <span>R Knee: <b>${rKnee}</b></span>
        `;
        const coachEl = document.getElementById('kf-coach');
        if (coachEl) {
            const fb = actionData.form_feedback;
            if (fb) {
                const bd = fb.breakdown || {};
                const tipsHtml = (fb.tips || []).map(t => `<li>${t}</li>`).join('');
                coachEl.innerHTML = `
                    <div class="kf-coach-top">
                        <span class="kf-score-pill">FORM ${fb.score}/100 · ${fb.grade}</span>
                        <span class="kf-summary">${fb.summary}</span>
                    </div>
                    <div class="kf-breakdown">
                        <span>Power <b>${bd.power ?? '--'}</b></span>
                        <span>Extension <b>${bd.extension ?? '--'}</b></span>
                        <span>Leg Load <b>${bd.leg_load ?? '--'}</b></span>
                        <span>Balance <b>${bd.balance ?? '--'}</b></span>
                    </div>
                    <ul class="kf-tips">${tipsHtml}</ul>
                `;
                coachEl.style.display = 'flex';
            } else {
                coachEl.style.display = 'none';
            }
        }
        modal.classList.add('visible');
    }


    async function openDtwModal() {
        let modal = document.getElementById('dtw-modal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'dtw-modal';
            modal.className = 'keyframe-modal';
            modal.innerHTML = `
                <div class="keyframe-dialog dtw-dialog">
                    <div class="keyframe-header">
                        <span style="color:#C8FF00;">DTW MOTION COMPARISON</span>
                        <button type="button" class="calib-btn" id="dtw-close">Close</button>
                    </div>
                    <div class="dtw-controls">
                        <input id="dtw-ref-name" class="dtw-input" type="text" placeholder="Reference name (e.g. Pro Serve)" />
                        <button type="button" class="calib-btn active" id="dtw-save-btn">Save Current as Reference</button>
                    </div>
                    <div class="dtw-controls">
                        <select id="dtw-ref-select" class="dtw-input"></select>
                        <button type="button" class="calib-btn active" id="dtw-run-btn">Run DTW Compare</button>
                    </div>
                    <div id="dtw-status" class="dtw-status">Save a baseline clip as reference, then compare another video against it.</div>
                    <div id="dtw-result" class="dtw-result" style="display:none;">
                        <div class="dtw-score-row">
                            <span class="kf-score-pill" id="dtw-sim-pill">--% MATCH</span>
                            <span class="kf-summary" id="dtw-insight"></span>
                        </div>
                        <div class="dtw-joint-row">
                            <span style="font-size:0.7rem;color:#94A3B8;">CURVE JOINT:</span>
                            <select id="dtw-joint-select" class="dtw-input dtw-input-sm"></select>
                            <span class="dtw-legend"><i style="background:#C8FF00;"></i>Current &nbsp;<i style="background:#38BDF8;"></i>Reference</span>
                        </div>
                        <canvas id="dtw-canvas" width="680" height="170"></canvas>
                        <div class="kf-breakdown" id="dtw-breakdown"></div>
                    </div>
                </div>
            `;
            document.body.appendChild(modal);
            modal.addEventListener('click', (e) => {
                if (e.target === modal || e.target.id === 'dtw-close') modal.classList.remove('visible');
            });
            document.getElementById('dtw-save-btn').addEventListener('click', saveCurrentAsReference);
            document.getElementById('dtw-run-btn').addEventListener('click', runDtwComparison);
            document.getElementById('dtw-joint-select').addEventListener('change', (e) => {
                if (lastDtwResult) drawDtwCurve(lastDtwResult, e.target.value);
            });
        }
        await refreshReferenceList();
        modal.classList.add('visible');
    }

    async function refreshReferenceList() {
        const sel = document.getElementById('dtw-ref-select');
        if (!sel) return;
        try {
            const resp = await fetch('/api/reference/list');
            const data = await resp.json();
            const refs = data.references || [];
            if (!refs.length) {
                sel.innerHTML = '<option value="">No saved references yet</option>';
                return;
            }
            sel.innerHTML = refs.map(r => `<option value="${r.id}">${r.name} (${r.sport}, ${r.frames}f)</option>`).join('');
        } catch (err) {
            sel.innerHTML = '<option value="">Failed to load references</option>';
        }
    }

    async function saveCurrentAsReference() {
        const statusEl = document.getElementById('dtw-status');
        const nameInput = document.getElementById('dtw-ref-name');
        if (!currentSessionId) {
            statusEl.textContent = 'Play a video first to capture a pose sequence.';
            return;
        }
        const name = (nameInput.value || `${currentSport.toUpperCase()} Ref`).trim();
        const resp = await fetch('/api/reference/save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_id: currentSessionId, name, sport: currentSport }),
        });
        const data = await resp.json();
        if (!resp.ok) {
            statusEl.textContent = data.error || 'Failed to save reference.';
            return;
        }
        nameInput.value = '';
        statusEl.textContent = `Saved reference "${data.name}" (${data.frames} frames).`;
        await refreshReferenceList();
    }

    async function runDtwComparison() {
        const statusEl = document.getElementById('dtw-status');
        const resBox = document.getElementById('dtw-result');
        const sel = document.getElementById('dtw-ref-select');
        if (!currentSessionId || !sel.value) {
            statusEl.textContent = 'Select a saved reference template and make sure a video has been analyzed.';
            return;
        }
        statusEl.textContent = 'Aligning 3D joint trajectories via Sakoe-Chiba DTW...';
        const resp = await fetch('/api/reference/compare', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_id: currentSessionId, template_id: sel.value }),
        });
        const data = await resp.json();
        if (!resp.ok) {
            statusEl.textContent = data.error || 'DTW comparison failed.';
            return;
        }
        lastDtwResult = data;
        statusEl.textContent = `Aligned ${data.aligned_frames} frames against "${data.reference_name}" (Overall MAE: ${data.overall_mae_deg} deg).`;
        document.getElementById('dtw-sim-pill').textContent = `${data.similarity}% MATCH`;
        document.getElementById('dtw-insight').textContent = data.insight;

        const jSel = document.getElementById('dtw-joint-select');
        jSel.innerHTML = data.joint_stats.map(s => `<option value="${s.joint}">${s.label} (MAE ${s.mae_deg}°)</option>`).join('');
        jSel.value = data.top_joint;

        document.getElementById('dtw-breakdown').innerHTML = data.joint_stats
            .map(s => `<span>${s.label}: <b>${s.mae_deg}°</b></span>`)
            .join('');

        resBox.style.display = 'flex';
        drawDtwCurve(data, data.top_joint);
    }

    function drawDtwCurve(data, jointKey) {
        const canvas = document.getElementById('dtw-canvas');
        if (!canvas || !data.curves || !data.curves[jointKey]) return;
        const ctx = canvas.getContext('2d');
        const w = canvas.width;
        const h = canvas.height;
        const padL = 32, padR = 12, padT = 14, padB = 18;
        const plotW = w - padL - padR;
        const plotH = h - padT - padB;

        ctx.fillStyle = '#0B0E13';
        ctx.fillRect(0, 0, w, h);

        ctx.strokeStyle = 'rgba(255,255,255,0.07)';
        ctx.fillStyle = '#8A94A6';
        ctx.font = "500 10px 'JetBrains Mono', monospace";
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (const deg of [40, 90, 140, 180]) {
            const y = padT + plotH - ((deg - 30) / 155) * plotH;
            ctx.beginPath();
            ctx.moveTo(padL, y);
            ctx.lineTo(w - padR, y);
            ctx.stroke();
            ctx.fillText(`${deg}°`, padL - 5, y);
        }

        const cur = data.curves[jointKey].current;
        const ref = data.curves[jointKey].reference;
        const n = Math.max(cur.length, 2);

        const plotLine = (arr, color, dashed) => {
            ctx.save();
            if (dashed) ctx.setLineDash([5, 4]);
            ctx.strokeStyle = color;
            ctx.lineWidth = 2;
            ctx.beginPath();
            arr.forEach((v, i) => {
                const x = padL + (i / (n - 1)) * plotW;
                const y = padT + plotH - ((Math.max(30, Math.min(185, v)) - 30) / 155) * plotH;
                if (i === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            });
            ctx.stroke();
            ctx.restore();
        };

        plotLine(ref, '#38BDF8', true);
        plotLine(cur, '#C8FF00', false);
    }

    async function exportAnalyzedVideo() {
        if (!currentSessionId) {
            alert('Run a video analysis session first.');
            return;
        }
        const dlUrl = '/api/export/video/' + encodeURIComponent(currentSessionId);
        try {
            const check = await fetch(dlUrl, { method: 'GET', headers: { 'Range': 'bytes=0-0' } });
            if (!check.ok && check.status !== 206) {
                const err = await check.json().catch(() => ({}));
                alert(err.error || ('Export failed (HTTP ' + check.status + ')'));
                return;
            }
            const a = document.createElement('a');
            a.href = dlUrl;
            a.download = `strokevision_analyzed_${currentSport}_${currentSessionId}.mp4`;
            document.body.appendChild(a);
            a.click();
            a.remove();
        } catch (err) {
            alert('Failed to export video: ' + err.message);
        }
    }

    function exportMatchReport() {
        const now = new Date();
        const stamp = now.toISOString().slice(0, 16).replace('T', ' ');
        const avgScore = sessionStrokes.length
            ? Math.round(sessionStrokes.reduce((s, x) => s + (x.actionData.form_feedback?.score || 0), 0) / sessionStrokes.length)
            : null;

        const counts = {};
        sessionStrokes.forEach(s => {
            const k = s.info.name;
            counts[k] = (counts[k] || 0) + 1;
        });
        const countRows = Object.entries(counts).map(([k, v]) => `<div class="kpi"><span>${k}</span><b>${v}</b></div>`).join('')
            || '<div class="kpi"><span>Strokes</span><b>0</b></div>';

        const partitionRows = (items) => {
            const rows = [];
            let i = 0;
            const n = items.length;
            while (i < n) {
                const rem = n - i;
                if (rem === 4) {
                    rows.push(items.slice(i, i + 2));
                    rows.push(items.slice(i + 2, i + 4));
                    break;
                } else if (rem <= 3) {
                    rows.push(items.slice(i, i + rem));
                    break;
                } else {
                    rows.push(items.slice(i, i + 3));
                    i += 3;
                }
            }
            return rows;
        };

        const charts = (dashboard && dashboard.captureDeckSnapshots) ? dashboard.captureDeckSnapshots() : {};
        const chartEntries = [
            { img: charts.wave, tag: 'WAVE', title: 'Wrist Speed', unit: 'm/s' },
            { img: charts.radar, tag: 'RADAR', title: 'Form Breakdown', unit: '0-100' },
            { img: charts.chain, tag: 'CHAIN', title: 'Kinetic Sequence', unit: '%' },
            { img: charts.accel, tag: 'ACCEL', title: 'Whip &amp; Braking', unit: 'm/s&sup2;' },
            { img: charts.trend, tag: 'TREND', title: 'Stroke Progression', unit: 'SCORE / m/s' },
        ].filter(c => c.img);

        const chartsHtml = chartEntries.length ? `
            <section>
                <h2>Telemetry Analytics</h2>
                <div class="rows">${partitionRows(chartEntries).map(row => `
                    <div class="row cols-${row.length}">
                        ${row.map(c => `<div class="chart-card"><div class="chart-head"><span class="chart-tag">${c.tag}</span><span class="chart-title">${c.title}</span><span class="chart-unit">${c.unit}</span></div><img src="${c.img}" alt="${c.title}" /></div>`).join('')}
                    </div>`).join('')}
                </div>
            </section>` : '';

        const dtwHtml = lastDtwResult
            ? `<section class="card"><h2>DTW Motion Comparison</h2><p><b>${lastDtwResult.similarity}% Match</b> against <i>${lastDtwResult.reference_name}</i> (Overall MAE: ${lastDtwResult.overall_mae_deg}&deg;). ${lastDtwResult.insight}</p></section>`
            : '';

        const strokeCards = sessionStrokes.map((s, idx) => {
            const fb = s.actionData.form_feedback || {};
            const bd = fb.breakdown || {};
            const tips = (fb.tips || []).map(t => `<li>${t}</li>`).join('');
            return `
                <div class="stroke-card">
                    <div class="stroke-head">
                        <span>#${idx + 1} ${s.info.icon} &middot; ${s.info.name}</span>
                        <span class="pill">${fb.score ? `FORM ${fb.score}/100 (${fb.grade})` : `${Math.round(s.actionData.confidence * 100)}%`}</span>
                    </div>
                    ${s.img ? `<img src="${s.img}" alt="Stroke ${idx + 1}" />` : ''}
                    <div class="meta-row">
                        <span>Peak Wrist: <b>${(s.actionData.peak_speed || 0).toFixed(1)} m/s</b></span>
                        <span>Power: <b>${bd.power ?? '--'}</b></span>
                        <span>Extension: <b>${bd.extension ?? '--'}</b></span>
                        <span>Leg Load: <b>${bd.leg_load ?? '--'}</b></span>
                        <span>Balance: <b>${bd.balance ?? '--'}</b></span>
                    </div>
                    ${tips ? `<ul>${tips}</ul>` : ''}
                </div>
            `;
        });

        const strokesHtml = strokeCards.length
            ? `<div class="rows">${partitionRows(strokeCards).map(row => `<div class="row cols-${row.length}">${row.join('')}</div>`).join('')}</div>`
            : '<p style="color:#94A3B8;">No strokes detected in this session.</p>';

        const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>StrokeVision Tactical Report</title><style>
            body{margin:0;padding:32px;background:#0B0E13;color:#F3F5F8;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;}
            .wrap{max-width:1040px;margin:0 auto;display:flex;flex-direction:column;gap:22px;}
            header{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:1px solid rgba(255,255,255,0.12);padding-bottom:14px;}
            h1{margin:0;font-size:1.5rem;color:#C8FF00;letter-spacing:0.06em;}
            .sub{color:#94A3B8;font-size:0.84rem;}
            .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;}
            .kpi{background:#121721;border:1px solid rgba(255,255,255,0.08);border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:4px;}
            .kpi span{font-size:0.72rem;color:#94A3B8;text-transform:uppercase;letter-spacing:0.06em;}
            .kpi b{font-size:1.25rem;color:#F3F5F8;font-family:monospace;}
            .card{background:#121721;border:1px solid rgba(255,255,255,0.08);border-radius:10px;padding:16px;}
            h2{margin:0 0 12px;font-size:0.95rem;color:#C8FF00;letter-spacing:0.08em;text-transform:uppercase;}
            .rows{display:flex;flex-direction:column;gap:14px;}
            .row{display:grid;gap:14px;}
            .cols-1{grid-template-columns:1fr;}
            .cols-2{grid-template-columns:repeat(2,minmax(0,1fr));}
            .cols-3{grid-template-columns:repeat(3,minmax(0,1fr));}
            .chart-card{background:#121721;border:1px solid rgba(255,255,255,0.08);border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:8px;}
            .chart-head{display:flex;align-items:center;gap:8px;font-family:monospace;}
            .chart-tag{background:rgba(200,255,0,0.14);color:#C8FF00;border:1px solid rgba(200,255,0,0.3);border-radius:4px;padding:1px 6px;font-size:0.66rem;font-weight:700;letter-spacing:0.06em;}
            .chart-title{font-size:0.74rem;color:#E2E8F0;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;}
            .chart-unit{margin-left:auto;font-size:0.68rem;color:#94A3B8;}
            .chart-card img{width:100%;border-radius:6px;background:#0B0E13;display:block;}
            .stroke-card{background:#121721;border:1px solid rgba(255,255,255,0.08);border-radius:10px;padding:14px;display:flex;flex-direction:column;gap:10px;}
            .stroke-head{display:flex;justify-content:space-between;align-items:center;font-weight:700;font-family:monospace;font-size:0.86rem;}
            .pill{background:#C8FF00;color:#0B0E13;padding:2px 8px;border-radius:4px;font-size:0.72rem;white-space:nowrap;}
            .stroke-card img{width:100%;border-radius:6px;background:#080B10;display:block;}
            .meta-row{display:flex;flex-wrap:wrap;gap:10px;font-size:0.75rem;color:#94A3B8;font-family:monospace;}
            .meta-row b{color:#F3F5F8;}
            ul{margin:0;padding-left:18px;font-size:0.80rem;color:#CBD5E1;}
        </style></head><body><div class="wrap">
            <header><div><h1>STROKEVISION TACTICAL REPORT</h1><div class="sub">${currentSport.toUpperCase()} &middot; Model ${currentModel.toUpperCase()} &middot; ${stamp}</div></div></header>
            <div class="kpis">
                <div class="kpi"><span>Detected Strokes</span><b>${sessionStrokes.length}</b></div>
                <div class="kpi"><span>Peak Wrist Speed</span><b>${sessionPeakSpeed.toFixed(1)} m/s</b></div>
                <div class="kpi"><span>Avg Form Score</span><b>${avgScore !== null ? avgScore + '/100' : '--'}</b></div>
                <div class="kpi"><span>Avg Symmetry</span><b>${sessionSymmetryCount > 0 ? Math.round(sessionSymmetrySum / sessionSymmetryCount) + '%' : '--'}</b></div>
                ${countRows}
            </div>
            ${chartsHtml}
            ${dtwHtml}
            <section><h2>Stroke Keyframes &amp; Biomechanical Coaching</h2>${strokesHtml}</section>
        </div></body></html>`;

        const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `strokevision-report-${now.toISOString().slice(0, 10)}.html`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }

    function replayAnalysis() {
        if (!lastSource) return;
        startAnalysis(lastSource.source, lastSource.demoId, lastSource.uploadPath);
    }

    function setPauseButtonState(paused) {
        isPaused = paused;
        const iconPause = $('icon-pause');
        const iconPlay = $('icon-play');
        const label = $('label-pause');
        if (iconPause) iconPause.style.display = paused ? 'none' : '';
        if (iconPlay) iconPlay.style.display = paused ? '' : 'none';
        if (label) label.textContent = paused ? 'Resume' : 'Pause';
    }

    function togglePauseResume() {
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        if (isPaused) {
            ws.send(JSON.stringify({ type: 'resume' }));
            setPauseButtonState(false);
            setStatus('analyzing', 'Analyzing...');
        } else {
            ws.send(JSON.stringify({ type: 'pause' }));
            setPauseButtonState(true);
            setStatus('ready', 'Paused');
        }
    }

    function stopAnalysis() {
        setPauseButtonState(false);
        if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'stop' }));
        }
        isAnalyzing = false;
        setStatus('ready', 'Stopped');
    }

    function goBack() {
        stopAnalysis();
        if (ws) {
            ws.close();
            ws = null;
        }
        finishCalibrationUI(false);
        analysisSection.style.display = 'none';
        heroSection.style.display = 'flex';
        setStatus('ready', 'Ready');
    }

    function setExportEnabled(enabled) {
        const menuBtn = $('btn-export-menu');
        const menu = $('export-menu');
        if (menu) menu.hidden = true;
        if (menuBtn) {
            menuBtn.disabled = !enabled;
            menuBtn.classList.toggle('export-ready', !!enabled);
            menuBtn.title = enabled ? 'Export Video (MP4) or Report (HTML)' : 'Available after video finishes analyzing';
        }
    }

    function setupExportDropdown() {
        const menuBtn = $('btn-export-menu');
        const menu = $('export-menu');
        const btnRep = $('btn-export');
        const btnVid = $('btn-export-video');
        if (menuBtn && menu) {
            menuBtn.onclick = (e) => {
                e.stopPropagation();
                if (menuBtn.disabled) return;
                menu.hidden = !menu.hidden;
            };
            document.addEventListener('click', (e) => {
                if (!menu.hidden && !e.target.closest('#export-dropdown')) {
                    menu.hidden = true;
                }
            });
        }
        if (btnRep) {
            btnRep.onclick = () => {
                if (menu) menu.hidden = true;
                exportMatchReport();
            };
        }
        if (btnVid) {
            btnVid.onclick = () => {
                if (menu) menu.hidden = true;
                exportAnalyzedVideo();
            };
        }
        setExportEnabled(false);
    }

    document.addEventListener('DOMContentLoaded', init);
})();
