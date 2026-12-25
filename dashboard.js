/**
 * StrokeVision - Telemetry Dashboard Module (v7)
 * Arc gauges, live biomechanics, and 3-tab Telemetry Deck (WAVE | RADAR | COURT)
 */

class Dashboard {
    constructor() {
        this.gauges = {};
        const gaugeIds = ['right-elbow', 'left-elbow', 'right-knee', 'left-knee'];
        for (const id of gaugeIds) {
            const canvas = document.getElementById(`gauge-${id}`);
            if (canvas) {
                this.gauges[id] = {
                    canvas,
                    ctx: canvas.getContext('2d'),
                    value: 0,
                    targetValue: 0,
                };
            }
        }

        this.deckCanvas = document.getElementById('heatmap-canvas');
        this.deckCtx = this.deckCanvas ? this.deckCanvas.getContext('2d') : null;
        this.deckMeta = document.getElementById('heatmap-meta');
        this.statsGrid = document.getElementById('stats-grid');

        this.activeTab = 'wave';
        this.sport = 'badminton';

        // Tab 1: Velocity waveform ring buffer
        this.waveHistory = [];
        this.maxWavePoints = 96;

        // Tab 2: 4-axis Form Coach radar state
        this.radarCurrent = { power: 68, extension: 74, leg_load: 70, balance: 80 };
        this.radarTarget = { power: 68, extension: 74, leg_load: 70, balance: 80 };
        this.radarScore = null;
        this.radarGrade = '--';
        this.radarAction = 'Awaiting stroke';

        // Tab 3: Kinetic chain timing buffer (Leg -> Arm -> Wrist Snap)
        this.chainHistory = [];
        this.latestElbow = 120;
        this.accelHistory = [];
        this.prevSpeed = null;
        this.strokeTrend = [];
        this.accelHistory = [];
        this.prevSpeed = null;
        this.strokeTrend = [];

        this._bindDeckTabs();
        this._animateLoop();
    }

    _bindDeckTabs() {
        const btns = document.querySelectorAll('.deck-tab');
        const calibBtn = document.getElementById('btn-calibrate-court');
        btns.forEach(btn => {
            btn.addEventListener('click', () => {
                btns.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                this.activeTab = btn.dataset.tab || 'wave';
                if (calibBtn) {
                    calibBtn.style.display = this.activeTab === 'court' ? 'inline-block' : 'none';
                }
                this._renderActiveDeck();
            });
        });
        if (calibBtn) {
            calibBtn.style.display = this.activeTab === 'court' ? 'inline-block' : 'none';
        }
    }

    setSport(sport) {
        this.sport = sport || 'badminton';
        if (this.activeTab === 'court') {
            this._renderActiveDeck();
        }
    }

    setTab(tabName) {
        const btn = document.querySelector(`.deck-tab[data-tab="${tabName}"]`);
        if (btn) btn.click();
    }

    updateAngles(angles) {
        if (!angles) return;
        if (angles.right_elbow !== undefined) {
            this.latestElbow = Number(angles.right_elbow);
        }
        const mapping = {
            'right_elbow': 'right-elbow',
            'left_elbow': 'left-elbow',
            'right_knee': 'right-knee',
            'left_knee': 'left-knee',
        };
        for (const [key, gaugeId] of Object.entries(mapping)) {
            if (angles[key] !== undefined && this.gauges[gaugeId]) {
                this.gauges[gaugeId].targetValue = angles[key];
                const valEl = document.getElementById(`val-${gaugeId}`);
                if (valEl) valEl.textContent = `${Math.round(angles[key])}°`;
            }
        }
    }

    updateContactPose(keypoints) {
        if (!Array.isArray(keypoints) || keypoints.length < 25) return;
        const kp = {};
        for (const p of keypoints) kp[p.id] = p;
        const ls = kp[11], rs = kp[12], lh = kp[23], rh = kp[24], rw = kp[16];
        if (!ls || !rs || !lh || !rh || !rw) return;
        const scx = (ls.x + rs.x) * 0.5, scy = (ls.y + rs.y) * 0.5;
        const hcx = (lh.x + rh.x) * 0.5, hcy = (lh.y + rh.y) * 0.5;
        const th = Math.max(Math.hypot(scx - hcx, scy - hcy), 24);
        const sw = Math.max(Math.hypot(ls.x - rs.x, ls.y - rs.y), th * 0.55);
        const rx = Math.max(-1, Math.min(1, (rw.x - scx) / (sw * 1.45)));
        const ry = Math.max(-0.8, Math.min(1.2, (scy - rw.y) / (th * 1.35)));
        this.liveContact = { rx, ry };
    }

