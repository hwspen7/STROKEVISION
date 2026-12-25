(function () {
    'use strict';

    function partitionRows(items) {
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
    }

    function exportMatchReport(ctx) {
        const {
            sessionStrokes = [],
            dashboard = null,
            lastDtwResult = null,
            currentSport = 'badminton',
            currentModel = 'full',
            sessionPeakSpeed = 0,
            sessionSymmetrySum = 0,
            sessionSymmetryCount = 0,
        } = ctx || {};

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
        const countRows = Object.entries(counts)
            .map(([k, v]) => `<div class="kpi"><span>${k}</span><b>${v}</b></div>`)
            .join('') || '<div class="kpi"><span>Strokes</span><b>0</b></div>';

        const charts = (dashboard && dashboard.captureDeckSnapshots) ? dashboard.captureDeckSnapshots() : {};
        const chartEntries = [
            { img: charts.wave, tag: 'WAVE', title: 'Wrist Speed', unit: 'm/s' },
            { img: charts.radar, tag: 'RADAR', title: 'Form Breakdown', unit: '0&ndash;100' },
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

    window.StrokeVisionReport = { exportMatchReport };
})();
