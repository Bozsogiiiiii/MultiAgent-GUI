(() => {
  'use strict';

  const tr = (key, params) => window.I18N.t(key, params);
  const trOr = (key, fallback) => (window.I18N.has(key) ? tr(key) : fallback);

  const VW = 560;
  const VH = 324;
  const TW = 32;
  const TH = 16;
  const GRID = 12;
  const OX = 280;
  const OY = 86;
  const WALL_H = 68;
  const SLAB_H = 12;

  const POOL_KEYS = [
    'cliproxy',
    'ccr',
    'opencode_go',
    'nvidia',
    'github_models',
    'cerebras',
    'mistral',
    'groq',
    'ai_studio',
    'openrouter',
    'modal_vllm',
    'claude_cli',
  ];

  const POOL_LABELS = {
    cliproxy: 'CLIProxy OAuth',
    ccr: 'CCR Router',
    opencode_go: 'OpenCode Go',
    nvidia: 'NVIDIA NIM',
    github_models: 'GitHub Models',
    cerebras: 'Cerebras',
    mistral: 'Mistral',
    groq: 'Groq',
    ai_studio: 'Gemini / AI Studio',
    openrouter: 'OpenRouter',
    modal_vllm: 'Modal vLLM',
    claude_cli: 'Claude CLI',
  };

  const DESK_SLOTS = [
    { gx: 4.9, gy: 2.2, isLead: true, label: 'LEAD' },
    { gx: 2.5, gy: 5.4, isLead: false, label: 'A1' },
    { gx: 4.8, gy: 5.4, isLead: false, label: 'A2' },
    { gx: 7.1, gy: 5.4, isLead: false, label: 'A3' },
    { gx: 9.4, gy: 5.4, isLead: false, label: 'A4' },
    { gx: 2.5, gy: 8.4, isLead: false, label: 'B1' },
    { gx: 4.8, gy: 8.4, isLead: false, label: 'B2' },
    { gx: 7.1, gy: 8.4, isLead: false, label: 'B3' },
    { gx: 9.4, gy: 8.4, isLead: false, label: 'B4' },
  ];

  const SHIRT_PALETTE = [
    '#38bdf8', '#a78bfa', '#34d399', '#fb923c', '#f472b6',
    '#2dd4bf', '#facc15', '#818cf8', '#4ade80',
  ];
  const HAIR_PALETTE = ['#2b1e16', '#18161a', '#6b3a22', '#c99b52', '#4a5568', '#8c3b2f'];
  const SKIN_PALETTE = ['#f2c9a5', '#e3b18a', '#c88d65', '#f6d7bd', '#9f6b47'];

  function hashStr(str) {
    let h = 2166136261;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function normalizeStatus(raw) {
    const s = String(raw || '').toLowerCase();
    if (s.includes('block') || s.includes('perm') || s.includes('err') || s.includes('fail')) return 'Blocked';
    if (s.includes('run') || s.includes('work') || s.includes('busy') || s.includes('active')) return 'Running';
    if (s.includes('comp') || s.includes('done') || s.includes('finish')) return 'Completed';
    return 'Waiting';
  }

  function getCharacterLook(agent) {
    const key = `${agent.id || ''}|${agent.name || ''}|${agent.role || ''}`;
    const h = hashStr(key);
    const lower = `${agent.name || ''} ${agent.role || ''}`.toLowerCase();

    let shirt = SHIRT_PALETTE[h % SHIRT_PALETTE.length];
    let hair = HAIR_PALETTE[(h >>> 4) % HAIR_PALETTE.length];
    let hairStyle = (h >>> 8) % 5;
    let skin = SKIN_PALETTE[(h >>> 12) % SKIN_PALETTE.length];
    let accessory = null;

    if (!agent.parent_id || lower.includes('project manager') || lower.includes('lead')) {
      shirt = '#3b82f6';
      hairStyle = 0;
      hair = '#231a15';
      accessory = 'tie';
    } else if (lower.includes('arch')) {
      shirt = '#a78bfa';
      accessory = 'glasses';
      hairStyle = 2;
    } else if (lower.includes('back') || lower.includes('coder') || lower.includes('eng')) {
      shirt = '#34d399';
      accessory = 'headphones';
      hairStyle = 1;
    } else if (lower.includes('research') || lower.includes('repo')) {
      shirt = '#fbbf24';
      accessory = 'glasses';
      hairStyle = 3;
    } else if (lower.includes('qa') || lower.includes('test')) {
      shirt = '#f472b6';
      accessory = 'headset';
      hairStyle = 4;
    }

    return { shirt, hair, hairStyle, skin, accessory, seed: h };
  }

  function injectStyles() {
    if (document.getElementById('mission-office2d-styles')) return;
    const style = document.createElement('style');
    style.id = 'mission-office2d-styles';
    style.textContent = `
      .mo2d-root{position:relative;width:100%;height:100%;overflow:hidden;background:var(--bg-canvas);font-family:var(--font-sans);user-select:none;}
      .mo2d-canvas{display:block;width:100%;height:100%;image-rendering:pixelated;image-rendering:crisp-edges;}
      .mo2d-legend{position:absolute;top:10px;left:12px;z-index:4;display:flex;gap:8px;align-items:center;padding:5px 10px;border-radius:8px;background:var(--bg-surface);border:1px solid var(--border);backdrop-filter:blur(8px);font-size:11px;color:var(--text-secondary);font-weight:600;pointer-events:none;}
      .mo2d-legend-item{display:inline-flex;align-items:center;gap:5px;}
      .mo2d-legend-item i{width:7px;height:7px;border-radius:50%;display:inline-block;}
      .mo2d-overflow{display:none;position:absolute;bottom:10px;left:12px;z-index:4;padding:4px 9px;border-radius:6px;background:var(--amber-soft);border:1px solid var(--amber);color:var(--warning-text);font-size:11px;font-weight:600;pointer-events:none;}
      .mo2d-tip{display:none;position:absolute;z-index:6;pointer-events:none;min-width:170px;max-width:250px;padding:8px 10px;border-radius:8px;background:var(--bg-surface-3);border:1px solid var(--border-strong);box-shadow:var(--shadow-pop);color:var(--text-primary);font-size:11px;line-height:1.35;backdrop-filter:blur(10px);}
      .mo2d-tip-title{font-weight:700;color:var(--text-primary);margin-bottom:2px;}
      .mo2d-tip-sub{color:var(--text-muted);font-size:10px;margin-bottom:4px;word-break:break-word;}
      .mo2d-tip-row{display:flex;justify-content:space-between;gap:12px;font-size:10px;color:var(--text-secondary);padding:1px 0;}
    `;
    document.head.appendChild(style);
  }

  function createOffice2DController() {
    let container = null;
    let rootEl = null;
    let displayCanvas = null;
    let displayCtx = null;
    let bufCanvas = null;
    let ctx = null;
    let legendEl = null;
    let overflowEl = null;
    let tooltipEl = null;
    let resizeObserver = null;
    let callbacks = {};
    let rafId = 0;
    let visible = true;
    let mounted = false;
    let lastTs = 0;
    let lastLegendKey = '';
    let cssW = VW;
    let cssH = VH;
    const viewRect = { x: 0, y: 0, w: VW, h: VH, scale: 1 };

    let state = {
      agents: [],
      permissions: [],
      pool: {},
      selectedAgentId: null,
      projectDir: '',
      hoveredTarget: null,
    };

    const slotAssignments = new Map();
    let overflowCount = 0;
    const particles = [];
    const ambientDust = [];
    const steamPuffs = [];
    const bgStars = [];

    for (let i = 0; i < 42; i++) {
      bgStars.push({
        x: (i * 137 + 23) % VW,
        y: (i * 73 + 11) % VH,
        phase: i * 1.1,
        size: i % 5 === 0 ? 2 : 1,
      });
    }
    for (let i = 0; i < 16; i++) {
      ambientDust.push({
        x: 130 + Math.random() * 170,
        y: 78 + Math.random() * 140,
        vx: 3 + Math.random() * 5,
        vy: -2 + Math.random() * 4,
        life: Math.random() * 6,
        alpha: 0.25 + Math.random() * 0.4,
      });
    }

    function iso(gx, gy, gz = 0) {
      return {
        x: Math.round(OX + (gx - gy) * (TW / 2)),
        y: Math.round(OY + (gx + gy) * (TH / 2) - gz),
      };
    }

    function pxRect(x, y, w, h, color) {
      ctx.fillStyle = color;
      ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
    }

    function drawPoly(points, fill, stroke) {
      ctx.beginPath();
      ctx.moveTo(Math.round(points[0].x), Math.round(points[0].y));
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(Math.round(points[i].x), Math.round(points[i].y));
      }
      ctx.closePath();
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    function drawTileDiamond(gx, gy, w, d, fill, stroke) {
      drawPoly([iso(gx, gy), iso(gx + w, gy), iso(gx + w, gy + d), iso(gx, gy + d)], fill, stroke);
    }

    function drawIsoBox(gx, gy, gz, w, d, h, topCol, leftCol, rightCol, outline) {
      const p000 = iso(gx, gy, gz);
      const p100 = iso(gx + w, gy, gz);
      const p010 = iso(gx, gy + d, gz);
      const p110 = iso(gx + w, gy + d, gz);
      const p001 = iso(gx, gy, gz + h);
      const p101 = iso(gx + w, gy, gz + h);
      const p011 = iso(gx, gy + d, gz + h);
      const p111 = iso(gx + w, gy + d, gz + h);
      drawPoly([p010, p110, p111, p011], leftCol, outline);
      drawPoly([p100, p110, p111, p101], rightCol, outline);
      drawPoly([p001, p101, p111, p011], topCol, outline);
    }

    function getPendingPermissions(agentId) {
      return (state.permissions || []).filter(
        (p) => p && p.status === 'pending' && (!agentId || p.agent_id === agentId)
      );
    }

    function getEffectiveStatus(agent) {
      if (!agent) return 'Empty';
      if (getPendingPermissions(agent.id).length > 0) return 'Blocked';
      return normalizeStatus(agent.status);
    }

    function getCounts() {
      let running = 0;
      let waiting = 0;
      let blocked = 0;
      let completed = 0;
      for (const a of state.agents || []) {
        const st = getEffectiveStatus(a);
        if (st === 'Running') running++;
        else if (st === 'Blocked') blocked++;
        else if (st === 'Completed') completed++;
        else waiting++;
      }
      return { total: (state.agents || []).length, running, waiting, blocked, completed };
    }

    function recomputeSlots() {
      slotAssignments.clear();
      const used = new Set();
      const agents = state.agents || [];
      const rootIdx = agents.findIndex((a) => !a.parent_id || a.id === 'pm');
      const ordered = [];
      if (rootIdx >= 0) ordered.push({ agent: agents[rootIdx], preferLead: true });
      agents.forEach((a, i) => {
        if (i !== rootIdx) ordered.push({ agent: a, preferLead: false });
      });

      let extra = 0;
      for (const item of ordered) {
        if (item.preferLead && !used.has(0)) {
          slotAssignments.set(item.agent.id, 0);
          used.add(0);
          continue;
        }
        let assigned = -1;
        for (let i = 1; i < DESK_SLOTS.length; i++) {
          if (!used.has(i)) {
            assigned = i;
            break;
          }
        }
        if (assigned === -1 && !used.has(0)) assigned = 0;
        if (assigned >= 0) {
          slotAssignments.set(item.agent.id, assigned);
          used.add(assigned);
        } else {
          extra++;
        }
      }
      overflowCount = extra;
    }

    function getAgentAtSlot(slotIndex) {
      for (const a of state.agents || []) {
        if (slotAssignments.get(a.id) === slotIndex) return a;
      }
      return null;
    }

    function spawnBurst(gx, gy, gz, color, count = 2, speed = 14) {
      if (particles.length > 48) return;
      const p = iso(gx, gy, gz);
      for (let i = 0; i < count; i++) {
        const ang = (Math.PI * 2 * i) / count + Math.random() * 0.6;
        const spd = speed * (0.4 + Math.random() * 0.6);
        particles.push({
          x: p.x,
          y: p.y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd - 12,
          life: 0.55 + Math.random() * 0.4,
          maxLife: 0.95,
          color,
          size: Math.random() > 0.5 ? 2 : 1,
        });
      }
    }

    function updateLegend() {
      if (!legendEl) return;
      const c = getCounts();
      const key = `${c.running}|${c.waiting}|${c.blocked}|${c.completed}|${overflowCount}`;
      if (key === lastLegendKey) return;
      lastLegendKey = key;

      legendEl.replaceChildren();
      const entries = [
        { dot: 'var(--emerald)', label: tr('office.legendRun', { count: c.running }) },
        { dot: 'var(--accent)', label: tr('office.legendWait', { count: c.waiting }) },
        { dot: 'var(--rose)', label: tr('office.legendBlock', { count: c.blocked }) },
        { dot: 'var(--success-text)', label: tr('office.legendDone', { count: c.completed }) },
      ];
      for (const e of entries) {
        const span = document.createElement('span');
        span.className = 'mo2d-legend-item';
        const dot = document.createElement('i');
        dot.style.background = e.dot;
        span.appendChild(dot);
        span.appendChild(document.createTextNode(e.label));
        legendEl.appendChild(span);
      }
      if (overflowEl) {
        if (overflowCount > 0) {
          overflowEl.textContent = tr('office.overflow', { count: overflowCount });
          overflowEl.style.display = 'inline-flex';
        } else {
          overflowEl.style.display = 'none';
        }
      }
    }

    function resize() {
      if (!mounted || !rootEl || !displayCanvas || !displayCtx) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      cssW = Math.max(1, rootEl.clientWidth);
      cssH = Math.max(1, rootEl.clientHeight);
      displayCanvas.width = Math.round(cssW * dpr);
      displayCanvas.height = Math.round(cssH * dpr);
      displayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      displayCtx.imageSmoothingEnabled = false;

      const availW = Math.max(80, cssW - 12);
      const availH = Math.max(80, cssH - 12);
      const rawScale = Math.min(availW / VW, availH / VH);
      const scale = rawScale >= 2 ? Math.floor(rawScale * 2) / 2 : rawScale;
      const drawW = Math.round(VW * scale);
      const drawH = Math.round(VH * scale);
      viewRect.w = drawW;
      viewRect.h = drawH;
      viewRect.scale = scale;
      viewRect.x = Math.round((cssW - drawW) / 2);
      viewRect.y = Math.round((cssH - drawH) / 2);
    }

    function screenToVirtual(clientX, clientY) {
      const rect = displayCanvas.getBoundingClientRect();
      return {
        x: (clientX - rect.left - viewRect.x) / viewRect.scale,
        y: (clientY - rect.top - viewRect.y) / viewRect.scale,
      };
    }

    function drawBackdrop(t) {
      const grad = ctx.createLinearGradient(0, 0, 0, VH);
      grad.addColorStop(0, '#0b1224');
      grad.addColorStop(0.55, '#0d1426');
      grad.addColorStop(1, '#060912');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, VW, VH);

      for (const s of bgStars) {
        const tw = 0.35 + 0.55 * (0.5 + 0.5 * Math.sin(t * 1.6 + s.phase));
        ctx.globalAlpha = tw * 0.45;
        pxRect(s.x, s.y, s.size, s.size, s.size > 1 ? '#a5b4fc' : '#64748b');
      }
      ctx.globalAlpha = 1;
    }

    function drawFloor() {
      drawPoly(
        [
          { x: iso(0, GRID).x, y: iso(0, GRID).y + SLAB_H + 8 },
          { x: iso(GRID, GRID).x, y: iso(GRID, GRID).y + SLAB_H + 12 },
          { x: iso(GRID, 0).x, y: iso(GRID, 0).y + SLAB_H + 8 },
          { x: iso(0, 0).x, y: iso(0, 0).y + SLAB_H + 4 },
        ],
        'rgba(0, 0, 0, 0.45)'
      );
      const fLeft = iso(0, GRID);
      const fBot = iso(GRID, GRID);
      const fRight = iso(GRID, 0);
      drawPoly(
        [fLeft, fBot, { x: fBot.x, y: fBot.y + SLAB_H }, { x: fLeft.x, y: fLeft.y + SLAB_H }],
        '#151b2b',
        '#0d121f'
      );
      drawPoly(
        [fBot, fRight, { x: fRight.x, y: fRight.y + SLAB_H }, { x: fBot.x, y: fBot.y + SLAB_H }],
        '#101522',
        '#0a0e18'
      );

      ctx.strokeStyle = '#2b3a5c';
      ctx.beginPath();
      ctx.moveTo(fLeft.x, fLeft.y + 2);
      ctx.lineTo(fBot.x, fBot.y + 2);
      ctx.lineTo(fRight.x, fRight.y + 2);
      ctx.stroke();

      for (let gy = 0; gy < GRID; gy++) {
        for (let gx = 0; gx < GRID; gx++) {
          const isSlateZone = (gx >= 8 && gy <= 2) || (gx <= 1 && gy >= 6);
          let col;
          if (isSlateZone) {
            col = (gx + gy) % 2 === 0 ? '#242c3f' : '#1f2738';
          } else {
            const v = (gx * 3 + gy * 7) % 4;
            col = v === 0 ? '#3c2f27' : v === 1 ? '#372b24' : v === 2 ? '#403229' : '#342821';
          }
          drawTileDiamond(gx, gy, 1, 1, col, 'rgba(12, 10, 14, 0.25)');
        }
      }

      ctx.strokeStyle = 'rgba(56, 189, 248, 0.16)';
      ctx.beginPath();
      const c0 = iso(9.2, 1.5);
      const c1 = iso(9.2, 5.4);
      const c2 = iso(2.5, 5.4);
      const c3 = iso(2.5, 8.4);
      const c4 = iso(9.2, 8.4);
      ctx.moveTo(c0.x, c0.y);
      ctx.lineTo(c1.x, c1.y);
      ctx.lineTo(c2.x, c2.y);
      ctx.moveTo(c1.x, c1.y);
      ctx.lineTo(c4.x, c4.y);
      ctx.lineTo(c3.x, c3.y);
      ctx.stroke();

      drawTileDiamond(3.4, 1.2, 3.0, 2.2, '#24304d', '#3c4f7a');
      drawTileDiamond(3.65, 1.45, 2.5, 1.7, '#2c3a5c', '#d97706');
      drawTileDiamond(3.9, 1.7, 2.0, 1.2, '#25314f');
    }

    function drawWalls(t) {
      const cTop0 = iso(0, 0, WALL_H);
      const cTopL = iso(0, GRID, WALL_H);
      const cTopR = iso(GRID, 0, WALL_H);
      const cBot0 = iso(0, 0, 0);
      const cBotL = iso(0, GRID, 0);
      const cBotR = iso(GRID, 0, 0);

      drawPoly([cBotL, cBot0, cTop0, cTopL], '#1c2538', '#0e1422');
      drawPoly([cBot0, cBotR, cTopR, cTop0], '#161d2e', '#0e1422');
      drawPoly(
        [cTopL, cTop0, { x: cTop0.x, y: cTop0.y - 4 }, { x: cTopL.x - 3, y: cTopL.y - 4 }],
        '#2d3b58',
        '#111827'
      );
      drawPoly(
        [cTop0, cTopR, { x: cTopR.x + 3, y: cTopR.y - 4 }, { x: cTop0.x, y: cTop0.y - 4 }],
        '#25314a',
        '#111827'
      );

      const wlBot = iso(0, GRID, 18);
      const wlTop = iso(0, 0, 18);
      drawPoly([cBotL, cBot0, wlTop, wlBot], '#161e30');
      drawPoly([cBot0, cBotR, iso(GRID, 0, 18), wlTop], '#121828');

      ctx.strokeStyle = '#2b3957';
      ctx.beginPath();
      ctx.moveTo(wlBot.x, wlBot.y);
      ctx.lineTo(wlTop.x, wlTop.y);
      ctx.lineTo(iso(GRID, 0, 18).x, iso(GRID, 0, 18).y);
      ctx.stroke();

      drawNightWindow(t);
      drawNeonSign(t);
      drawWhiteboard();
      drawWallClock();

      drawPoly([iso(0.15, 1.6), iso(0.15, 5.4), iso(3.4, 5.8), iso(3.4, 2.1)], 'rgba(56, 189, 248, 0.055)');
    }

    function drawNightWindow(t) {
      const p1 = iso(0, 1.5, 56);
      const p2 = iso(0, 5.5, 56);
      const p3 = iso(0, 5.5, 22);
      const p4 = iso(0, 1.5, 22);
      drawPoly([iso(0, 1.35, 58), iso(0, 5.65, 58), iso(0, 5.65, 20), iso(0, 1.35, 20)], '#0f172a', '#3b4f78');

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p3.x, p3.y);
      ctx.lineTo(p4.x, p4.y);
      ctx.closePath();
      ctx.clip();

      const sky = ctx.createLinearGradient(p2.x, p1.y, p1.x, p4.y);
      sky.addColorStop(0, '#0b1330');
      sky.addColorStop(0.55, '#172554');
      sky.addColorStop(1, '#1e3a5f');
      ctx.fillStyle = sky;
      ctx.fillRect(p2.x - 4, p1.y - 4, p1.x - p2.x + 8, p3.y - p1.y + 8);

      const moon = iso(0, 2.3, 47);
      pxRect(moon.x, moon.y, 6, 6, '#fef08a');
      pxRect(moon.x + 2, moon.y + 1, 4, 4, '#101b3f');

      for (let i = 0; i < 12; i++) {
        const sp = iso(0, 2.0 + ((i * 0.37) % 3.1), 42 + ((i * 7) % 13));
        if (Math.sin(t * 2.2 + i * 1.9) > -0.2) pxRect(sp.x, sp.y, 1, 1, '#e2e8f0');
      }

      const buildings = [
        { y: 1.5, w: 0.65, h: 16, col: '#0c152d' },
        { y: 2.1, w: 0.8, h: 24, col: '#0a1126' },
        { y: 2.85, w: 0.55, h: 14, col: '#0f1c38' },
        { y: 3.35, w: 0.9, h: 27, col: '#0b142a' },
        { y: 4.15, w: 0.7, h: 19, col: '#101b36' },
        { y: 4.75, w: 0.85, h: 22, col: '#0a1224' },
      ];
      buildings.forEach((b, bi) => {
        drawPoly([iso(0, b.y, 20), iso(0, b.y + b.w, 20), iso(0, b.y + b.w, 20 + b.h), iso(0, b.y, 20 + b.h)], b.col);
        for (let row = 0; row < 4; row++) {
          for (let col = 0; col < 2; col++) {
            if ((bi * 7 + row * 3 + col * 5) % 3 === 0) continue;
            const wz = 24 + row * 5;
            if (wz > 19 + b.h) continue;
            const wp = iso(0, b.y + 0.14 + col * 0.28, wz);
            pxRect(wp.x, wp.y, 2, 2, (bi + row) % 4 === 0 ? '#38bdf8' : (bi + col) % 3 === 0 ? '#fde68a' : '#93c5fd');
          }
        }
      });
      ctx.restore();

      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(iso(0, 3.5, 56).x, iso(0, 3.5, 56).y);
      ctx.lineTo(iso(0, 3.5, 22).x, iso(0, 3.5, 22).y);
      ctx.moveTo(iso(0, 1.5, 39).x, iso(0, 1.5, 39).y);
      ctx.lineTo(iso(0, 5.5, 39).x, iso(0, 5.5, 39).y);
      ctx.stroke();
      ctx.lineWidth = 1;
      drawIsoBox(0, 1.35, 19, 0.25, 4.3, 2, '#3b4f78', '#1e293b', '#0f172a');
    }

    function drawNeonSign(t) {
      drawPoly([iso(0, 6.7, 50), iso(0, 8.6, 50), iso(0, 8.6, 36), iso(0, 6.7, 36)], '#0e1526', '#2a3958');
      const mid = iso(0, 7.65, 43);
      ctx.save();
      ctx.globalAlpha = 0.72 + 0.28 * Math.sin(t * 2.4);
      pxRect(mid.x - 5, mid.y - 2, 2, 1, '#38bdf8');
      pxRect(mid.x - 7, mid.y, 2, 1, '#38bdf8');
      pxRect(mid.x - 5, mid.y + 2, 2, 1, '#38bdf8');
      pxRect(mid.x - 1, mid.y - 3, 1, 7, '#34d399');
      pxRect(mid.x + 3, mid.y - 2, 2, 1, '#38bdf8');
      pxRect(mid.x + 5, mid.y, 2, 1, '#38bdf8');
      pxRect(mid.x + 3, mid.y + 2, 2, 1, '#38bdf8');
      ctx.restore();
    }

    function drawWhiteboard() {
      const p1 = iso(1.6, 0, 58);
      const p2 = iso(6.2, 0, 58);
      const p3 = iso(6.2, 0, 26);
      const p4 = iso(1.6, 0, 26);
      const isHover = state.hoveredTarget?.type === 'whiteboard';

      drawPoly(
        [iso(1.48, 0, 59.5), iso(6.32, 0, 59.5), iso(6.32, 0, 24.5), iso(1.48, 0, 24.5)],
        '#334155',
        isHover ? '#38bdf8' : '#64748b'
      );
      drawPoly([p1, p2, p3, p4], '#dce5f2', '#94a3b8');
      drawIsoBox(1.8, 0, 23.5, 4.1, 0.25, 1.5, '#64748b', '#334155', '#1e293b');

      const projName =
        String(state.projectDir || 'Multi-AgentUI')
          .replace(/\\/g, '/')
          .split('/')
          .filter(Boolean)
          .pop() || 'MissionHQ';
      const counts = getCounts();

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p3.x, p3.y);
      ctx.lineTo(p4.x, p4.y);
      ctx.closePath();
      ctx.clip();

      ctx.save();
      ctx.translate(p1.x + 4, p1.y + 8);
      ctx.transform(1, 0.5, 0, 1, 0, 0);
      ctx.fillStyle = '#1e293b';
      ctx.font = 'bold 7px monospace';
      ctx.fillText(projName.slice(0, 12), 0, 0);
      ctx.fillRect(0, 4, 58, 1);

      ctx.fillStyle = '#2563eb';
      ctx.fillRect(24, 8, 10, 5);
      ctx.strokeStyle = '#475569';
      ctx.beginPath();
      ctx.moveTo(29, 13);
      ctx.lineTo(29, 16);
      ctx.moveTo(6, 16);
      ctx.lineTo(52, 16);
      for (const nx of [6, 21, 37, 52]) {
        ctx.moveTo(nx, 16);
        ctx.lineTo(nx, 19);
      }
      ctx.stroke();

      const subColors = ['#7c3aed', '#059669', '#d97706', '#db2777'];
      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = i < Math.max(0, counts.total - 1) ? subColors[i] : '#94a3b8';
        ctx.fillRect(2 + i * 15, 19, 8, 4);
      }

      ctx.fillStyle = '#10b981';
      ctx.fillRect(0, 26, 4, 4);
      ctx.fillStyle = '#0f172a';
      ctx.font = 'bold 6px monospace';
      ctx.fillText(`R:${counts.running}`, 6, 30);
      ctx.fillStyle = counts.blocked > 0 ? '#dc2626' : '#64748b';
      ctx.fillRect(24, 26, 4, 4);
      ctx.fillStyle = counts.blocked > 0 ? '#b91c1c' : '#334155';
      ctx.fillText(`B:${counts.blocked}`, 30, 30);
      ctx.fillStyle = '#0284c7';
      ctx.fillRect(46, 26, 4, 4);
      ctx.fillStyle = '#334155';
      ctx.fillText(`${counts.total}`, 52, 30);
      ctx.restore();
      ctx.restore();
    }

    function drawWallClock() {
      const c = iso(7.35, 0, 48);
      drawPoly(
        [{ x: c.x - 5, y: c.y - 6 }, { x: c.x + 5, y: c.y - 1 }, { x: c.x + 5, y: c.y + 9 }, { x: c.x - 5, y: c.y + 4 }],
        '#0f172a',
        '#64748b'
      );
      drawPoly(
        [{ x: c.x - 3, y: c.y - 4 }, { x: c.x + 3, y: c.y - 1 }, { x: c.x + 3, y: c.y + 7 }, { x: c.x - 3, y: c.y + 4 }],
        '#e2e8f0'
      );
      const now = new Date();
      const secA = (now.getSeconds() / 60) * Math.PI * 2 - Math.PI / 2;
      const minA = (now.getMinutes() / 60) * Math.PI * 2 - Math.PI / 2;
      ctx.strokeStyle = '#0f172a';
      ctx.beginPath();
      ctx.moveTo(c.x, c.y + 1);
      ctx.lineTo(Math.round(c.x + Math.cos(minA) * 2.5), Math.round(c.y + 1 + Math.sin(minA) * 2.5));
      ctx.stroke();
      ctx.strokeStyle = '#ef4444';
      ctx.beginPath();
      ctx.moveTo(c.x, c.y + 1);
      ctx.lineTo(Math.round(c.x + Math.cos(secA) * 3), Math.round(c.y + 1 + Math.sin(secA) * 3));
      ctx.stroke();
    }

    function drawPlant(gx, gy, scale = 1) {
      const p = iso(gx, gy, 0);
      drawTileDiamond(gx - 0.25, gy - 0.25, 0.7, 0.7, 'rgba(0,0,0,0.28)');
      drawIsoBox(gx - 0.18, gy - 0.18, 0, 0.45 * scale, 0.45 * scale, 9 * scale, '#9a5b3c', '#7c452b', '#5c321e');
      drawTileDiamond(gx - 0.12, gy - 0.12, 0.33 * scale, 0.33 * scale, '#3a2417');
      const lx = p.x;
      const ly = p.y - Math.round(11 * scale);
      const s = Math.max(1, Math.round(scale));
      pxRect(lx - 4 * s, ly - 5 * s, 9 * s, 6 * s, '#166534');
      pxRect(lx - 6 * s, ly - 2 * s, 5 * s, 4 * s, '#15803d');
      pxRect(lx + 2 * s, ly - 4 * s, 5 * s, 5 * s, '#22c55e');
      pxRect(lx - 3 * s, ly - 8 * s, 5 * s, 5 * s, '#16a34a');
      pxRect(lx - 1 * s, ly - 10 * s, 3 * s, 4 * s, '#4ade80');
    }

    function drawCoffeeStation(gx, gy, t) {
      drawIsoBox(gx, gy, 0, 0.85, 1.4, 14, '#4b382e', '#2d2420', '#1f1916', '#111014');
      drawIsoBox(gx - 0.04, gy - 0.04, 14, 0.92, 1.48, 2, '#64748b', '#334155', '#1e293b');
      drawIsoBox(gx + 0.15, gy + 0.25, 16, 0.5, 0.55, 11, '#94a3b8', '#334155', '#0f172a');
      const mp = iso(gx + 0.65, gy + 0.45, 22);
      pxRect(mp.x - 1, mp.y, 2, 2, Math.sin(t * 2) > 0 ? '#34d399' : '#f59e0b');
      const mug = iso(gx + 0.4, gy + 1.0, 16);
      pxRect(mug.x - 2, mug.y - 3, 4, 4, '#e2e8f0');
      pxRect(mug.x - 1, mug.y - 3, 2, 1, '#78350f');
      if (Math.random() < 0.12 && steamPuffs.length < 14) {
        steamPuffs.push({ x: mug.x + (Math.random() - 0.5) * 3, y: mug.y - 5, vy: 8 + Math.random() * 5, life: 1.0 + Math.random() * 0.5, maxLife: 1.5 });
      }
    }

    function drawWatercooler(gx, gy, t) {
      drawIsoBox(gx, gy, 0, 0.62, 0.62, 16, '#e2e8f0', '#cbd5e1', '#94a3b8', '#334155');
      const sp = iso(gx + 0.62, gy + 0.32, 10);
      pxRect(sp.x - 2, sp.y - 2, 3, 4, '#1e293b');
      pxRect(sp.x - 2, sp.y - 2, 1, 1, '#38bdf8');
      pxRect(sp.x, sp.y - 2, 1, 1, '#f87171');
      drawIsoBox(gx + 0.08, gy + 0.08, 16, 0.46, 0.46, 11, '#7dd3fc', '#38bdf8', '#0284c7', '#0369a1');
      const bub = iso(gx + 0.32, gy + 0.32, 17 + ((t * 7) % 9));
      pxRect(bub.x, bub.y, 1, 1, '#e0f2fe');
    }

    function drawServerRack(gx, gy, t) {
      const isHover = state.hoveredTarget?.type === 'server';
      const anyOnline = POOL_KEYS.some((k) => state.pool?.[k]?.status === 'online');
      drawTileDiamond(gx - 0.3, gy - 0.1, 1.6, 1.4, anyOnline ? 'rgba(52, 211, 153, 0.12)' : 'rgba(56, 189, 248, 0.08)');
      drawIsoBox(gx, gy, 0, 1.15, 0.95, 46, '#29354d', '#171f33', '#0d1322', isHover ? '#38bdf8' : '#090d16');
      drawTileDiamond(gx + 0.15, gy + 0.15, 0.85, 0.65, '#111827', '#334155');
      drawPoly([iso(gx + 0.1, gy + 0.95, 42), iso(gx + 1.05, gy + 0.95, 42), iso(gx + 1.05, gy + 0.95, 4), iso(gx + 0.1, gy + 0.95, 4)], '#070b14', '#2a3858');

      for (let i = 0; i < POOL_KEYS.length; i++) {
        const key = POOL_KEYS[i];
        const st = state.pool?.[key]?.status || 'unconfigured';
        const z = 40 - i * 3;
        const bl = iso(gx + 0.14, gy + 0.96, z - 1);
        const br = iso(gx + 1.01, gy + 0.96, z - 1);
        ctx.strokeStyle = '#1a2338';
        ctx.beginPath();
        ctx.moveTo(bl.x, bl.y);
        ctx.lineTo(br.x, br.y);
        ctx.stroke();

        let led = '#64748b';
        if (st === 'online') led = Math.sin(t * (3.5 + i * 0.7) + i) > -0.35 ? '#34d399' : '#065f46';
        else if (st === 'configured') led = '#38bdf8';
        else if (st === 'offline') led = Math.sin(t * 2 + i) > 0 ? '#f87171' : '#7f1d1d';

        const l1 = iso(gx + 0.24, gy + 0.97, z);
        const l2 = iso(gx + 0.4, gy + 0.97, z);
        const l3 = iso(gx + 0.62, gy + 0.97, z);
        pxRect(l1.x, l1.y, 2, 2, led);
        pxRect(l2.x, l2.y, 2, 2, st === 'online' ? '#22d3ee' : '#1e293b');
        if (st === 'online') {
          pxRect(l3.x, l3.y, 2 + Math.floor((Math.sin(t * 9 + i * 2.1) * 0.5 + 0.5) * 4), 1, '#6ee7b7');
        } else {
          pxRect(l3.x, l3.y, 4, 1, '#1e293b');
        }
      }
    }

    function drawSingleMonitor(x, y, w, h, occupied, status, t, agentId, idx) {
      const mx = Math.round(x - w / 2);
      const my = Math.round(y - h - 2);
      pxRect(Math.round(x - 1), y - 2, 2, 3, '#334155');
      pxRect(Math.round(x - 3), y, 6, 1, '#1e293b');
      pxRect(mx - 1, my - 1, w + 2, h + 2, '#0f172a');

      let bezelGlow = '#1e293b';
      let screenBg = '#0c111d';
      if (occupied) {
        if (status === 'Running') { bezelGlow = '#0e7490'; screenBg = '#041c2c'; }
        else if (status === 'Blocked') { const pulse = Math.sin(t * 7) > 0; bezelGlow = pulse ? '#ef4444' : '#7f1d1d'; screenBg = pulse ? '#3f0c0c' : '#220606'; }
        else if (status === 'Waiting') { bezelGlow = '#1d4ed8'; screenBg = '#0b1933'; }
        else if (status === 'Completed') { bezelGlow = '#16a34a'; screenBg = '#072617'; }
      }
      pxRect(mx - 1, my - 1, w + 2, 1, bezelGlow);
      pxRect(mx, my, w, h, screenBg);
      if (!occupied) {
        pxRect(mx + 1, my + 1, 2, 1, '#1f2937');
        return;
      }

      if (status === 'Running') {
        const scroll = Math.floor(t * 6) % 8;
        const cols = ['#34d399', '#38bdf8', '#a78bfa', '#e2e8f0', '#fbbf24'];
        const seed = hashStr(agentId || 'a') + idx * 13;
        for (let row = 0; row < h - 1; row += 2) {
          const lIdx = (row + scroll + seed) % 9;
          pxRect(mx + 1, my + 1 + row, 2 + ((lIdx * 5 + idx * 3) % (w - 3)), 1, cols[(lIdx + seed) % cols.length]);
        }
      } else if (status === 'Waiting') {
        pxRect(mx + 1, my + 1, w - 3, 1, '#60a5fa');
        pxRect(mx + 1, my + 3, Math.max(2, w - 5), 1, '#3b82f6');
        if (Math.sin(t * 3.5 + idx) > 0) pxRect(mx + 1, my + h - 2, 2, 1, '#93c5fd');
      } else if (status === 'Blocked') {
        pxRect(mx + 1, my + 1, w - 2, 1, '#f87171');
        pxRect(mx + Math.floor(w / 2), my + 2, 1, 2, '#fde047');
        pxRect(mx + Math.floor(w / 2), my + 5, 1, 1, '#fde047');
      } else if (status === 'Completed') {
        const cx = mx + Math.floor(w / 2);
        const cy = my + Math.floor(h / 2);
        pxRect(cx - 2, cy, 1, 1, '#4ade80');
        pxRect(cx - 1, cy + 1, 1, 1, '#4ade80');
        pxRect(cx, cy, 1, 1, '#4ade80');
        pxRect(cx + 1, cy - 1, 1, 1, '#86efac');
      }
    }

    function drawCharacter(agent, gx, gy, status, t, isLead) {
      const look = getCharacterLook(agent);
      const p = iso(gx, gy, 0);
      const phase = (look.seed % 100) / 10;
      const bob = status === 'Running' ? (Math.sin(t * 14 + phase) > 0.4 ? -1 : 0) : Math.sin(t * 2.4 + phase) > 0.35 ? -1 : 0;
      const cx = p.x;
      const baseY = p.y - 7 + bob;

      pxRect(cx - 4, baseY - 7, 8, 8, look.shirt);
      pxRect(cx + 2, baseY - 7, 2, 8, 'rgba(0,0,0,0.22)');
      pxRect(cx - 2, baseY - 7, 4, 2, 'rgba(255,255,255,0.18)');
      if (look.accessory === 'tie' || isLead) pxRect(cx, baseY - 6, 1, 4, '#fbbf24');

      if (status === 'Waiting' && Math.sin(t * 0.9 + phase) > 0.72) {
        pxRect(cx + 3, baseY - 9, 3, 2, look.skin);
        pxRect(cx + 2, baseY - 11, 3, 3, '#f8fafc');
        pxRect(cx + 2, baseY - 11, 3, 1, '#78350f');
      }

      const hx = cx - 4;
      const hy = baseY - 16;
      pxRect(hx, hy, 8, 8, look.skin);
      const blinking = Math.sin(t * 1.1 + phase * 3) > 0.96;
      if (status === 'Completed') {
        pxRect(hx + 1, hy + 3, 2, 1, '#1e1b24');
        pxRect(hx + 5, hy + 3, 2, 1, '#1e1b24');
      } else if (blinking) {
        pxRect(hx + 2, hy + 4, 1, 1, '#1e1b24');
        pxRect(hx + 5, hy + 4, 1, 1, '#1e1b24');
      } else {
        pxRect(hx + 2, hy + 3, 1, 2, '#111827');
        pxRect(hx + 5, hy + 3, 1, 2, '#111827');
      }

      if (look.accessory === 'glasses') {
        pxRect(hx + 1, hy + 3, 3, 2, 'rgba(56, 189, 248, 0.35)');
        pxRect(hx + 4, hy + 3, 1, 1, '#334155');
        pxRect(hx + 5, hy + 3, 3, 2, 'rgba(56, 189, 248, 0.35)');
      } else if (look.accessory === 'headphones') {
        pxRect(hx - 1, hy - 1, 10, 2, '#1e293b');
        pxRect(hx - 1, hy + 2, 1, 4, '#38bdf8');
        pxRect(hx + 8, hy + 2, 1, 4, '#38bdf8');
      } else if (look.accessory === 'headset') {
        pxRect(hx - 1, hy + 2, 1, 3, '#f472b6');
        pxRect(hx - 1, hy + 5, 4, 1, '#94a3b8');
      }

      if (look.hairStyle === 0) {
        pxRect(hx, hy - 1, 8, 3, look.hair);
        pxRect(hx, hy, 1, 3, look.hair);
        pxRect(hx + 7, hy, 1, 2, look.hair);
      } else if (look.hairStyle === 1) {
        pxRect(hx - 1, hy - 1, 9, 3, look.hair);
        pxRect(hx + 1, hy - 3, 3, 2, look.hair);
        pxRect(hx + 5, hy - 2, 2, 1, look.hair);
      } else if (look.hairStyle === 2) {
        pxRect(hx - 1, hy - 1, 10, 3, look.hair);
        pxRect(hx - 1, hy + 1, 2, 7, look.hair);
        pxRect(hx + 7, hy + 1, 2, 6, look.hair);
      } else if (look.hairStyle === 3) {
        pxRect(hx - 1, hy - 2, 10, 4, look.hair);
        pxRect(hx, hy - 3, 8, 1, look.hair);
      } else {
        pxRect(hx - 1, hy - 2, 10, 4, '#0ea5e9');
        pxRect(hx, hy - 3, 8, 1, '#38bdf8');
        pxRect(hx - 1, hy + 1, 10, 1, '#0369a1');
      }
    }

    function drawWorkstation(slotIndex, t) {
      const slot = DESK_SLOTS[slotIndex];
      const agent = getAgentAtSlot(slotIndex);
      const occupied = Boolean(agent);
      const status = getEffectiveStatus(agent);
      const isSelected = occupied && state.selectedAgentId === agent.id;
      const isHover = state.hoveredTarget?.type === 'desk' && state.hoveredTarget.slotIndex === slotIndex;

      const gx = slot.gx;
      const gy = slot.gy;
      const dw = slot.isLead ? 1.85 : 1.55;
      const dd = slot.isLead ? 0.85 : 0.75;
      const deskX = gx - dw / 2;
      const deskY = gy - 0.1;

      if (occupied) {
        let aura = null;
        if (status === 'Running') aura = `rgba(52, 211, 153, ${(0.16 + 0.08 * Math.sin(t * 4)).toFixed(3)})`;
        else if (status === 'Blocked') aura = `rgba(248, 113, 113, ${(0.25 + 0.22 * Math.abs(Math.sin(t * 6.5))).toFixed(3)})`;
        else if (status === 'Waiting') aura = 'rgba(56, 189, 248, 0.10)';
        else if (status === 'Completed') aura = 'rgba(74, 222, 128, 0.15)';
        if (aura) drawTileDiamond(deskX - 0.2, deskY - 0.85, dw + 0.4, dd + 1.1, aura);
      }

      if (isSelected || isHover) {
        drawTileDiamond(
          deskX - 0.22,
          deskY - 0.86,
          dw + 0.44,
          dd + 1.12,
          isSelected ? 'rgba(56, 189, 248, 0.16)' : 'rgba(255, 255, 255, 0.06)',
          isSelected ? '#38bdf8' : '#94a3b8'
        );
      }

      const chairY = occupied ? deskY - 0.56 : deskY - 0.42;
      const chairCol = occupied ? (slot.isLead ? '#5b21b6' : '#2f3c59') : '#1f2738';
      const chairPos = iso(gx, chairY, 0);
      pxRect(chairPos.x - 5, chairPos.y - 1, 10, 2, '#0f172a');
      pxRect(chairPos.x - 1, chairPos.y - 4, 2, 4, '#334155');
      drawIsoBox(gx - 0.28, chairY - 0.22, 4, 0.56, 0.48, 3, chairCol, '#1e293b', '#111827');
      drawIsoBox(gx - 0.26, chairY - 0.26, 7, 0.52, 0.14, 11, chairCol, '#1e293b', '#0f172a');

      if (occupied) drawCharacter(agent, gx, chairY + 0.04, status, t, slot.isLead);

      const legCol = '#182032';
      for (const lp of [
        iso(deskX + 0.08, deskY + 0.08, 0),
        iso(deskX + dw - 0.16, deskY + 0.08, 0),
        iso(deskX + 0.08, deskY + dd - 0.14, 0),
        iso(deskX + dw - 0.16, deskY + dd - 0.14, 0),
      ]) {
        pxRect(lp.x - 1, lp.y - 11, 2, 11, legCol);
      }

      drawIsoBox(
        deskX, deskY, 10, dw, dd, 3,
        occupied ? (slot.isLead ? '#6b4730' : '#5c4334') : '#2a2832',
        occupied ? (slot.isLead ? '#4a3020' : '#3f2e24') : '#1e1d26',
        occupied ? (slot.isLead ? '#382418' : '#2f221b') : '#17161e',
        '#12101a'
      );

      const kp = iso(gx - 0.05, deskY + 0.24, 13);
      pxRect(kp.x - 5, kp.y - 1, 10, 3, occupied ? '#1e293b' : '#151924');
      if (occupied) pxRect(kp.x - 4, kp.y - 1, 8, 1, status === 'Running' ? '#67e8f9' : '#475569');
      if (occupied && status === 'Running') {
        const look = getCharacterLook(agent);
        pxRect(kp.x - 3, kp.y - 2 - (Math.sin(t * 24 + look.seed) > 0 ? 0 : 1), 2, 2, look.skin);
        pxRect(kp.x + 2, kp.y - 2 - (Math.sin(t * 24 + look.seed + 2.2) > 0 ? 0 : 1), 2, 2, look.skin);
      }

      const lampBase = iso(deskX + 0.16, deskY + 0.22, 13);
      pxRect(lampBase.x - 2, lampBase.y - 1, 4, 2, '#475569');
      pxRect(lampBase.x - 1, lampBase.y - 8, 1, 7, '#64748b');
      pxRect(lampBase.x - 1, lampBase.y - 9, 5, 2, occupied ? '#fbbf24' : '#334155');
      if (occupied) pxRect(lampBase.x + 1, lampBase.y - 7, 2, 2, '#fef08a');

      const m1 = iso(deskX + dw * 0.27, deskY + dd * 0.78, 13);
      const m2 = iso(deskX + dw * 0.8, deskY + dd * 0.62, 13);
      drawSingleMonitor(m1.x, m1.y, slot.isLead ? 10 : 9, slot.isLead ? 8 : 7, occupied, status, t, agent?.id, 0);
      drawSingleMonitor(m2.x, m2.y, slot.isLead ? 10 : 9, slot.isLead ? 8 : 7, occupied, status, t + 1.3, agent?.id, 1);

      if (slot.isLead) {
        const pl = iso(deskX + dw - 0.35, deskY + dd - 0.12, 13);
        pxRect(pl.x - 3, pl.y - 2, 6, 3, '#f59e0b');
        pxRect(pl.x - 2, pl.y - 1, 4, 1, '#fef08a');
      }
    }

    function drawPixelTag(cx, cy, text, bg, border, fg) {
      const w = Math.max(18, Math.ceil(ctx.measureText(text).width) + 7);
      const h = 9;
      const x = Math.round(cx - w / 2);
      const y = Math.round(cy - h / 2);
      ctx.fillStyle = border;
      ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
      ctx.fillStyle = bg;
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = fg;
      ctx.textAlign = 'center';
      ctx.fillText(text, Math.round(cx), Math.round(cy + 0.5));
    }

    function drawSpeechBubble(cx, cy, text, bg, border, fg) {
      const w = Math.max(18, Math.ceil(ctx.measureText(text).width) + 8);
      const h = 10;
      const x = Math.round(cx - w / 2);
      const y = Math.round(cy - h / 2);
      ctx.fillStyle = border;
      ctx.fillRect(x, y - 1, w, h + 2);
      ctx.fillRect(x - 1, y, w + 2, h);
      ctx.fillStyle = bg;
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = border;
      ctx.fillRect(Math.round(cx - 2), y + h + 1, 4, 1);
      ctx.fillRect(Math.round(cx - 1), y + h + 2, 2, 1);
      ctx.fillStyle = bg;
      ctx.fillRect(Math.round(cx - 1), y + h, 2, 1);
      ctx.fillStyle = fg;
      ctx.textAlign = 'center';
      ctx.fillText(text, Math.round(cx), Math.round(cy + 0.5));
    }

    function drawDeskOverlays(t) {
      ctx.font = 'bold 6px monospace';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < DESK_SLOTS.length; i++) {
        const slot = DESK_SLOTS[i];
        const agent = getAgentAtSlot(i);
        const p = iso(slot.gx, slot.gy, 0);
        if (!agent) {
          if (state.hoveredTarget?.type === 'desk' && state.hoveredTarget.slotIndex === i) {
            drawPixelTag(p.x, p.y + 8, tr('office.empty'), '#1e293b', '#475569', '#94a3b8');
          }
          continue;
        }
        const status = getEffectiveStatus(agent);
        const nameRaw = agent.name || agent.role || agent.id || tr('common.agent');
        const shortName = nameRaw.length > 10 ? nameRaw.slice(0, 9) + '…' : nameRaw;
        const border =
          status === 'Blocked' ? '#f87171' : status === 'Running' ? '#34d399' : status === 'Completed' ? '#4ade80' : slot.isLead ? '#fbbf24' : '#3b4f78';
        drawPixelTag(p.x, p.y + 7, shortName, 'rgba(10, 14, 26, 0.88)', border, '#e2e8f0');

        const bubbleY = p.y - 36 + Math.round(Math.sin(t * 3 + i) * 1.2);
        if (status === 'Running') {
          drawSpeechBubble(p.x, bubbleY, agent.last_tool ? String(agent.last_tool).slice(0, 8) : tr('office.bubbleRun'), '#072b2a', '#34d399', '#a7f3d0');
        } else if (status === 'Blocked') {
          const bounce = Math.abs(Math.sin(t * 6.5)) * 4;
          const blink = Math.sin(t * 8) > 0;
          drawSpeechBubble(p.x, p.y - 37 - bounce, tr('office.bubblePerm'), blink ? '#7f1d1d' : '#450a0a', blink ? '#fbbf24' : '#f87171', '#fef08a');
          pxRect(p.x - 4, p.y - 54 - bounce, 8, 9, blink ? '#ef4444' : '#f59e0b');
          pxRect(p.x - 3, p.y - 53 - bounce, 6, 7, '#991b1b');
          pxRect(p.x, p.y - 52 - bounce, 1, 3, '#fef08a');
          pxRect(p.x, p.y - 48 - bounce, 1, 1, '#fef08a');
        } else if (status === 'Waiting') {
          drawSpeechBubble(p.x, bubbleY, '.'.repeat(1 + (Math.floor(t * 2.2 + i) % 3)), '#0f1e38', '#38bdf8', '#bae6fd');
        } else if (status === 'Completed') {
          drawSpeechBubble(p.x, bubbleY, tr('office.bubbleOk'), '#052e16', '#4ade80', '#bbf7d0');
          if (Math.random() < 0.03) spawnBurst(slot.gx, slot.gy - 0.1, 20, '#4ade80', 2, 14);
        }
      }
    }

    function updateAndDrawParticles(dt) {
      for (const d of ambientDust) {
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        d.life += dt;
        if (d.life > 6 || d.x > 330 || d.y < 60 || d.y > 235) {
          d.x = 120 + Math.random() * 60;
          d.y = 85 + Math.random() * 90;
          d.life = 0;
        }
        ctx.globalAlpha = d.alpha * (0.5 + 0.5 * Math.sin(d.life * 2));
        pxRect(d.x, d.y, 1, 1, '#bae6fd');
      }
      for (let i = steamPuffs.length - 1; i >= 0; i--) {
        const s = steamPuffs[i];
        s.y -= s.vy * dt;
        s.x += Math.sin(s.life * 7) * 4 * dt;
        s.life -= dt;
        if (s.life <= 0) { steamPuffs.splice(i, 1); continue; }
        ctx.globalAlpha = Math.max(0, (s.life / s.maxLife) * 0.45);
        pxRect(s.x, s.y, 2, 2, '#e2e8f0');
      }
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 40 * dt;
        p.life -= dt;
        if (p.life <= 0) { particles.splice(i, 1); continue; }
        ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
        pxRect(p.x, p.y, p.size, p.size, p.color);
      }
      ctx.globalAlpha = 1;
    }

    function renderFrame(now) {
      if (!mounted || !visible) {
        rafId = 0;
        return;
      }
      rafId = requestAnimationFrame(renderFrame);
      const dt = Math.min(0.05, Math.max(0.001, lastTs ? (now - lastTs) / 1000 : 0.016));
      lastTs = now;
      const t = now / 1000;

      drawBackdrop(t);
      drawFloor();
      drawWalls(t);

      const drawables = [
        { depth: 2.0, fn: () => drawPlant(0.9, 0.9, 0.95) },
        { depth: 10.5, fn: () => drawServerRack(9.4, 0.9, t) },
        { depth: 14.9, fn: () => drawPlant(11.1, 3.8, 0.9) },
        { depth: 7.9, fn: () => drawCoffeeStation(0.25, 6.7, t) },
        { depth: 9.6, fn: () => drawWatercooler(0.35, 8.6, t) },
        { depth: 11.5, fn: () => drawPlant(0.85, 10.4, 1.05) },
      ];
      for (let i = 0; i < DESK_SLOTS.length; i++) {
        const slot = DESK_SLOTS[i];
        drawables.push({ depth: slot.gx + slot.gy + 0.15, fn: () => drawWorkstation(i, t) });
      }
      drawables.sort((a, b) => a.depth - b.depth);
      for (const d of drawables) d.fn();

      updateAndDrawParticles(dt);
      drawDeskOverlays(t);

      displayCtx.imageSmoothingEnabled = false;
      displayCtx.fillStyle = '#060911';
      displayCtx.fillRect(0, 0, cssW, cssH);
      displayCtx.drawImage(bufCanvas, 0, 0, VW, VH, viewRect.x, viewRect.y, viewRect.w, viewRect.h);
    }

    function hitTest(vx, vy) {
      const order = DESK_SLOTS.map((s, i) => ({ s, i })).sort((a, b) => b.s.gx + b.s.gy - (a.s.gx + a.s.gy));
      for (const { s, i } of order) {
        const p = iso(s.gx, s.gy, 0);
        const rx = s.isLead ? 28 : 24;
        if (vx >= p.x - rx && vx <= p.x + rx && vy >= p.y - 44 && vy <= p.y + 14) {
          const agent = getAgentAtSlot(i);
          return { type: 'desk', slotIndex: i, agentId: agent?.id || null };
        }
      }
      const sr = iso(9.95, 1.4, 22);
      if (vx >= sr.x - 22 && vx <= sr.x + 22 && vy >= sr.y - 28 && vy <= sr.y + 28) {
        return { type: 'server' };
      }
      const wb1 = iso(1.5, 0, 58);
      const wb2 = iso(6.3, 0, 26);
      if (vx >= wb1.x && vx <= wb2.x && vy >= wb1.y - 4 && vy <= wb2.y + 4) {
        return { type: 'whiteboard' };
      }
      return null;
    }

    function updateTooltip(target, clientX, clientY) {
      if (!tooltipEl || !rootEl || !target) {
        if (tooltipEl) tooltipEl.style.display = 'none';
        return;
      }

      tooltipEl.replaceChildren();
      const addLine = (text, cls) => {
        const div = document.createElement('div');
        if (cls) div.className = cls;
        div.textContent = text;
        tooltipEl.appendChild(div);
      };
      const addKV = (k, v, valColor) => {
        const row = document.createElement('div');
        row.className = 'mo2d-tip-row';
        const lk = document.createElement('span');
        lk.textContent = k;
        const lv = document.createElement('span');
        lv.textContent = v;
        if (valColor) lv.style.color = valColor;
        row.appendChild(lk);
        row.appendChild(lv);
        tooltipEl.appendChild(row);
      };

      if (target.type === 'server') {
        addLine(tr('office.ledsTitle'), 'mo2d-tip-title');
        for (const k of POOL_KEYS) {
          const info = state.pool?.[k];
          const st = info?.status || 'unconfigured';
          const col = st === 'online' ? '#34d399' : st === 'configured' ? '#38bdf8' : st === 'offline' ? '#f87171' : '#64748b';
          addKV(info?.label || POOL_LABELS[k] || k, trOr(`pool.status.${st}`, st), col);
        }
      } else if (target.type === 'whiteboard') {
        const c = getCounts();
        addLine(tr('office.whiteboard'), 'mo2d-tip-title');
        addLine(state.projectDir || tr('office.notSet'), 'mo2d-tip-sub');
        addKV(tr('office.totalAgents'), String(c.total));
        addKV(tr('status.running'), String(c.running), '#34d399');
        addKV(tr('status.blocked'), String(c.blocked), c.blocked > 0 ? '#f87171' : '#94a3b8');
      } else if (target.type === 'desk' && target.agentId) {
        const a = (state.agents || []).find((x) => x.id === target.agentId);
        if (!a) { tooltipEl.style.display = 'none'; return; }
        const st = getEffectiveStatus(a);
        const col = st === 'Running' ? '#34d399' : st === 'Blocked' ? '#f87171' : st === 'Completed' ? '#4ade80' : '#38bdf8';
        addLine(a.name || a.id, 'mo2d-tip-title');
        if (a.role) addLine(a.role, 'mo2d-tip-sub');
        addKV(tr('common.model'), `${a.model || '—'} · ${a.provider || '—'}`);
        addKV(tr('common.status'), tr(`status.${st.toLowerCase()}`), col);
        addKV(tr('common.tool'), a.last_tool || '—', '#fbbf24');
      } else {
        tooltipEl.style.display = 'none';
        return;
      }

      const rect = rootEl.getBoundingClientRect();
      let left = clientX - rect.left + 14;
      let top = clientY - rect.top + 14;
      tooltipEl.style.display = 'block';
      const tw = tooltipEl.offsetWidth || 200;
      const th = tooltipEl.offsetHeight || 110;
      if (left + tw > rect.width - 10) left = Math.max(10, left - tw - 24);
      if (top + th > rect.height - 10) top = Math.max(10, top - th - 20);
      tooltipEl.style.left = `${Math.round(left)}px`;
      tooltipEl.style.top = `${Math.round(top)}px`;
    }

    function onMouseMove(ev) {
      const v = screenToVirtual(ev.clientX, ev.clientY);
      const hit = hitTest(v.x, v.y);
      state.hoveredTarget = hit;
      displayCanvas.style.cursor = hit && (hit.type === 'server' || hit.type === 'whiteboard' || hit.agentId) ? 'pointer' : 'default';
      updateTooltip(hit, ev.clientX, ev.clientY);
    }

    function onMouseLeave() {
      state.hoveredTarget = null;
      if (tooltipEl) tooltipEl.style.display = 'none';
    }

    function onClick(ev) {
      const v = screenToVirtual(ev.clientX, ev.clientY);
      const hit = hitTest(v.x, v.y);
      if (hit && hit.type === 'desk' && hit.agentId && typeof callbacks.onSelectAgent === 'function') {
        callbacks.onSelectAgent(hit.agentId);
      }
    }

    function startLoop() {
      if (!mounted || !visible || rafId) return;
      lastTs = 0;
      rafId = requestAnimationFrame(renderFrame);
    }

    function stopLoop() {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    }

    function mount(containerEl, cb = {}) {
      if (mounted && container === containerEl) {
        callbacks = cb || callbacks;
        return;
      }
      unmount();
      injectStyles();
      container = containerEl;
      callbacks = cb || {};
      container.replaceChildren();

      rootEl = document.createElement('div');
      rootEl.className = 'mo2d-root';
      container.appendChild(rootEl);

      displayCanvas = document.createElement('canvas');
      displayCanvas.className = 'mo2d-canvas';
      rootEl.appendChild(displayCanvas);
      displayCtx = displayCanvas.getContext('2d', { alpha: false });

      bufCanvas = document.createElement('canvas');
      bufCanvas.width = VW;
      bufCanvas.height = VH;
      ctx = bufCanvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;

      legendEl = document.createElement('div');
      legendEl.className = 'mo2d-legend';
      rootEl.appendChild(legendEl);

      overflowEl = document.createElement('div');
      overflowEl.className = 'mo2d-overflow';
      rootEl.appendChild(overflowEl);

      tooltipEl = document.createElement('div');
      tooltipEl.className = 'mo2d-tip';
      rootEl.appendChild(tooltipEl);

      displayCanvas.addEventListener('mousemove', onMouseMove);
      displayCanvas.addEventListener('mouseleave', onMouseLeave);
      displayCanvas.addEventListener('click', onClick);

      resizeObserver = new ResizeObserver(() => {
        if (visible) resize();
      });
      resizeObserver.observe(rootEl);

      mounted = true;
      recomputeSlots();
      updateLegend();
      resize();
      if (visible) startLoop();
    }

    function updateState(snapshot = {}) {
      state.agents = Array.isArray(snapshot.agents) ? snapshot.agents : [];
      state.permissions = Array.isArray(snapshot.permissions) ? snapshot.permissions : [];
      state.pool = snapshot.pool && typeof snapshot.pool === 'object' ? snapshot.pool : {};
      state.selectedAgentId = snapshot.selectedAgentId ?? null;
      state.projectDir = snapshot.projectDir || '';
      if (!mounted) return;
      recomputeSlots();
      updateLegend();
    }

    function setVisible(bool) {
      const next = Boolean(bool);
      if (visible === next) {
        if (next && mounted) {
          resize();
          startLoop();
        }
        return;
      }
      visible = next;
      if (visible) {
        if (mounted) {
          resize();
          startLoop();
        }
      } else {
        stopLoop();
      }
    }

    function unmount() {
      stopLoop();
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      if (displayCanvas) {
        displayCanvas.removeEventListener('mousemove', onMouseMove);
        displayCanvas.removeEventListener('mouseleave', onMouseLeave);
        displayCanvas.removeEventListener('click', onClick);
      }
      if (rootEl) rootEl.remove();
      rootEl = null;
      displayCanvas = null;
      displayCtx = null;
      bufCanvas = null;
      ctx = null;
      legendEl = null;
      overflowEl = null;
      tooltipEl = null;
      container = null;
      mounted = false;
      lastLegendKey = '';
      particles.length = 0;
      steamPuffs.length = 0;
    }

    window.I18N.onChange(() => {
      lastLegendKey = '';
      if (!mounted) return;
      if (tooltipEl) tooltipEl.style.display = 'none';
      updateLegend();
    });

    return {
      mount,
      updateState,
      setVisible,
      unmount,
    };
  }

  window.MissionOffice2D = createOffice2DController();
})();