    updateBiomechanics(bio) {
        if (!bio) return;

        const speed = Number(bio.wrist_speed || 0);
        this._updateBar('bar-wrist-speed', speed, 20);
        this._updateValue('val-wrist-speed', `${speed.toFixed(1)} m/s`);

        this._updateBar('bar-body-lean', bio.body_lean, 45);
        this._updateValue('val-body-lean', `${bio.body_lean?.toFixed(1) || '0.0'}°`);

        this._updateBar('bar-knee-bend', bio.knee_bend, 90);
        this._updateValue('val-knee-bend', `${bio.knee_bend?.toFixed(1) || '0.0'}°`);

        this._updateBar('bar-symmetry', bio.symmetry_score, 100);
        this._updateValue('val-symmetry', `${bio.symmetry_score?.toFixed(0) || '0'}%`);

        // Push live wrist speed into WAVE buffer
        this.waveHistory.push({ speed, event: null });
        if (this.waveHistory.length > this.maxWavePoints) {
            this.waveHistory.shift();
        }

        const rawAccel = this.prevSpeed !== null ? (speed - this.prevSpeed) * 25.0 : 0;
        this.prevSpeed = speed;
        const clampedAccel = Math.max(-180, Math.min(180, rawAccel));
        const prevA = this.accelHistory.length ? this.accelHistory[this.accelHistory.length - 1] : 0;
        const smoothAccel = prevA * 0.35 + clampedAccel * 0.65;
        this.accelHistory.push(smoothAccel);
        if (this.accelHistory.length > this.maxWavePoints) {
            this.accelHistory.shift();
        }

        // Push normalized 3-stage kinetic chain sample (0..100%)
        const legPct = Math.max(0, Math.min(100, (Number(bio.knee_bend || 0) / 55) * 100));
        const armPct = Math.max(0, Math.min(100, ((this.latestElbow - 55) / 115) * 100));
        const snapPct = Math.max(0, Math.min(100, (speed / 12.0) * 100));
        this.chainHistory.push({ leg: legPct, arm: armPct, snap: snapPct });
        if (this.chainHistory.length > this.maxWavePoints) {
            this.chainHistory.shift();
        }
    }

    recordStrokeEvent(actionData) {
        if (!actionData) return;
        const info = actionData.action_info || { icon: 'STR', name: 'Stroke', color: '#C8FF00' };
        if (this.waveHistory.length > 0) {
            const last = this.waveHistory[this.waveHistory.length - 1];
            last.event = {
                icon: info.icon,
                color: info.color,
                peak: Number(actionData.peak_speed || last.speed || 0),
            };
        }
        const fb = actionData.form_feedback;
        if (fb && fb.breakdown) {
            this.radarTarget = {
                power: Number(fb.breakdown.power ?? 75),
                extension: Number(fb.breakdown.extension ?? 75),
                leg_load: Number(fb.breakdown.leg_load ?? 75),
                balance: Number(fb.breakdown.balance ?? 75),
            };
            this.radarScore = fb.score;
            this.radarGrade = fb.grade;
            this.radarAction = `${info.icon} ${info.name}`;
        }

        this.strokeTrend.push({
            icon: info.icon || 'STR',
            score: fb && fb.score ? Number(fb.score) : Math.round((actionData.confidence || 0.75) * 100),
            grade: fb && fb.grade ? fb.grade : 'B',
            peak: Number(actionData.peak_speed || 0),
        });
    }

    updateStats(counts) {
        if (!counts || !this.statsGrid) return;
        const actionMeta = {
            serve: { label: 'Serve' },
            smash: { label: 'Smash' },
            forehand: { label: 'Forehand' },
            backhand: { label: 'Backhand' },
            lob: { label: 'Lob' },
            drop: { label: 'Drop' },
        };
        let html = '';
        for (const [key, meta] of Object.entries(actionMeta)) {
            const count = counts[key] || 0;
            html += `
                <div class="stat-item">
                    <div class="stat-info">
                        <span class="stat-info-label">${meta.label}</span>
                        <span class="stat-info-count">${count}</span>
                    </div>
                </div>
            `;
        }
        this.statsGrid.innerHTML = html;
    }

