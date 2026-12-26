(() => {
  "use strict";

  // Virtual crisp pixel canvas geometry (2:1 isometric diorama)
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
    "cliproxy",
    "ccr",
    "opencode_go",
    "nvidia",
    "github_models",
    "cerebras",
    "mistral",
    "groq",
    "ai_studio",
    "openrouter",
    "modal_vllm",
    "claude_cli",
  ];

  // Desk slots: Slot 0 is Executive Lead (PM), Slots 1-8 are subagent desks (2 isometric rows of 4)
  const DESK_SLOTS = [
    { gx: 4.9, gy: 2.2, isLead: true, label: "LEAD" },
    { gx: 2.5, gy: 5.4, isLead: false, label: "A1" },
    { gx: 4.8, gy: 5.4, isLead: false, label: "A2" },
    { gx: 7.1, gy: 5.4, isLead: false, label: "A3" },
    { gx: 9.4, gy: 5.4, isLead: false, label: "A4" },
    { gx: 2.5, gy: 8.4, isLead: false, label: "B1" },
    { gx: 4.8, gy: 8.4, isLead: false, label: "B2" },
    { gx: 7.1, gy: 8.4, isLead: false, label: "B3" },
    { gx: 9.4, gy: 8.4, isLead: false, label: "B4" },
  ];

  // Curated pixel character looks
  const SHIRT_PALETTE = [
    "#38bdf8", // sky
    "#a78bfa", // violet
    "#34d399", // emerald
    "#fb923c", // orange
    "#f472b6", // rose
    "#2dd4bf", // teal
    "#facc15", // amber
    "#818cf8", // indigo
    "#4ade80", // lime
  ];
  const HAIR_PALETTE = [
    "#2b1e16",
    "#18161a",
    "#6b3a22",
    "#c99b52",
    "#4a5568",
    "#8c3b2f",
  ];
  const SKIN_PALETTE = ["#f2c9a5", "#e3b18a", "#c88d65", "#f6d7bd", "#9f6b47"];

  // Application state
  const state = {
    projectDir: "",
    demoRunning: false,
    agents: [],
    permissions: [],
    activities: [],
    pool: {},
    selectedAgentId: null,
    hoveredTarget: null, // { type: 'desk'|'server'|'whiteboard', id?, slotIndex? }
    conn: "connecting", // 'online' | 'connecting' | 'offline'
  };

  // Visual state
  const particles = [];
  const ambientDust = [];
  const steamPuffs = [];
  const deskFlashes = new Map(); // agentId -> { color, alpha, radius }
  const slotAssignments = new Map(); // agentId -> slotIndex
  let overflowCount = 0;

  // Rendering canvases
  const displayCanvas = document.getElementById("officeCanvas");
  const displayCtx = displayCanvas.getContext("2d", { alpha: false });
  const bufCanvas = document.createElement("canvas");
  bufCanvas.width = VW;
  bufCanvas.height = VH;
  const ctx = bufCanvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;

  // Current blit transform (for accurate pointer hit-testing)
  const viewRect = { x: 0, y: 0, w: VW, h: VH, scale: 1 };

  // DOM refs
  const connPill = document.getElementById("connPill");
  const connText = document.getElementById("connText");
  const statRunning = document.getElementById("statRunning");
  const statWaiting = document.getElementById("statWaiting");
  const statBlocked = document.getElementById("statBlocked");
  const statCompleted = document.getElementById("statCompleted");
  const chipBlocked = document.getElementById("chipBlocked");
  const statOverflow = document.getElementById("statOverflow");
  const demoBtn = document.getElementById("demoBtn");
  const emptyDemoBtn = document.getElementById("emptyDemoBtn");
  const emptyBanner = document.getElementById("emptyBanner");
  const hqLink = document.getElementById("hqLink");
  const permStack = document.getElementById("permStack");
  const hoverTip = document.getElementById("hoverTip");

  const inspector = document.getElementById("inspector");
  const inspName = document.getElementById("inspName");
  const inspRole = document.getElementById("inspRole");
  const inspClose = document.getElementById("inspClose");
  const inspStatus = document.getElementById("inspStatus");
  const inspProvider = document.getElementById("inspProvider");
  const inspModel = document.getElementById("inspModel");
  const inspWorktree = document.getElementById("inspWorktree");
  const inspTool = document.getElementById("inspTool");
  const inspPermSlot = document.getElementById("inspPermSlot");
  const inspMsgs = document.getElementById("inspMsgs");
  const inspForm = document.getElementById("inspForm");
  const inspInput = document.getElementById("inspInput");
  const inspSend = document.getElementById("inspSend");
  const inspFeedback = document.getElementById("inspFeedback");

  // Show HQ link only when opened standalone (not embedded in Mission Control iframe)
  try {
    if (window.self === window.top) {
      hqLink.style.display = "inline-flex";
    }
  } catch {
    // cross-origin iframe, leave hidden
  }

  // Deterministic tiny stars outside the diorama
  const bgStars = [];
  for (let i = 0; i < 42; i++) {
    bgStars.push({
      x: (i * 137 + 23) % VW,
      y: (i * 73 + 11) % VH,
      phase: i * 1.1,
      size: i % 5 === 0 ? 2 : 1,
    });
  }

  // Initialize ambient floating dust motes near the window moonlight beam
  for (let i = 0; i < 18; i++) {
    ambientDust.push({
      x: 130 + Math.random() * 170,
      y: 78 + Math.random() * 140,
      vx: 3 + Math.random() * 5,
      vy: -2 + Math.random() * 4,
      life: Math.random() * 6,
      alpha: 0.25 + Math.random() * 0.45,
    });
  }

  // Helper: HTML escaping (XSS-safe for all HUD overlays)
  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function hashStr(str) {
    let h = 2166136261;
    const s = String(str || "");
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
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
    drawPoly(
      [iso(gx, gy), iso(gx + w, gy), iso(gx + w, gy + d), iso(gx, gy + d)],
      fill,
      stroke
    );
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

    // Left (SW) face
    drawPoly([p010, p110, p111, p011], leftCol, outline);
    // Right (SE) face
    drawPoly([p100, p110, p111, p101], rightCol, outline);
    // Top face
    drawPoly([p001, p101, p111, p011], topCol, outline);
    return { p000, p100, p010, p110, p001, p101, p011, p111 };
  }

  // Deterministic character appearance (curated for known demo roles)
  function getCharacterLook(agent) {
    const key = `${agent.id || ""}|${agent.name || ""}|${agent.role || ""}`;
    const h = hashStr(key);
    const lower = `${agent.name || ""} ${agent.role || ""}`.toLowerCase();

    let shirt = SHIRT_PALETTE[h % SHIRT_PALETTE.length];
    let hair = HAIR_PALETTE[(h >>> 4) % HAIR_PALETTE.length];
    let hairStyle = (h >>> 8) % 5; // 0 crop, 1 spiky, 2 bob, 3 puff, 4 beanie
    let skin = SKIN_PALETTE[(h >>> 12) % SKIN_PALETTE.length];
    let accessory = null; // 'glasses' | 'headphones' | 'tie' | 'headset'

    if (agent.parent_id === null || lower.includes("project manager") || lower.includes("lead")) {
      shirt = "#3b82f6";
      hairStyle = 0;
      hair = "#231a15";
      accessory = "tie";
    } else if (lower.includes("arch")) {
      shirt = "#a78bfa";
      accessory = "glasses";
      hairStyle = 2;
    } else if (lower.includes("back") || lower.includes("coder")) {
      shirt = "#34d399";
      accessory = "headphones";
      hairStyle = 1;
    } else if (lower.includes("research") || lower.includes("repo")) {
      shirt = "#fbbf24";
      accessory = "glasses";
      hairStyle = 3;
    } else if (lower.includes("qa") || lower.includes("test")) {
      shirt = "#f472b6";
      accessory = "headset";
      hairStyle = 4;
    }

    return { shirt, hair, hairStyle, skin, accessory, seed: h };
  }

  // Map agents to the 9 isometric desks (Lead at slot 0, subagents at slots 1..8)
  function recomputeSlots() {
    slotAssignments.clear();
    const used = new Set();
    const agents = state.agents;

    const rootIdx = agents.findIndex((a) => !a.parent_id);
    const ordered = [];
    if (rootIdx >= 0) {
      ordered.push({ agent: agents[rootIdx], preferLead: true });
    }
    agents.forEach((a, idx) => {
      if (idx !== rootIdx) ordered.push({ agent: a, preferLead: false });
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
      if (assigned === -1 && !used.has(0)) {
        assigned = 0;
      }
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
    for (const a of state.agents) {
      if (slotAssignments.get(a.id) === slotIndex) return a;
    }
    return null;
  }

  function getPendingPermissions(agentId) {
    return state.permissions.filter(
      (p) => p.status === "pending" && (!agentId || p.agent_id === agentId)
    );
  }

  function getEffectiveStatus(agent) {
    if (!agent) return "Empty";
    if (getPendingPermissions(agent.id).length > 0) return "Blocked";
    return agent.status || "Waiting";
  }

  // Particle bursts
  function spawnBurst(gx, gy, gz, color, count = 12, speed = 26) {
    const p = iso(gx, gy, gz);
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + Math.random() * 0.4;
      const spd = speed * (0.5 + Math.random() * 0.7);
      particles.push({
        x: p.x,
        y: p.y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 16,
        life: 0.6 + Math.random() * 0.55,
        maxLife: 1.15,
        color,
        size: Math.random() > 0.45 ? 2 : 1,
      });
    }
  }

  function triggerDeskFlash(agentId, color) {
    if (!agentId) return;
    deskFlashes.set(agentId, { color, alpha: 1.0, radius: 6 });
  }

  function burstForAgent(agentId, color, count = 14) {
    const idx = slotAssignments.get(agentId);
    if (idx === undefined) return;
    const slot = DESK_SLOTS[idx];
    spawnBurst(slot.gx, slot.gy - 0.1, 22, color, count, 28);
    triggerDeskFlash(agentId, color);
  }

  // Responsive canvas sizing with crisp nearest-neighbor scaling
  function resizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    displayCanvas.width = Math.round(w * dpr);
    displayCanvas.height = Math.round(h * dpr);
    displayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    displayCtx.imageSmoothingEnabled = false;

    const availTop = 44;
    const availH = Math.max(120, h - availTop - 10);
    const rawScale = Math.min(w / VW, availH / VH);
    // Prefer crisp integer scaling when space allows, otherwise clean fit
    const scale = rawScale >= 2 ? Math.floor(rawScale * 2) / 2 : rawScale;
    const drawW = Math.round(VW * scale);
    const drawH = Math.round(VH * scale);
    viewRect.w = drawW;
    viewRect.h = drawH;
    viewRect.scale = scale;
    viewRect.x = Math.round((w - drawW) / 2);
    viewRect.y = Math.round(availTop + (availH - drawH) / 2);
  }

  function screenToVirtual(clientX, clientY) {
    const rect = displayCanvas.getBoundingClientRect();
    return {
      x: (clientX - rect.left - viewRect.x) / viewRect.scale,
      y: (clientY - rect.top - viewRect.y) / viewRect.scale,
    };
  }

  // Draw backdrop & floating stars
  function drawBackdrop(t) {
    ctx.fillStyle = "#080c18";
    ctx.fillRect(0, 0, VW, VH);

    // Subtle vertical studio sky band behind the diorama
    const grad = ctx.createLinearGradient(0, 0, 0, VH);
    grad.addColorStop(0, "#0b1224");
    grad.addColorStop(0.55, "#0d1426");
    grad.addColorStop(1, "#060912");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, VW, VH);

    for (const s of bgStars) {
      const tw = 0.35 + 0.55 * (0.5 + 0.5 * Math.sin(t * 1.6 + s.phase));
      ctx.globalAlpha = tw * 0.5;
      pxRect(s.x, s.y, s.size, s.size, s.size > 1 ? "#a5b4fc" : "#64748b");
    }
    ctx.globalAlpha = 1;
  }

  // Draw cutaway room floor slab, warm oak tiles, slate utility strip & executive rug
  function drawFloor() {
    // Soft ambient shadow under the floating diorama slab
    drawPoly(
      [
        { x: iso(0, GRID).x, y: iso(0, GRID).y + SLAB_H + 8 },
        { x: iso(GRID, GRID).x, y: iso(GRID, GRID).y + SLAB_H + 12 },
        { x: iso(GRID, 0).x, y: iso(GRID, 0).y + SLAB_H + 8 },
        { x: iso(0, 0).x, y: iso(0, 0).y + SLAB_H + 4 },
      ],
      "rgba(0, 0, 0, 0.45)"
    );

    // Floor slab side edges (cutaway diorama base)
    const fLeft = iso(0, GRID);
    const fBot = iso(GRID, GRID);
    const fRight = iso(GRID, 0);
    drawPoly(
      [fLeft, fBot, { x: fBot.x, y: fBot.y + SLAB_H }, { x: fLeft.x, y: fLeft.y + SLAB_H }],
      "#151b2b",
      "#0d121f"
    );
    drawPoly(
      [fBot, fRight, { x: fRight.x, y: fRight.y + SLAB_H }, { x: fBot.x, y: fBot.y + SLAB_H }],
      "#101522",
      "#0a0e18"
    );

    // Accent strip along slab lip
    ctx.strokeStyle = "#2b3a5c";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(fLeft.x, fLeft.y + 2);
    ctx.lineTo(fBot.x, fBot.y + 2);
    ctx.lineTo(fRight.x, fRight.y + 2);
    ctx.stroke();

    // Floor tiles
    for (let gy = 0; gy < GRID; gy++) {
      for (let gx = 0; gx < GRID; gx++) {
        const isSlateZone =
          (gx >= 8 && gy <= 2) || // server rack corner
          (gx <= 1 && gy >= 6);   // coffee/watercooler strip
        let col;
        if (isSlateZone) {
          col = (gx + gy) % 2 === 0 ? "#242c3f" : "#1f2738";
        } else {
          // Warm dark oak plank checkerboard
          const v = (gx * 3 + gy * 7) % 4;
          col = v === 0 ? "#3c2f27" : v === 1 ? "#372b24" : v === 2 ? "#403229" : "#342821";
        }
        drawTileDiamond(gx, gy, 1, 1, col, "rgba(12, 10, 14, 0.25)");
      }
    }

    // Subtle floor data-bus conduit lines connecting server rack to work area
    ctx.strokeStyle = "rgba(56, 189, 248, 0.14)";
    ctx.lineWidth = 1;
    const c0 = iso(9.2, 1.5);
    const c1 = iso(9.2, 5.4);
    const c2 = iso(2.5, 5.4);
    const c3 = iso(2.5, 8.4);
    const c4 = iso(9.2, 8.4);
    ctx.beginPath();
    ctx.moveTo(c0.x, c0.y);
    ctx.lineTo(c1.x, c1.y);
    ctx.lineTo(c2.x, c2.y);
    ctx.moveTo(c1.x, c1.y);
    ctx.lineTo(c4.x, c4.y);
    ctx.lineTo(c3.x, c3.y);
    ctx.stroke();

    // Executive area rug under the Lead / PM desk
    drawTileDiamond(3.4, 1.2, 3.0, 2.2, "#24304d", "#3c4f7a");
    drawTileDiamond(3.65, 1.45, 2.5, 1.7, "#2c3a5c", "#d97706");
    drawTileDiamond(3.9, 1.7, 2.0, 1.2, "#25314f");
  }

  // Draw isometric back walls with wainscot, trim, night window, neon sign, clock & live whiteboard
  function drawWalls(t) {
    const cTop0 = iso(0, 0, WALL_H);
    const cTopL = iso(0, GRID, WALL_H);
    const cTopR = iso(GRID, 0, WALL_H);
    const cBot0 = iso(0, 0, 0);
    const cBotL = iso(0, GRID, 0);
    const cBotR = iso(GRID, 0, 0);

    // Left wall (gx = 0, along gy)
    drawPoly([cBotL, cBot0, cTop0, cTopL], "#1c2538", "#0e1422");
    // Right wall (gy = 0, along gx)
    drawPoly([cBot0, cBotR, cTopR, cTop0], "#161d2e", "#0e1422");

    // Wall thickness coping caps on top
    drawPoly(
      [cTopL, cTop0, { x: cTop0.x, y: cTop0.y - 4 }, { x: cTopL.x - 3, y: cTopL.y - 4 }],
      "#2d3b58",
      "#111827"
    );
    drawPoly(
      [cTop0, cTopR, { x: cTopR.x + 3, y: cTopR.y - 4 }, { x: cTop0.x, y: cTop0.y - 4 }],
      "#25314a",
      "#111827"
    );

    // Wainscoting & baseboard trim
    const wlBot = iso(0, GRID, 18);
    const wlTop = iso(0, 0, 18);
    drawPoly([cBotL, cBot0, wlTop, wlBot], "#161e30");
    drawPoly([cBot0, cBotR, iso(GRID, 0, 18), wlTop], "#121828");

    ctx.strokeStyle = "#2b3957";
    ctx.beginPath();
    ctx.moveTo(wlBot.x, wlBot.y);
    ctx.lineTo(wlTop.x, wlTop.y);
    ctx.lineTo(iso(GRID, 0, 18).x, iso(GRID, 0, 18).y);
    ctx.stroke();

    // Baseboard dark edge
    ctx.strokeStyle = "#0b101b";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cBotL.x, cBotL.y);
    ctx.lineTo(cBot0.x, cBot0.y);
    ctx.lineTo(cBotR.x, cBotR.y);
    ctx.stroke();
    ctx.lineWidth = 1;

    // Corner pillar vertical seam
    ctx.strokeStyle = "#0f1523";
    ctx.beginPath();
    ctx.moveTo(cBot0.x, cBot0.y);
    ctx.lineTo(cTop0.x, cTop0.y);
    ctx.stroke();

    drawNightWindow(t);
    drawNeonSign(t);
    drawWhiteboard();
    drawWallClock();
    drawFloorMoonlight();
  }

  function drawNightWindow(t) {
    const p1 = iso(0, 1.5, 56);
    const p2 = iso(0, 5.5, 56);
    const p3 = iso(0, 5.5, 22);
    const p4 = iso(0, 1.5, 22);

    // Outer dark frame
    drawPoly(
      [
        iso(0, 1.35, 58),
        iso(0, 5.65, 58),
        iso(0, 5.65, 20),
        iso(0, 1.35, 20),
      ],
      "#0f172a",
      "#3b4f78"
    );

    // Clip to glass parallelogram for night city skyline
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineTo(p3.x, p3.y);
    ctx.lineTo(p4.x, p4.y);
    ctx.closePath();
    ctx.clip();

    // Night sky gradient
    const sky = ctx.createLinearGradient(p2.x, p1.y, p1.x, p4.y);
    sky.addColorStop(0, "#0b1330");
    sky.addColorStop(0.55, "#172554");
    sky.addColorStop(1, "#1e3a5f");
    ctx.fillStyle = sky;
    ctx.fillRect(p2.x - 4, p1.y - 4, p1.x - p2.x + 8, p3.y - p1.y + 8);

    // Crescent moon
    const moon = iso(0, 2.3, 47);
    pxRect(moon.x, moon.y, 6, 6, "#fef08a");
    pxRect(moon.x + 2, moon.y + 1, 4, 4, "#101b3f");

    // Twinkling stars inside window
    for (let i = 0; i < 12; i++) {
      const sy = 2.0 + ((i * 0.37) % 3.1);
      const sz = 42 + ((i * 7) % 13);
      const sp = iso(0, sy, sz);
      if (Math.sin(t * 2.2 + i * 1.9) > -0.2) {
        pxRect(sp.x, sp.y, 1, 1, "#e2e8f0");
      }
    }

    // Pixel skyscraper silhouettes along the window
    const buildings = [
      { y: 1.5, w: 0.65, h: 16, col: "#0c152d" },
      { y: 2.1, w: 0.8, h: 24, col: "#0a1126" },
      { y: 2.85, w: 0.55, h: 14, col: "#0f1c38" },
      { y: 3.35, w: 0.9, h: 27, col: "#0b142a" },
      { y: 4.15, w: 0.7, h: 19, col: "#101b36" },
      { y: 4.75, w: 0.85, h: 22, col: "#0a1224" },
    ];
    for (let bi = 0; bi < buildings.length; bi++) {
      const b = buildings[bi];
      const bp = [
        iso(0, b.y, 20),
        iso(0, b.y + b.w, 20),
        iso(0, b.y + b.w, 20 + b.h),
        iso(0, b.y, 20 + b.h),
      ];
      drawPoly(bp, b.col);

      // Tiny lit skyscraper windows
      for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 2; col++) {
          const on = (bi * 7 + row * 3 + col * 5) % 3 !== 0;
          if (!on) continue;
          const wy = b.y + 0.14 + col * 0.28;
          const wz = 24 + row * 5;
          if (wz > 19 + b.h) continue;
          const wp = iso(0, wy, wz);
          const color =
            (bi + row) % 4 === 0
              ? "#38bdf8"
              : (bi + col) % 3 === 0
              ? "#fde68a"
              : "#93c5fd";
          pxRect(wp.x, wp.y, 2, 2, color);
        }
      }
    }

    // Subtle moving aviation beacon above tallest tower
    const beaconX = p2.x + ((t * 9) % Math.max(10, p1.x - p2.x + 12));
    if (Math.sin(t * 5) > 0.1) {
      pxRect(beaconX, p1.y + 12, 2, 1, "#f87171");
    }

    // Subtle glass reflection diagonal
    ctx.strokeStyle = "rgba(186, 230, 253, 0.12)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(p1.x - 10, p1.y + 2);
    ctx.lineTo(p4.x + 2, p4.y - 2);
    ctx.stroke();
    ctx.lineWidth = 1;

    ctx.restore();

    // Window mullions & sill
    const mTop = iso(0, 3.5, 56);
    const mBot = iso(0, 3.5, 22);
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(mTop.x, mTop.y);
    ctx.lineTo(mBot.x, mBot.y);
    ctx.moveTo(iso(0, 1.5, 39).x, iso(0, 1.5, 39).y);
    ctx.lineTo(iso(0, 5.5, 39).x, iso(0, 5.5, 39).y);
    ctx.stroke();
    ctx.lineWidth = 1;

    // Window sill ledge protruding slightly inward
    drawIsoBox(0, 1.35, 19, 0.25, 4.3, 2, "#3b4f78", "#1e293b", "#0f172a");
  }

  function drawFloorMoonlight() {
    const a = iso(0.15, 1.6);
    const b = iso(0.15, 5.4);
    const c = iso(3.4, 5.8);
    const d = iso(3.4, 2.1);
    drawPoly([a, b, c, d], "rgba(56, 189, 248, 0.055)");
  }

  function drawNeonSign(t) {
    // Cozy glowing pixel sign on left wall above coffee station
    const sTop = iso(0, 6.7, 50);
    const sBot = iso(0, 8.6, 50);
    const sBotL = iso(0, 8.6, 36);
    const sTopL = iso(0, 6.7, 36);
    drawPoly([sTop, sBot, sBotL, sTopL], "#0e1526", "#2a3958");

    const glow = 0.72 + 0.28 * Math.sin(t * 2.4);
    const mid = iso(0, 7.65, 43);
    ctx.save();
    ctx.globalAlpha = glow;
    // Tiny cyan neon `</>` glyphs
    pxRect(mid.x - 5, mid.y - 2, 2, 1, "#38bdf8");
    pxRect(mid.x - 7, mid.y, 2, 1, "#38bdf8");
    pxRect(mid.x - 5, mid.y + 2, 2, 1, "#38bdf8");
    pxRect(mid.x - 1, mid.y - 3, 1, 7, "#34d399");
    pxRect(mid.x + 3, mid.y - 2, 2, 1, "#38bdf8");
    pxRect(mid.x + 5, mid.y, 2, 1, "#38bdf8");
    pxRect(mid.x + 3, mid.y + 2, 2, 1, "#38bdf8");
    ctx.restore();
  }

  function drawWhiteboard() {
    // Right wall (gy = 0), spanning gx = 1.6 .. 6.2, gz = 26 .. 58
    const p1 = iso(1.6, 0, 58);
    const p2 = iso(6.2, 0, 58);
    const p3 = iso(6.2, 0, 26);
    const p4 = iso(1.6, 0, 26);

    const isHover = state.hoveredTarget?.type === "whiteboard";
    // Frame
    drawPoly(
      [
        iso(1.48, 0, 59.5),
        iso(6.32, 0, 59.5),
        iso(6.32, 0, 24.5),
        iso(1.48, 0, 24.5),
      ],
      "#334155",
      isHover ? "#38bdf8" : "#64748b"
    );
    // Board surface
    drawPoly([p1, p2, p3, p4], "#dce5f2", "#94a3b8");

    // Marker tray
    drawIsoBox(1.8, 0, 23.5, 4.1, 0.25, 1.5, "#64748b", "#334155", "#1e293b");

    // Dynamic miniature whiteboard content mapped onto isometric wall coordinates
    const projName = (state.projectDir || "Multi-AgentUI")
      .replace(/\\/g, "/")
      .split("/")
      .filter(Boolean)
      .pop() || "MissionHQ";
    const shortProj = projName.slice(0, 12);

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineTo(p3.x, p3.y);
    ctx.lineTo(p4.x, p4.y);
    ctx.closePath();
    ctx.clip();

    // Header text skewed gently along right-wall slope (dy/dx = +0.5)
    ctx.save();
    ctx.translate(p1.x + 4, p1.y + 8);
    ctx.transform(1, 0.5, 0, 1, 0, 0);
    ctx.fillStyle = "#1e293b";
    ctx.font = "bold 7px monospace";
    ctx.fillText(shortProj, 0, 0);

    // Status bars for live agent counts
    const counts = getCounts();
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 4, 58, 1);

    // Mini architecture node diagram (PM -> 4 subagents)
    ctx.fillStyle = "#2563eb";
    ctx.fillRect(24, 8, 10, 5);
    ctx.strokeStyle = "#475569";
    ctx.lineWidth = 1;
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

    const subColors = ["#7c3aed", "#059669", "#d97706", "#db2777"];
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = i < Math.max(0, state.agents.length - 1) ? subColors[i] : "#94a3b8";
      ctx.fillRect(2 + i * 15, 19, 8, 4);
    }

    // Bottom live count readout dots
    ctx.fillStyle = "#10b981";
    ctx.fillRect(0, 26, 4, 4);
    ctx.fillStyle = "#0f172a";
    ctx.font = "bold 6px monospace";
    ctx.fillText(`R:${counts.running}`, 6, 30);

    ctx.fillStyle = counts.blocked > 0 ? "#dc2626" : "#64748b";
    ctx.fillRect(24, 26, 4, 4);
    ctx.fillStyle = counts.blocked > 0 ? "#b91c1c" : "#334155";
    ctx.fillText(`B:${counts.blocked}`, 30, 30);

    ctx.fillStyle = "#0284c7";
    ctx.fillRect(46, 26, 4, 4);
    ctx.fillStyle = "#334155";
    ctx.fillText(`${counts.total}`, 52, 30);

    ctx.restore();
    ctx.restore();
  }

  function drawWallClock() {
    const c = iso(7.35, 0, 48);
    // Isometric oval-ish pixel clock
    drawPoly(
      [
        { x: c.x - 5, y: c.y - 6 },
        { x: c.x + 5, y: c.y - 1 },
        { x: c.x + 5, y: c.y + 9 },
        { x: c.x - 5, y: c.y + 4 },
      ],
      "#0f172a",
      "#64748b"
    );
    drawPoly(
      [
        { x: c.x - 3, y: c.y - 4 },
        { x: c.x + 3, y: c.y - 1 },
        { x: c.x + 3, y: c.y + 7 },
        { x: c.x - 3, y: c.y + 4 },
      ],
      "#e2e8f0"
    );
    const now = new Date();
    const secA = (now.getSeconds() / 60) * Math.PI * 2 - Math.PI / 2;
    const minA = (now.getMinutes() / 60) * Math.PI * 2 - Math.PI / 2;
    const mx = c.x;
    const my = c.y + 1;
    ctx.strokeStyle = "#0f172a";
    ctx.beginPath();
    ctx.moveTo(mx, my);
    ctx.lineTo(Math.round(mx + Math.cos(minA) * 2.5), Math.round(my + Math.sin(minA) * 2.5));
    ctx.stroke();
    ctx.strokeStyle = "#ef4444";
    ctx.beginPath();
    ctx.moveTo(mx, my);
    ctx.lineTo(Math.round(mx + Math.cos(secA) * 3), Math.round(my + Math.sin(secA) * 3));
    ctx.stroke();
  }

  // Potted Pixel Plant
  function drawPlant(gx, gy, scale = 1) {
    const p = iso(gx, gy, 0);
    // Floor shadow
    drawTileDiamond(gx - 0.25, gy - 0.25, 0.7, 0.7, "rgba(0,0,0,0.28)");
    // Terracotta pot
    drawIsoBox(gx - 0.18, gy - 0.18, 0, 0.45 * scale, 0.45 * scale, 9 * scale, "#9a5b3c", "#7c452b", "#5c321e");
    // Soil
    drawTileDiamond(gx - 0.12, gy - 0.12, 0.33 * scale, 0.33 * scale, "#3a2417");
    // Pixel leaves cluster
    const lx = p.x;
    const ly = p.y - Math.round(11 * scale);
    const s = Math.max(1, Math.round(scale));
    pxRect(lx - 4 * s, ly - 5 * s, 9 * s, 6 * s, "#166534");
    pxRect(lx - 6 * s, ly - 2 * s, 5 * s, 4 * s, "#15803d");
    pxRect(lx + 2 * s, ly - 4 * s, 5 * s, 5 * s, "#22c55e");
    pxRect(lx - 3 * s, ly - 8 * s, 5 * s, 5 * s, "#16a34a");
    pxRect(lx - 1 * s, ly - 10 * s, 3 * s, 4 * s, "#4ade80");
    pxRect(lx + 1 * s, ly - 7 * s, 2 * s, 2 * s, "#86efac");
  }

  // Coffee Station + animated steam
  function drawCoffeeStation(gx, gy, t) {
    // Counter cabinet
    drawIsoBox(gx, gy, 0, 0.85, 1.4, 14, "#4b382e", "#2d2420", "#1f1916", "#111014");
    // Countertop rim
    drawIsoBox(gx - 0.04, gy - 0.04, 14, 0.92, 1.48, 2, "#64748b", "#334155", "#1e293b");
    // Espresso machine body
    drawIsoBox(gx + 0.15, gy + 0.25, 16, 0.5, 0.55, 11, "#94a3b8", "#334155", "#0f172a");
    // Glowing power LED
    const mp = iso(gx + 0.65, gy + 0.45, 22);
    pxRect(mp.x - 1, mp.y, 2, 2, Math.sin(t * 2) > 0 ? "#34d399" : "#f59e0b");
    // Tiny ceramic coffee mugs
    const mug = iso(gx + 0.4, gy + 1.0, 16);
    pxRect(mug.x - 2, mug.y - 3, 4, 4, "#e2e8f0");
    pxRect(mug.x - 1, mug.y - 3, 2, 1, "#78350f");

    // Emit gentle steam puffs
    if (Math.random() < 0.12 && steamPuffs.length < 14) {
      steamPuffs.push({
        x: mug.x + (Math.random() - 0.5) * 3,
        y: mug.y - 5,
        vy: 8 + Math.random() * 5,
        life: 0.9 + Math.random() * 0.6,
        maxLife: 1.5,
      });
    }
  }

  // Watercooler with blue jug & occasional bubble
  function drawWatercooler(gx, gy, t) {
    // Base unit
    drawIsoBox(gx, gy, 0, 0.62, 0.62, 16, "#e2e8f0", "#cbd5e1", "#94a3b8", "#334155");
    // Dispenser recess
    const sp = iso(gx + 0.62, gy + 0.32, 10);
    pxRect(sp.x - 2, sp.y - 2, 3, 4, "#1e293b");
    pxRect(sp.x - 2, sp.y - 2, 1, 1, "#38bdf8");
    pxRect(sp.x, sp.y - 2, 1, 1, "#f87171");
    // Translucent water jug on top
    drawIsoBox(gx + 0.08, gy + 0.08, 16, 0.46, 0.46, 11, "#7dd3fc", "#38bdf8", "#0284c7", "#0369a1");
    // Rising pixel bubble inside jug
    const bub = iso(gx + 0.32, gy + 0.32, 17 + ((t * 7) % 9));
    pxRect(bub.x, bub.y, 1, 1, "#e0f2fe");
  }

  // Live Server Rack whose 6 LEDs reflect /api/pool
  function drawServerRack(gx, gy, t) {
    const isHover = state.hoveredTarget?.type === "server";
    // Floor subtle glow from rack
    const anyOnline = POOL_KEYS.some((k) => state.pool?.[k]?.status === "online");
    drawTileDiamond(
      gx - 0.3,
      gy - 0.1,
      1.6,
      1.4,
      anyOnline ? "rgba(52, 211, 153, 0.12)" : "rgba(56, 189, 248, 0.08)"
    );

    // Tall cabinet
    drawIsoBox(
      gx,
      gy,
      0,
      1.15,
      0.95,
      46,
      "#29354d",
      "#171f33",
      "#0d1322",
      isHover ? "#38bdf8" : "#090d16"
    );

    // Top fan grill
    drawTileDiamond(gx + 0.15, gy + 0.15, 0.85, 0.65, "#111827", "#334155");

    // Front glass panel (facing SW, constant gy+0.95)
    const p1 = iso(gx + 0.1, gy + 0.95, 42);
    const p2 = iso(gx + 1.05, gy + 0.95, 42);
    const p3 = iso(gx + 1.05, gy + 0.95, 4);
    const p4 = iso(gx + 0.1, gy + 0.95, 4);
    drawPoly([p1, p2, p3, p4], "#070b14", "#2a3858");

    // 12 live Pool LED rows inside the glass door
    for (let i = 0; i < POOL_KEYS.length; i++) {
      const key = POOL_KEYS[i];
      const info = state.pool?.[key];
      const st = info?.status || "unconfigured";
      const z = 40 - i * 3;

      // Blade divider line
      const bl = iso(gx + 0.14, gy + 0.96, z - 1);
      const br = iso(gx + 1.01, gy + 0.96, z - 1);
      ctx.strokeStyle = "#1a2338";
      ctx.beginPath();
      ctx.moveTo(bl.x, bl.y);
      ctx.lineTo(br.x, br.y);
      ctx.stroke();

      // Status LED color
      let led = "#475569";
      if (st === "online") {
        const blink = Math.sin(t * (3.5 + i * 0.7) + i) > -0.35;
        led = blink ? "#34d399" : "#065f46";
      } else if (st === "configured") {
        led = "#38bdf8";
      } else if (st === "offline") {
        led = Math.sin(t * 2 + i) > 0 ? "#f87171" : "#7f1d1d";
      } else {
        led = "#64748b";
      }

      const l1 = iso(gx + 0.24, gy + 0.97, z);
      const l2 = iso(gx + 0.4, gy + 0.97, z);
      const l3 = iso(gx + 0.62, gy + 0.97, z);
      pxRect(l1.x, l1.y, 2, 2, led);
      pxRect(l2.x, l2.y, 2, 2, st === "online" ? "#22d3ee" : "#1e293b");
      // Tiny activity flicker bar
      if (st === "online") {
        const barW = 2 + Math.floor((Math.sin(t * 9 + i * 2.1) * 0.5 + 0.5) * 4);
        pxRect(l3.x, l3.y, barW, 1, "#6ee7b7");
      } else {
        pxRect(l3.x, l3.y, 4, 1, "#1e293b");
      }
    }
  }

  // Draw one isometric workstation (desk + chair + character + monitors + lamp + aura)
  function drawWorkstation(slotIndex, t) {
    const slot = DESK_SLOTS[slotIndex];
    const agent = getAgentAtSlot(slotIndex);
    const occupied = Boolean(agent);
    const status = getEffectiveStatus(agent);
    const isSelected = occupied && state.selectedAgentId === agent.id;
    const isHover =
      state.hoveredTarget?.type === "desk" &&
      state.hoveredTarget.slotIndex === slotIndex;

    const gx = slot.gx;
    const gy = slot.gy;
    const dw = slot.isLead ? 1.85 : 1.55;
    const dd = slot.isLead ? 0.85 : 0.75;
    const deskX = gx - dw / 2;
    const deskY = gy - 0.1;

    // 1) Floor aura ring / selection / hover highlight
    if (occupied) {
      let aura = null;
      if (status === "Running") {
        const p = 0.16 + 0.08 * Math.sin(t * 4);
        aura = `rgba(52, 211, 153, ${p.toFixed(3)})`;
      } else if (status === "Blocked") {
        const p = 0.25 + 0.22 * Math.abs(Math.sin(t * 6.5));
        aura = `rgba(248, 113, 113, ${p.toFixed(3)})`;
      } else if (status === "Waiting") {
        aura = "rgba(56, 189, 248, 0.10)";
      } else if (status === "Completed") {
        aura = "rgba(74, 222, 128, 0.15)";
      }
      if (aura) {
        drawTileDiamond(deskX - 0.2, deskY - 0.85, dw + 0.4, dd + 1.1, aura);
      }
    }

    if (isSelected || isHover) {
      drawTileDiamond(
        deskX - 0.22,
        deskY - 0.86,
        dw + 0.44,
        dd + 1.12,
        isSelected ? "rgba(56, 189, 248, 0.14)" : "rgba(255, 255, 255, 0.06)",
        isSelected ? "#38bdf8" : "#94a3b8"
      );
    }

    // Event flash ring
    if (occupied && deskFlashes.has(agent.id)) {
      const fl = deskFlashes.get(agent.id);
      ctx.save();
      ctx.globalAlpha = Math.max(0, fl.alpha * 0.7);
      const cp = iso(gx, gy - 0.15, 1);
      ctx.strokeStyle = fl.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(cp.x, cp.y, fl.radius * 1.4, fl.radius * 0.7, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 2) Swivel chair behind desk (pushed slightly in if empty)
    const chairY = occupied ? deskY - 0.56 : deskY - 0.42;
    const chairCol = occupied
      ? slot.isLead
        ? "#5b21b6"
        : "#2f3c59"
      : "#1f2738";
    const chairPos = iso(gx, chairY, 0);
    // Chair caster star base
    pxRect(chairPos.x - 5, chairPos.y - 1, 10, 2, "#0f172a");
    pxRect(chairPos.x - 1, chairPos.y - 4, 2, 4, "#334155");
    // Seat cushion
    drawIsoBox(gx - 0.28, chairY - 0.22, 4, 0.56, 0.48, 3, chairCol, "#1e293b", "#111827");
    // Chair backrest
    drawIsoBox(gx - 0.26, chairY - 0.26, 7, 0.52, 0.14, 11, chairCol, "#1e293b", "#0f172a");

    // 3) Seated pixel character (facing SE toward desk & viewer)
    if (occupied) {
      drawCharacter(agent, gx, chairY + 0.04, status, t, slot.isLead);
    }

    // 4) Desk legs + tabletop
    const legCol = "#182032";
    const l1 = iso(deskX + 0.08, deskY + 0.08, 0);
    const l2 = iso(deskX + dw - 0.16, deskY + 0.08, 0);
    const l3 = iso(deskX + 0.08, deskY + dd - 0.14, 0);
    const l4 = iso(deskX + dw - 0.16, deskY + dd - 0.14, 0);
    pxRect(l1.x - 1, l1.y - 11, 2, 11, legCol);
    pxRect(l2.x - 1, l2.y - 11, 2, 11, legCol);
    pxRect(l3.x - 1, l3.y - 11, 2, 11, legCol);
    pxRect(l4.x - 1, l4.y - 11, 2, 11, legCol);

    const topCol = occupied
      ? slot.isLead
        ? "#6b4730"
        : "#5c4334"
      : "#2a2832";
    const sideL = occupied ? (slot.isLead ? "#4a3020" : "#3f2e24") : "#1e1d26";
    const sideR = occupied ? (slot.isLead ? "#382418" : "#2f221b") : "#17161e";
    drawIsoBox(deskX, deskY, 10, dw, dd, 3, topCol, sideL, sideR, "#12101a");

    // 5) Keyboard & mouse on desk
    const kp = iso(gx - 0.05, deskY + 0.24, 13);
    pxRect(kp.x - 5, kp.y - 1, 10, 3, occupied ? "#1e293b" : "#151924");
    if (occupied) {
      pxRect(kp.x - 4, kp.y - 1, 8, 1, status === "Running" ? "#67e8f9" : "#475569");
    }
    pxRect(kp.x + 7, kp.y, 2, 2, "#334155");

    // Animated hands tapping on keyboard when Running
    if (occupied && status === "Running") {
      const look = getCharacterLook(agent);
      const tapL = Math.sin(t * 24 + look.seed) > 0 ? 0 : 1;
      const tapR = Math.sin(t * 24 + look.seed + 2.2) > 0 ? 0 : 1;
      pxRect(kp.x - 3, kp.y - 2 - tapL, 2, 2, look.skin);
      pxRect(kp.x + 2, kp.y - 2 - tapR, 2, 2, look.skin);
    }

    // 6) Desk Lamp (left corner of desk)
    const lampBase = iso(deskX + 0.16, deskY + 0.22, 13);
    pxRect(lampBase.x - 2, lampBase.y - 1, 4, 2, "#475569");
    pxRect(lampBase.x - 1, lampBase.y - 8, 1, 7, "#64748b");
    pxRect(lampBase.x - 1, lampBase.y - 9, 5, 2, occupied ? "#fbbf24" : "#334155");
    if (occupied) {
      // Warm amber bulb glow cone
      pxRect(lampBase.x + 1, lampBase.y - 7, 2, 2, "#fef08a");
      ctx.save();
      ctx.globalAlpha = 0.12;
      ctx.fillStyle = status === "Blocked" ? "#f87171" : "#fbbf24";
      ctx.beginPath();
      ctx.moveTo(lampBase.x + 2, lampBase.y - 6);
      ctx.lineTo(lampBase.x - 4, lampBase.y + 4);
      ctx.lineTo(lampBase.x + 11, lampBase.y + 4);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // 7) Dual Angled Monitors on desk
    drawMonitorPair(deskX, deskY, dw, dd, occupied, status, t, slot.isLead, agent?.id);

    // 8) Tiny Executive golden plaque for Lead desk
    if (slot.isLead) {
      const pl = iso(deskX + dw - 0.35, deskY + dd - 0.12, 13);
      pxRect(pl.x - 3, pl.y - 2, 6, 3, "#f59e0b");
      pxRect(pl.x - 2, pl.y - 1, 4, 1, "#fef08a");
    }
  }

  function drawMonitorPair(deskX, deskY, dw, dd, occupied, status, t, isLead, agentId) {
    // Draw two crisp front-angled mini monitors separated cleanly so both scrolling code screens read clearly
    const m1 = iso(deskX + dw * 0.27, deskY + dd * 0.78, 13);
    const m2 = iso(deskX + dw * 0.80, deskY + dd * 0.62, 13);

    drawSingleMonitor(m1.x, m1.y, isLead ? 10 : 9, isLead ? 8 : 7, occupied, status, t, agentId, 0);
    drawSingleMonitor(m2.x, m2.y, isLead ? 10 : 9, isLead ? 8 : 7, occupied, status, t + 1.3, agentId, 1);
  }

  function drawSingleMonitor(x, y, w, h, occupied, status, t, agentId, idx) {
    const mx = Math.round(x - w / 2);
    const my = Math.round(y - h - 2);
    // Stand
    pxRect(Math.round(x - 1), y - 2, 2, 3, "#334155");
    pxRect(Math.round(x - 3), y, 6, 1, "#1e293b");
    // Bezel
    pxRect(mx - 1, my - 1, w + 2, h + 2, "#0f172a");
    // Screen border highlight
    let bezelGlow = "#1e293b";
    let screenBg = "#0c111d";
    if (occupied) {
      if (status === "Running") {
        bezelGlow = "#0e7490";
        screenBg = "#041c2c";
      } else if (status === "Blocked") {
        const pulse = Math.sin(t * 7) > 0;
        bezelGlow = pulse ? "#ef4444" : "#7f1d1d";
        screenBg = pulse ? "#3f0c0c" : "#220606";
      } else if (status === "Waiting") {
        bezelGlow = "#1d4ed8";
        screenBg = "#0b1933";
      } else if (status === "Completed") {
        bezelGlow = "#16a34a";
        screenBg = "#072617";
      }
    }
    pxRect(mx - 1, my - 1, w + 2, 1, bezelGlow);
    pxRect(mx, my, w, h, screenBg);

    if (!occupied) {
      // Subtle diagonal glass glint on darkened empty screen
      pxRect(mx + 1, my + 1, 2, 1, "#1f2937");
      pxRect(mx + 2, my + 2, 1, 1, "#1f2937");
      return;
    }

    if (status === "Running") {
      // Animated scrolling pixel code lines!
      const scroll = Math.floor(t * 6) % 8;
      const lineColors = ["#34d399", "#38bdf8", "#a78bfa", "#e2e8f0", "#fbbf24"];
      const seed = hashStr(agentId || "a") + idx * 13;
      for (let row = 0; row < h - 1; row += 2) {
        const lIdx = (row + scroll + seed) % 9;
        const len = 2 + ((lIdx * 5 + idx * 3) % (w - 3));
        const col = lineColors[(lIdx + seed) % lineColors.length];
        pxRect(mx + 1, my + 1 + row, len, 1, col);
      }
      // Subtle monitor screen glow halo
      ctx.save();
      ctx.globalAlpha = 0.12;
      pxRect(mx - 3, my - 2, w + 6, h + 4, "#38bdf8");
      ctx.restore();
    } else if (status === "Waiting") {
      // Idle soft header + blinking prompt cursor
      pxRect(mx + 1, my + 1, w - 3, 1, "#60a5fa");
      pxRect(mx + 1, my + 3, Math.max(2, w - 5), 1, "#3b82f6");
      if (Math.sin(t * 3.5 + idx) > 0) {
        pxRect(mx + 1, my + h - 2, 2, 1, "#93c5fd");
      }
    } else if (status === "Blocked") {
      // Warning red alert bars & exclamation dot
      pxRect(mx + 1, my + 1, w - 2, 1, "#f87171");
      pxRect(mx + Math.floor(w / 2), my + 2, 1, 2, "#fde047");
      pxRect(mx + Math.floor(w / 2), my + 5, 1, 1, "#fde047");
      ctx.save();
      ctx.globalAlpha = 0.18 + 0.14 * Math.abs(Math.sin(t * 7));
      pxRect(mx - 4, my - 3, w + 8, h + 6, "#ef4444");
      ctx.restore();
    } else if (status === "Completed") {
      // Crisp tiny green checkmark
      const cx = mx + Math.floor(w / 2);
      const cy = my + Math.floor(h / 2);
      pxRect(cx - 2, cy, 1, 1, "#4ade80");
      pxRect(cx - 1, cy + 1, 1, 1, "#4ade80");
      pxRect(cx, cy, 1, 1, "#4ade80");
      pxRect(cx + 1, cy - 1, 1, 1, "#4ade80");
      pxRect(cx + 2, cy - 2, 1, 1, "#86efac");
    }
  }

  function drawCharacter(agent, gx, gy, status, t, isLead) {
    const look = getCharacterLook(agent);
    const p = iso(gx, gy, 0);
    const phase = (look.seed % 100) / 10;

    // Breathing / typing subtle bob
    let bob = 0;
    if (status === "Running") {
      bob = Math.sin(t * 14 + phase) > 0.4 ? -1 : 0;
    } else {
      bob = Math.sin(t * 2.4 + phase) > 0.35 ? -1 : 0;
    }

    const cx = p.x;
    const baseY = p.y - 7 + bob;

    // Torso / hoodie
    pxRect(cx - 4, baseY - 7, 8, 8, look.shirt);
    // Hoodie shadow right edge
    pxRect(cx + 2, baseY - 7, 2, 8, "rgba(0,0,0,0.22)");
    // Collar / Lead tie
    pxRect(cx - 2, baseY - 7, 4, 2, "rgba(255,255,255,0.18)");
    if (look.accessory === "tie" || isLead) {
      pxRect(cx, baseY - 6, 1, 4, "#fbbf24");
    }

    // Shoulders & coffee sip animation during Waiting
    const sipping =
      status === "Waiting" && Math.sin(t * 0.9 + phase) > 0.72;
    if (sipping) {
      pxRect(cx + 3, baseY - 9, 3, 2, look.skin);
      pxRect(cx + 2, baseY - 11, 3, 3, "#f8fafc");
      pxRect(cx + 2, baseY - 11, 3, 1, "#78350f");
    }

    // Head
    const hx = cx - 4;
    const hy = baseY - 16;
    pxRect(hx, hy, 8, 8, look.skin);
    // Subtle cheek warmth on happy Completed
    if (status === "Completed") {
      pxRect(hx + 1, hy + 5, 1, 1, "#f87171");
      pxRect(hx + 6, hy + 5, 1, 1, "#f87171");
    }

    // Eyes with natural blinking
    const blinking = Math.sin(t * 1.1 + phase * 3) > 0.96;
    if (status === "Completed") {
      // Happy ^ ^ eyes
      pxRect(hx + 1, hy + 3, 2, 1, "#1e1b24");
      pxRect(hx + 5, hy + 3, 2, 1, "#1e1b24");
    } else if (blinking) {
      pxRect(hx + 2, hy + 4, 1, 1, "#1e1b24");
      pxRect(hx + 5, hy + 4, 1, 1, "#1e1b24");
    } else {
      pxRect(hx + 2, hy + 3, 1, 2, "#111827");
      pxRect(hx + 5, hy + 3, 1, 2, "#111827");
    }

    // Glasses / Headset / Headphones
    if (look.accessory === "glasses") {
      pxRect(hx + 1, hy + 3, 3, 2, "rgba(56, 189, 248, 0.35)");
      pxRect(hx + 4, hy + 3, 1, 1, "#334155");
      pxRect(hx + 5, hy + 3, 3, 2, "rgba(56, 189, 248, 0.35)");
    } else if (look.accessory === "headphones") {
      pxRect(hx - 1, hy - 1, 10, 2, "#1e293b");
      pxRect(hx - 1, hy + 2, 1, 4, "#38bdf8");
      pxRect(hx + 8, hy + 2, 1, 4, "#38bdf8");
    } else if (look.accessory === "headset") {
      pxRect(hx - 1, hy + 2, 1, 3, "#f472b6");
      pxRect(hx - 1, hy + 5, 4, 1, "#94a3b8");
    }

    // Hairstyles
    if (look.hairStyle === 0) {
      // Short crop
      pxRect(hx, hy - 1, 8, 3, look.hair);
      pxRect(hx, hy, 1, 3, look.hair);
      pxRect(hx + 7, hy, 1, 2, look.hair);
    } else if (look.hairStyle === 1) {
      // Spiky swept
      pxRect(hx - 1, hy - 1, 9, 3, look.hair);
      pxRect(hx + 1, hy - 3, 3, 2, look.hair);
      pxRect(hx + 5, hy - 2, 2, 1, look.hair);
    } else if (look.hairStyle === 2) {
      // Bob / long
      pxRect(hx - 1, hy - 1, 10, 3, look.hair);
      pxRect(hx - 1, hy + 1, 2, 7, look.hair);
      pxRect(hx + 7, hy + 1, 2, 6, look.hair);
    } else if (look.hairStyle === 3) {
      // Curly puff
      pxRect(hx - 1, hy - 2, 10, 4, look.hair);
      pxRect(hx, hy - 3, 8, 1, look.hair);
      pxRect(hx - 1, hy + 1, 1, 2, look.hair);
      pxRect(hx + 8, hy + 1, 1, 2, look.hair);
    } else {
      // Beanie hat
      pxRect(hx - 1, hy - 2, 10, 4, "#0ea5e9");
      pxRect(hx, hy - 3, 8, 1, "#38bdf8");
      pxRect(hx - 1, hy + 1, 10, 1, "#0369a1");
    }
  }

  // Draw floating pixel speech bubbles, status badges, and desk nameplates on top of scene
  function drawDeskOverlays(t) {
    ctx.font = "bold 6px monospace";
    ctx.textBaseline = "middle";

    for (let i = 0; i < DESK_SLOTS.length; i++) {
      const slot = DESK_SLOTS[i];
      const agent = getAgentAtSlot(i);
      const p = iso(slot.gx, slot.gy, 0);

      if (!agent) {
        // Subtle darkened empty desk label on hover
        if (
          state.hoveredTarget?.type === "desk" &&
          state.hoveredTarget.slotIndex === i
        ) {
          drawPixelTag(p.x, p.y + 8, "EMPTY", "#1e293b", "#475569", "#94a3b8");
        }
        continue;
      }

      const status = getEffectiveStatus(agent);
      const nameRaw = agent.name || agent.role || agent.id || "Agent";
      const shortName =
        nameRaw.length > 10 ? nameRaw.slice(0, 9) + "…" : nameRaw;

      // Desk nameplate underneath front edge
      const plateBorder =
        status === "Blocked"
          ? "#f87171"
          : status === "Running"
          ? "#34d399"
          : status === "Completed"
          ? "#4ade80"
          : slot.isLead
          ? "#fbbf24"
          : "#3b4f78";
      drawPixelTag(
        p.x,
        p.y + 7,
        shortName,
        "rgba(10, 14, 26, 0.88)",
        plateBorder,
        "#e2e8f0"
      );

      // Floating status bubble above character head
      const bubbleY = p.y - 36 + Math.round(Math.sin(t * 3 + i) * 1.2);
      if (status === "Running") {
        const tool = agent.last_tool
          ? String(agent.last_tool).slice(0, 8)
          : "RUN";
        drawSpeechBubble(p.x, bubbleY, tool, "#072b2a", "#34d399", "#a7f3d0");
      } else if (status === "Blocked") {
        const bounce = Math.abs(Math.sin(t * 6.5)) * 4;
        const blink = Math.sin(t * 8) > 0;
        drawSpeechBubble(
          p.x,
          p.y - 37 - bounce,
          "PERM?",
          blink ? "#7f1d1d" : "#450a0a",
          blink ? "#fbbf24" : "#f87171",
          "#fef08a"
        );
        // Flashing red `!` triangle badge right above bubble
        pxRect(p.x - 4, p.y - 54 - bounce, 8, 9, blink ? "#ef4444" : "#f59e0b");
        pxRect(p.x - 3, p.y - 53 - bounce, 6, 7, "#991b1b");
        pxRect(p.x, p.y - 52 - bounce, 1, 3, "#fef08a");
        pxRect(p.x, p.y - 48 - bounce, 1, 1, "#fef08a");
      } else if (status === "Waiting") {
        const dots = ".".repeat(1 + (Math.floor(t * 2.2 + i) % 3));
        drawSpeechBubble(p.x, bubbleY, dots, "#0f1e38", "#38bdf8", "#bae6fd");
      } else if (status === "Completed") {
        drawSpeechBubble(p.x, bubbleY, "✓ OK", "#052e16", "#4ade80", "#bbf7d0");
        // Gentle happy sparkle particles around completed desk
        if (Math.random() < 0.035) {
          spawnBurst(slot.gx, slot.gy - 0.1, 20, "#4ade80", 2, 14);
        }
      }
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
    ctx.textAlign = "center";
    ctx.fillText(text, Math.round(cx), Math.round(cy + 0.5));
  }

  function drawSpeechBubble(cx, cy, text, bg, border, fg) {
    const w = Math.max(18, Math.ceil(ctx.measureText(text).width) + 8);
    const h = 10;
    const x = Math.round(cx - w / 2);
    const y = Math.round(cy - h / 2);
    // Crisp pixel border (cut corners feel)
    ctx.fillStyle = border;
    ctx.fillRect(x, y - 1, w, h + 2);
    ctx.fillRect(x - 1, y, w + 2, h);
    ctx.fillStyle = bg;
    ctx.fillRect(x, y, w, h);
    // Tail pointer
    ctx.fillStyle = border;
    ctx.fillRect(Math.round(cx - 2), y + h + 1, 4, 1);
    ctx.fillRect(Math.round(cx - 1), y + h + 2, 2, 1);
    ctx.fillStyle = bg;
    ctx.fillRect(Math.round(cx - 1), y + h, 2, 1);

    ctx.fillStyle = fg;
    ctx.textAlign = "center";
    ctx.fillText(text, Math.round(cx), Math.round(cy + 0.5));
  }

  function updateAndDrawParticles(dt) {
    // Floating moonlight dust motes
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
      pxRect(d.x, d.y, 1, 1, "#bae6fd");
    }

    // Coffee steam puffs
    for (let i = steamPuffs.length - 1; i >= 0; i--) {
      const s = steamPuffs[i];
      s.y -= s.vy * dt;
      s.x += Math.sin(s.life * 7) * 4 * dt;
      s.life -= dt;
      if (s.life <= 0) {
        steamPuffs.splice(i, 1);
        continue;
      }
      ctx.globalAlpha = Math.max(0, (s.life / s.maxLife) * 0.48);
      pxRect(s.x, s.y, 2, 2, "#e2e8f0");
    }

    // Event burst particles
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 42 * dt; // subtle gravity
      p.life -= dt;
      if (p.life <= 0) {
        particles.splice(i, 1);
        continue;
      }
      ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
      pxRect(p.x, p.y, p.size, p.size, p.color);
    }

    // Desk pulse flashes
    for (const [id, fl] of deskFlashes.entries()) {
      fl.alpha -= dt * 1.45;
      fl.radius += dt * 32;
      if (fl.alpha <= 0) deskFlashes.delete(id);
    }

    ctx.globalAlpha = 1;
  }

  // Main render frame
  let lastTs = performance.now();
  function renderFrame(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;
    const t = now / 1000;

    drawBackdrop(t);
    drawFloor();
    drawWalls(t);

    // Depth-sorted props and workstations (Painter's algorithm by gx + gy)
    const drawables = [
      { depth: 1.0 + 1.0, fn: () => drawPlant(0.9, 0.9, 0.95) },
      { depth: 9.5 + 1.0, fn: () => drawServerRack(9.4, 0.9, t) },
      { depth: 11.1 + 3.8, fn: () => drawPlant(11.1, 3.8, 0.9) },
      { depth: 0.7 + 7.2, fn: () => drawCoffeeStation(0.25, 6.7, t) },
      { depth: 0.7 + 8.9, fn: () => drawWatercooler(0.35, 8.6, t) },
      { depth: 0.9 + 10.6, fn: () => drawPlant(0.85, 10.4, 1.05) },
    ];

    for (let i = 0; i < DESK_SLOTS.length; i++) {
      const slot = DESK_SLOTS[i];
      drawables.push({
        depth: slot.gx + slot.gy + 0.15,
        fn: () => drawWorkstation(i, t),
      });
    }

    drawables.sort((a, b) => a.depth - b.depth);
    for (const d of drawables) d.fn();

    updateAndDrawParticles(dt);
    drawDeskOverlays(t);

    // Blit crisp virtual pixel buffer to full-viewport display canvas
    displayCtx.imageSmoothingEnabled = false;
    displayCtx.fillStyle = "#060911";
    displayCtx.fillRect(0, 0, window.innerWidth, window.innerHeight);
    displayCtx.drawImage(
      bufCanvas,
      0,
      0,
      VW,
      VH,
      viewRect.x,
      viewRect.y,
      viewRect.w,
      viewRect.h
    );

    requestAnimationFrame(renderFrame);
  }

  // Hit-testing in virtual coordinates
  function hitTest(vx, vy) {
    // 1) Desks / characters (front-to-back order)
    const order = DESK_SLOTS.map((s, i) => ({ s, i })).sort(
      (a, b) => b.s.gx + b.s.gy - (a.s.gx + a.s.gy)
    );
    for (const { s, i } of order) {
      const p = iso(s.gx, s.gy, 0);
      const rx = s.isLead ? 28 : 24;
      if (vx >= p.x - rx && vx <= p.x + rx && vy >= p.y - 44 && vy <= p.y + 14) {
        const agent = getAgentAtSlot(i);
        return { type: "desk", slotIndex: i, agentId: agent?.id || null };
      }
    }

    // 2) Server rack
    const sr = iso(9.95, 1.4, 22);
    if (vx >= sr.x - 22 && vx <= sr.x + 22 && vy >= sr.y - 28 && vy <= sr.y + 28) {
      return { type: "server" };
    }

    // 3) Whiteboard
    const wb1 = iso(1.5, 0, 58);
    const wb2 = iso(6.3, 0, 26);
    if (vx >= wb1.x && vx <= wb2.x && vy >= wb1.y - 4 && vy <= wb2.y + 4) {
      return { type: "whiteboard" };
    }

    return null;
  }

  function updateHoverTip(target, clientX, clientY) {
    if (!target) {
      hoverTip.classList.remove("visible");
      return;
    }

    let html = "";
    if (target.type === "server") {
      html = `<div class="tip-title">Provider Pool LEDs</div>`;
      for (const k of POOL_KEYS) {
        const item = state.pool?.[k];
        const st = item?.status || "unconfigured";
        const label = item?.label || k;
        const dotCol =
          st === "online"
            ? "#34d399"
            : st === "configured"
            ? "#38bdf8"
            : st === "offline"
            ? "#f87171"
            : "#64748b";
        html += `<div class="tip-row"><span><i class="tip-dot" style="background:${dotCol}"></i>${escapeHtml(label)}</span><span style="color:${dotCol}">${escapeHtml(st)}</span></div>`;
      }
    } else if (target.type === "whiteboard") {
      const counts = getCounts();
      const proj = state.projectDir || "(not set)";
      html = `<div class="tip-title">Project Whiteboard</div>` +
        `<div style="color:#cbd5e1;word-break:break-all;margin-bottom:4px;">${escapeHtml(proj)}</div>` +
        `<div class="tip-row"><span>Total Agents</span><span>${counts.total}</span></div>` +
        `<div class="tip-row"><span>Running</span><span style="color:#34d399">${counts.running}</span></div>` +
        `<div class="tip-row"><span>Blocked</span><span style="color:#f87171">${counts.blocked}</span></div>`;
    } else if (target.type === "desk" && target.agentId) {
      const a = state.agents.find((x) => x.id === target.agentId);
      if (!a) {
        hoverTip.classList.remove("visible");
        return;
      }
      const st = getEffectiveStatus(a);
      html = `<div class="tip-title">${escapeHtml(a.name || a.id)}</div>` +
        `<div style="color:#94a3b8;margin-bottom:3px;">${escapeHtml(a.role || "")}</div>` +
        `<div class="tip-row"><span>Status</span><span>${escapeHtml(st)}</span></div>` +
        `<div class="tip-row"><span>Tool</span><span style="color:#fbbf24">${escapeHtml(a.last_tool || "—")}</span></div>`;
    } else {
      hoverTip.classList.remove("visible");
      return;
    }

    hoverTip.innerHTML = html;
    hoverTip.classList.add("visible");
    const pad = 14;
    let lx = clientX + pad;
    let ly = clientY + pad;
    const tipRect = hoverTip.getBoundingClientRect();
    if (lx + tipRect.width > window.innerWidth - 8) {
      lx = Math.max(8, clientX - tipRect.width - pad);
    }
    if (ly + tipRect.height > window.innerHeight - 8) {
      ly = Math.max(8, clientY - tipRect.height - pad);
    }
    hoverTip.style.left = `${lx}px`;
    hoverTip.style.top = `${ly}px`;
  }

  // Counts & HUD DOM updates
  function getCounts() {
    let running = 0;
    let waiting = 0;
    let blocked = 0;
    let completed = 0;
    for (const a of state.agents) {
      const st = getEffectiveStatus(a);
      if (st === "Running") running++;
      else if (st === "Blocked") blocked++;
      else if (st === "Completed") completed++;
      else waiting++;
    }
    return {
      running,
      waiting,
      blocked,
      completed,
      total: state.agents.length,
    };
  }

  function updateHUD() {
    const c = getCounts();
    statRunning.textContent = String(c.running);
    statWaiting.textContent = String(c.waiting);
    statBlocked.textContent = String(c.blocked);
    statCompleted.textContent = String(c.completed);
    chipBlocked.classList.toggle("has-alert", c.blocked > 0);

    if (overflowCount > 0) {
      statOverflow.style.display = "inline-flex";
      statOverflow.textContent = `+${overflowCount} more`;
    } else {
      statOverflow.style.display = "none";
    }

    // Connection pill
    connPill.className = "conn-pill";
    if (state.conn === "online") {
      connPill.classList.add("online");
      connText.textContent = "Live";
    } else if (state.conn === "offline") {
      connPill.classList.add("offline");
      connText.textContent = "Offline";
    } else {
      connText.textContent = "Reconnecting";
    }

    // Demo button state
    if (state.demoRunning) {
      demoBtn.textContent = "Stop Demo";
      demoBtn.classList.remove("primary");
      demoBtn.classList.add("danger");
    } else {
      demoBtn.textContent = "Demo Raj Indítása";
      demoBtn.classList.remove("danger");
      demoBtn.classList.add("primary");
    }

    // Empty banner
    emptyBanner.classList.toggle(
      "visible",
      state.agents.length === 0 && !state.demoRunning
    );
  }

  function formatPermPreview(perm) {
    if (perm.summary) return String(perm.summary);
    if (typeof perm.tool_input === "string") return perm.tool_input;
    try {
      return JSON.stringify(perm.tool_input ?? {}, null, 2);
    } catch {
      return String(perm.tool_input || "");
    }
  }

  function renderPermissionCards() {
    const pending = getPendingPermissions();
    if (pending.length === 0) {
      permStack.innerHTML = "";
      return;
    }

    permStack.innerHTML = pending
      .map((p) => {
        const preview = formatPermPreview(p).slice(0, 320);
        return (
          `<article class="perm-card" data-req-id="${escapeHtml(p.request_id)}">` +
            `<div class="perm-head" data-focus-agent="${escapeHtml(p.agent_id || "")}">` +
              `<div class="perm-title">` +
                `<span class="perm-bang">!</span>` +
                `<span>${escapeHtml(p.agent_name || p.agent_id || "Agent")}</span>` +
              `</div>` +
              `<span class="perm-tool">${escapeHtml(p.tool_name || "Tool")}</span>` +
            `</div>` +
            `<div class="perm-preview">${escapeHtml(preview)}</div>` +
            `<div class="perm-actions">` +
              `<button type="button" class="hud-btn approve" data-perm-action="allow" data-req-id="${escapeHtml(p.request_id)}">Approve</button>` +
              `<button type="button" class="hud-btn danger" data-perm-action="deny" data-req-id="${escapeHtml(p.request_id)}">Deny</button>` +
            `</div>` +
          `</article>`
        );
      })
      .join("");
  }

  function renderInspector() {
    const id = state.selectedAgentId;
    const agent = id ? state.agents.find((a) => a.id === id) : null;
    if (!agent) {
      inspector.classList.remove("open");
      return;
    }

    inspector.classList.add("open");
    const st = getEffectiveStatus(agent);
    inspName.textContent = agent.name || agent.id;
    inspRole.textContent = agent.role || "Agent";
    inspStatus.textContent = st;
    inspStatus.className = `badge status-${st}`;
    inspProvider.textContent = agent.provider || "local";
    inspModel.textContent = agent.model || "—";
    inspWorktree.textContent = agent.worktree || "main";
    inspTool.textContent = agent.last_tool || "—";

    // Inline permission actions if this agent is currently blocked
    const pending = getPendingPermissions(agent.id);
    if (pending.length > 0) {
      const p = pending[0];
      inspPermSlot.style.display = "block";
      inspPermSlot.innerHTML =
        `<div class="perm-preview" style="margin-bottom:5px;border-color:#f87171;">` +
          `<strong style="color:#fde68a;">${escapeHtml(p.tool_name || "Tool")}:</strong> ${escapeHtml(formatPermPreview(p).slice(0, 180))}` +
        `</div>` +
        `<div class="perm-actions">` +
          `<button type="button" class="hud-btn approve" data-perm-action="allow" data-req-id="${escapeHtml(p.request_id)}">Approve</button>` +
          `<button type="button" class="hud-btn danger" data-perm-action="deny" data-req-id="${escapeHtml(p.request_id)}">Deny</button>` +
        `</div>`;
    } else {
      inspPermSlot.style.display = "none";
      inspPermSlot.innerHTML = "";
    }

    // Latest chat snippets
    const msgs = Array.isArray(agent.messages) ? agent.messages.slice(-6) : [];
    if (msgs.length === 0) {
      inspMsgs.innerHTML = `<div class="insp-msg sender-system">No messages yet.</div>`;
    } else {
      inspMsgs.innerHTML = msgs
        .map((m) => {
          const sender = m.sender || "system";
          return (
            `<div class="insp-msg sender-${escapeHtml(sender)}">` +
              `<span class="insp-msg-tag">${escapeHtml(sender)}:</span>` +
              `${escapeHtml(String(m.text || "").slice(0, 220))}` +
            `</div>`
          );
        })
        .join("");
      inspMsgs.scrollTop = inspMsgs.scrollHeight;
    }
  }

  function refreshUI() {
    recomputeSlots();
    updateHUD();
    renderPermissionCards();
    renderInspector();
  }

  // State mutators
  function applySnapshot(data) {
    if (!data || typeof data !== "object") return;
    if (typeof data.project_dir === "string") state.projectDir = data.project_dir;
    if (typeof data.demo_running === "boolean") state.demoRunning = data.demo_running;
    if (Array.isArray(data.agents)) state.agents = data.agents;
    if (Array.isArray(data.permissions)) state.permissions = data.permissions;
    if (Array.isArray(data.activities)) state.activities = data.activities;
    if (data.pool && typeof data.pool === "object") state.pool = data.pool;
    refreshUI();
  }

  function upsertAgent(agent) {
    if (!agent || !agent.id) return;
    const idx = state.agents.findIndex((a) => a.id === agent.id);
    const prevStatus = idx >= 0 ? state.agents[idx].status : null;
    if (idx >= 0) {
      state.agents[idx] = { ...state.agents[idx], ...agent };
    } else {
      state.agents.push(agent);
    }
    refreshUI();

    if (agent.status === "Completed" && prevStatus !== "Completed") {
      burstForAgent(agent.id, "#4ade80", 16);
    } else if (agent.status === "Blocked" && prevStatus !== "Blocked") {
      burstForAgent(agent.id, "#f87171", 12);
    }
  }

  function upsertPermission(perm) {
    if (!perm || !perm.request_id) return;
    const idx = state.permissions.findIndex((p) => p.request_id === perm.request_id);
    if (idx >= 0) {
      state.permissions[idx] = { ...state.permissions[idx], ...perm };
    } else {
      state.permissions.push(perm);
    }
    refreshUI();
  }

  function appendChatMessage(payload) {
    if (!payload) return;
    const agentId = payload.agent_id || payload.id;
    const msg = payload.message || payload;
    const agent = state.agents.find((a) => a.id === agentId);
    if (agent) {
      if (!Array.isArray(agent.messages)) agent.messages = [];
      const msgId = msg.id;
      if (!msgId || !agent.messages.some((m) => m.id === msgId)) {
        agent.messages.push(msg);
        if (agent.messages.length > 80) agent.messages.shift();
      }
      if (msg.sender === "user") {
        triggerDeskFlash(agent.id, "#38bdf8");
      }
    }
    if (state.selectedAgentId === agentId) renderInspector();
  }

  // API helpers
  async function fetchState() {
    try {
      const res = await fetch("/api/state", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      applySnapshot(data);
    } catch (err) {
      console.warn("Pixel Office /api/state failed:", err);
      state.conn = "offline";
      updateHUD();
    }
  }

  async function resolvePermission(requestId, decision) {
    if (!requestId) return;
    try {
      const res = await fetch(
        `/api/permission/${encodeURIComponent(requestId)}/resolve`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ decision, reason: `Resolved from Pixel Office (${decision})` }),
        }
      );
      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || `HTTP ${res.status}`);
      }
      const perm = state.permissions.find((p) => p.request_id === requestId);
      if (perm) {
        perm.status = decision;
        burstForAgent(perm.agent_id, decision === "allow" ? "#34d399" : "#f59e0b", 16);
      }
      refreshUI();
    } catch (err) {
      console.error("Failed to resolve permission:", err);
    }
  }

  async function toggleDemo() {
    demoBtn.disabled = true;
    emptyDemoBtn.disabled = true;
    try {
      const endpoint = state.demoRunning ? "/api/demo/stop" : "/api/demo/start";
      const res = await fetch(endpoint, { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.demoRunning = !state.demoRunning;
      updateHUD();
      // Refresh state shortly after starting so desks populate immediately
      setTimeout(fetchState, 350);
    } catch (err) {
      console.error("Demo toggle failed:", err);
    } finally {
      demoBtn.disabled = false;
      emptyDemoBtn.disabled = false;
    }
  }

  async function sendPrompt(e) {
    e.preventDefault();
    const agentId = state.selectedAgentId;
    const prompt = inspInput.value.trim();
    if (!agentId || !prompt) return;

    inspSend.disabled = true;
    inspFeedback.className = "insp-feedback";
    inspFeedback.textContent = "Sending...";
    try {
      const res = await fetch("/api/prompt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: agentId, prompt }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      inspInput.value = "";
      inspFeedback.textContent = "Prompt sent!";
      burstForAgent(agentId, "#38bdf8", 10);
      setTimeout(() => {
        if (inspFeedback.textContent === "Prompt sent!") inspFeedback.textContent = "";
      }, 2200);
    } catch (err) {
      inspFeedback.className = "insp-feedback err";
      inspFeedback.textContent = `Send failed: ${err.message}`;
    } finally {
      inspSend.disabled = false;
    }
  }

  // Real-time SSE connection (shared stream with Mission Control)
  let evtSource = null;
  let reconnectTimer = null;

  function safeParse(raw) {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  function connectSSE() {
    if (evtSource) {
      try {
        evtSource.close();
      } catch {
        // ignore
      }
      evtSource = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    state.conn = "connecting";
    updateHUD();

    const es = new EventSource("/api/events");
    evtSource = es;

    es.onopen = () => {
      state.conn = "online";
      updateHUD();
    };

    es.onerror = () => {
      state.conn = es.readyState === EventSource.CLOSED ? "offline" : "connecting";
      updateHUD();
      if (es.readyState === EventSource.CLOSED && !reconnectTimer) {
        reconnectTimer = setTimeout(connectSSE, 3000);
      }
    };

    es.addEventListener("state_snapshot", (ev) => {
      const data = safeParse(ev.data);
      if (data) applySnapshot(data);
    });

    es.addEventListener("agent_update", (ev) => {
      const data = safeParse(ev.data);
      if (data) upsertAgent(data.agent || data);
    });

    es.addEventListener("activity", (ev) => {
      const data = safeParse(ev.data);
      if (!data) return;
      state.activities.unshift(data);
      if (state.activities.length > 60) state.activities.pop();
      if (data.type === "tool" && data.agent_id) {
        burstForAgent(data.agent_id, "#34d399", 8);
      }
    });

    es.addEventListener("chat_message", (ev) => {
      const data = safeParse(ev.data);
      if (data) appendChatMessage(data);
    });

    es.addEventListener("permission_request", (ev) => {
      const data = safeParse(ev.data);
      const perm = data?.permission || data;
      if (!perm) return;
      upsertPermission(perm);
      if (perm.agent_id) {
        burstForAgent(perm.agent_id, "#f87171", 16);
      }
    });

    es.addEventListener("permission_resolved", (ev) => {
      const data = safeParse(ev.data);
      const perm = data?.permission || data;
      if (!perm) return;
      upsertPermission(perm);
      if (perm.agent_id) {
        burstForAgent(
          perm.agent_id,
          perm.status === "allow" ? "#34d399" : "#f59e0b",
          16
        );
      }
    });

    es.addEventListener("pool_status", (ev) => {
      const data = safeParse(ev.data);
      if (data) {
        state.pool = data.pool || data;
      }
    });

    es.addEventListener("project_changed", (ev) => {
      const data = safeParse(ev.data);
      if (data && typeof data.project_dir === "string") {
        state.projectDir = data.project_dir;
      } else if (data && typeof data.path === "string") {
        state.projectDir = data.path;
      }
    });

    es.addEventListener("demo_status", (ev) => {
      const data = safeParse(ev.data);
      if (data && typeof data.running === "boolean") {
        state.demoRunning = data.running;
      } else if (data && typeof data.demo_running === "boolean") {
        state.demoRunning = data.demo_running;
      }
      updateHUD();
    });
  }

  // Pointer & keyboard events
  displayCanvas.addEventListener("mousemove", (ev) => {
    const vp = screenToVirtual(ev.clientX, ev.clientY);
    const hit = hitTest(vp.x, vp.y);
    state.hoveredTarget = hit;
    const isClickable =
      hit &&
      (hit.type === "server" ||
        hit.type === "whiteboard" ||
        (hit.type === "desk" && hit.agentId));
    displayCanvas.classList.toggle("pointer", Boolean(isClickable));
    updateHoverTip(hit, ev.clientX, ev.clientY);
  });

  displayCanvas.addEventListener("mouseleave", () => {
    state.hoveredTarget = null;
    displayCanvas.classList.remove("pointer");
    hoverTip.classList.remove("visible");
  });

  displayCanvas.addEventListener("click", (ev) => {
    const vp = screenToVirtual(ev.clientX, ev.clientY);
    const hit = hitTest(vp.x, vp.y);
    if (hit && hit.type === "desk" && hit.agentId) {
      state.selectedAgentId = hit.agentId;
      inspFeedback.textContent = "";
      renderInspector();
      burstForAgent(hit.agentId, "#38bdf8", 6);
    } else if (!hit) {
      state.selectedAgentId = null;
      renderInspector();
    }
  });

  // Delegated click handler for Approve/Deny & focus buttons
  document.addEventListener("click", (ev) => {
    const actionBtn = ev.target.closest("[data-perm-action]");
    if (actionBtn) {
      const reqId = actionBtn.getAttribute("data-req-id");
      const decision = actionBtn.getAttribute("data-perm-action");
      actionBtn.disabled = true;
      resolvePermission(reqId, decision);
      return;
    }

    const focusHead = ev.target.closest("[data-focus-agent]");
    if (focusHead) {
      const agentId = focusHead.getAttribute("data-focus-agent");
      if (agentId) {
        state.selectedAgentId = agentId;
        renderInspector();
        burstForAgent(agentId, "#f87171", 10);
      }
    }
  });

  inspClose.addEventListener("click", () => {
    state.selectedAgentId = null;
    renderInspector();
  });

  inspForm.addEventListener("submit", sendPrompt);
  demoBtn.addEventListener("click", toggleDemo);
  emptyDemoBtn.addEventListener("click", toggleDemo);

  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && state.selectedAgentId) {
      state.selectedAgentId = null;
      renderInspector();
    }
  });

  window.addEventListener("resize", resizeCanvas);

  // Boot!
  resizeCanvas();
  fetchState();
  connectSSE();
  requestAnimationFrame(renderFrame);
})();
