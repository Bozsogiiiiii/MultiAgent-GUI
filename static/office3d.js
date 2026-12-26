import * as THREE from './vendor/three/three.module.js';
import { OrbitControls } from './vendor/three/OrbitControls.js';

(() => {
  'use strict';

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

  const SHIRT_PALETTE = [
    0x38bdf8, 0xa78bfa, 0x34d399, 0xfb923c, 0xf472b6,
    0x2dd4bf, 0xfacc15, 0x818cf8, 0x4ade80,
  ];
  const HAIR_PALETTE = [
    0x2b1e16, 0x18161a, 0x6b3a22, 0xc99b52, 0x4a5568, 0x8c3b2f,
  ];
  const SKIN_PALETTE = [0xf2c9a5, 0xe3b18a, 0xc88d65, 0xf6d7bd, 0x9f6b47];
  const PANTS_PALETTE = [0x1e293b, 0x334155, 0x1f2937, 0x27272a, 0x1e3a5f];

  // Room dimensions: X in [-12, 12], Z in [-8.5, 8.5]
  const ROOM_W = 24;
  const ROOM_D = 17;
  const WALL_H = 5.4;

  // 10 workstation slots: 0 = Executive Lead, 1..8 = 2 rows of 4 modern L-desks, 9 = Conference pod
  const DESK_SLOTS = [
    { x: -1.5, z: -5.1, rotY: 0, isLead: true, label: 'LEAD' },
    { x: -6.0, z: -0.7, rotY: 0, isLead: false, label: 'A1' },
    { x: -3.0, z: -0.7, rotY: 0, isLead: false, label: 'A2' },
    { x: 0.0, z: -0.7, rotY: 0, isLead: false, label: 'A3' },
    { x: 3.0, z: -0.7, rotY: 0, isLead: false, label: 'A4' },
    { x: -6.0, z: 3.5, rotY: 0, isLead: false, label: 'B1' },
    { x: -3.0, z: 3.5, rotY: 0, isLead: false, label: 'B2' },
    { x: 0.0, z: 3.5, rotY: 0, isLead: false, label: 'B3' },
    { x: 3.0, z: 3.5, rotY: 0, isLead: false, label: 'B4' },
    { x: 8.6, z: -0.4, rotY: -Math.PI / 2, isLead: false, label: 'CONF', isConfPod: true },
  ];

  const DEFAULT_CAM_POS = new THREE.Vector3(16.0, 14.2, 19.2);
  const DEFAULT_CAM_TARGET = new THREE.Vector3(-0.3, 0.7, 0.1);
  const TOP_CAM_POS = new THREE.Vector3(-0.3, 27.5, 4.2);
  const TOP_CAM_TARGET = new THREE.Vector3(-0.3, 0.0, -0.2);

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
    if (s.includes('block') || s.includes('perm')) return 'Blocked';
    if (s.includes('run') || s.includes('work') || s.includes('busy') || s.includes('active')) return 'Running';
    if (s.includes('comp') || s.includes('done') || s.includes('finish')) return 'Completed';
    if (s.includes('err') || s.includes('fail')) return 'Blocked';
    return 'Waiting';
  }

  function getCharacterLook(agent) {
    const key = `${agent.id || ''}|${agent.name || ''}|${agent.role || ''}`;
    const h = hashStr(key);
    const lower = `${agent.name || ''} ${agent.role || ''}`.toLowerCase();

    let shirt = SHIRT_PALETTE[h % SHIRT_PALETTE.length];
    let hair = HAIR_PALETTE[(h >>> 4) % HAIR_PALETTE.length];
    let hairStyle = (h >>> 8) % 5; // 0 crop, 1 spiky, 2 bob, 3 puff, 4 beanie
    let skin = SKIN_PALETTE[(h >>> 12) % SKIN_PALETTE.length];
    let pants = PANTS_PALETTE[(h >>> 16) % PANTS_PALETTE.length];
    let accessory = null;

    if (!agent.parent_id || lower.includes('project manager') || lower.includes('lead')) {
      shirt = 0x3b82f6;
      hairStyle = 0;
      hair = 0x231a15;
      accessory = 'tie';
    } else if (lower.includes('arch')) {
      shirt = 0xa78bfa;
      hairStyle = 2;
      accessory = 'glasses';
    } else if (lower.includes('back') || lower.includes('coder') || lower.includes('eng')) {
      shirt = 0x34d399;
      hairStyle = 1;
      accessory = 'headphones';
    } else if (lower.includes('research') || lower.includes('repo')) {
      shirt = 0xfbbf24;
      hairStyle = 3;
      accessory = 'glasses';
    } else if (lower.includes('qa') || lower.includes('test')) {
      shirt = 0xf472b6;
      hairStyle = 4;
      accessory = 'headset';
    }

    return { shirt, hair, hairStyle, skin, pants, accessory, seed: h };
  }

  function makeOakFloorTexture() {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const g = c.getContext('2d');
    g.fillStyle = '#332720';
    g.fillRect(0, 0, 512, 512);

    const plankH = 32;
    const tones = ['#3d2f26', '#382b23', '#423329', '#342720', '#3a2d25'];
    for (let row = 0; row < 512 / plankH; row++) {
      const y = row * plankH;
      const offset = (row % 2) * 64 + ((row * 37) % 48);
      for (let x = -128; x < 640; x += 128) {
        const idx = Math.abs(row * 5 + Math.floor(x / 128) * 3) % tones.length;
        g.fillStyle = tones[idx];
        g.fillRect(x + offset, y + 1, 126, plankH - 2);
        // Subtle grain lines
        g.fillStyle = 'rgba(255, 224, 190, 0.035)';
        g.fillRect(x + offset + 2, y + 7, 120, 2);
        g.fillStyle = 'rgba(10, 6, 4, 0.08)';
        g.fillRect(x + offset + 2, y + 18, 120, 2);
        g.fillStyle = 'rgba(0, 0, 0, 0.25)';
        g.fillRect(x + offset + 126, y, 2, plankH);
      }
      g.fillStyle = 'rgba(0, 0, 0, 0.28)';
      g.fillRect(0, y, 512, 1);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3.5, 2.5);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function makeSlateTileTexture() {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const g = c.getContext('2d');
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        g.fillStyle = (x + y) % 2 === 0 ? '#1e2738' : '#1a2232';
        g.fillRect(x * 64 + 1, y * 64 + 1, 62, 62);
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(2, 2);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function makeSkylineTexture() {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 256;
    const g = c.getContext('2d');

    const sky = g.createLinearGradient(0, 0, 0, 256);
    sky.addColorStop(0, '#070d24');
    sky.addColorStop(0.55, '#12204a');
    sky.addColorStop(1, '#1b355e');
    g.fillStyle = sky;
    g.fillRect(0, 0, 512, 256);

    // Moon glow
    const moonGlow = g.createRadialGradient(110, 58, 6, 110, 58, 68);
    moonGlow.addColorStop(0, 'rgba(254, 240, 138, 0.35)');
    moonGlow.addColorStop(1, 'rgba(254, 240, 138, 0)');
    g.fillStyle = moonGlow;
    g.fillRect(0, 0, 220, 150);

    // Crescent moon
    g.fillStyle = '#fef08a';
    g.beginPath();
    g.arc(110, 58, 16, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#0d193d';
    g.beginPath();
    g.arc(117, 53, 14, 0, Math.PI * 2);
    g.fill();

    // Stars
    for (let i = 0; i < 48; i++) {
      const sx = (i * 97 + 19) % 508;
      const sy = (i * 53 + 11) % 120;
      g.fillStyle = i % 4 === 0 ? '#bae6fd' : '#e2e8f0';
      const sz = i % 7 === 0 ? 2 : 1;
      g.fillRect(sx, sy, sz, sz);
    }

    // Distant skyline layer
    const far = [
      { x: 0, w: 54, h: 118 },
      { x: 48, w: 66, h: 146 },
      { x: 108, w: 46, h: 98 },
      { x: 150, w: 72, h: 162 },
      { x: 218, w: 56, h: 120 },
      { x: 268, w: 80, h: 174 },
      { x: 342, w: 60, h: 132 },
      { x: 396, w: 68, h: 154 },
      { x: 458, w: 60, h: 112 },
    ];
    for (const b of far) {
      g.fillStyle = '#0b142c';
      g.fillRect(b.x, 256 - b.h, b.w, b.h);
    }

    // Foreground towers with glowing windows
    const towers = [
      { x: 8, w: 46, h: 100, c: '#081024' },
      { x: 64, w: 58, h: 136, c: '#0a142d' },
      { x: 132, w: 44, h: 90, c: '#070f21' },
      { x: 186, w: 66, h: 158, c: '#09132a' },
      { x: 260, w: 52, h: 116, c: '#0b1733' },
      { x: 320, w: 62, h: 168, c: '#081026' },
      { x: 390, w: 54, h: 128, c: '#0a142c' },
      { x: 452, w: 56, h: 144, c: '#070e20' },
    ];
    towers.forEach((b, ti) => {
      g.fillStyle = b.c;
      g.fillRect(b.x, 256 - b.h, b.w, b.h);
      // Aviation beacon on tall buildings
      if (b.h > 150) {
        g.fillStyle = '#334155';
        g.fillRect(b.x + b.w / 2 - 1, 256 - b.h - 14, 2, 14);
        g.fillStyle = '#f87171';
        g.fillRect(b.x + b.w / 2 - 2, 256 - b.h - 16, 4, 4);
      }
      for (let ry = 256 - b.h + 10; ry < 246; ry += 12) {
        for (let rx = b.x + 8; rx < b.x + b.w - 10; rx += 10) {
          if (((ti * 13 + ry * 3 + rx * 7) % 5) === 0) continue;
          const col =
            (rx + ry) % 3 === 0 ? '#38bdf8' : (ti + ry) % 4 === 0 ? '#fde68a' : '#93c5fd';
          g.fillStyle = col;
          g.globalAlpha = 0.55 + (((rx * 3 + ry) % 5) * 0.08);
          g.fillRect(rx, ry, 5, 6);
        }
      }
      g.globalAlpha = 1;
    });

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function makeMonitorCanvas() {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 80;
    return { canvas: c, ctx: c.getContext('2d'), tex: new THREE.CanvasTexture(c) };
  }

  function drawMonitorScreen(m, status, t, seed, occupied) {
    const g = m.ctx;
    if (!occupied) {
      g.fillStyle = '#090d16';
      g.fillRect(0, 0, 128, 80);
      g.fillStyle = 'rgba(148, 163, 184, 0.08)';
      g.beginPath();
      g.moveTo(10, 0);
      g.lineTo(38, 0);
      g.lineTo(0, 56);
      g.lineTo(0, 28);
      g.closePath();
      g.fill();
      m.tex.needsUpdate = true;
      return;
    }

    if (status === 'Running') {
      g.fillStyle = '#041826';
      g.fillRect(0, 0, 128, 80);
      g.fillStyle = '#0c334a';
      g.fillRect(0, 0, 128, 11);
      g.fillStyle = '#38bdf8';
      g.fillRect(5, 3, 24, 5);
      g.fillStyle = '#34d399';
      g.fillRect(34, 3, 14, 5);

      const colors = ['#38bdf8', '#34d399', '#a78bfa', '#e2e8f0', '#fbbf24'];
      const shift = Math.floor(t * 7);
      for (let row = 0; row < 7; row++) {
        const y = 16 + row * 9;
        const idx = (row + shift + seed) % 11;
        const indent = (idx % 3) * 10;
        const w = 24 + ((idx * 19 + seed * 7) % 72);
        g.fillStyle = colors[(idx + row) % colors.length];
        g.fillRect(6 + indent, y, Math.min(w, 116 - indent), 4);
      }
      // Cursor blink
      if (Math.sin(t * 9) > 0) {
        g.fillStyle = '#67e8f9';
        g.fillRect(14, 70, 8, 5);
      }
    } else if (status === 'Blocked') {
      const pulse = Math.sin(t * 8) > 0;
      g.fillStyle = pulse ? '#3b0b12' : '#24070c';
      g.fillRect(0, 0, 128, 80);
      g.fillStyle = pulse ? '#ef4444' : '#991b1b';
      g.fillRect(0, 0, 128, 12);
      g.fillStyle = '#fef08a';
      g.fillRect(60, 20, 8, 28);
      g.fillRect(60, 54, 8, 8);
    } else if (status === 'Completed') {
      g.fillStyle = '#062619';
      g.fillRect(0, 0, 128, 80);
      g.strokeStyle = '#4ade80';
      g.lineWidth = 8;
      g.beginPath();
      g.moveTo(40, 42);
      g.lineTo(56, 58);
      g.lineTo(88, 24);
      g.stroke();
    } else {
      g.fillStyle = '#091830';
      g.fillRect(0, 0, 128, 80);
      g.fillStyle = '#1d4ed8';
      g.fillRect(0, 0, 128, 10);
      g.fillStyle = '#60a5fa';
      g.fillRect(12, 22, 74, 5);
      g.fillStyle = '#3b82f6';
      g.fillRect(12, 34, 56, 5);
      if (Math.sin(t * 3 + seed) > 0) {
        g.fillStyle = '#93c5fd';
        g.fillRect(12, 50, 10, 5);
      }
    }
    m.tex.needsUpdate = true;
  }

  function makeNeonTexture() {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 96;
    const g = c.getContext('2d');
    g.fillStyle = '#0b1224';
    g.fillRect(0, 0, 256, 96);
    g.strokeStyle = '#1e2f4f';
    g.lineWidth = 4;
    g.strokeRect(4, 4, 248, 88);
    g.font = 'bold 46px ui-monospace, SFMono-Regular, Menlo, monospace';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.shadowColor = '#38bdf8';
    g.shadowBlur = 16;
    g.fillStyle = '#7dd3fc';
    g.fillText('</>', 128, 49);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function createOfficeController() {
    let container = null;
    let callbacks = {};
    let renderer = null;
    let scene = null;
    let camera = null;
    let controls = null;
    let resizeObserver = null;
    let rafId = 0;
    let visible = true;
    let mounted = false;
    let lastTs = 0;
    let elapsed = 0;
    let monitorTick = 0;

    // UI DOM elements (all text via textContent — XSS-safe!)
    let rootEl = null;
    let bubbleLayer = null;
    let tooltipEl = null;
    let legendEl = null;
    let controlsBar = null;
    let overflowEl = null;
    let lastLegendKey = '';

    // State snapshot
    let state = {
      agents: [],
      permissions: [],
      pool: {},
      selectedAgentId: null,
      projectDir: '',
    };
    const slotAssignments = new Map();
    let overflowCount = 0;

    // Interactive raycasting
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    const pickables = [];
    let pointerDownPos = { x: 0, y: 0 };
    let hoveredInfo = null;
    let lastPointerScreen = { x: 0, y: 0 };

    // Camera transition state
    let camAnim = null;

    // Scene object registries
    const deskObjects = [];
    const serverLeds = [];
    const serverGroupRef = { group: null };
    const whiteboardRef = { canvas: null, ctx: null, tex: null, lastKey: '' };
    const clockHandsRef = { min: null, sec: null };
    const pingPongRef = { ball: null };
    const steamParticles = [];
    const sparkParticles = [];
    const bubbles = new Map(); // agentId -> { el, nameEl, subEl, badgeEl, lastMode }
    const tempProj = new THREE.Vector3();

    // Shared tracked geometries/materials/textures for clean dispose
    const disposables = [];
    function track(obj) {
      disposables.push(obj);
      return obj;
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

    function updateWhiteboardTexture() {
      if (!whiteboardRef.ctx) return;
      const counts = getCounts();
      const projName =
        String(state.projectDir || 'Mission Control')
          .replace(/\\/g, '/')
          .split('/')
          .filter(Boolean)
          .pop() || 'MissionHQ';
      const key = `${projName}|${counts.total}|${counts.running}|${counts.blocked}|${counts.completed}`;
      if (key === whiteboardRef.lastKey) return;
      whiteboardRef.lastKey = key;

      const g = whiteboardRef.ctx;
      g.fillStyle = '#dce5f2';
      g.fillRect(0, 0, 512, 256);
      g.fillStyle = '#1e293b';
      g.font = 'bold 28px ui-monospace, Menlo, monospace';
      g.fillText(projName.slice(0, 22), 24, 46);
      g.fillStyle = '#94a3b8';
      g.fillRect(24, 60, 464, 3);

      // Hierarchy diagram
      g.fillStyle = '#2563eb';
      g.fillRect(216, 78, 80, 32);
      g.fillStyle = '#ffffff';
      g.font = 'bold 16px ui-monospace, Menlo, monospace';
      g.textAlign = 'center';
      g.fillText('LEAD', 256, 100);
      g.textAlign = 'left';

      g.strokeStyle = '#475569';
      g.lineWidth = 4;
      g.beginPath();
      g.moveTo(256, 110);
      g.lineTo(256, 128);
      g.moveTo(80, 128);
      g.lineTo(432, 128);
      for (const nx of [80, 198, 314, 432]) {
        g.moveTo(nx, 128);
        g.lineTo(nx, 146);
      }
      g.stroke();

      const subCols = ['#7c3aed', '#059669', '#d97706', '#db2777'];
      const subCnt = Math.max(0, counts.total - 1);
      [80, 198, 314, 432].forEach((nx, idx) => {
        g.fillStyle = idx < subCnt ? subCols[idx] : '#94a3b8';
        g.fillRect(nx - 34, 146, 68, 28);
      });

      // Bottom KPI row
      g.font = 'bold 24px ui-monospace, Menlo, monospace';
      const items = [
        { label: `RUN ${counts.running}`, col: '#059669', x: 26 },
        { label: `BLK ${counts.blocked}`, col: counts.blocked > 0 ? '#dc2626' : '#64748b', x: 152 },
        { label: `DONE ${counts.completed}`, col: '#0284c7', x: 278 },
        { label: `TOT ${counts.total}`, col: '#334155', x: 406 },
      ];
      for (const it of items) {
        g.fillStyle = it.col;
        g.fillRect(it.x, 200, 14, 24);
        g.fillStyle = '#0f172a';
        g.fillText(it.label, it.x + 20, 220);
      }
      whiteboardRef.tex.needsUpdate = true;
    }

    function buildRoom() {
      // Soft floor slab / cutaway plinth
      const slabGeo = track(new THREE.BoxGeometry(ROOM_W + 0.6, 0.85, ROOM_D + 0.6));
      const slabMat = track(
        new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.78, metalness: 0.18 })
      );
      const slab = new THREE.Mesh(slabGeo, slabMat);
      slab.position.set(0, -0.45, 0);
      slab.receiveShadow = true;
      scene.add(slab);

      // Subtle glowing cyan rim under slab edge
      const trimGeo = track(new THREE.BoxGeometry(ROOM_W + 0.68, 0.08, ROOM_D + 0.68));
      const trimMat = track(
        new THREE.MeshStandardMaterial({
          color: 0x0ea5e9,
          emissive: 0x0284c7,
          emissiveIntensity: 0.65,
          roughness: 0.3,
        })
      );
      const trim = new THREE.Mesh(trimGeo, trimMat);
      trim.position.set(0, -0.1, 0);
      scene.add(trim);

      // Main oak parquet floor
      const oakTex = track(makeOakFloorTexture());
      const floorGeo = track(new THREE.BoxGeometry(ROOM_W, 0.06, ROOM_D));
      const floorMat = track(
        new THREE.MeshStandardMaterial({ map: oakTex, roughness: 0.72, metalness: 0.06 })
      );
      const floor = new THREE.Mesh(floorGeo, floorMat);
      floor.position.set(0, -0.02, 0);
      floor.receiveShadow = true;
      scene.add(floor);

      // Slate tile zone in server bay (back-right)
      const slateTex = track(makeSlateTileTexture());
      const bayGeo = track(new THREE.BoxGeometry(6.4, 0.03, 5.4));
      const bayMat = track(
        new THREE.MeshStandardMaterial({ map: slateTex, roughness: 0.55, metalness: 0.25 })
      );
      const bay = new THREE.Mesh(bayGeo, bayMat);
      bay.position.set(8.6, 0.02, -5.6);
      bay.receiveShadow = true;
      scene.add(bay);

      // Subtle glowing data bus conduit lines connecting server rack to desk rows
      const lineMat = track(
        new THREE.MeshStandardMaterial({
          color: 0x0284c7,
          emissive: 0x38bdf8,
          emissiveIntensity: 0.38,
          roughness: 0.3,
        })
      );
      const busSegments = [
        { x: 8.6, z: -3.2, w: 0.08, d: 2.5 },
        { x: 1.5, z: -1.9, w: 14.3, d: 0.08 },
        { x: -1.5, z: -3.4, w: 0.08, d: 3.0 },
        { x: 1.5, z: 2.1, w: 0.08, d: 8.0 },
      ];
      for (const s of busSegments) {
        const mesh = new THREE.Mesh(track(new THREE.BoxGeometry(s.w, 0.02, s.d)), lineMat);
        mesh.position.set(s.x, 0.015, s.z);
        scene.add(mesh);
      }

      // Executive area rug under Lead desk
      const rugOuter = new THREE.Mesh(
        track(new THREE.BoxGeometry(4.6, 0.025, 3.3)),
        track(new THREE.MeshStandardMaterial({ color: 0x253252, roughness: 0.92 }))
      );
      rugOuter.position.set(-1.5, 0.018, -5.1);
      rugOuter.receiveShadow = true;
      scene.add(rugOuter);

      const rugBorder = new THREE.Mesh(
        track(new THREE.BoxGeometry(4.2, 0.028, 2.9)),
        track(new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.85 }))
      );
      rugBorder.position.set(-1.5, 0.019, -5.1);
      rugBorder.receiveShadow = true;
      scene.add(rugBorder);

      const rugInner = new THREE.Mesh(
        track(new THREE.BoxGeometry(4.0, 0.03, 2.7)),
        track(new THREE.MeshStandardMaterial({ color: 0x1e2b47, roughness: 0.94 }))
      );
      rugInner.position.set(-1.5, 0.02, -5.1);
      rugInner.receiveShadow = true;
      scene.add(rugInner);

      // Back walls (North + West cutaway)
      const wallMatN = track(
        new THREE.MeshStandardMaterial({ color: 0x161f33, roughness: 0.88, metalness: 0.08 })
      );
      const wallMatW = track(
        new THREE.MeshStandardMaterial({ color: 0x1b263d, roughness: 0.88, metalness: 0.08 })
      );
      const copingMat = track(
        new THREE.MeshStandardMaterial({ color: 0x2d3b58, roughness: 0.55, metalness: 0.25 })
      );
      const baseMat = track(
        new THREE.MeshStandardMaterial({ color: 0x0b101d, roughness: 0.7, metalness: 0.2 })
      );

      const northWall = new THREE.Mesh(track(new THREE.BoxGeometry(ROOM_W + 0.5, WALL_H, 0.35)), wallMatN);
      northWall.position.set(0, WALL_H / 2, -ROOM_D / 2 - 0.17);
      northWall.receiveShadow = true;
      northWall.castShadow = true;
      scene.add(northWall);

      const westWall = new THREE.Mesh(track(new THREE.BoxGeometry(0.35, WALL_H, ROOM_D + 0.5)), wallMatW);
      westWall.position.set(-ROOM_W / 2 - 0.17, WALL_H / 2, 0);
      westWall.receiveShadow = true;
      westWall.castShadow = true;
      scene.add(westWall);

      // Wall top coping trim
      const capN = new THREE.Mesh(track(new THREE.BoxGeometry(ROOM_W + 0.65, 0.18, 0.5)), copingMat);
      capN.position.set(0, WALL_H + 0.05, -ROOM_D / 2 - 0.17);
      scene.add(capN);
      const capW = new THREE.Mesh(track(new THREE.BoxGeometry(0.5, 0.18, ROOM_D + 0.65)), copingMat);
      capW.position.set(-ROOM_W / 2 - 0.17, WALL_H + 0.05, 0);
      scene.add(capW);

      // Baseboards
      const bbN = new THREE.Mesh(track(new THREE.BoxGeometry(ROOM_W + 0.1, 0.24, 0.08)), baseMat);
      bbN.position.set(0, 0.12, -ROOM_D / 2 + 0.02);
      scene.add(bbN);
      const bbW = new THREE.Mesh(track(new THREE.BoxGeometry(0.08, 0.24, ROOM_D + 0.1)), baseMat);
      bbW.position.set(-ROOM_W / 2 + 0.02, 0.12, 0);
      scene.add(bbW);

      // Subtle glowing night-city skyline window on West wall
      const skyTex = track(makeSkylineTexture());
      const winFrameMat = track(
        new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.45, metalness: 0.4 })
      );
      const winFrame = new THREE.Mesh(track(new THREE.BoxGeometry(0.18, 3.25, 6.9)), winFrameMat);
      winFrame.position.set(-ROOM_W / 2 + 0.04, 3.05, -3.5);
      scene.add(winFrame);

      const winGlass = new THREE.Mesh(
        track(new THREE.PlaneGeometry(6.55, 2.9)),
        track(new THREE.MeshBasicMaterial({ map: skyTex }))
      );
      winGlass.rotation.y = Math.PI / 2;
      winGlass.position.set(-ROOM_W / 2 + 0.15, 3.05, -3.5);
      scene.add(winGlass);

      // Mullions
      const mulV = new THREE.Mesh(track(new THREE.BoxGeometry(0.06, 2.95, 0.08)), winFrameMat);
      mulV.position.set(-ROOM_W / 2 + 0.16, 3.05, -3.5);
      scene.add(mulV);
      const mulH = new THREE.Mesh(track(new THREE.BoxGeometry(0.06, 0.08, 6.6)), winFrameMat);
      mulH.position.set(-ROOM_W / 2 + 0.16, 3.05, -3.5);
      scene.add(mulH);

      // Subtle window moonlight wash on floor
      const moonFloor = new THREE.Mesh(
        track(new THREE.PlaneGeometry(5.6, 6.2)),
        track(
          new THREE.MeshBasicMaterial({
            color: 0x38bdf8,
            transparent: true,
            opacity: 0.045,
            depthWrite: false,
          })
        )
      );
      moonFloor.rotation.x = -Math.PI / 2;
      moonFloor.position.set(-8.9, 0.014, -3.5);
      scene.add(moonFloor);

      // Neon `</>` sign on West wall above coffee bar
      const neonTex = track(makeNeonTexture());
      const neon = new THREE.Mesh(
        track(new THREE.BoxGeometry(0.12, 1.05, 2.6)),
        track(
          new THREE.MeshBasicMaterial({ map: neonTex })
        )
      );
      neon.position.set(-ROOM_W / 2 + 0.08, 3.7, 1.6);
      scene.add(neon);

      // Live Whiteboard on North wall
      const wbCanvas = document.createElement('canvas');
      wbCanvas.width = 512;
      wbCanvas.height = 256;
      whiteboardRef.canvas = wbCanvas;
      whiteboardRef.ctx = wbCanvas.getContext('2d');
      whiteboardRef.tex = track(new THREE.CanvasTexture(wbCanvas));
      whiteboardRef.tex.colorSpace = THREE.SRGBColorSpace;
      updateWhiteboardTexture();

      const wbFrame = new THREE.Mesh(
        track(new THREE.BoxGeometry(5.3, 2.75, 0.16)),
        track(new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.4, metalness: 0.5 }))
      );
      wbFrame.position.set(-4.3, 3.1, -ROOM_D / 2 + 0.06);
      wbFrame.userData = { pickType: 'whiteboard' };
      scene.add(wbFrame);
      pickables.push(wbFrame);

      const wbFace = new THREE.Mesh(
        track(new THREE.PlaneGeometry(5.0, 2.48)),
        track(new THREE.MeshBasicMaterial({ map: whiteboardRef.tex }))
      );
      wbFace.position.set(-4.3, 3.1, -ROOM_D / 2 + 0.15);
      wbFace.userData = { pickType: 'whiteboard' };
      scene.add(wbFace);
      pickables.push(wbFace);

      // Marker tray
      const tray = new THREE.Mesh(
        track(new THREE.BoxGeometry(4.2, 0.08, 0.22)),
        track(new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.4, metalness: 0.6 }))
      );
      tray.position.set(-4.3, 1.72, -ROOM_D / 2 + 0.18);
      scene.add(tray);

      // Modern wall clock on North wall
      const clockGroup = new THREE.Group();
      clockGroup.position.set(1.8, 3.55, -ROOM_D / 2 + 0.08);
      const clockRim = new THREE.Mesh(
        track(new THREE.CylinderGeometry(0.62, 0.62, 0.12, 24)),
        track(new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4, metalness: 0.5 }))
      );
      clockRim.rotation.x = Math.PI / 2;
      clockGroup.add(clockRim);
      const clockFace = new THREE.Mesh(
        track(new THREE.CylinderGeometry(0.52, 0.52, 0.14, 24)),
        track(new THREE.MeshBasicMaterial({ color: 0xe2e8f0 }))
      );
      clockFace.rotation.x = Math.PI / 2;
      clockGroup.add(clockFace);

      const minPivot = new THREE.Group();
      minPivot.position.z = 0.09;
      const minHand = new THREE.Mesh(
        track(new THREE.BoxGeometry(0.05, 0.34, 0.02)),
        track(new THREE.MeshBasicMaterial({ color: 0x0f172a }))
      );
      minHand.position.y = 0.15;
      minPivot.add(minHand);
      clockGroup.add(minPivot);

      const secPivot = new THREE.Group();
      secPivot.position.z = 0.11;
      const secHand = new THREE.Mesh(
        track(new THREE.BoxGeometry(0.03, 0.4, 0.02)),
        track(new THREE.MeshBasicMaterial({ color: 0xef4444 }))
      );
      secHand.position.y = 0.17;
      secPivot.add(secHand);
      clockGroup.add(secPivot);

      clockHandsRef.min = minPivot;
      clockHandsRef.sec = secPivot;
      scene.add(clockGroup);

      // Frosted glass partition separating Server/Conference wing from desk zone
      const partFrameMat = track(
        new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.4, metalness: 0.65 })
      );
      const partGlassMat = track(
        new THREE.MeshPhysicalMaterial({
          color: 0x7dd3fc,
          transparent: true,
          opacity: 0.22,
          roughness: 0.35,
          metalness: 0.1,
        })
      );
      const partGroup = new THREE.Group();
      partGroup.position.set(5.4, 0, -5.5);
      const pGlass = new THREE.Mesh(track(new THREE.BoxGeometry(0.08, 2.55, 4.9)), partGlassMat);
      pGlass.position.y = 1.32;
      partGroup.add(pGlass);
      const pTop = new THREE.Mesh(track(new THREE.BoxGeometry(0.14, 0.1, 5.02)), partFrameMat);
      pTop.position.y = 2.6;
      partGroup.add(pTop);
      const pBot = new THREE.Mesh(track(new THREE.BoxGeometry(0.14, 0.12, 5.02)), partFrameMat);
      pBot.position.y = 0.06;
      partGroup.add(pBot);
      for (const pz of [-2.45, 0, 2.45]) {
        const post = new THREE.Mesh(track(new THREE.BoxGeometry(0.14, 2.66, 0.12)), partFrameMat);
        post.position.set(0, 1.33, pz);
        partGroup.add(post);
      }
      scene.add(partGroup);
    }

    function buildServerRack() {
      const grp = new THREE.Group();
      grp.position.set(8.6, 0, -6.2);

      // Subtle floor halo under rack
      const glowRing = new THREE.Mesh(
        track(new THREE.RingGeometry(1.0, 1.65, 28)),
        track(
          new THREE.MeshBasicMaterial({
            color: 0x34d399,
            transparent: true,
            opacity: 0.18,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        )
      );
      glowRing.rotation.x = -Math.PI / 2;
      glowRing.position.y = 0.04;
      grp.add(glowRing);

      // Cabinet body
      const cabMat = track(
        new THREE.MeshStandardMaterial({ color: 0x161f33, roughness: 0.42, metalness: 0.65 })
      );
      const cab = new THREE.Mesh(track(new THREE.BoxGeometry(2.15, 3.65, 1.45)), cabMat);
      cab.position.y = 1.825;
      cab.castShadow = true;
      cab.receiveShadow = true;
      cab.userData = { pickType: 'server' };
      grp.add(cab);
      pickables.push(cab);

      // Dark glass front bay
      const bay = new THREE.Mesh(
        track(new THREE.BoxGeometry(1.86, 3.25, 0.08)),
        track(new THREE.MeshStandardMaterial({ color: 0x060b16, roughness: 0.25, metalness: 0.7 }))
      );
      bay.position.set(0, 1.82, 0.72);
      bay.userData = { pickType: 'server' };
      grp.add(bay);
      pickables.push(bay);

      // Top ventilation fan rings
      const ventMat = track(new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.5 }));
      for (const fx of [-0.5, 0.5]) {
        const fan = new THREE.Mesh(track(new THREE.CylinderGeometry(0.36, 0.36, 0.06, 18)), ventMat);
        fan.position.set(fx, 3.66, 0);
        grp.add(fan);
      }

      // 12 live LED blade bars representing snapshot.pool
      const bladeMat = track(new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5 }));
      const ledGeo = track(new THREE.BoxGeometry(0.24, 0.1, 0.06));
      const barGeo = track(new THREE.BoxGeometry(1.12, 0.075, 0.05));
      for (let i = 0; i < POOL_KEYS.length; i++) {
        const key = POOL_KEYS[i];
        const y = 3.26 - i * 0.255;

        const blade = new THREE.Mesh(track(new THREE.BoxGeometry(1.74, 0.03, 0.06)), bladeMat);
        blade.position.set(0, y - 0.11, 0.75);
        grp.add(blade);

        const dotMat = track(
          new THREE.MeshStandardMaterial({
            color: 0x64748b,
            emissive: 0x334155,
            emissiveIntensity: 0.4,
            roughness: 0.3,
          })
        );
        const dot = new THREE.Mesh(ledGeo, dotMat);
        dot.position.set(-0.62, y, 0.77);
        dot.userData = { pickType: 'server' };
        grp.add(dot);
        pickables.push(dot);

        const barMat = track(
          new THREE.MeshStandardMaterial({
            color: 0x1e293b,
            emissive: 0x1e293b,
            emissiveIntensity: 0.3,
            roughness: 0.3,
          })
        );
        const bar = new THREE.Mesh(barGeo, barMat);
        bar.position.set(0.18, y, 0.77);
        bar.userData = { pickType: 'server' };
        grp.add(bar);
        pickables.push(bar);

        serverLeds.push({ key, dot, bar, dotMat, barMat, index: i });
      }

      serverGroupRef.group = grp;
      scene.add(grp);
    }

    function buildPlant(x, z, scale = 1) {
      const grp = new THREE.Group();
      grp.position.set(x, 0, z);
      grp.scale.setScalar(scale);

      const pot = new THREE.Mesh(
        track(new THREE.CylinderGeometry(0.42, 0.32, 0.72, 12)),
        track(new THREE.MeshStandardMaterial({ color: 0x9a5b3c, roughness: 0.85 }))
      );
      pot.position.y = 0.36;
      pot.castShadow = true;
      pot.receiveShadow = true;
      grp.add(pot);

      const rim = new THREE.Mesh(
        track(new THREE.CylinderGeometry(0.45, 0.42, 0.1, 12)),
        track(new THREE.MeshStandardMaterial({ color: 0xb26a48, roughness: 0.8 }))
      );
      rim.position.y = 0.7;
      grp.add(rim);

      const soil = new THREE.Mesh(
        track(new THREE.CylinderGeometry(0.38, 0.38, 0.04, 10)),
        track(new THREE.MeshStandardMaterial({ color: 0x3b2416, roughness: 0.95 }))
      );
      soil.position.y = 0.73;
      grp.add(soil);

      const leafCols = [0x15803d, 0x16a34a, 0x22c55e, 0x4ade80];
      const stem = new THREE.Mesh(
        track(new THREE.CylinderGeometry(0.05, 0.07, 0.85, 8)),
        track(new THREE.MeshStandardMaterial({ color: 0x14532d, roughness: 0.9 }))
      );
      stem.position.y = 1.05;
      grp.add(stem);

      for (let i = 0; i < 6; i++) {
        const ang = (Math.PI * 2 * i) / 6;
        const leaf = new THREE.Mesh(
          track(new THREE.DodecahedronGeometry(0.32 + (i % 2) * 0.08, 0)),
          track(
            new THREE.MeshStandardMaterial({
              color: leafCols[i % leafCols.length],
              roughness: 0.75,
              flatShading: true,
            })
          )
        );
        leaf.position.set(Math.cos(ang) * 0.28, 1.32 + (i % 3) * 0.18, Math.sin(ang) * 0.28);
        leaf.scale.set(1, 0.75, 1);
        leaf.castShadow = true;
        grp.add(leaf);
      }

      scene.add(grp);
    }

    function buildLoungeAndAmenities() {
      // Coffee & Espresso Bar along West wall
      const barGrp = new THREE.Group();
      barGrp.position.set(-10.8, 0, 1.5);
      const cab = new THREE.Mesh(
        track(new THREE.BoxGeometry(1.4, 1.0, 2.8)),
        track(new THREE.MeshStandardMaterial({ color: 0x3b2c24, roughness: 0.75 }))
      );
      cab.position.y = 0.5;
      cab.castShadow = true;
      cab.receiveShadow = true;
      barGrp.add(cab);

      const top = new THREE.Mesh(
        track(new THREE.BoxGeometry(1.52, 0.1, 2.94)),
        track(new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.35, metalness: 0.4 }))
      );
      top.position.y = 1.03;
      top.castShadow = true;
      barGrp.add(top);

      // Espresso machine
      const esp = new THREE.Mesh(
        track(new THREE.BoxGeometry(0.68, 0.7, 0.85)),
        track(new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.3, metalness: 0.72 }))
      );
      esp.position.set(-0.1, 1.42, -0.5);
      esp.castShadow = true;
      barGrp.add(esp);
      const espLed = new THREE.Mesh(
        track(new THREE.BoxGeometry(0.06, 0.08, 0.08)),
        track(new THREE.MeshBasicMaterial({ color: 0x34d399 }))
      );
      espLed.position.set(0.25, 1.58, -0.25);
      barGrp.add(espLed);

      // Ceramic mugs
      for (const mz of [0.35, 0.72]) {
        const mug = new THREE.Mesh(
          track(new THREE.CylinderGeometry(0.09, 0.09, 0.18, 10)),
          track(new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.35 }))
        );
        mug.position.set(0.15, 1.17, mz);
        barGrp.add(mug);
      }
      scene.add(barGrp);

      // Subtle rising coffee steam particles
      const steamGeo = track(new THREE.SphereGeometry(0.07, 6, 6));
      for (let i = 0; i < 8; i++) {
        const sm = track(
          new THREE.MeshBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.25 })
        );
        const p = new THREE.Mesh(steamGeo, sm);
        p.position.set(-10.65, 1.4 + (i / 8) * 1.4, 1.85 + Math.sin(i) * 0.12);
        scene.add(p);
        steamParticles.push({ mesh: p, mat: sm, phase: i * 0.8 });
      }

      // Cozy Sofa & Coffee Table Lounge (South-West corner)
      const lounge = new THREE.Group();
      lounge.position.set(-9.2, 0, 5.7);

      const lRug = new THREE.Mesh(
        track(new THREE.BoxGeometry(4.4, 0.025, 3.6)),
        track(new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.96 }))
      );
      lRug.position.set(0.4, 0.015, 0);
      lRug.receiveShadow = true;
      lounge.add(lRug);

      const sofaMat = track(new THREE.MeshStandardMaterial({ color: 0x312e81, roughness: 0.88 }));
      const cushionMat = track(new THREE.MeshStandardMaterial({ color: 0x3730a3, roughness: 0.84 }));
      // Sofa seat & back
      const sSeat = new THREE.Mesh(track(new THREE.BoxGeometry(1.1, 0.45, 2.75)), sofaMat);
      sSeat.position.set(-0.9, 0.28, 0);
      sSeat.castShadow = true;
      lounge.add(sSeat);
      const sBack = new THREE.Mesh(track(new THREE.BoxGeometry(0.28, 0.95, 2.75)), sofaMat);
      sBack.position.set(-1.35, 0.56, 0);
      sBack.castShadow = true;
      lounge.add(sBack);
      for (const az of [-1.28, 1.28]) {
        const arm = new THREE.Mesh(track(new THREE.BoxGeometry(1.1, 0.65, 0.24)), cushionMat);
        arm.position.set(-0.9, 0.42, az);
        arm.castShadow = true;
        lounge.add(arm);
      }
      // Throw pillows
      const pil1 = new THREE.Mesh(
        track(new THREE.BoxGeometry(0.22, 0.36, 0.42)),
        track(new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.9 }))
      );
      pil1.position.set(-1.05, 0.68, -0.82);
      pil1.rotation.z = -0.25;
      lounge.add(pil1);
      const pil2 = new THREE.Mesh(
        track(new THREE.BoxGeometry(0.22, 0.36, 0.42)),
        track(new THREE.MeshStandardMaterial({ color: 0xfb923c, roughness: 0.9 }))
      );
      pil2.position.set(-1.05, 0.68, 0.82);
      pil2.rotation.z = -0.25;
      lounge.add(pil2);

      // Low walnut coffee table
      const cTableTop = new THREE.Mesh(
        track(new THREE.BoxGeometry(1.15, 0.1, 1.85)),
        track(new THREE.MeshStandardMaterial({ color: 0x5c3d2e, roughness: 0.65 }))
      );
      cTableTop.position.set(0.65, 0.48, 0);
      cTableTop.castShadow = true;
      cTableTop.receiveShadow = true;
      lounge.add(cTableTop);
      const legMat = track(new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5, metalness: 0.5 }));
      for (const lx of [0.22, 1.08]) {
        for (const lz of [-0.72, 0.72]) {
          const leg = new THREE.Mesh(track(new THREE.BoxGeometry(0.08, 0.46, 0.08)), legMat);
          leg.position.set(lx, 0.23, lz);
          lounge.add(leg);
        }
      }

      // Warm floor lamp beside sofa
      const lampPole = new THREE.Mesh(
        track(new THREE.CylinderGeometry(0.04, 0.05, 2.3, 8)),
        track(new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.7, roughness: 0.35 }))
      );
      lampPole.position.set(-1.2, 1.15, -1.78);
      lounge.add(lampPole);
      const lampShade = new THREE.Mesh(
        track(new THREE.CylinderGeometry(0.24, 0.42, 0.48, 16)),
        track(
          new THREE.MeshStandardMaterial({
            color: 0xfef3c7,
            emissive: 0xf59e0b,
            emissiveIntensity: 0.75,
            roughness: 0.6,
          })
        )
      );
      lampShade.position.set(-1.2, 2.25, -1.78);
      lounge.add(lampShade);

      scene.add(lounge);

      // Executive Conference Table (East-center)
      const conf = new THREE.Group();
      conf.position.set(8.6, 0, -0.4);
      const confTop = new THREE.Mesh(
        track(new THREE.BoxGeometry(2.2, 0.14, 4.1)),
        track(new THREE.MeshStandardMaterial({ color: 0x4a3529, roughness: 0.58 }))
      );
      confTop.position.y = 0.92;
      confTop.castShadow = true;
      confTop.receiveShadow = true;
      conf.add(confTop);

      for (const lz of [-1.4, 1.4]) {
        const leg = new THREE.Mesh(track(new THREE.BoxGeometry(1.1, 0.9, 0.2)), legMat);
        leg.position.set(0, 0.45, lz);
        conf.add(leg);
      }

      // Conference glow strip in center
      const confPad = new THREE.Mesh(
        track(new THREE.BoxGeometry(0.55, 0.03, 1.1)),
        track(
          new THREE.MeshStandardMaterial({
            color: 0x0ea5e9,
            emissive: 0x38bdf8,
            emissiveIntensity: 0.55,
          })
        )
      );
      confPad.position.y = 1.0;
      conf.add(confPad);

      // 3 sleek accent chairs around opposite sides of conference table
      const chairPositions = [
        { x: -1.55, z: -1.1, r: Math.PI / 2 },
        { x: -1.55, z: 1.1, r: Math.PI / 2 },
        { x: 1.55, z: 1.1, r: -Math.PI / 2 },
      ];
      for (const cp of chairPositions) {
        const ch = buildMiniChair(0x273552);
        ch.position.set(cp.x, 0, cp.z);
        ch.rotation.y = cp.r;
        conf.add(ch);
      }
      scene.add(conf);

      // Ping-Pong Break Table (South-East corner)
      const pp = new THREE.Group();
      pp.position.set(8.6, 0, 4.9);

      const ppTop = new THREE.Mesh(
        track(new THREE.BoxGeometry(3.5, 0.1, 2.0)),
        track(new THREE.MeshStandardMaterial({ color: 0x0f3b5c, roughness: 0.42, metalness: 0.1 }))
      );
      ppTop.position.y = 0.88;
      ppTop.castShadow = true;
      ppTop.receiveShadow = true;
      pp.add(ppTop);

      // White edge markings & center line
      const lineW = track(new THREE.MeshBasicMaterial({ color: 0xe2e8f0 }));
      const midLine = new THREE.Mesh(track(new THREE.BoxGeometry(3.48, 0.02, 0.04)), lineW);
      midLine.position.y = 0.94;
      pp.add(midLine);
      for (const bz of [-0.97, 0.97]) {
        const b = new THREE.Mesh(track(new THREE.BoxGeometry(3.52, 0.02, 0.05)), lineW);
        b.position.set(0, 0.94, bz);
        pp.add(b);
      }
      for (const bx of [-1.73, 1.73]) {
        const b = new THREE.Mesh(track(new THREE.BoxGeometry(0.05, 0.02, 2.02)), lineW);
        b.position.set(bx, 0.94, 0);
        pp.add(b);
      }
      // Net
      const net = new THREE.Mesh(
        track(new THREE.BoxGeometry(0.04, 0.28, 2.15)),
        track(
          new THREE.MeshStandardMaterial({
            color: 0xcbd5e1,
            transparent: true,
            opacity: 0.65,
            roughness: 0.8,
          })
        )
      );
      net.position.y = 1.07;
      pp.add(net);
      // Legs
      for (const lx of [-1.3, 1.3]) {
        for (const lz of [-0.72, 0.72]) {
          const leg = new THREE.Mesh(track(new THREE.BoxGeometry(0.1, 0.84, 0.1)), legMat);
          leg.position.set(lx, 0.42, lz);
          pp.add(leg);
        }
      }
      // Bouncing orange ping-pong ball
      const ball = new THREE.Mesh(
        track(new THREE.SphereGeometry(0.075, 10, 10)),
        track(
          new THREE.MeshStandardMaterial({
            color: 0xfb923c,
            emissive: 0xf97316,
            emissiveIntensity: 0.35,
          })
        )
      );
      ball.position.set(0, 1.25, 0);
      pp.add(ball);
      pingPongRef.ball = ball;

      // Two tiny paddles resting on table
      const padRed = new THREE.Mesh(
        track(new THREE.CylinderGeometry(0.14, 0.14, 0.04, 10)),
        track(new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.6 }))
      );
      padRed.position.set(-1.35, 0.96, 0.5);
      pp.add(padRed);
      const padBlue = new THREE.Mesh(
        track(new THREE.CylinderGeometry(0.14, 0.14, 0.04, 10)),
        track(new THREE.MeshStandardMaterial({ color: 0x3b82f6, roughness: 0.6 }))
      );
      padBlue.position.set(1.32, 0.96, -0.45);
      pp.add(padBlue);

      scene.add(pp);

      // Potted plants around room
      buildPlant(-10.7, -7.2, 1.15);
      buildPlant(10.8, -7.4, 1.0);
      buildPlant(10.8, 7.2, 1.1);
      buildPlant(-10.6, 7.3, 0.95);
      buildPlant(5.3, -2.5, 0.85);
    }

    function buildMiniChair(colorHex) {
      const grp = new THREE.Group();
      const dark = track(new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.5, metalness: 0.6 }));
      const cloth = track(new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.78 }));
      const base = new THREE.Mesh(track(new THREE.CylinderGeometry(0.32, 0.36, 0.06, 6)), dark);
      base.position.y = 0.05;
      grp.add(base);
      const stem = new THREE.Mesh(track(new THREE.CylinderGeometry(0.05, 0.06, 0.44, 8)), dark);
      stem.position.y = 0.28;
      grp.add(stem);
      const seat = new THREE.Mesh(track(new THREE.BoxGeometry(0.62, 0.1, 0.58)), cloth);
      seat.position.y = 0.52;
      seat.castShadow = true;
      grp.add(seat);
      const back = new THREE.Mesh(track(new THREE.BoxGeometry(0.58, 0.62, 0.1)), cloth);
      back.position.set(0, 0.85, -0.25);
      back.castShadow = true;
      grp.add(back);
      return grp;
    }

    function buildCharacterMesh(look, isLead) {
      const root = new THREE.Group();
      const skinMat = track(new THREE.MeshStandardMaterial({ color: look.skin, roughness: 0.65 }));
      const shirtMat = track(new THREE.MeshStandardMaterial({ color: look.shirt, roughness: 0.72 }));
      const pantsMat = track(new THREE.MeshStandardMaterial({ color: look.pants, roughness: 0.85 }));
      const hairMat = track(new THREE.MeshStandardMaterial({ color: look.hair, roughness: 0.8 }));

      // Seated thighs + shins
      const legGeo = track(new THREE.BoxGeometry(0.22, 0.22, 0.48));
      const legL = new THREE.Mesh(legGeo, pantsMat);
      legL.position.set(-0.15, 0.6, 0.12);
      root.add(legL);
      const legR = new THREE.Mesh(legGeo, pantsMat);
      legR.position.set(0.15, 0.6, 0.12);
      root.add(legR);

      // Torso (hoodie)
      const bodyPivot = new THREE.Group();
      bodyPivot.position.set(0, 0.72, -0.04);
      const torso = new THREE.Mesh(track(new THREE.BoxGeometry(0.62, 0.68, 0.36)), shirtMat);
      torso.position.y = 0.34;
      torso.castShadow = true;
      bodyPivot.add(torso);

      // Lead golden tie
      if (look.accessory === 'tie' || isLead) {
        const tie = new THREE.Mesh(
          track(new THREE.BoxGeometry(0.08, 0.38, 0.04)),
          track(new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.5 }))
        );
        tie.position.set(0, 0.36, 0.19);
        bodyPivot.add(tie);
      }

      // Arms reaching forward toward keyboard
      const armGeo = track(new THREE.BoxGeometry(0.16, 0.16, 0.52));
      const handGeo = track(new THREE.BoxGeometry(0.13, 0.11, 0.13));

      const leftArmPivot = new THREE.Group();
      leftArmPivot.position.set(-0.36, 0.52, 0.05);
      const leftArm = new THREE.Mesh(armGeo, shirtMat);
      leftArm.position.set(0.04, -0.1, 0.24);
      leftArm.rotation.x = 0.26;
      leftArm.castShadow = true;
      leftArmPivot.add(leftArm);
      const leftHand = new THREE.Mesh(handGeo, skinMat);
      leftHand.position.set(0.08, -0.18, 0.5);
      leftArmPivot.add(leftHand);
      bodyPivot.add(leftArmPivot);

      const rightArmPivot = new THREE.Group();
      rightArmPivot.position.set(0.36, 0.52, 0.05);
      const rightArm = new THREE.Mesh(armGeo, shirtMat);
      rightArm.position.set(-0.04, -0.1, 0.24);
      rightArm.rotation.x = 0.26;
      rightArm.castShadow = true;
      rightArmPivot.add(rightArm);
      const rightHand = new THREE.Mesh(handGeo, skinMat);
      rightHand.position.set(-0.08, -0.18, 0.5);
      rightArmPivot.add(rightHand);
      bodyPivot.add(rightArmPivot);

      // Head group
      const headPivot = new THREE.Group();
      headPivot.position.set(0, 0.72, 0.0);
      const head = new THREE.Mesh(track(new THREE.BoxGeometry(0.54, 0.52, 0.5)), skinMat);
      head.position.y = 0.26;
      head.castShadow = true;
      headPivot.add(head);

      // Eyes
      const eyeMat = track(new THREE.MeshBasicMaterial({ color: 0x0f172a }));
      const eyeGeo = track(new THREE.BoxGeometry(0.075, 0.09, 0.03));
      const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
      eyeL.position.set(-0.12, 0.27, 0.25);
      const eyeR = new THREE.Mesh(eyeGeo, eyeMat);
      eyeR.position.set(0.12, 0.27, 0.25);
      headPivot.add(eyeL, eyeR);

      // Hairstyles
      if (look.hairStyle === 0) {
        const cap = new THREE.Mesh(track(new THREE.BoxGeometry(0.58, 0.19, 0.54)), hairMat);
        cap.position.set(0, 0.49, -0.02);
        headPivot.add(cap);
        const back = new THREE.Mesh(track(new THREE.BoxGeometry(0.56, 0.28, 0.12)), hairMat);
        back.position.set(0, 0.34, -0.22);
        headPivot.add(back);
      } else if (look.hairStyle === 1) {
        const top = new THREE.Mesh(track(new THREE.BoxGeometry(0.58, 0.2, 0.54)), hairMat);
        top.position.set(0, 0.48, -0.02);
        headPivot.add(top);
        const spike1 = new THREE.Mesh(track(new THREE.BoxGeometry(0.18, 0.18, 0.2)), hairMat);
        spike1.position.set(-0.08, 0.62, 0.06);
        spike1.rotation.z = 0.3;
        headPivot.add(spike1);
        const spike2 = new THREE.Mesh(track(new THREE.BoxGeometry(0.15, 0.14, 0.16)), hairMat);
        spike2.position.set(0.14, 0.59, 0.02);
        spike2.rotation.z = -0.25;
        headPivot.add(spike2);
      } else if (look.hairStyle === 2) {
        const bobTop = new THREE.Mesh(track(new THREE.BoxGeometry(0.6, 0.2, 0.56)), hairMat);
        bobTop.position.set(0, 0.48, -0.02);
        headPivot.add(bobTop);
        const sideL = new THREE.Mesh(track(new THREE.BoxGeometry(0.1, 0.44, 0.46)), hairMat);
        sideL.position.set(-0.29, 0.26, -0.03);
        const sideR = new THREE.Mesh(track(new THREE.BoxGeometry(0.1, 0.44, 0.46)), hairMat);
        sideR.position.set(0.29, 0.26, -0.03);
        headPivot.add(sideL, sideR);
      } else if (look.hairStyle === 3) {
        const puff = new THREE.Mesh(track(new THREE.DodecahedronGeometry(0.36, 0)), hairMat);
        puff.position.set(0, 0.54, -0.04);
        puff.scale.set(1.05, 0.72, 1.0);
        headPivot.add(puff);
      } else {
        const beanieMat = track(new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.85 }));
        const beanie = new THREE.Mesh(track(new THREE.BoxGeometry(0.58, 0.26, 0.54)), beanieMat);
        beanie.position.set(0, 0.49, 0);
        headPivot.add(beanie);
        const brim = new THREE.Mesh(
          track(new THREE.BoxGeometry(0.61, 0.09, 0.58)),
          track(new THREE.MeshStandardMaterial({ color: 0x0369a1, roughness: 0.8 }))
        );
        brim.position.set(0, 0.39, 0);
        headPivot.add(brim);
      }

      // Accessories
      if (look.accessory === 'glasses') {
        const frameMat = track(new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
        const gL = new THREE.Mesh(track(new THREE.BoxGeometry(0.18, 0.13, 0.03)), frameMat);
        gL.position.set(-0.12, 0.27, 0.265);
        const gR = new THREE.Mesh(track(new THREE.BoxGeometry(0.18, 0.13, 0.03)), frameMat);
        gR.position.set(0.12, 0.27, 0.265);
        headPivot.add(gL, gR);
      } else if (look.accessory === 'headphones') {
        const band = new THREE.Mesh(
          track(new THREE.BoxGeometry(0.64, 0.06, 0.12)),
          track(new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.5, roughness: 0.4 }))
        );
        band.position.set(0, 0.6, 0);
        headPivot.add(band);
        const cupMat = track(
          new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0ea5e9, emissiveIntensity: 0.5 })
        );
        const cL = new THREE.Mesh(track(new THREE.BoxGeometry(0.08, 0.2, 0.2)), cupMat);
        cL.position.set(-0.31, 0.26, 0);
        const cR = new THREE.Mesh(track(new THREE.BoxGeometry(0.08, 0.2, 0.2)), cupMat);
        cR.position.set(0.31, 0.26, 0);
        headPivot.add(cL, cR);
      } else if (look.accessory === 'headset') {
        const cup = new THREE.Mesh(
          track(new THREE.BoxGeometry(0.08, 0.18, 0.18)),
          track(new THREE.MeshStandardMaterial({ color: 0xf472b6, roughness: 0.5 }))
        );
        cup.position.set(-0.3, 0.26, 0);
        headPivot.add(cup);
        const mic = new THREE.Mesh(
          track(new THREE.BoxGeometry(0.24, 0.035, 0.035)),
          track(new THREE.MeshBasicMaterial({ color: 0x94a3b8 }))
        );
        mic.position.set(-0.18, 0.16, 0.26);
        headPivot.add(mic);
      }

      bodyPivot.add(headPivot);
      root.add(bodyPivot);
      return { root, bodyPivot, headPivot, leftArmPivot, rightArmPivot };
    }

    function buildWorkstation(slot, slotIndex) {
      const grp = new THREE.Group();
      grp.position.set(slot.x, 0, slot.z);
      grp.rotation.y = slot.rotY || 0;

      const dw = slot.isLead ? 2.55 : slot.isConfPod ? 1.85 : 2.18;
      const dd = slot.isLead ? 1.08 : 0.96;

      // Status floor ring (glowing aura)
      const statusRingMat = track(
        new THREE.MeshBasicMaterial({
          color: 0x38bdf8,
          transparent: true,
          opacity: 0,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      const statusRing = new THREE.Mesh(
        track(new THREE.RingGeometry(slot.isLead ? 1.38 : 1.18, slot.isLead ? 1.66 : 1.42, 32)),
        statusRingMat
      );
      statusRing.rotation.x = -Math.PI / 2;
      statusRing.position.set(0, 0.04, 0);
      grp.add(statusRing);

      // Selected bright cyan double ring
      const selRingMat = track(
        new THREE.MeshBasicMaterial({
          color: 0x38bdf8,
          transparent: true,
          opacity: 0,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      const selRing = new THREE.Mesh(
        track(new THREE.RingGeometry(slot.isLead ? 1.72 : 1.48, slot.isLead ? 1.86 : 1.62, 36)),
        selRingMat
      );
      selRing.rotation.x = -Math.PI / 2;
      selRing.position.set(0, 0.05, 0);
      grp.add(selRing);

      // Desk tabletop + modern dark steel legs (skip full desk for conference pod)
      const topMat = track(
        new THREE.MeshStandardMaterial({
          color: slot.isLead ? 0x6b4730 : 0x3b3130,
          roughness: 0.62,
          metalness: 0.08,
        })
      );
      const legMat = track(
        new THREE.MeshStandardMaterial({ color: 0x161f33, roughness: 0.45, metalness: 0.6 })
      );

      if (!slot.isConfPod) {
        const top = new THREE.Mesh(track(new THREE.BoxGeometry(dw, 0.1, dd)), topMat);
        top.position.set(0, 0.94, 0.16);
        top.castShadow = true;
        top.receiveShadow = true;
        top.userData = { pickType: 'desk', slotIndex };
        grp.add(top);
        pickables.push(top);

        // L-desk subtle side wing for executive & standard look
        const wing = new THREE.Mesh(track(new THREE.BoxGeometry(0.46, 0.09, slot.isLead ? 0.95 : 0.72)), topMat);
        wing.position.set(dw / 2 - 0.23, 0.935, -0.35);
        wing.castShadow = true;
        grp.add(wing);

        // Legs
        for (const lx of [-dw / 2 + 0.12, dw / 2 - 0.12]) {
          for (const lz of [-dd / 2 + 0.26, dd / 2 + 0.04]) {
            const leg = new THREE.Mesh(track(new THREE.BoxGeometry(0.08, 0.92, 0.08)), legMat);
            leg.position.set(lx, 0.46, lz);
            grp.add(leg);
          }
        }

        // Desk gold executive plaque for Lead
        if (slot.isLead) {
          const plaque = new THREE.Mesh(
            track(new THREE.BoxGeometry(0.48, 0.12, 0.12)),
            track(new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.65, roughness: 0.35 }))
          );
          plaque.position.set(0.85, 1.04, 0.56);
          grp.add(plaque);
        }
      }

      // Keyboard
      const kbMat = track(
        new THREE.MeshStandardMaterial({ color: 0x1e293b, emissive: 0x0f172a, emissiveIntensity: 0.2 })
      );
      const kb = new THREE.Mesh(track(new THREE.BoxGeometry(0.68, 0.04, 0.22)), kbMat);
      kb.position.set(0, 1.01, -0.02);
      grp.add(kb);

      // Dual angled monitors (facing -Z toward seated agent AND slightly readable from isometric camera!)
      const monA = makeMonitorCanvas();
      const monB = makeMonitorCanvas();
      track(monA.tex);
      track(monB.tex);
      const monBezelMat = track(new THREE.MeshStandardMaterial({ color: 0x0b101d, roughness: 0.35, metalness: 0.5 }));
      const monStandMat = track(new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.45, metalness: 0.6 }));

      const monGroup = new THREE.Group();
      const monConfigs = [
        { x: -0.42, z: 0.36, ry: Math.PI - 0.18, m: monA },
        { x: 0.42, z: 0.36, ry: Math.PI + 0.18, m: monB },
      ];
      for (const mc of monConfigs) {
        const mg = new THREE.Group();
        mg.position.set(mc.x, 1.0, mc.z);
        mg.rotation.y = mc.ry;
        const stand = new THREE.Mesh(track(new THREE.BoxGeometry(0.08, 0.28, 0.08)), monStandMat);
        stand.position.y = 0.14;
        mg.add(stand);
        const bezel = new THREE.Mesh(track(new THREE.BoxGeometry(0.76, 0.48, 0.05)), monBezelMat);
        bezel.position.y = 0.42;
        bezel.castShadow = true;
        mg.add(bezel);
        // Front screen (facing agent)
        const scrFront = new THREE.Mesh(
          track(new THREE.PlaneGeometry(0.69, 0.41)),
          track(new THREE.MeshBasicMaterial({ map: mc.m.tex }))
        );
        scrFront.position.set(0, 0.42, 0.028);
        mg.add(scrFront);
        // Back glow strip so isometric viewer sees live monitor status color immediately!
        const scrBack = new THREE.Mesh(
          track(new THREE.PlaneGeometry(0.69, 0.41)),
          track(new THREE.MeshBasicMaterial({ map: mc.m.tex }))
        );
        scrBack.position.set(0, 0.42, -0.028);
        scrBack.rotation.y = Math.PI;
        mg.add(scrBack);
        monGroup.add(mg);
      }
      if (!slot.isConfPod) grp.add(monGroup);

      // Desk lamp
      const lampBulbMat = track(
        new THREE.MeshStandardMaterial({
          color: 0x334155,
          emissive: 0x000000,
          emissiveIntensity: 0,
          roughness: 0.4,
        })
      );
      if (!slot.isConfPod) {
        const lBase = new THREE.Mesh(track(new THREE.CylinderGeometry(0.11, 0.13, 0.05, 10)), monStandMat);
        lBase.position.set(-dw / 2 + 0.24, 1.01, 0.3);
        grp.add(lBase);
        const lArm = new THREE.Mesh(track(new THREE.BoxGeometry(0.04, 0.48, 0.04)), monStandMat);
        lArm.position.set(-dw / 2 + 0.24, 1.24, 0.3);
        lArm.rotation.z = -0.22;
        grp.add(lArm);
        const lHead = new THREE.Mesh(track(new THREE.BoxGeometry(0.24, 0.1, 0.16)), lampBulbMat);
        lHead.position.set(-dw / 2 + 0.34, 1.48, 0.3);
        grp.add(lHead);
      }

      // Ergonomic swivel chair behind desk
      const chair = buildMiniChair(slot.isLead ? 0x5b21b6 : 0x26324b);
      chair.position.set(0, 0, -0.68);
      grp.add(chair);

      // Invisible generous hit box for easy clicking on desk/agent
      const hitMesh = new THREE.Mesh(
        track(new THREE.BoxGeometry(slot.isLead ? 2.6 : 2.1, 2.6, 2.1)),
        track(new THREE.MeshBasicMaterial({ visible: false }))
      );
      hitMesh.position.set(0, 1.25, -0.15);
      hitMesh.userData = { pickType: 'desk', slotIndex };
      grp.add(hitMesh);
      pickables.push(hitMesh);

      // Blocked bouncing red `!` octahedron diamond
      const alertDiamond = new THREE.Mesh(
        track(new THREE.OctahedronGeometry(0.26, 0)),
        track(
          new THREE.MeshStandardMaterial({
            color: 0xef4444,
            emissive: 0xdc2626,
            emissiveIntensity: 0.9,
            roughness: 0.25,
          })
        )
      );
      alertDiamond.position.set(0, 2.85, -0.62);
      alertDiamond.visible = false;
      grp.add(alertDiamond);

      // Completed emerald checkmark gem
      const doneGem = new THREE.Mesh(
        track(new THREE.OctahedronGeometry(0.2, 0)),
        track(
          new THREE.MeshStandardMaterial({
            color: 0x4ade80,
            emissive: 0x22c55e,
            emissiveIntensity: 0.85,
            roughness: 0.25,
          })
        )
      );
      doneGem.position.set(0, 2.75, -0.62);
      doneGem.visible = false;
      grp.add(doneGem);

      // Character anchor
      const charAnchor = new THREE.Group();
      charAnchor.position.set(0, 0, -0.62);
      grp.add(charAnchor);

      scene.add(grp);

      deskObjects.push({
        slot,
        slotIndex,
        group: grp,
        topMat,
        kbMat,
        lampBulbMat,
        statusRingMat,
        selRingMat,
        monA,
        monB,
        chair,
        alertDiamond,
        doneGem,
        charAnchor,
        agentId: null,
        lookKey: '',
        charRef: null,
      });
    }

    function syncWorkstations() {
      for (const d of deskObjects) {
        const agent = getAgentAtSlot(d.slotIndex);
        if (!agent) {
          d.agentId = null;
          d.lookKey = '';
          if (d.charRef) {
            d.charAnchor.remove(d.charRef.root);
            d.charRef = null;
          }
          d.topMat.color.setHex(d.slot.isLead ? 0x3b2e28 : 0x27252e);
          d.lampBulbMat.emissiveIntensity = 0;
          d.lampBulbMat.color.setHex(0x334155);
          d.kbMat.emissiveIntensity = 0;
          d.chair.position.z = -0.52;
          d.alertDiamond.visible = false;
          d.doneGem.visible = false;
          d.statusRingMat.opacity = 0;
          d.selRingMat.opacity = 0;
          drawMonitorScreen(d.monA, 'Empty', 0, d.slotIndex, false);
          drawMonitorScreen(d.monB, 'Empty', 0, d.slotIndex + 1, false);
          continue;
        }

        const status = getEffectiveStatus(agent);
        const look = getCharacterLook(agent);
        const lookKey = `${agent.id}|${look.shirt}|${look.hairStyle}|${look.accessory}`;
        d.agentId = agent.id;

        if (d.lookKey !== lookKey) {
          if (d.charRef) d.charAnchor.remove(d.charRef.root);
          d.charRef = buildCharacterMesh(look, d.slot.isLead);
          d.charAnchor.add(d.charRef.root);
          d.lookKey = lookKey;
        }

        d.topMat.color.setHex(d.slot.isLead ? 0x704b33 : 0x5c4334);
        d.chair.position.z = -0.68;

        const isSelected = state.selectedAgentId === agent.id;
        d.selRingMat.opacity = isSelected ? 0.92 : 0;

        if (status === 'Running') {
          d.lampBulbMat.color.setHex(0xfde68a);
          d.lampBulbMat.emissive.setHex(0xf59e0b);
          d.lampBulbMat.emissiveIntensity = 0.95;
          d.kbMat.emissive.setHex(0x38bdf8);
          d.kbMat.emissiveIntensity = 0.48;
          d.statusRingMat.color.setHex(0x34d399);
          d.alertDiamond.visible = false;
          d.doneGem.visible = false;
        } else if (status === 'Blocked') {
          d.lampBulbMat.color.setHex(0xfca5a5);
          d.lampBulbMat.emissive.setHex(0xef4444);
          d.lampBulbMat.emissiveIntensity = 1.05;
          d.kbMat.emissive.setHex(0xef4444);
          d.kbMat.emissiveIntensity = 0.45;
          d.statusRingMat.color.setHex(0xef4444);
          d.alertDiamond.visible = true;
          d.doneGem.visible = false;
        } else if (status === 'Completed') {
          d.lampBulbMat.color.setHex(0xfef08a);
          d.lampBulbMat.emissive.setHex(0x4ade80);
          d.lampBulbMat.emissiveIntensity = 0.7;
          d.kbMat.emissive.setHex(0x22c55e);
          d.kbMat.emissiveIntensity = 0.25;
          d.statusRingMat.color.setHex(0x4ade80);
          d.alertDiamond.visible = false;
          d.doneGem.visible = true;
        } else {
          d.lampBulbMat.color.setHex(0xfde68a);
          d.lampBulbMat.emissive.setHex(0xf59e0b);
          d.lampBulbMat.emissiveIntensity = 0.52;
          d.kbMat.emissive.setHex(0x3b82f6);
          d.kbMat.emissiveIntensity = 0.18;
          d.statusRingMat.color.setHex(0x38bdf8);
          d.alertDiamond.visible = false;
          d.doneGem.visible = false;
        }

        drawMonitorScreen(d.monA, status, elapsed, look.seed & 0xff, true);
        drawMonitorScreen(d.monB, status, elapsed + 0.8, (look.seed >> 8) & 0xff, true);
      }

      // Remove stale floating bubbles
      const liveIds = new Set((state.agents || []).map((a) => a.id));
      for (const [id, b] of bubbles.entries()) {
        if (!liveIds.has(id)) {
          b.el.remove();
          bubbles.delete(id);
        }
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
        { dot: '#34d399', label: `Run ${c.running}` },
        { dot: '#38bdf8', label: `Wait ${c.waiting}` },
        { dot: '#f87171', label: `Block ${c.blocked}` },
        { dot: '#4ade80', label: `Done ${c.completed}` },
      ];
      for (const e of entries) {
        const span = document.createElement('span');
        span.className = 'mo3d-legend-item';
        const dot = document.createElement('i');
        dot.style.background = e.dot;
        span.appendChild(dot);
        span.appendChild(document.createTextNode(e.label));
        legendEl.appendChild(span);
      }
      if (overflowEl) {
        if (overflowCount > 0) {
          overflowEl.textContent = `+${overflowCount} overflow`;
          overflowEl.style.display = 'inline-flex';
        } else {
          overflowEl.style.display = 'none';
        }
      }
    }

    function updateProjectedBubbles() {
      if (!bubbleLayer || !container || !camera) return;
      const w = rootEl.clientWidth;
      const h = rootEl.clientHeight;
      if (w < 10 || h < 10) return;

      const activeIds = new Set();
      for (const d of deskObjects) {
        if (!d.agentId) continue;
        const agent = (state.agents || []).find((a) => a.id === d.agentId);
        if (!agent) continue;
        activeIds.add(agent.id);

        const status = getEffectiveStatus(agent);
        let b = bubbles.get(agent.id);
        if (!b) {
          const el = document.createElement('div');
          el.className = 'mo3d-bubble';
          const nameEl = document.createElement('div');
          nameEl.className = 'mo3d-bubble-name';
          const subEl = document.createElement('div');
          subEl.className = 'mo3d-bubble-sub';
          el.appendChild(nameEl);
          el.appendChild(subEl);
          bubbleLayer.appendChild(el);
          b = { el, nameEl, subEl };
          bubbles.set(agent.id, b);
        }

        const isSel = state.selectedAgentId === agent.id;
        b.el.className = `mo3d-bubble status-${status.toLowerCase()}${isSel ? ' is-selected' : ''}`;
        const displayName = String(agent.name || agent.role || agent.id).slice(0, 20);
        if (b.nameEl.textContent !== displayName) b.nameEl.textContent = displayName;

        let subText = '';
        if (status === 'Blocked') {
          const perm = getPendingPermissions(agent.id)[0];
          const toolName = perm?.tool_name || perm?.tool || agent.last_tool || 'Approval';
          subText = `PERMISSION NEEDED: ${toolName}`;
        } else if (status === 'Running') {
          subText = agent.last_tool ? String(agent.last_tool).slice(0, 26) : 'Working…';
        } else if (status === 'Completed') {
          subText = '✓ Completed';
        } else {
          subText = 'Waiting';
        }
        if (b.subEl.textContent !== subText) b.subEl.textContent = subText;

        tempProj.set(
          d.slot.x,
          status === 'Blocked' ? 3.55 : status === 'Completed' ? 3.3 : 2.95,
          d.slot.z - (d.slot.isConfPod ? 0 : 0.45)
        );
        tempProj.project(camera);

        if (tempProj.z < -1 || tempProj.z > 1) {
          b.el.style.opacity = '0';
          continue;
        }
        const sx = (tempProj.x * 0.5 + 0.5) * w;
        const sy = (-tempProj.y * 0.5 + 0.5) * h;
        b.el.style.opacity = '1';
        b.el.style.transform = `translate3d(${Math.round(sx)}px, ${Math.round(sy)}px, 0) translate(-50%, -100%)`;
      }

      for (const [id, b] of bubbles.entries()) {
        if (!activeIds.has(id)) b.el.style.opacity = '0';
      }
    }

    function updateTooltip() {
      if (!tooltipEl || !hoveredInfo || !rootEl) {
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
        row.className = 'mo3d-tip-row';
        const lk = document.createElement('span');
        lk.textContent = k;
        const lv = document.createElement('span');
        lv.textContent = v;
        if (valColor) lv.style.color = valColor;
        row.appendChild(lk);
        row.appendChild(lv);
        tooltipEl.appendChild(row);
      };

      if (hoveredInfo.pickType === 'server') {
        addLine('Provider Pool Rack', 'mo3d-tip-title');
        for (const k of POOL_KEYS) {
          const info = state.pool?.[k];
          const st = info?.status || 'unconfigured';
          const col =
            st === 'online'
              ? '#34d399'
              : st === 'configured'
              ? '#38bdf8'
              : st === 'offline'
              ? '#f87171'
              : '#64748b';
          addKV(info?.label || POOL_LABELS[k] || k, st, col);
        }
      } else if (hoveredInfo.pickType === 'whiteboard') {
        const c = getCounts();
        addLine('Mission Whiteboard', 'mo3d-tip-title');
        addLine(state.projectDir || '(project not set)', 'mo3d-tip-sub');
        addKV('Agents', String(c.total));
        addKV('Running', String(c.running), '#34d399');
        addKV('Blocked', String(c.blocked), c.blocked > 0 ? '#f87171' : '#94a3b8');
      } else if (hoveredInfo.pickType === 'desk') {
        const agent = getAgentAtSlot(hoveredInfo.slotIndex);
        if (!agent) {
          tooltipEl.style.display = 'none';
          return;
        }
        const st = getEffectiveStatus(agent);
        const stCol =
          st === 'Running'
            ? '#34d399'
            : st === 'Blocked'
            ? '#f87171'
            : st === 'Completed'
            ? '#4ade80'
            : '#38bdf8';
        addLine(agent.name || agent.id, 'mo3d-tip-title');
        if (agent.role) addLine(agent.role, 'mo3d-tip-sub');
        addKV('Model', `${agent.model || '—'} · ${agent.provider || '—'}`);
        addKV('Status', st, stCol);
        addKV('Tool', agent.last_tool || '—', '#fbbf24');
      } else {
        tooltipEl.style.display = 'none';
        return;
      }

      const rect = rootEl.getBoundingClientRect();
      let left = lastPointerScreen.x - rect.left + 16;
      let top = lastPointerScreen.y - rect.top + 16;
      tooltipEl.style.display = 'block';
      const tw = tooltipEl.offsetWidth || 210;
      const th = tooltipEl.offsetHeight || 120;
      if (left + tw > rect.width - 10) left = Math.max(10, left - tw - 28);
      if (top + th > rect.height - 10) top = Math.max(10, top - th - 24);
      tooltipEl.style.left = `${Math.round(left)}px`;
      tooltipEl.style.top = `${Math.round(top)}px`;
    }

    function spawnSpark(x, y, z) {
      if (sparkParticles.length > 36) return;
      const m = new THREE.Mesh(
        new THREE.BoxGeometry(0.08, 0.08, 0.08),
        new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 1 })
      );
      m.position.set(x + (Math.random() - 0.5) * 0.9, y, z + (Math.random() - 0.5) * 0.9);
      scene.add(m);
      sparkParticles.push({
        mesh: m,
        vy: 0.9 + Math.random() * 0.8,
        life: 0.9 + Math.random() * 0.4,
        maxLife: 1.3,
      });
    }

    function tick(now) {
      if (!mounted || !visible) {
        rafId = 0;
        return;
      }
      rafId = requestAnimationFrame(tick);

      const dt = Math.min(0.05, Math.max(0.001, lastTs ? (now - lastTs) / 1000 : 0.016));
      lastTs = now;
      elapsed += dt;
      monitorTick += dt;

      // Smooth camera preset transition
      if (camAnim) {
        camAnim.t = Math.min(1, camAnim.t + dt * 2.8);
        const e = 1 - Math.pow(1 - camAnim.t, 3);
        camera.position.lerpVectors(camAnim.fromPos, camAnim.toPos, e);
        controls.target.lerpVectors(camAnim.fromTarget, camAnim.toTarget, e);
        if (camAnim.t >= 1) camAnim = null;
      }

      controls.update();

      // Animate clock hands
      if (clockHandsRef.min && clockHandsRef.sec) {
        const d = new Date();
        clockHandsRef.sec.rotation.z = -(d.getSeconds() / 60) * Math.PI * 2;
        clockHandsRef.min.rotation.z = -(d.getMinutes() / 60) * Math.PI * 2;
      }

      // Animate ping-pong ball arc
      if (pingPongRef.ball) {
        const s = elapsed * 2.4;
        pingPongRef.ball.position.x = Math.sin(s) * 1.15;
        pingPongRef.ball.position.y = 1.0 + Math.abs(Math.sin(s * 2)) * 0.52;
        pingPongRef.ball.position.z = Math.cos(s * 0.7) * 0.35;
      }

      // Animate coffee steam puffs
      for (const p of steamParticles) {
        const cyc = (elapsed * 0.65 + p.phase) % 1;
        p.mesh.position.y = 1.25 + cyc * 1.45;
        p.mesh.position.x = -10.65 + Math.sin(elapsed * 2 + p.phase) * 0.14;
        p.mat.opacity = Math.sin(cyc * Math.PI) * 0.24;
      }

      // Animate 12 live Pool Server Rack LEDs
      for (const led of serverLeds) {
        const info = state.pool?.[led.key];
        const st = info?.status || 'unconfigured';
        if (st === 'online') {
          const pulse = 0.55 + 0.45 * Math.sin(elapsed * (3.8 + led.index * 0.45) + led.index);
          led.dotMat.color.setHex(0x34d399);
          led.dotMat.emissive.setHex(0x10b981);
          led.dotMat.emissiveIntensity = 0.55 + pulse * 0.9;
          led.barMat.color.setHex(0x34d399);
          led.barMat.emissive.setHex(0x059669);
          led.barMat.emissiveIntensity = 0.35 + pulse * 0.55;
          led.bar.scale.x = 0.35 + 0.65 * Math.abs(Math.sin(elapsed * 4.5 + led.index * 1.7));
        } else if (st === 'configured') {
          led.dotMat.color.setHex(0x38bdf8);
          led.dotMat.emissive.setHex(0x0284c7);
          led.dotMat.emissiveIntensity = 0.75;
          led.barMat.color.setHex(0x0ea5e9);
          led.barMat.emissive.setHex(0x0369a1);
          led.barMat.emissiveIntensity = 0.35;
          led.bar.scale.x = 0.75;
        } else if (st === 'offline') {
          const blink = Math.sin(elapsed * 2.5 + led.index) > 0;
          led.dotMat.color.setHex(blink ? 0xf87171 : 0x7f1d1d);
          led.dotMat.emissive.setHex(blink ? 0xef4444 : 0x450a0a);
          led.dotMat.emissiveIntensity = blink ? 0.95 : 0.2;
          led.barMat.color.setHex(0x450a0a);
          led.barMat.emissive.setHex(0x7f1d1d);
          led.barMat.emissiveIntensity = 0.15;
          led.bar.scale.x = 0.25;
        } else {
          led.dotMat.color.setHex(0x475569);
          led.dotMat.emissive.setHex(0x1e293b);
          led.dotMat.emissiveIntensity = 0.15;
          led.barMat.color.setHex(0x1e293b);
          led.barMat.emissive.setHex(0x0f172a);
          led.barMat.emissiveIntensity = 0.05;
          led.bar.scale.x = 0.2;
        }
      }

      // Animate seated characters, rings, monitors & badges
      const redrawMonitors = monitorTick >= 0.14;
      if (redrawMonitors) monitorTick = 0;

      for (const d of deskObjects) {
        if (!d.agentId) continue;
        const agent = (state.agents || []).find((a) => a.id === d.agentId);
        if (!agent) continue;
        const st = getEffectiveStatus(agent);
        const ph = (d.slotIndex * 1.37) % 6.28;

        if (d.charRef) {
          if (st === 'Running') {
            d.charRef.bodyPivot.position.y = 0.72 + Math.sin(elapsed * 10 + ph) * 0.018;
            d.charRef.headPivot.rotation.x = 0.1 + Math.sin(elapsed * 5 + ph) * 0.06;
            d.charRef.headPivot.rotation.y = Math.sin(elapsed * 1.8 + ph) * 0.08;
            d.charRef.leftArmPivot.rotation.x = Math.sin(elapsed * 22 + ph) * 0.18;
            d.charRef.rightArmPivot.rotation.x = Math.sin(elapsed * 22 + ph + 2.1) * 0.18;
          } else if (st === 'Blocked') {
            d.charRef.bodyPivot.position.y = 0.72 + Math.sin(elapsed * 6 + ph) * 0.02;
            d.charRef.headPivot.rotation.x = -0.05;
            d.charRef.headPivot.rotation.y = Math.sin(elapsed * 4.5 + ph) * 0.18;
            d.charRef.leftArmPivot.rotation.x = -0.18;
            d.charRef.rightArmPivot.rotation.x = -0.18;
          } else {
            d.charRef.bodyPivot.position.y = 0.72 + Math.sin(elapsed * 2.2 + ph) * 0.015;
            d.charRef.headPivot.rotation.x = Math.sin(elapsed * 1.4 + ph) * 0.04;
            d.charRef.headPivot.rotation.y = Math.sin(elapsed * 0.8 + ph) * 0.14;
            d.charRef.leftArmPivot.rotation.x = 0.04;
            d.charRef.rightArmPivot.rotation.x = 0.04;
          }
        }

        if (st === 'Running') {
          d.statusRingMat.opacity = 0.35 + 0.2 * Math.sin(elapsed * 4.5 + ph);
        } else if (st === 'Blocked') {
          d.statusRingMat.opacity = 0.45 + 0.42 * Math.abs(Math.sin(elapsed * 7));
          d.alertDiamond.position.y = 2.8 + Math.abs(Math.sin(elapsed * 6.5)) * 0.38;
          d.alertDiamond.rotation.y = elapsed * 2.8;
        } else if (st === 'Completed') {
          d.statusRingMat.opacity = 0.42;
          d.doneGem.position.y = 2.7 + Math.sin(elapsed * 3.2 + ph) * 0.14;
          d.doneGem.rotation.y = elapsed * 2.0;
          if (Math.random() < 0.03) {
            spawnSpark(d.slot.x, 1.5, d.slot.z - 0.5);
          }
        } else {
          d.statusRingMat.opacity = 0.18;
        }

        if (state.selectedAgentId === agent.id) {
          d.selRingMat.opacity = 0.72 + 0.24 * Math.sin(elapsed * 4);
        }

        if (redrawMonitors) {
          const seed = hashStr(agent.id) & 0xff;
          drawMonitorScreen(d.monA, st, elapsed, seed, true);
          drawMonitorScreen(d.monB, st, elapsed + 0.65, (seed + 7) & 0xff, true);
        }
      }

      // Update sparkle particles
      for (let i = sparkParticles.length - 1; i >= 0; i--) {
        const sp = sparkParticles[i];
        sp.life -= dt;
        if (sp.life <= 0) {
          scene.remove(sp.mesh);
          sp.mesh.geometry.dispose();
          sp.mesh.material.dispose();
          sparkParticles.splice(i, 1);
          continue;
        }
        sp.mesh.position.y += sp.vy * dt;
        sp.mesh.rotation.y += dt * 4;
        sp.mesh.material.opacity = sp.life / sp.maxLife;
      }

      renderer.render(scene, camera);
      updateProjectedBubbles();
    }

    function startLoop() {
      if (!mounted || !visible || rafId) return;
      lastTs = 0;
      rafId = requestAnimationFrame(tick);
    }

    function stopLoop() {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    }

    function resize() {
      if (!mounted || !renderer || !camera || !rootEl) return;
      const w = Math.max(1, rootEl.clientWidth);
      const h = Math.max(1, rootEl.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    }

    function animateCameraTo(pos, target) {
      if (!camera || !controls) return;
      camAnim = {
        t: 0,
        fromPos: camera.position.clone(),
        fromTarget: controls.target.clone(),
        toPos: pos.clone(),
        toTarget: target.clone(),
      };
    }

    function resetCamera() {
      animateCameraTo(DEFAULT_CAM_POS, DEFAULT_CAM_TARGET);
    }

    function setTopView() {
      animateCameraTo(TOP_CAM_POS, TOP_CAM_TARGET);
    }

    function focusAgent(agentId) {
      if (!agentId) {
        resetCamera();
        return;
      }
      const idx = slotAssignments.get(agentId);
      if (idx === undefined) {
        resetCamera();
        return;
      }
      const slot = DESK_SLOTS[idx];
      const target = new THREE.Vector3(slot.x, 1.15, slot.z - 0.35);
      const offset = slot.isConfPod
        ? new THREE.Vector3(-4.8, 5.2, 5.0)
        : new THREE.Vector3(4.2, 5.4, 6.2);
      animateCameraTo(target.clone().add(offset), target);
    }

    function injectStyles() {
      if (document.getElementById('mission-office3d-styles')) return;
      const style = document.createElement('style');
      style.id = 'mission-office3d-styles';
      style.textContent = `
        .mo3d-root{position:relative;width:100%;height:100%;overflow:hidden;background:#0a0f1d;font-family:Inter,system-ui,-apple-system,sans-serif;user-select:none;}
        .mo3d-root canvas{display:block;width:100%;height:100%;outline:none;}
        .mo3d-bubbles{position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:2;}
        .mo3d-bubble{position:absolute;top:0;left:0;display:flex;flex-direction:column;align-items:center;gap:1px;padding:3px 7px;border-radius:7px;background:rgba(11,17,32,.86);border:1px solid rgba(56,189,248,.45);backdrop-filter:blur(6px);color:#e2e8f0;font-size:10px;line-height:1.15;white-space:nowrap;box-shadow:0 6px 18px rgba(0,0,0,.45);transition:border-color .15s ease;will-change:transform,opacity;}
        .mo3d-bubble.is-selected{border-color:#38bdf8;box-shadow:0 0 0 1px rgba(56,189,248,.6),0 8px 20px rgba(14,165,233,.28);}
        .mo3d-bubble.status-running{border-color:rgba(52,211,153,.75);background:rgba(6,28,28,.9);}
        .mo3d-bubble.status-blocked{border-color:#f87171;background:rgba(69,10,10,.94);color:#fef08a;animation:mo3dPulse .85s ease-in-out infinite alternate;}
        .mo3d-bubble.status-completed{border-color:rgba(74,222,128,.75);background:rgba(5,36,20,.9);}
        .mo3d-bubble-name{font-weight:700;letter-spacing:.01em;font-size:10px;color:#f8fafc;}
        .mo3d-bubble-sub{font-size:9px;color:#94a3b8;max-width:170px;overflow:hidden;text-overflow:ellipsis;}
        .mo3d-bubble.status-running .mo3d-bubble-sub{color:#6ee7b7;}
        .mo3d-bubble.status-blocked .mo3d-bubble-sub{color:#fef08a;font-weight:700;}
        .mo3d-bubble.status-completed .mo3d-bubble-sub{color:#86efac;}
        @keyframes mo3dPulse{from{box-shadow:0 0 0 1px rgba(248,113,113,.5),0 6px 18px rgba(239,68,68,.25);}to{box-shadow:0 0 0 2px rgba(254,240,138,.85),0 8px 24px rgba(239,68,68,.65);}}
        .mo3d-cam-bar{position:absolute;top:10px;right:12px;z-index:4;display:flex;gap:6px;align-items:center;}
        .mo3d-btn{appearance:none;border:1px solid rgba(56,189,248,.28);background:rgba(11,17,32,.82);color:#e2e8f0;font-size:11px;font-weight:600;padding:5px 10px;border-radius:7px;cursor:pointer;backdrop-filter:blur(8px);transition:all .15s ease;}
        .mo3d-btn:hover{border-color:#38bdf8;color:#7dd3fc;background:rgba(14,24,44,.95);}
        .mo3d-legend{position:absolute;top:10px;left:12px;z-index:4;display:flex;gap:8px;align-items:center;padding:5px 10px;border-radius:8px;background:rgba(11,17,32,.78);border:1px solid rgba(148,163,184,.2);backdrop-filter:blur(8px);font-size:11px;color:#cbd5e1;font-weight:600;}
        .mo3d-legend-item{display:inline-flex;align-items:center;gap:5px;}
        .mo3d-legend-item i{width:7px;height:7px;border-radius:50%;display:inline-block;}
        .mo3d-overflow{display:none;position:absolute;bottom:10px;left:12px;z-index:4;padding:4px 9px;border-radius:6px;background:rgba(251,191,36,.15);border:1px solid rgba(251,191,36,.45);color:#fde68a;font-size:11px;font-weight:600;}
        .mo3d-tip{display:none;position:absolute;z-index:6;pointer-events:none;min-width:170px;max-width:250px;padding:8px 10px;border-radius:8px;background:rgba(8,13,26,.94);border:1px solid rgba(56,189,248,.4);box-shadow:0 10px 28px rgba(0,0,0,.55);color:#e2e8f0;font-size:11px;line-height:1.35;backdrop-filter:blur(10px);}
        .mo3d-tip-title{font-weight:700;color:#f8fafc;margin-bottom:2px;}
        .mo3d-tip-sub{color:#94a3b8;font-size:10px;margin-bottom:4px;word-break:break-word;}
        .mo3d-tip-row{display:flex;justify-content:space-between;gap:12px;font-size:10px;color:#cbd5e1;padding:1px 0;}
        .mo3d-fallback{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;width:100%;height:100%;background:#0a0f1d;color:#cbd5e1;text-align:center;padding:24px;}
        .mo3d-fallback strong{color:#38bdf8;font-size:15px;}
      `;
      document.head.appendChild(style);
    }

    function pickAt(clientX, clientY) {
      if (!renderer || !camera || !rootEl) return null;
      const rect = rootEl.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return null;
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(pickables, false);
      if (!hits.length) return null;
      return hits[0].object.userData || null;
    }

    function onPointerDown(ev) {
      pointerDownPos.x = ev.clientX;
      pointerDownPos.y = ev.clientY;
    }

    function onPointerMove(ev) {
      lastPointerScreen.x = ev.clientX;
      lastPointerScreen.y = ev.clientY;
      const hit = pickAt(ev.clientX, ev.clientY);
      hoveredInfo = hit;
      if (rootEl) {
        const clickable =
          hit &&
          (hit.pickType === 'server' ||
            hit.pickType === 'whiteboard' ||
            (hit.pickType === 'desk' && Boolean(getAgentAtSlot(hit.slotIndex))));
        rootEl.style.cursor = clickable ? 'pointer' : 'grab';
      }
      updateTooltip();
    }

    function onPointerLeave() {
      hoveredInfo = null;
      if (tooltipEl) tooltipEl.style.display = 'none';
    }

    function onPointerUp(ev) {
      const dx = ev.clientX - pointerDownPos.x;
      const dy = ev.clientY - pointerDownPos.y;
      if (Math.hypot(dx, dy) > 6) return; // Drag/orbit, not click

      const hit = pickAt(ev.clientX, ev.clientY);
      if (hit && hit.pickType === 'desk') {
        const agent = getAgentAtSlot(hit.slotIndex);
        if (agent && typeof callbacks.onSelectAgent === 'function') {
          callbacks.onSelectAgent(agent.id);
        }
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
      rootEl.className = 'mo3d-root';
      container.appendChild(rootEl);

      // Try WebGL initialization with graceful fallback
      try {
        renderer = new THREE.WebGLRenderer({
          antialias: true,
          alpha: false,
          powerPreference: 'high-performance',
        });
      } catch (err) {
        const fb = document.createElement('div');
        fb.className = 'mo3d-fallback';
        const title = document.createElement('strong');
        title.textContent = '3D Office (WebGL) Unavailable';
        const desc = document.createElement('span');
        desc.textContent = 'Your browser or WebView2 session could not create a WebGL context. Switch to Office 2D or Normal Mode.';
        fb.appendChild(title);
        fb.appendChild(desc);
        rootEl.appendChild(fb);
        mounted = true;
        return;
      }

      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFShadowMap;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.08;
      rootEl.appendChild(renderer.domElement);

      scene = new THREE.Scene();
      scene.background = new THREE.Color(0x0a0f1d);
      scene.fog = new THREE.FogExp2(0x0a0f1d, 0.015);

      const w = Math.max(1, rootEl.clientWidth);
      const h = Math.max(1, rootEl.clientHeight);
      camera = new THREE.PerspectiveCamera(36, w / h, 0.5, 110);
      camera.position.copy(DEFAULT_CAM_POS);

      controls = new OrbitControls(camera, renderer.domElement);
      controls.target.copy(DEFAULT_CAM_TARGET);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.minPolarAngle = 0.16;
      controls.maxPolarAngle = Math.PI / 2 - 0.1;
      controls.minDistance = 8.5;
      controls.maxDistance = 42;
      controls.panSpeed = 0.85;
      controls.addEventListener('start', () => {
        camAnim = null;
      });
      controls.update();

      // Lighting: warm key directional, cool hemisphere fill, cyan & indigo accents
      const hemi = new THREE.HemisphereLight(0xa5b4fc, 0x1e293b, 0.92);
      scene.add(hemi);

      const key = new THREE.DirectionalLight(0xfff1dc, 1.85);
      key.position.set(14, 22, 16);
      key.castShadow = true;
      key.shadow.mapSize.width = 2048;
      key.shadow.mapSize.height = 2048;
      key.shadow.camera.near = 4;
      key.shadow.camera.far = 55;
      const sd = 17;
      key.shadow.camera.left = -sd;
      key.shadow.camera.right = sd;
      key.shadow.camera.top = sd;
      key.shadow.camera.bottom = -sd;
      key.shadow.bias = -0.0005;
      scene.add(key);

      const coolRim = new THREE.DirectionalLight(0x38bdf8, 0.55);
      coolRim.position.set(-16, 12, -10);
      scene.add(coolRim);

      const rackLight = new THREE.PointLight(0x34d399, 1.15, 9, 1.8);
      rackLight.position.set(8.6, 2.4, -4.5);
      scene.add(rackLight);

      const loungeLight = new THREE.PointLight(0xfbbf24, 1.35, 9, 1.6);
      loungeLight.position.set(-10.1, 2.5, 4.1);
      scene.add(loungeLight);

      const leadAccent = new THREE.PointLight(0x818cf8, 0.9, 10, 1.6);
      leadAccent.position.set(-1.5, 3.2, -5.0);
      scene.add(leadAccent);

      // Build architectural scene
      buildRoom();
      buildServerRack();
      buildLoungeAndAmenities();
      DESK_SLOTS.forEach((slot, idx) => buildWorkstation(slot, idx));

      // Floating HTML overlays
      bubbleLayer = document.createElement('div');
      bubbleLayer.className = 'mo3d-bubbles';
      rootEl.appendChild(bubbleLayer);

      legendEl = document.createElement('div');
      legendEl.className = 'mo3d-legend';
      rootEl.appendChild(legendEl);

      controlsBar = document.createElement('div');
      controlsBar.className = 'mo3d-cam-bar';
      const mkBtn = (label, onClick) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'mo3d-btn';
        b.textContent = label;
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          onClick();
        });
        return b;
      };
      controlsBar.appendChild(mkBtn('Reset View', resetCamera));
      controlsBar.appendChild(mkBtn('Focus Selected', () => focusAgent(state.selectedAgentId)));
      controlsBar.appendChild(mkBtn('Top View', setTopView));
      rootEl.appendChild(controlsBar);

      overflowEl = document.createElement('div');
      overflowEl.className = 'mo3d-overflow';
      rootEl.appendChild(overflowEl);

      tooltipEl = document.createElement('div');
      tooltipEl.className = 'mo3d-tip';
      rootEl.appendChild(tooltipEl);

      // Pointer listeners
      const dom = renderer.domElement;
      dom.addEventListener('pointerdown', onPointerDown);
      dom.addEventListener('pointermove', onPointerMove);
      dom.addEventListener('pointerleave', onPointerLeave);
      dom.addEventListener('pointerup', onPointerUp);

      resizeObserver = new ResizeObserver(() => {
        if (visible) resize();
      });
      resizeObserver.observe(rootEl);

      mounted = true;
      recomputeSlots();
      syncWorkstations();
      updateWhiteboardTexture();
      updateLegend();
      resize();
      if (visible) startLoop();
    }

    function updateState(snapshot = {}) {
      state = {
        agents: Array.isArray(snapshot.agents) ? snapshot.agents : [],
        permissions: Array.isArray(snapshot.permissions) ? snapshot.permissions : [],
        pool: snapshot.pool && typeof snapshot.pool === 'object' ? snapshot.pool : {},
        selectedAgentId: snapshot.selectedAgentId ?? null,
        projectDir: snapshot.projectDir || '',
      };
      if (!mounted || !scene) return;
      recomputeSlots();
      syncWorkstations();
      updateWhiteboardTexture();
      updateLegend();
      if (hoveredInfo) updateTooltip();
    }

    function setVisible(bool) {
      const next = Boolean(bool);
      if (visible === next) {
        if (next && mounted && renderer) {
          resize();
          startLoop();
        }
        return;
      }
      visible = next;
      if (visible) {
        if (mounted && renderer) {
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
      if (renderer && renderer.domElement) {
        const dom = renderer.domElement;
        dom.removeEventListener('pointerdown', onPointerDown);
        dom.removeEventListener('pointermove', onPointerMove);
        dom.removeEventListener('pointerleave', onPointerLeave);
        dom.removeEventListener('pointerup', onPointerUp);
      }
      if (controls) {
        controls.dispose();
        controls = null;
      }
      for (const sp of sparkParticles) {
        sp.mesh.geometry?.dispose();
        sp.mesh.material?.dispose();
      }
      sparkParticles.length = 0;
      for (const obj of disposables) {
        try {
          obj.dispose?.();
        } catch {
          // ignore
        }
      }
      disposables.length = 0;
      if (renderer) {
        renderer.dispose();
        renderer = null;
      }
      deskObjects.length = 0;
      serverLeds.length = 0;
      steamParticles.length = 0;
      pickables.length = 0;
      bubbles.clear();
      whiteboardRef.lastKey = '';
      lastLegendKey = '';
      hoveredInfo = null;
      camAnim = null;
      scene = null;
      camera = null;
      if (rootEl) rootEl.remove();
      rootEl = null;
      bubbleLayer = null;
      tooltipEl = null;
      legendEl = null;
      controlsBar = null;
      overflowEl = null;
      container = null;
      mounted = false;
    }

    return {
      mount,
      updateState,
      setVisible,
      resetCamera,
      focusAgent,
      setTopView,
      unmount,
    };
  }

  window.MissionOffice3D = createOfficeController();
  window.dispatchEvent(new CustomEvent('mission-office3d-ready'));
})();