    updateHeatmap(trajectoryData, videoWidth, videoHeight, courtCalibrated = false, distanceM = 0) {
        this.lastTrajectory = trajectoryData || [];
        this.lastVideoW = videoWidth || 960;
        this.lastVideoH = videoHeight || 540;
        this.courtCalibrated = courtCalibrated;
        this.distanceM = distanceM;
    }

    _renderActiveDeck() {
        if (!this.deckCtx || !this.deckCanvas) return;
        if (this.activeTab === 'wave') {
            this._drawVelocityWave();
        } else if (this.activeTab === 'radar') {
            this._drawFormRadar();
        } else if (this.activeTab === 'chain') {
            this._drawKineticChain();
        } else if (this.activeTab === 'accel') {
            this._drawWristAccel();
        } else {
            this._drawStrokeTrend();
        }
    }

    _drawChartHeader(ctx, w, padL, padR, legendItems, rightText) {
        ctx.font = "600 9px 'JetBrains Mono', monospace";
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        let lx = padL;
        for (const item of legendItems) {
            if (item.type === 'dash') {
                ctx.save();
                ctx.setLineDash([3, 2]);
                ctx.strokeStyle = item.color;
                ctx.lineWidth = 1.6;
                ctx.beginPath();
                ctx.moveTo(lx, 11);
                ctx.lineTo(lx + 10, 11);
                ctx.stroke();
                ctx.restore();
                lx += 13;
            } else if (item.type === 'dot') {
                ctx.fillStyle = item.color;
                ctx.beginPath();
                ctx.arc(lx + 3.5, 11, 2.8, 0, Math.PI * 2);
                ctx.fill();
                lx += 10;
            } else {
                ctx.fillStyle = item.color;
                ctx.fillRect(lx, 7.5, 7, 7);
                lx += 10;
            }
            ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
            ctx.fillText(item.label, lx, 11);
            lx += ctx.measureText(item.label).width + 10;
        }
        if (rightText) {
            ctx.textAlign = 'right';
            ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
            ctx.fillText(rightText, w - padR, 11);
        }
    }

    _drawCartesianFrame(ctx, w, h, padL, padR, padT, padB, yTicks, xLabels, zeroTickValue = null) {
        const plotW = w - padL - padR;
        const plotH = h - padT - padB;
        const minV = yTicks[0];
        const maxV = yTicks[yTicks.length - 1];
        const span = Math.max(maxV - minV, 1e-6);

        ctx.font = "500 8.5px 'JetBrains Mono', monospace";
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 1;

        for (const v of yTicks) {
            const y = padT + plotH - ((v - minV) / span) * plotH;
            ctx.beginPath();
            ctx.moveTo(padL, y);
            ctx.lineTo(w - padR, y);
            ctx.strokeStyle = (zeroTickValue !== null && v === zeroTickValue)
                ? 'rgba(255, 255, 255, 0.20)'
                : 'rgba(255, 255, 255, 0.06)';
            ctx.stroke();
            ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
            const lbl = (zeroTickValue !== null && v > 0) ? `+${v}` : String(v);
            ctx.fillText(lbl, padL - 6, y);
        }

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padL, padT);
        ctx.lineTo(padL, padT + plotH);
        ctx.lineTo(w - padR, padT + plotH);
        ctx.stroke();

        if (xLabels && xLabels.length) {
            ctx.fillStyle = 'rgba(148, 163, 184, 0.68)';
            ctx.textBaseline = 'top';
            xLabels.forEach((lbl, idx) => {
                const frac = xLabels.length === 1 ? 0.5 : idx / (xLabels.length - 1);
                const x = padL + frac * plotW;
                ctx.textAlign = idx === 0 ? 'left' : (idx === xLabels.length - 1 ? 'right' : 'center');
                ctx.fillText(lbl, x, padT + plotH + 6);
            });
        }
        return { plotW, plotH, minV, maxV, span };
    }

    _drawVelocityWave() {
        const ctx = this.deckCtx;
        const w = this.deckCanvas.width;
        const h = this.deckCanvas.height;

        ctx.fillStyle = '#0B0E13';
        ctx.fillRect(0, 0, w, h);

        const padL = 34, padR = 14, padT = 26, padB = 22;
        const rawPeak = this.waveHistory.reduce((m, p) => Math.max(m, p.speed), 0);
        const maxVal = Math.max(15, Math.ceil(rawPeak / 5) * 5);
        const yTicks = maxVal <= 15
            ? [0, 5, 10, 15]
            : [0, Math.round(maxVal * 0.25), Math.round(maxVal * 0.5), Math.round(maxVal * 0.75), maxVal];

        this._drawChartHeader(
            ctx, w, padL, padR,
            [
                { type: 'box', color: '#C8FF00', label: 'SPEED (m/s)' },
                { type: 'dash', color: 'rgba(245, 158, 11, 0.75)', label: 'GATE 6.8' },
            ],
            `PEAK ${rawPeak.toFixed(1)} m/s`,
        );

        const { plotW, plotH } = this._drawCartesianFrame(ctx, w, h, padL, padR, padT, padB, yTicks, ['-4s', '-2s', 'NOW']);

        const thrY = padT + plotH - (6.8 / maxVal) * plotH;
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.42)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padL, thrY);
        ctx.lineTo(w - padR, thrY);
        ctx.stroke();
        ctx.restore();

        const n = this.waveHistory.length;
        if (n < 2) {
            ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
            ctx.font = "500 10px 'JetBrains Mono', monospace";
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('Awaiting motion telemetry...', padL + plotW / 2, padT + plotH / 2);
            return;
        }

        const stepX = plotW / Math.max(this.maxWavePoints - 1, 1);
        const startX = padL + (this.maxWavePoints - n) * stepX;

        ctx.beginPath();
        for (let i = 0; i < n; i++) {
            const x = startX + i * stepX;
            const v = Math.min(this.waveHistory[i].speed, maxVal);
            const y = padT + plotH - (v / maxVal) * plotH;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.lineTo(startX + (n - 1) * stepX, padT + plotH);
        ctx.lineTo(startX, padT + plotH);
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
        grad.addColorStop(0, 'rgba(200, 255, 0, 0.28)');
        grad.addColorStop(1, 'rgba(200, 255, 0, 0.0)');
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.beginPath();
        for (let i = 0; i < n; i++) {
            const x = startX + i * stepX;
            const v = Math.min(this.waveHistory[i].speed, maxVal);
            const y = padT + plotH - (v / maxVal) * plotH;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = '#C8FF00';
        ctx.lineWidth = 1.8;
        ctx.lineJoin = 'round';
        ctx.stroke();

        for (let i = 0; i < n; i++) {
            const ev = this.waveHistory[i].event;
            if (!ev) continue;
            const x = startX + i * stepX;
            const v = Math.min(this.waveHistory[i].speed, maxVal);
            const y = padT + plotH - (v / maxVal) * plotH;
            ctx.beginPath();
            ctx.arc(x, y, 3.6, 0, Math.PI * 2);
            ctx.fillStyle = ev.color || '#38BDF8';
            ctx.fill();
            ctx.strokeStyle = '#0B0E13';
            ctx.lineWidth = 1.4;
            ctx.stroke();

            ctx.fillStyle = ev.color || '#38BDF8';
            ctx.font = "700 8.5px 'JetBrains Mono', monospace";
            ctx.textAlign = 'center';
            ctx.textBaseline = 'bottom';
            ctx.fillText(ev.icon, x, y - 5);
        }
    }

    _drawFormRadar() {
        const ctx = this.deckCtx;
        const w = this.deckCanvas.width;
        const h = this.deckCanvas.height;

        ctx.fillStyle = '#0B0E13';
        ctx.fillRect(0, 0, w, h);

        const padL = 14, padR = 14;
        const rightMeta = this.radarScore !== null
            ? `${this.radarScore}/100 (${this.radarGrade})`
            : 'AWAITING STROKE';

        this._drawChartHeader(
            ctx, w, padL, padR,
            [
                { type: 'box', color: '#C8FF00', label: 'FORM SCORE' },
                { type: 'dash', color: 'rgba(148, 163, 184, 0.5)', label: 'TARGET 80' },
            ],
            rightMeta,
        );

        const cx = w / 2;
        const cy = h / 2 + 12;
        const maxR = Math.min(w, h - 30) * 0.34;
        const axes = [
            { key: 'power', label: 'POWER', angle: -Math.PI / 2 },
            { key: 'extension', label: 'EXTEND', angle: 0 },
            { key: 'leg_load', label: 'LEG LOAD', angle: Math.PI / 2 },
            { key: 'balance', label: 'BALANCE', angle: Math.PI },
        ];

        for (const pct of [0.25, 0.5, 0.75, 1.0]) {
            const r = maxR * pct;
            ctx.beginPath();
            axes.forEach((ax, i) => {
                const x = cx + Math.cos(ax.angle) * r;
                const y = cy + Math.sin(ax.angle) * r;
                if (i === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            });
            ctx.closePath();
            ctx.strokeStyle = pct === 1.0 ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.07)';
            ctx.lineWidth = 1;
            ctx.stroke();

            if (pct === 0.5 || pct === 1.0) {
                ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
                ctx.font = "500 7.5px 'JetBrains Mono', monospace";
                ctx.textAlign = 'left';
                ctx.textBaseline = 'middle';
                ctx.fillText(String(Math.round(pct * 100)), cx + 4, cy - r + 2);
            }
        }

        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        axes.forEach((ax, i) => {
            const r = maxR * 0.8;
            const x = cx + Math.cos(ax.angle) * r;
            const y = cy + Math.sin(ax.angle) * r;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.closePath();
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
        for (const ax of axes) {
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(cx + Math.cos(ax.angle) * maxR, cy + Math.sin(ax.angle) * maxR);
            ctx.stroke();
        }

        ctx.beginPath();
        axes.forEach((ax, i) => {
            const val = Math.max(0, Math.min(100, this.radarCurrent[ax.key] || 0));
            const r = (val / 100) * maxR;
            const x = cx + Math.cos(ax.angle) * r;
            const y = cy + Math.sin(ax.angle) * r;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.closePath();
        ctx.fillStyle = 'rgba(200, 255, 0, 0.22)';
        ctx.fill();
        ctx.strokeStyle = '#C8FF00';
        ctx.lineWidth = 1.8;
        ctx.stroke();

        for (const ax of axes) {
            const val = Math.round(Math.max(0, Math.min(100, this.radarCurrent[ax.key] || 0)));
            const r = (val / 100) * maxR;
            const vx = cx + Math.cos(ax.angle) * r;
            const vy = cy + Math.sin(ax.angle) * r;
            ctx.beginPath();
            ctx.arc(vx, vy, 3, 0, Math.PI * 2);
            ctx.fillStyle = '#C8FF00';
            ctx.fill();

            const lx = cx + Math.cos(ax.angle) * (maxR + 16);
            const ly = cy + Math.sin(ax.angle) * (maxR + 13);
            ctx.fillStyle = 'rgba(226, 232, 240, 0.88)';
            ctx.font = "600 8.5px 'JetBrains Mono', monospace";
            ctx.textAlign = Math.abs(Math.cos(ax.angle)) < 0.1 ? 'center' : (Math.cos(ax.angle) > 0 ? 'left' : 'right');
            ctx.textBaseline = 'middle';
            ctx.fillText(`${ax.label} ${val}`, lx, ly);
        }

        ctx.fillStyle = '#F3F5F8';
        ctx.font = "700 13px 'JetBrains Mono', monospace";
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(this.radarGrade || '--', cx, cy);
    }

    _drawKineticChain() {
        const ctx = this.deckCtx;
        const w = this.deckCanvas.width;
        const h = this.deckCanvas.height;

        ctx.fillStyle = '#0B0E13';
        ctx.fillRect(0, 0, w, h);

        const padL = 34, padR = 14, padT = 26, padB = 22;
        this._drawChartHeader(
            ctx, w, padL, padR,
            [
                { type: 'dot', color: '#38BDF8', label: 'LEG' },
                { type: 'dot', color: '#F59E0B', label: 'ARM' },
                { type: 'dot', color: '#C8FF00', label: 'SNAP' },
            ],
            'NORM %',
        );

        const { plotW, plotH } = this._drawCartesianFrame(ctx, w, h, padL, padR, padT, padB, [0, 50, 100], ['-4s', '-2s', 'NOW']);

        const n = this.chainHistory.length;
        if (n < 2) {
            ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
            ctx.font = "500 10px 'JetBrains Mono', monospace";
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('Awaiting kinetic sequence...', padL + plotW / 2, padT + plotH / 2);
            return;
        }

        const stepX = plotW / Math.max(this.maxWavePoints - 1, 1);
        const startX = padL + (this.maxWavePoints - n) * stepX;

        const drawTrace = (key, color, width, fillAlpha) => {
            ctx.beginPath();
            for (let i = 0; i < n; i++) {
                const x = startX + i * stepX;
                const y = padT + plotH - (this.chainHistory[i][key] / 100) * plotH;
                if (i === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            }
            ctx.strokeStyle = color;
            ctx.lineWidth = width;
            ctx.lineJoin = 'round';
            ctx.stroke();

            if (fillAlpha > 0) {
                ctx.lineTo(startX + (n - 1) * stepX, padT + plotH);
                ctx.lineTo(startX, padT + plotH);
                ctx.closePath();
                const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
                grad.addColorStop(0, `rgba(200, 255, 0, ${fillAlpha})`);
                grad.addColorStop(1, 'rgba(200, 255, 0, 0)');
                ctx.fillStyle = grad;
                ctx.fill();
            }
        };

        drawTrace('leg', 'rgba(56, 189, 248, 0.85)', 1.5, 0);
        drawTrace('arm', 'rgba(245, 158, 11, 0.85)', 1.5, 0);
        drawTrace('snap', '#C8FF00', 1.8, 0.14);
    }

    _drawWristAccel() {
        const ctx = this.deckCtx;
        const w = this.deckCanvas.width;
        const h = this.deckCanvas.height;

        ctx.fillStyle = '#0B0E13';
        ctx.fillRect(0, 0, w, h);

        const padL = 34, padR = 14, padT = 26, padB = 22;
        const maxAbs = Math.max(60, Math.ceil(this.accelHistory.reduce((m, v) => Math.max(m, Math.abs(v)), 0) / 30) * 30);
        const peakPos = this.accelHistory.reduce((m, v) => Math.max(m, v), 0);

        this._drawChartHeader(
            ctx, w, padL, padR,
            [
                { type: 'box', color: '#C8FF00', label: 'WHIP +' },
                { type: 'box', color: '#38BDF8', label: 'BRAKE -' },
            ],
            `PEAK +${Math.round(peakPos)} m/s\u00b2`,
        );

        const { plotW, plotH } = this._drawCartesianFrame(
            ctx, w, h, padL, padR, padT, padB,
            [-maxAbs, 0, maxAbs],
            ['-4s', '-2s', 'NOW'],
            0,
        );
        const midY = padT + plotH / 2;

        const n = this.accelHistory.length;
        if (n < 2) {
            ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
            ctx.font = "500 10px 'JetBrains Mono', monospace";
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('Awaiting acceleration telemetry...', padL + plotW / 2, midY);
            return;
        }

        const stepX = plotW / Math.max(this.maxWavePoints - 1, 1);
        const startX = padL + (this.maxWavePoints - n) * stepX;

        ctx.save();
        ctx.beginPath();
        ctx.rect(padL, padT, plotW, plotH / 2);
        ctx.clip();
        ctx.beginPath();
        ctx.moveTo(startX, midY);
        for (let i = 0; i < n; i++) {
            const x = startX + i * stepX;
            const y = midY - (this.accelHistory[i] / maxAbs) * (plotH / 2);
            ctx.lineTo(x, y);
        }
        ctx.lineTo(startX + (n - 1) * stepX, midY);
        ctx.closePath();
        const posGrad = ctx.createLinearGradient(0, padT, 0, midY);
        posGrad.addColorStop(0, 'rgba(200, 255, 0, 0.36)');
        posGrad.addColorStop(1, 'rgba(200, 255, 0, 0.03)');
        ctx.fillStyle = posGrad;
        ctx.fill();
        ctx.restore();

        ctx.save();
        ctx.beginPath();
        ctx.rect(padL, midY, plotW, plotH / 2);
        ctx.clip();
        ctx.beginPath();
        ctx.moveTo(startX, midY);
        for (let i = 0; i < n; i++) {
            const x = startX + i * stepX;
            const y = midY - (this.accelHistory[i] / maxAbs) * (plotH / 2);
            ctx.lineTo(x, y);
        }
        ctx.lineTo(startX + (n - 1) * stepX, midY);
        ctx.closePath();
        const negGrad = ctx.createLinearGradient(0, midY, 0, padT + plotH);
        negGrad.addColorStop(0, 'rgba(56, 189, 248, 0.04)');
        negGrad.addColorStop(1, 'rgba(56, 189, 248, 0.34)');
        ctx.fillStyle = negGrad;
        ctx.fill();
        ctx.restore();

        ctx.beginPath();
        for (let i = 0; i < n; i++) {
            const x = startX + i * stepX;
            const y = midY - (this.accelHistory[i] / maxAbs) * (plotH / 2);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = '#E2E8F0';
        ctx.lineWidth = 1.4;
        ctx.lineJoin = 'round';
        ctx.stroke();
    }

    _drawStrokeTrend() {
        const ctx = this.deckCtx;
        const w = this.deckCanvas.width;
        const h = this.deckCanvas.height;

        ctx.fillStyle = '#0B0E13';
        ctx.fillRect(0, 0, w, h);

        const padL = 34, padR = 30, padT = 26, padB = 22;
        const n = this.strokeTrend.length;
        const avg = n > 0 ? Math.round(this.strokeTrend.reduce((a, b) => a + b.score, 0) / n) : null;

        this._drawChartHeader(
            ctx, w, padL, 14,
            [
                { type: 'box', color: '#C8FF00', label: 'SCORE' },
                { type: 'dot', color: '#38BDF8', label: 'SPEED (m/s)' },
            ],
            avg !== null ? `AVG ${avg}/100` : 'NO STROKES',
        );

        const { plotW, plotH } = this._drawCartesianFrame(ctx, w, h, padL, padR, padT, padB, [0, 50, 100], null);

        const maxSpd = Math.max(12, Math.ceil(Math.max(0, ...this.strokeTrend.map(s => s.peak)) / 4) * 4);
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(w - padR, padT);
        ctx.lineTo(w - padR, padT + plotH);
        ctx.stroke();

        ctx.font = "500 8.5px 'JetBrains Mono', monospace";
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(56, 189, 248, 0.78)';
        for (const sv of [0, Math.round(maxSpd / 2), maxSpd]) {
            const y = padT + plotH - (sv / maxSpd) * plotH;
            ctx.fillText(String(sv), w - padR + 5, y);
        }

        if (n === 0) {
            ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
            ctx.font = "500 10px 'JetBrains Mono', monospace";
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('Awaiting stroke events...', padL + plotW / 2, padT + plotH / 2);
            return;
        }

        const slotW = plotW / Math.max(n, 1);
        const barW = Math.min(28, Math.max(10, slotW * 0.46));
        const pts = [];

        for (let i = 0; i < n; i++) {
            const st = this.strokeTrend[i];
            const cx = padL + slotW * (i + 0.5);
            const bh = (Math.max(0, Math.min(100, st.score)) / 100) * plotH;
            const by = padT + plotH - bh;
            ctx.fillStyle = st.score >= 85
                ? 'rgba(200, 255, 0, 0.78)'
                : (st.score >= 70 ? 'rgba(56, 189, 248, 0.75)' : 'rgba(245, 158, 11, 0.78)');
            ctx.fillRect(cx - barW / 2, by, barW, bh);

            ctx.fillStyle = '#F3F5F8';
            ctx.font = "600 8.5px 'JetBrains Mono', monospace";
            ctx.textAlign = 'center';
            ctx.textBaseline = 'bottom';
            ctx.fillText(String(st.score), cx, by - 2);

            ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
            ctx.textBaseline = 'top';
            ctx.fillText(`#${i + 1} ${st.icon}`, cx, padT + plotH + 6);

            const sy = padT + plotH - (Math.min(st.peak, maxSpd) / maxSpd) * plotH;
            pts.push({ x: cx, y: sy });
        }

        if (pts.length > 1) {
            ctx.beginPath();
            pts.forEach((p, idx) => idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y));
            ctx.strokeStyle = '#38BDF8';
            ctx.lineWidth = 1.8;
            ctx.stroke();
        }
        for (const p of pts) {
            ctx.beginPath();
            ctx.arc(p.x, p.y, 3.2, 0, Math.PI * 2);
            ctx.fillStyle = '#0B0E13';
            ctx.fill();
            ctx.strokeStyle = '#38BDF8';
            ctx.lineWidth = 1.8;
            ctx.stroke();
        }
    }

    _updateBar(id, value, max) {
        const el = document.getElementById(id);
        if (el) {
            const pct = Math.min(100, (value / max) * 100);
            el.style.width = `${pct}%`;
        }
    }

    _updateValue(id, text) {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    }

    _animateLoop() {
        for (const id in this.gauges) {
            const gauge = this.gauges[id];
            gauge.value += (gauge.targetValue - gauge.value) * 0.18;
            this._drawGauge(gauge);
        }
        for (const k of ['power', 'extension', 'leg_load', 'balance']) {
            this.radarCurrent[k] += (this.radarTarget[k] - this.radarCurrent[k]) * 0.14;
        }
        this._renderActiveDeck();
        requestAnimationFrame(() => this._animateLoop());
    }

    _drawGauge(gauge) {
        const { canvas, ctx, value } = gauge;
        const w = canvas.width;
        const h = canvas.height;
        const cx = w / 2;
        const cy = h / 2;
        const radius = Math.min(w, h) / 2 - 7;

        ctx.clearRect(0, 0, w, h);

        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0.75 * Math.PI, 2.25 * Math.PI);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
        ctx.lineWidth = 5;
        ctx.lineCap = 'butt';
        ctx.stroke();

        const normalizedValue = Math.min(value / 180, 1);
        const endAngle = 0.75 * Math.PI + normalizedValue * 1.5 * Math.PI;

        let color;
        if (value < 60) color = '#F43F5E';
        else if (value < 120) color = '#F59E0B';
        else color = '#C8FF00';

        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0.75 * Math.PI, endAngle);
        ctx.strokeStyle = color;
        ctx.lineWidth = 5;
        ctx.lineCap = 'butt';
        ctx.stroke();

        ctx.fillStyle = '#F3F5F8';
        ctx.font = "600 13px 'JetBrains Mono', monospace";
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${Math.round(value)}°`, cx, cy + 2);
    }

    captureDeckSnapshots() {
        if (!this.deckCanvas || !this.deckCtx) return {};
        const origCanvas = this.deckCanvas;
        const origCtx = this.deckCtx;
        const prevTab = this.activeTab;

        const logicalW = 420;
        const logicalH = 250;
        const dpr = 2;
        const off = document.createElement('canvas');
        off.width = logicalW * dpr;
        off.height = logicalH * dpr;
        const offCtx = off.getContext('2d');

        const logicalProxy = { width: logicalW, height: logicalH };
        this.deckCanvas = logicalProxy;
        this.deckCtx = offCtx;

        const shots = {};
        const tabs = [
            { key: 'wave', fn: () => this._drawVelocityWave() },
            { key: 'radar', fn: () => this._drawFormRadar() },
            { key: 'chain', fn: () => this._drawKineticChain() },
            { key: 'accel', fn: () => this._drawWristAccel() },
            { key: 'trend', fn: () => this._drawStrokeTrend() },
        ];
        for (const t of tabs) {
            this.activeTab = t.key;
            offCtx.save();
            offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
            t.fn();
            offCtx.restore();
            try {
                shots[t.key] = off.toDataURL('image/png');
            } catch (e) {}
        }

        this.deckCanvas = origCanvas;
        this.deckCtx = origCtx;
        this.activeTab = prevTab;
        this._renderActiveDeck();
        return shots;
    }

    reset() {
        for (const id in this.gauges) {
            this.gauges[id].value = 0;
            this.gauges[id].targetValue = 0;
        }
        this.waveHistory = [];
        this.chainHistory = [];
        this.latestElbow = 120;
        this.radarScore = null;
        this.radarGrade = '--';
        this.radarAction = 'Awaiting stroke';
        this.radarTarget = { power: 68, extension: 74, leg_load: 70, balance: 80 };
        if (this.statsGrid) this.statsGrid.innerHTML = '';
        this._renderActiveDeck();
    }
}

window.Dashboard = Dashboard;
