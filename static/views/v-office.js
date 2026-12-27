/* Pixel office view: a procedural isometric office with floating windows. */

const ICONS = {
    console: 'M3 5h18v14H3z M7 9l3 3-3 3 M13 15h4',
    notes: 'M5 3h14v13l-5 5H5z M14 21v-5h5 M8 8h8 M8 12h6',
    mission: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8z M12 1v4 M12 19v4 M1 12h4 M19 12h4',
    files: 'M3 6h6l2 2h10v11H3z',
    feed: 'M8 6h13 M8 12h13 M8 18h13 M3 6h1 M3 12h1 M3 18h1',
    min: 'M5 17h14', plus: 'M12 5v14 M5 12h14', minus: 'M5 12h14', fit: 'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5'
};
const WINS = ['console', 'notes', 'mission', 'files', 'feed'];
const RANK = { err: 0, wait: 1, run: 2, idle: 3, done: 4 };
/* A desk group holds three seats; a larger worktree gets more than one group. */
const SEATS = 3;

export default function installOffice(AG) {
  const { el, svg, t } = AG;
  const tt = (key, params) => t('office.' + key, params);

  /* ---------- State kept across mounts ---------- */
  const wins = {};
  for (const id of WINS) wins[id] = { x: 0, y: 0, min: null, moved: false, z: 1 };
  let zTop = 5;
  const cam = { zoom: 1, panX: 0, panY: 0 };
  let zoomSetting = 100; // last applied zoom setting, so manual zooming survives a re-mount
  let fileSel = '';
  const notes = [];
  let feedOnlySelected = false;
  let draft = '';
  let noteDraft = '';

  const shortGroup = (g) => AG.GROUPS[g].split('/').pop();
  const nameOf = (id) => AG.agent(id)?.name || id || '—';

  const icon = (name) => svg('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
    svg('path', { d: ICONS[name] }));

  /* ---------- Colour helpers (everything is derived from theme tokens) ---------- */
  function palette() {
    const probe = document.createElement('canvas').getContext('2d');
    const rgb = (value) => {
      probe.fillStyle = '#000';
      probe.fillStyle = value;
      const s = probe.fillStyle;
      if (s[0] === '#') return [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
      return s.match(/[\d.]+/g).slice(0, 3).map(Number);
    };
    const hex = (c) => '#' + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
    const mix = (a, b, t) => { const x = rgb(a); const y = rgb(b); return hex(x.map((v, i) => v + (y[i] - v) * t)); };
    const lum = (c) => { const [r, g, b] = rgb(c); return r * 0.3 + g * 0.59 + b * 0.11; };
    const t = {};
    for (const n of ['bg', 'surface', 'surface-2', 'line', 'ink', 'mute', 'accent', 'accent-2', 'run', 'wait', 'err', 'done']) t[n] = hex(rgb(AG.color(n)));
    t.idle = t.mute;
    const lightTheme = lum(t.bg) > lum(t.ink);
    const daylight = AG.opt('daylight');
    /* Tints the room itself; the labels keep the theme colours. */
    const lit = (c) => daylight === 'night' ? mix(c, '#070a14', 0.35) : daylight === 'day' ? mix(c, '#ffffff', 0.2) : c;
    const L = lightTheme ? t.surface : t.ink;
    const D = lightTheme ? t.ink : mix(t.bg, '#000000', 0.25);
    const floor = lightTheme ? mix(t['surface-2'], t.line, 0.25) : mix(t['surface-2'], t.line, 0.3);
    const wall = lightTheme ? mix(t.surface, t.line, 0.55) : mix(t['surface-2'], t.line, 0.55);
    const wood = mix(mix(t.wait, t.err, 0.3), lightTheme ? L : D, lightTheme ? 0.4 : 0.45);
    const warm = mix(t.wait, t.err, 0.3);
    return {
      t, L, D, mix, light: daylight === 'day' || (daylight !== 'night' && lightTheme),
      floor: lit(floor), floor2: lit(mix(floor, D, lightTheme ? 0.05 : 0.14)), wall: lit(wall), wall2: lit(mix(wall, D, 0.22)),
      wood, plank: mix(wood, L, 0.14),
      skin: [mix(warm, L, 0.68), mix(warm, L, 0.45), mix(mix(warm, D, 0.3), L, 0.15)],
      hair: [mix(warm, D, 0.65), mix(D, t.line, 0.25), mix(t.err, D, 0.3), mix(t.wait, L, 0.2), mix(t.mute, L, 0.2)],
      shirt: [t.accent, t['accent-2'], t.done, t.err, t.wait, t.run].map((c) => mix(c, D, 0.28)),
      metal: mix(t.mute, D, 0.45), leaf: mix(t.run, D, 0.3), pot: mix(warm, D, 0.3),
      sky: daylight === 'night' ? mix(t['accent-2'], '#05070d', 0.8) : daylight === 'day' ? mix(t['accent-2'], '#ffffff', 0.6) :
        mix(t['accent-2'], lightTheme ? L : D, lightTheme ? 0.55 : 0.35)
    };
  }

  /* ---------- Pixel drawing primitives ---------- */
  const HW = 16;
  const HH = 8;
  const WALL = 46;

  function painter(g, ox, oy) {
    const iso = (x, y, z = 0) => [ox + (x - y) * HW, oy + (x + y) * HH - z];
    const rect = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); };
    /* Scanline fill keeps polygon edges hard, so scaled art stays crisp. */
    const poly = (pts, c) => {
      g.fillStyle = c;
      const ys = pts.map((p) => p[1]);
      for (let y = Math.floor(Math.min(...ys)); y < Math.ceil(Math.max(...ys)); y += 1) {
        const xs = [];
        for (let i = 0; i < pts.length; i += 1) {
          const [ax, ay] = pts[i];
          const [bx, by] = pts[(i + 1) % pts.length];
          if ((ay <= y + 0.5) !== (by <= y + 0.5)) xs.push(ax + ((y + 0.5 - ay) / (by - ay)) * (bx - ax));
        }
        xs.sort((a, b) => a - b);
        for (let i = 0; i + 1 < xs.length; i += 2) g.fillRect(Math.round(xs[i]), y, Math.max(1, Math.round(xs[i + 1]) - Math.round(xs[i])), 1);
      }
    };
    const flat = (x, y, w, d, z, c) => poly([iso(x, y, z), iso(x + w, y, z), iso(x + w, y + d, z), iso(x, y + d, z)], c);
    /* A box: top face plus the two faces that look at the viewer. */
    const box = (x, y, w, d, z, h, top, left, right) => {
      poly([iso(x, y + d, z + h), iso(x + w, y + d, z + h), iso(x + w, y + d, z), iso(x, y + d, z)], left);
      poly([iso(x + w, y, z + h), iso(x + w, y + d, z + h), iso(x + w, y + d, z), iso(x + w, y, z)], right);
      flat(x, y, w, d, z + h, top);
    };
    /* Vertical patch on the left wall (x = 0) or the right wall (y = 0). */
    const onWall = (side, a, len, z, h, c) => {
      const p = side === 'L' ? (u, v) => iso(0, u, v) : (u, v) => iso(u, 0, v);
      poly([p(a, z + h), p(a + len, z + h), p(a + len, z), p(a, z)], c);
    };
    return { iso, rect, poly, flat, box, onWall };
  }

  /* ---------- Office plan ---------- */
  function plan() {
    const list = AG.agents();
    const chunks = [];
    for (const group of Object.keys(AG.GROUPS)) {
      const members = list.filter((a) => a.group === group);
      for (let i = 0; i < members.length; i += SEATS) chunks.push({ group, members: members.slice(i, i + SEATS) });
    }
    const perRow = AG.opt('desks') || 'auto';
    const cols = Math.max(1, perRow === 'auto' ? Math.min(3, Math.ceil(Math.sqrt(chunks.length))) : Math.min(Number(perRow), chunks.length));
    const rows = Math.max(1, Math.ceil(chunks.length / cols));
    const W = Math.max(10, cols * 5 + 2);
    const D = Math.max(9, rows * 5 + 2);
    const offX = (W - cols * 5) / 2;
    const offY = (D - rows * 5) / 2;
    const slots = [[0.5, 0.3], [2.9, 0.9], [0.7, 2.7]];
    const pods = [];
    const seats = [];
    chunks.forEach(({ group, members }, i) => {
      const x = offX + (i % cols) * 5;
      const y = offY + Math.floor(i / cols) * 5;
      pods.push({ group, x, y, index: i });
      members.forEach((a, n) => {
        const [dx, dy] = slots[n];
        seats.push({ a, x: x + dx, y: y + dy, seed: AG.state.agents.indexOf(a) });
      });
    });
    const pad = 8;
    return { W, D, pods, seats, ox: D * HW + pad, oy: WALL + pad + 6, width: (W + D) * HW + pad * 2, height: (W + D) * HH + WALL + pad * 2 + 14 };
  }

  function drawRoom(g, P, pl) {
    const art = painter(g, pl.ox, pl.oy);
    const { iso, rect, poly, flat, box, onWall } = art;
    const { W, D } = pl;
    const mix = P.mix;
    /* Floor slab and tiles. */
    poly([iso(0, D), iso(W, D), iso(W, D, -10), iso(0, D, -10)], mix(P.floor, P.D, 0.35));
    poly([iso(W, 0), iso(W, D), iso(W, D, -10), iso(W, 0, -10)], mix(P.floor, P.D, 0.5));
    const style = AG.opt('floor');
    for (let x = 0; x < W && style === 'checker'; x += 1) {
      for (let y = 0; y < D; y += 1) {
        const c = (x + y) % 2 ? P.floor : P.floor2;
        flat(x, y, Math.min(1, W - x), Math.min(1, D - y), 0, c);
        if ((x * 7 + y * 13) % 5 === 0) { const [px, py] = iso(x + 0.5, y + 0.5); rect(px - 1, py, 2, 1, mix(c, P.L, 0.18)); }
      }
    }
    if (style === 'plain') flat(0, 0, W, D, 0, P.floor);
    if (style === 'planks') {
      for (let y = 0; y < D; y += 0.5) {
        const row = Math.round(y * 2);
        flat(0, y, W, 0.5, 0, row % 2 ? P.floor : P.floor2);
        flat(0, y, W, 0.04, 0, mix(P.floor2, P.D, 0.2));
        for (let x = (row % 3) * 0.8 + 0.4; x < W; x += 2.4) flat(x, y, 0.05, 0.5, 0, mix(P.floor2, P.D, 0.2));
      }
    }
    /* Walls. */
    onWall('L', 0, D, 0, WALL, P.wall2);
    onWall('R', 0, W, 0, WALL, P.wall);
    onWall('L', 0, D, 0, 5, mix(P.wall2, P.D, 0.35));
    onWall('R', 0, W, 0, 5, mix(P.wall, P.D, 0.35));
    onWall('L', 0, D, WALL - 2, 3, mix(P.wall2, P.L, 0.3));
    onWall('R', 0, W, WALL - 2, 3, mix(P.wall, P.L, 0.3));
    /* Windows with a little skyline, and the light they throw on the floor. */
    const win = (side, a) => {
      onWall(side, a, 1.9, 14, 26, mix(P.wall, P.D, 0.45));
      onWall(side, a + 0.1, 1.7, 16, 22, P.sky);
      [[0.15, 7], [0.45, 12], [0.8, 5], [1.15, 10], [1.5, 6]].forEach(([u, h]) => {
        onWall(side, a + u, 0.3, 16, h, mix(P.sky, P.D, 0.45));
        onWall(side, a + u + 0.1, 0.07, 16 + h - 3, 1, P.t.wait);
      });
      onWall(side, a + 0.92, 0.07, 16, 22, mix(P.wall, P.L, 0.35));
      onWall(side, a + 0.1, 1.7, 29, 1, mix(P.wall, P.L, 0.35));
    };
    g.globalAlpha = P.light ? 0.45 : 0.09;
    for (let a = 1.2; a + 2 < D; a += 4) poly([iso(0.3, a), iso(2.4, a + 0.7), iso(2.4, a + 2.3), iso(0.3, a + 1.6)], P.t['accent-2']);
    g.globalAlpha = 1;
    for (let a = 1.2; a + 2 < D; a += 4) win('L', a);
    for (let a = 5.6; a + 2 < W - 1; a += 5) win('R', a);
    /* Kanban board, clock and framed poster on the right wall. */
    onWall('R', 1.2, 3.4, 12, 28, P.metal);
    onWall('R', 1.3, 3.2, 14, 24, mix(P.L, P.wall, 0.2));
    [P.t.wait, P.t.run, P.t['accent-2'], P.t.err].forEach((c, i) => {
      for (let k = 0; k < 3 - (i % 2); k += 1) onWall('R', 1.5 + i * 0.75, 0.5, 30 - k * 7, 5, mix(c, P.L, 0.25));
    });
    const [cx, cy] = iso(W - 0.8, 0, 34);
    rect(cx - 4, cy - 5, 8, 10, P.metal); rect(cx - 3, cy - 4, 6, 8, P.L); rect(cx - 1, cy - 3, 1, 4, P.D); rect(cx - 1, cy, 3, 1, P.D);
    /* Group rugs. */
    pl.pods.forEach((pod) => {
      const tone = [P.t.accent, P.t['accent-2'], P.t.done, P.t.wait, P.t.run, P.t.err][Object.keys(AG.GROUPS).indexOf(pod.group) % 6];
      flat(pod.x + 0.1, pod.y + 0.1, 4.7, 4.7, 0, mix(tone, P.floor, 0.35));
      flat(pod.x + 0.25, pod.y + 0.25, 4.4, 4.4, 0, mix(tone, P.floor, 0.78));
      for (let k = 0.6; k < 4.4; k += 0.6) {
        flat(pod.x + k, pod.y + 4.45, 0.2, 0.15, 0, mix(tone, P.floor, 0.3));
        flat(pod.x + 4.45, pod.y + k, 0.15, 0.2, 0, mix(tone, P.floor, 0.3));
      }
    });
    /* Coffee counter against the left wall. */
    box(0.05, D - 2.4, 0.8, 1.8, 0, 13, P.plank, P.wood, mix(P.wood, P.D, 0.3));
    box(0.15, D - 2.2, 0.5, 0.5, 13, 11, P.metal, mix(P.metal, P.D, 0.2), mix(P.metal, P.D, 0.4));
    box(0.3, D - 1.3, 0.2, 0.2, 13, 4, P.L, mix(P.L, P.D, 0.15), mix(P.L, P.D, 0.3));
  }

  /* Free-standing props, depth sorted with the desks. */
  function props(pl, P, art, t) {
    const { iso, rect, box } = art;
    const mix = P.mix;
    const plant = (x, y, k) => ({ d: x + y, draw() {
      box(x - 0.22, y - 0.22, 0.44, 0.44, 0, 7, mix(P.pot, P.L, 0.2), P.pot, mix(P.pot, P.D, 0.3));
      const [px, py] = iso(x, y, 7);
      const sway = Math.round(Math.sin(t * 0.9 + k) * 0.8);
      [[-7, -9, 6, 5], [1, -11, 6, 6], [-3, -17, 6, 8], [-6, -4, 5, 4], [2, -5, 6, 4]].forEach(([dx, dy, w, h], i) => {
        const s = i < 3 ? sway : 0;
        rect(px + dx + s, py + dy, w, h, i % 2 ? P.leaf : mix(P.leaf, P.D, 0.22));
        rect(px + dx + s + 1, py + dy, w - 3, 1, mix(P.leaf, P.L, 0.3));
      });
    } });
    const rack = (x, y) => ({ d: x + y + 0.6, draw() {
      box(x, y, 0.8, 0.6, 0, 30, P.metal, mix(P.metal, P.D, 0.45), mix(P.metal, P.D, 0.6));
      for (let k = 0; k < 6; k += 1) {
        const [px, py] = iso(x + 0.15, y + 0.6, 26 - k * 4);
        rect(px, py, 2, 1, Math.sin(t * 3 + k * 2.1) > 0 ? P.t.run : mix(P.t.run, P.D, 0.7));
        const [qx, qy] = iso(x + 0.45, y + 0.6, 26 - k * 4);
        rect(qx, qy, 3, 1, k % 3 ? P.t['accent-2'] : P.t.wait);
      }
    } });
    const sofa = (x, y) => ({ d: x + y + 1.2, draw() {
      const c = mix(P.t.done, P.D, 0.35);
      box(x, y, 2, 0.3, 0, 15, mix(c, P.L, 0.2), c, mix(c, P.D, 0.3));
      box(x, y + 0.3, 2, 0.6, 0, 6, mix(c, P.L, 0.25), c, mix(c, P.D, 0.3));
      box(x - 0.2, y, 0.2, 0.9, 0, 10, mix(c, P.L, 0.3), c, mix(c, P.D, 0.3));
      box(x + 2, y, 0.2, 0.9, 0, 10, mix(c, P.L, 0.3), c, mix(c, P.D, 0.3));
    } });
    const cooler = (x, y) => ({ d: x + y, draw() {
      box(x - 0.2, y - 0.2, 0.4, 0.4, 0, 13, P.L, mix(P.L, P.D, 0.2), mix(P.L, P.D, 0.35));
      box(x - 0.15, y - 0.15, 0.3, 0.3, 13, 9, mix(P.sky, P.L, 0.4), P.sky, mix(P.sky, P.D, 0.2));
      const [px, py] = iso(x, y, 16);
      const rise = (t * 5) % 6;
      rect(px - 1, py - rise + 2, 1, 1, P.L);
    } });
    const { W, D } = pl;
    const out = [plant(0.5, 0.5, 0), plant(W - 0.45, 0.5, 2), plant(0.45, D - 0.3, 4), plant(W - 0.45, D - 0.4, 1), sofa(2, 0.1), cooler(0.4, D - 3.1), rack(W - 1, 1.6)];
    pl.pods.forEach((pod) => { if (pod.index % 2) out.push(plant(pod.x + 4.5, pod.y + 4.3, pod.index)); });
    return out;
  }

  /* Sprite anchored at the feet. Original characters: hair, skin and shirt vary by agent. */
  function person(art, P, x, y, seed, status, pose, t) {
    const { rect } = art;
    const mix = P.mix;
    const skin = P.skin[seed % 3];
    const hair = P.hair[(seed * 3 + 1) % 5];
    const shirt = P.shirt[(seed * 5 + 2) % 6];
    const dark = mix(shirt, P.D, 0.3);
    const style = seed % 6;
    const walking = pose === 'walk';
    const step = walking ? Math.floor(t * 8 + seed) % 2 : 0;
    const bob = walking ? step : status === 'run' ? (Math.floor(t * 3 + seed) % 4 === 0 ? 1 : 0) : 0;
    const shake = !walking && status === 'err' ? (Math.floor(t * 6) % 6 < 2 ? 1 : 0) : 0;
    x = Math.round(x) + shake;
    y = Math.round(y) - bob;
    if (walking) {
      rect(x - 4, y - 8, 3, 8 - step * 2, P.metal); rect(x + 1, y - 8, 3, 8 - (1 - step) * 2, P.metal);
      rect(x - 5, y - step * 2, 4, 2, P.D); rect(x + 1, y - (1 - step) * 2, 4, 2, P.D);
    }
    /* Torso */
    rect(x - 6, y - 19, 12, 12, shirt);
    rect(x - 5, y - 20, 10, 1, shirt);
    rect(x + 3, y - 18, 3, 11, dark);
    rect(x - 2, y - 20, 4, 3, skin);
    rect(x - 1, y - 17, 2, 2, mix(shirt, P.L, 0.45));
    /* Arms */
    const arm = (ax, ay, h) => { rect(ax, ay, 3, h, dark); rect(ax, ay + h, 3, 2, skin); };
    if (walking) {
      arm(x - 8, y - 18 + step, 7); arm(x + 5, y - 19 - step, 6);
      rect(x + 4, y - 14, 8, 9, P.L); rect(x + 5, y - 12, 5, 1, P.metal); rect(x + 5, y - 10, 6, 1, P.metal); rect(x + 5, y - 8, 4, 1, P.metal);
    } else if (status === 'wait') {
      const wave = Math.floor(t * 4) % 2;
      arm(x - 8, y - 18, 6);
      rect(x + 6, y - 22, 3, 7, dark); rect(x + 6 + wave, y - 27, 3, 5, dark); rect(x + 5 + wave * 2, y - 30, 4, 3, skin);
    } else if (status === 'err') {
      rect(x - 9, y - 23, 3, 9, dark); rect(x + 6, y - 23, 3, 9, dark);
    } else if (status === 'done') {
      const sip = Math.floor(t * 0.8 + seed) % 5 === 0;
      arm(x - 8, y - 18, 6);
      if (sip) { rect(x + 5, y - 22, 3, 6, dark); rect(x + 2, y - 22, 4, 4, P.L); rect(x + 4, y - 23, 3, 2, skin); }
      else arm(x + 5, y - 18, 6);
    } else if (status === 'idle') {
      arm(x - 8, y - 18, 6); arm(x + 5, y - 18, 6);
    } else {
      const k = Math.floor(t * 9 + seed) % 2;
      arm(x - 8, y - 18 + k, 6); arm(x + 5, y - 18 + (1 - k), 6);
    }
    /* Head */
    const hy = y - 31 + (status === 'err' && !walking ? 2 : 0);
    rect(x - 5, hy + 1, 10, 10, skin);
    rect(x - 4, hy + 11, 8, 1, skin);
    rect(x + 3, hy + 2, 2, 9, mix(skin, P.D, 0.18));
    const blink = Math.floor(t * 2 + seed * 0.7) % 9 === 0;
    const eye = mix(P.D, P.t.bg, 0.1);
    rect(x - 3, hy + 5 + (blink ? 1 : 0), 2, blink ? 1 : 2, eye);
    rect(x + 1, hy + 5 + (blink ? 1 : 0), 2, blink ? 1 : 2, eye);
    if (status === 'done') { rect(x - 2, hy + 9, 1, 1, eye); rect(x - 1, hy + 10, 2, 1, eye); rect(x + 1, hy + 9, 1, 1, eye); }
    else if (status === 'err') { rect(x - 1, hy + 9, 2, 1, eye); rect(x - 2, hy + 10, 1, 1, eye); rect(x + 1, hy + 10, 1, 1, eye); }
    else rect(x - 1, hy + 9, 2, 1, mix(skin, P.D, 0.45));
    /* Hair and accessories */
    rect(x - 5, hy - 1, 10, 3, hair); rect(x - 4, hy - 2, 8, 1, hair); rect(x - 6, hy + 1, 2, 4, hair); rect(x + 4, hy + 1, 2, 4, hair);
    if (style === 0) rect(x - 4, hy + 2, 5, 1, hair);
    else if (style === 1) { rect(x - 7, hy + 3, 3, 11, hair); rect(x + 4, hy + 3, 3, 11, hair); }
    else if (style === 2) { rect(x - 2, hy - 6, 5, 4, hair); rect(x - 1, hy - 3, 3, 1, P.t.accent); }
    else if (style === 3) { rect(x - 5, hy - 3, 10, 4, shirt); rect(x - 7, hy + 1, 8, 1, dark); }
    else if (style === 4) { for (let i = 0; i < 6; i += 1) rect(x - 6 + i * 2, hy - 3 + (i % 2), 3, 3, hair); rect(x - 7, hy + 3, 2, 4, hair); rect(x + 5, hy + 3, 2, 4, hair); }
    else { rect(x - 5, hy - 4, 10, 1, P.metal); rect(x - 7, hy - 3, 2, 8, P.metal); rect(x + 5, hy - 3, 2, 8, P.metal); rect(x - 8, hy + 3, 3, 5, P.t.accent); rect(x + 5, hy + 3, 3, 5, P.t.accent); }
    if (seed % 4 === 1) { rect(x - 4, hy + 4, 4, 1, P.metal); rect(x, hy + 4, 4, 1, P.metal); rect(x - 4, hy + 7, 4, 1, P.metal); rect(x, hy + 7, 4, 1, P.metal); }
  }

  function desk(art, P, s, away, t, selected) {
    const { iso, rect, poly, flat, box } = art;
    const mix = P.mix;
    const { x, y, a, seed } = s;
    const status = a.status;
    const tone = P.t[status];
    if (selected) {
      const k = 0.08 + Math.sin(t * 4) * 0.04;
      flat(x - 0.25 - k, y - 0.25 - k, 2.3 + k * 2, 2.25 + k * 2, 0, P.t.accent);
      flat(x - 0.1 - k, y - 0.1 - k, 2 + k * 2, 1.95 + k * 2, 0, mix(P.t.accent, P.floor, 0.65));
    }
    /* Chair, then the person, then the desk in front of them. */
    box(x + 0.25, y + 0.05, 0.7, 0.2, 0, 20, mix(P.metal, P.L, 0.2), P.metal, mix(P.metal, P.D, 0.3));
    if (!away) { const [px, py] = iso(x + 0.65, y + 0.55, 2); person(art, P, px, py, seed, status, 'sit', t); }
    [[0.02, 1.42], [1.68, 1.42], [1.68, 0.82]].forEach(([dx, dy]) => box(x + dx, y + dy, 0.1, 0.1, 0, 9, P.wood, mix(P.wood, P.D, 0.35), mix(P.wood, P.D, 0.5)));
    box(x, y + 0.8, 1.8, 0.75, 9, 3, P.plank, P.wood, mix(P.wood, P.D, 0.3));
    /* Keyboard, mug and papers */
    if (!away) flat(x + 0.3, y + 0.9, 0.55, 0.22, 13, mix(P.metal, P.D, 0.2));
    flat(x + 0.12, y + 1.22, 0.3, 0.25, 12.5, mix(P.L, P.floor, 0.15));
    const [mx, my] = iso(x + 0.75, y + 1.35, 12);
    rect(mx - 2, my - 5, 4, 5, P.shirt[seed % 6]); rect(mx + 2, my - 4, 1, 2, P.shirt[seed % 6]);
    if (status === 'run') rect(mx - 1 + Math.round(Math.sin(t * 3 + seed)), my - 8 - (Math.floor(t * 3) % 2), 1, 2, mix(P.L, P.floor, 0.4));
    /* Monitor on the right end of the desk */
    box(x + 1.3, y + 1.08, 0.18, 0.14, 12, 3, P.metal, P.metal, mix(P.metal, P.D, 0.3));
    const x0 = x + 0.98;
    const x1 = x + 1.78;
    const yy = y + 1.17;
    const quad = (u0, u1, z0, z1, c) => poly([iso(u0, yy, z1), iso(u1, yy, z1), iso(u1, yy, z0), iso(u0, yy, z0)], c);
    quad(x0 - 0.04, x1 + 0.04, 14, 31, mix(P.metal, P.D, 0.45));
    let screen = mix(tone, P.D, 0.72);
    if (status === 'err' && Math.floor(t * 3) % 2) screen = mix(tone, P.D, 0.45);
    if (status === 'wait') screen = mix(tone, P.D, 0.6 + Math.sin(t * 3) * 0.12);
    quad(x0 + 0.04, x1 - 0.04, 16, 29, screen);
    const [sx, sy] = iso(x + 1.38, yy, 22);
    if (status === 'run') {
      const scroll = Math.floor(t * 4 + seed);
      for (let i = 0; i < 4; i += 1) {
        const len = 0.18 + (((scroll + i) * 7) % 5) * 0.08;
        const ind = ((scroll + i) % 3) * 0.07;
        quad(x0 + 0.12 + ind, x0 + 0.12 + ind + len, 26 - i * 3, 27 - i * 3, (scroll + i) % 4 ? P.t.run : P.t['accent-2']);
      }
    } else if (status === 'wait') {
      rect(sx - 2, sy - 4, 4, 1, tone); rect(sx + 2, sy - 3, 1, 3, tone); rect(sx, sy, 2, 1, tone); rect(sx, sy + 1, 1, 1, tone); rect(sx, sy + 3, 1, 2, tone);
    } else if (status === 'err') {
      for (let i = -3; i <= 3; i += 1) { rect(sx + i, sy + i, 2, 1, tone); rect(sx + i, sy - i, 2, 1, tone); }
      for (let k = 0; k < 3; k += 1) {
        const rise = (t * 7 + k * 6) % 18;
        g_puff(rect, sx + 4 + Math.round(Math.sin(t * 2 + k) * 2), sy - 12 - rise, 2 + Math.floor(rise / 7), mix(P.t.mute, P.floor, rise / 24));
      }
    } else if (status === 'done') {
      [[-3, 0], [-2, 1], [-1, 2], [0, 1], [1, 0], [2, -1], [3, -2]].forEach(([dx, dy]) => rect(sx + dx, sy + dy, 1, 2, tone));
      const spark = Math.floor(t * 3 + seed) % 8;
      if (spark < 3) { const [qx, qy] = iso(x + 0.1, y + 0.3, 30 + spark * 3); rect(qx - 1, qy, 3, 1, tone); rect(qx, qy - 1, 1, 3, tone); }
    }
    /* Status lamp on the desk corner */
    const [lx, ly] = iso(x + 1.72, y + 0.88, 12);
    rect(lx - 1, ly - 7, 2, 7, P.metal); rect(lx - 3, ly - 11, 6, 4, tone); rect(lx - 2, ly - 10, 2, 1, P.L);
  }
  /* ---------- View ---------- */
  AG.register({
    id: 'office',
    mount(root) {
      const P = palette();
      let pl = plan();
      const font = AG.color('font-ui') || 'sans-serif';
      const stage = el('div', { class: 'of-stage' });
      const canvas = el('canvas', { class: 'of-canvas', 'aria-hidden': 'true' });
      const hits = el('div', { class: 'of-hits', role: 'group', 'aria-label': tt('hits') });
      stage.append(canvas, hits);
      root.append(stage);

      const bg = document.createElement('canvas');
      const work = document.createElement('canvas');
      bg.width = work.width = pl.width;
      bg.height = work.height = pl.height;
      drawRoom(bg.getContext('2d'), P, pl);
      const wg = work.getContext('2d');
      let art = painter(wg, pl.ox, pl.oy);
      const g = canvas.getContext('2d');

      let size = { w: 0, h: 0 };
      let view = null;
      let clockT = 0;
      let labelRects = [];
      let dead = false;
      const talk = {};
      const narrow = () => size.w < 1200;

      /* ----- Windows ----- */
      const frames = {};
      const updaters = {};
      const isMin = (id) => {
        const w = wins[id];
        if (id === 'feed' && !AG.opt('show.log')) return true;
        if (w.min !== null) return w.min;
        return narrow() ? id !== 'mission' : id === 'feed' || (id === 'files' && size.h < 700);
      };
      function dims(id) {
        const side = AG.opt('sideW') || (narrow() ? 290 : 322);
        const H = size.h - 50;
        const centre = Math.max(360, Math.min(760, size.w - side * 2 - 24));
        if (id === 'console') return { w: side, h: narrow() ? H : Math.min(500, Math.round(H * 0.62)) };
        if (id === 'notes') return { w: side, h: narrow() ? Math.min(360, H) : H - dims('console').h - 8 };
        if (id === 'mission') return { w: side, h: H };
        if (id === 'files') return { w: Math.min(centre, size.w - 16), h: narrow() ? 250 : 210 };
        return { w: side, h: Math.min(420, H) };
      }
      function home(id) {
        const d = dims(id);
        const H = size.h - 50;
        if (id === 'console') return [0, 0];
        if (id === 'notes') return [0, H - d.h];
        if (id === 'mission') return [size.w - d.w, 0];
        if (id === 'files') return [Math.round((size.w - d.w) / 2), H - d.h];
        return [size.w - d.w - (isMin('mission') ? 0 : dims('mission').w + 8), 0];
      }
      function place(id) {
        const w = wins[id];
        const node = frames[id];
        node.hidden = isMin(id);
        const d = dims(id);
        d.w = Math.min(d.w, size.w);
        d.h = Math.max(150, Math.min(d.h, size.h));
        if (!w.moved) [w.x, w.y] = home(id);
        w.x = Math.max(0, Math.min(size.w - d.w, w.x));
        w.y = Math.max(0, Math.min(size.h - d.h, w.y));
        node.style.cssText = 'left:' + w.x + 'px;top:' + w.y + 'px;width:' + d.w + 'px;height:' + d.h + 'px;z-index:' + (10 + w.z);
      }
      const front = (id) => { if (wins[id].z !== zTop) { wins[id].z = ++zTop; frames[id].style.zIndex = 10 + zTop; } };
      function layoutWins() {
        WINS.forEach(place);
        syncDock();
        aim();
      }
      function open(id, focus) {
        wins[id].min = false;
        wins[id].z = ++zTop;
        /* On a small stage the two side windows would swallow the office together with a third one. */
        if (narrow()) WINS.filter((o) => o !== id && (id !== 'mission' || o !== 'console')).forEach((o) => { if (!wins[o].moved) wins[o].min = true; });
        layoutWins();
        updaters[id]();
        if (focus) frames[id].querySelector('.of-title').focus();
      }
      function close(id) {
        wins[id].min = true;
        layoutWins();
        dockButtons[id].focus();
      }
      function frame(id, ...content) {
        const title = el('h2', { class: 'of-title clip', tabindex: 0, title: tt('drag'), text: tt('window.' + id) });
        const head = el('div', { class: 'of-head' }, el('span', { class: 'of-grip', 'aria-hidden': 'true' }), title,
          el('button', { type: 'button', class: 'of-min', 'aria-label': tt('minimizeName', { name: tt('window.' + id) }), title: tt('minimize'), onclick: () => close(id) }, icon('min')));
        const node = el('section', { class: 'of-win panel of-win-' + id, 'aria-label': tt('window.' + id) }, head, content);
        const move = (x, y) => { wins[id].x = x; wins[id].y = y; wins[id].moved = true; place(id); };
        let drag = null;
        head.addEventListener('pointerdown', (e) => {
          if (e.button !== 0 || e.target.closest('button')) return;
          drag = { x: e.clientX / AG.scale() - wins[id].x, y: e.clientY / AG.scale() - wins[id].y };
          head.setPointerCapture(e.pointerId);
        });
        head.addEventListener('pointermove', (e) => { if (drag) move(e.clientX / AG.scale() - drag.x, e.clientY / AG.scale() - drag.y); });
        const drop = () => { if (drag) { drag = null; aim(); } };
        head.addEventListener('pointerup', drop);
        head.addEventListener('pointercancel', drop);
        title.addEventListener('keydown', (e) => {
          const step = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] }[e.key];
          if (!step) return;
          e.preventDefault();
          move(wins[id].x + step[0], wins[id].y + step[1]);
          aim();
        });
        node.addEventListener('pointerdown', () => front(id), true);
        node.addEventListener('focusin', () => front(id));
        frames[id] = node;
        stage.append(node);
        return { node, title };
      }
      /* Rebuild a list only when its content changed, and keep keyboard focus on the same item. */
      function fill(box, sig, make) {
        if (box.dataset.sig === sig) return false;
        box.dataset.sig = sig;
        const active = AG.active();
        const key = active && box.contains(active) ? active.dataset.k : null;
        box.replaceChildren(...make());
        if (key) box.querySelector('[data-k="' + CSS.escape(key) + '"]')?.focus();
        return true;
      }
      const permNodes = (list) => list.map((p) => {
        const card = AG.permCard(p);
        card.querySelectorAll('button').forEach((b, i) => b.setAttribute('data-k', p.id + i));
        return card;
      });
      /* Console */
      {
        const pick = el('select', { 'data-key': 'office-pick', 'aria-label': tt('pick'), onchange: () => AG.select(pick.value) });
        const state = el('span');
        const meta = el('div', { class: 'of-meta' });
        const stop = el('button', { type: 'button', class: 'btn', 'data-key': 'office-stop', text: tt('stop'), onclick: () => AG.actions.stop(AG.state.selected) });
        const perm = el('div', { class: 'of-perms' });
        const log = el('div', { class: 'of-chat scroll', role: 'log', 'aria-label': tt('chat'), tabindex: 0 });
        const input = el('input', { type: 'text', 'data-key': 'office-message', 'aria-label': tt('messageLabel'), autocomplete: 'off', oninput: () => { draft = input.value; } });
        input.value = draft;
        const form = el('form', { class: 'row of-send', onsubmit: (e) => {
          e.preventDefault();
          const text = input.value;
          const sent = AG.send(AG.state.selected, text);
          if (sent) sent.then((ok) => { if (ok && input.value === text) { input.value = ''; draft = ''; } });
        } }, input, el('button', { class: 'btn primary', type: 'submit', text: tt('send') }));
        const { title } = frame('console',
          el('div', { class: 'of-body' }, el('div', { class: 'row' }, pick, state), meta,
            el('div', { class: 'of-actions' }, stop), perm, log, form));
        updaters.console = () => {
          const a = AG.agent(AG.state.selected);
          if (!a) return;
          title.textContent = tt('consoleTitle', { name: a.name });
          fill(pick, AG.agents().map((x) => x.id + x.name).join(), () => AG.agents().map((x) => el('option', { value: x.id, text: x.name })));
          pick.value = a.id;
          input.placeholder = tt('messagePlaceholder', { name: a.name });
          fill(state, a.id + a.status, () => [AG.pill(a.status)]);
          fill(meta, JSON.stringify([a.id, a.ctx, a.ctxTokens, a.branch, a.model, a.tool, a.elapsed, a.tokens, a.cost]), () => [
            el('div', { class: 'mono clip muted' }, a.model ? el('span', { class: 'x-model', text: a.model + ' · ' }) : null, a.branch || '—'),
            el('div', { class: 'mono muted of-small' }, AG.facts(a, ['action', 'elapsed', 'tokens', 'cost'])),
            el('div', { class: 'row' }, el('span', { class: 'muted of-small', text: tt('context', { value: a.ctx === null ? AG.count(a.ctxTokens) : AG.pct(a.ctx) }) }),
              a.ctx === null ? null : el('div', { class: 'bar of-grow', 'aria-hidden': 'true' }, el('i', { style: 'width:' + a.ctx + '%' })))]);
          stop.hidden = !a.running;
          const mine = AG.perms().filter((p) => p.agent === a.id);
          fill(perm, mine.map((p) => p.id).join(), () => permNodes(mine));
          const task = AG.opt('show.task') && a.task ? [{ who: 'system', text: tt('myTask', { task: a.task }) }] : [];
          const said = [...task, ...(AG.state.chats[a.id] || [])];
          if (fill(log, JSON.stringify([a.id, said.length, said[said.length - 1]]), () => said.map((m) => el('p', { class: 'of-msg', 'data-who': m.who },
            m.who === 'system' ? null : el('b', { text: m.who === 'user' ? tt('you') : a.name }), m.text)))) log.scrollTop = log.scrollHeight;
        };
      }

      /* Sticky notes */
      {
        const board = el('div', { class: 'of-notes scroll' });
        const input = el('input', { type: 'text', 'data-key': 'office-note', 'aria-label': tt('noteLabel'), placeholder: tt('notePlaceholder'), maxlength: 80,
          oninput: () => { noteDraft = input.value; } });
        input.value = noteDraft;
        frame('notes', el('div', { class: 'of-body' }, board,
          el('form', { class: 'row', onsubmit: (e) => {
            e.preventDefault();
            const text = input.value.trim();
            if (!text) return;
            notes.unshift(text);
            input.value = '';
            noteDraft = '';
            update();
          } }, input, el('button', { class: 'btn', type: 'submit', text: tt('pin') }))));
        updaters.notes = () => {
          const list = [...AG.agents()].sort((a, b) => RANK[a.status] - RANK[b.status]);
          fill(board, JSON.stringify([notes, AG.state.selected, list.map((a) => [a.id, a.status, a.task, a.name])]), () => [
            notes.map((text, i) => el('button', { type: 'button', class: 'of-note', 'data-s': 'own', 'data-k': 'own' + i, title: tt('unpin'),
              onclick: () => { notes.splice(i, 1); update(); } }, el('span', { class: 'of-note-t', text }), el('small', { text: tt('ownNote') }))),
            list.map((a) => el('button', { type: 'button', class: 'of-note', 'data-s': a.status, 'data-k': a.id, 'aria-pressed': String(a.id === AG.state.selected),
              onclick: () => AG.select(a.id) }, el('span', { class: 'of-note-t x-task', text: a.task || a.role || a.name }),
            el('small', { text: a.name + ' · ' + AG.STATUS[a.status] }))),
          ].flat());
        };
      }

      /* Mission control */
      {
        const heading = el('h3', { class: 'clip' });
        const progress = el('i');
        const percent = el('span', { class: 'of-small muted' });
        const bar = el('div', { class: 'row x-progress' }, el('div', { class: 'bar of-grow', 'aria-hidden': 'true' }, progress), percent);
        const stats = el('div', { class: 'of-stats x-stats' });
        const decisions = el('div', { class: 'of-perms x-approvals', tabindex: -1 });
        const count = el('span', { class: 'of-small muted' });
        frame('mission', el('div', { class: 'of-body scroll' },
          heading, bar, stats,
          el('div', { class: 'of-grid2' },
            el('button', { type: 'button', class: 'btn', text: tt('newAgent'), onclick: () => AG.actions.addAgent() }),
            el('button', { type: 'button', class: 'btn', text: tt('window.files'), onclick: () => open('files', true) })),
          el('div', { class: 'row of-between x-approvals' }, el('h3', { text: tt('decisions') }), count),
          decisions));
        updaters.mission = () => {
          const list = AG.agents();
          const pending = AG.perms();
          const known = list.map((a) => a.progress).filter((v) => v !== null);
          const done = known.length ? Math.round(known.reduce((s, v) => s + v, 0) / known.length) : null;
          heading.textContent = AG.project();
          bar.hidden = done === null;
          progress.style.width = (done || 0) + '%';
          percent.textContent = done === null ? '' : tt('percentDone', { pct: done });
          const cells = [[tt('stat.agents'), list.length, ''], [tt('stat.done'), list.filter((a) => a.status === 'done').length, 'done'],
            [tt('stat.errors'), list.filter((a) => a.status === 'err').length, 'err'], [tt('stat.decisions'), pending.length, 'wait']];
          fill(stats, cells.map((c) => c[1]).join(), () => cells.map(([label, n, s]) => el('div', { class: 'of-stat', 'data-s': s }, el('b', { text: n }), el('span', { text: label }))));
          count.textContent = tt('waiting', { n: pending.length });
          fill(decisions, 'p' + pending.map((p) => p.id).join(), () => pending.length ? permNodes(pending) : [el('p', { class: 'muted', text: tt('noPending') })]);
        };
      }

      /* Changed files */
      {
        const list = el('div', { class: 'of-files scroll' });
        const name = el('strong', { class: 'clip' });
        const info = el('span', { class: 'muted of-small clip' });
        const code = el('pre', { class: 'of-code scroll', tabindex: 0, 'aria-label': tt('path') });
        const copy = el('button', { type: 'button', class: 'btn', 'data-key': 'office-copy', text: tt('copy'), onclick: () => AG.actions.copy(fileSel) });
        frame('files', el('div', { class: 'of-split' }, list,
          el('div', { class: 'of-preview' },
            el('div', { class: 'row of-between' }, el('div', { class: 'of-stack' }, name, info), copy),
            code)));
        updaters.files = () => {
          const files = AG.state.files.filter((f) => AG.agent(f.agent));
          if (files.length && !files.some((f) => f.path === fileSel)) fileSel = files[0].path;
          fill(list, JSON.stringify([fileSel, files.map((f) => f.path + f.agent)]), () => files.length ? files.map((f) => el('button', {
            type: 'button', class: 'of-file', 'data-k': f.path, 'aria-pressed': String(f.path === fileSel), onclick: () => { fileSel = f.path; update(); } },
          el('span', { class: 'of-type mono', text: f.type }),
          el('span', { class: 'of-stack' }, el('span', { class: 'clip', text: f.name }), el('small', { class: 'muted clip', text: nameOf(f.agent) })))) :
            [el('p', { class: 'muted', text: tt('noFiles') })]);
          const file = files.find((f) => f.path === fileSel);
          name.textContent = file ? file.name : tt('noSelection');
          info.textContent = file ? tt('changedBy', { name: nameOf(file.agent) }) : '';
          copy.hidden = !file;
          fill(code, file ? file.path : '-', () => (file ? [el('code', { text: file.path })] : []));
        };
      }

      /* Feed */
      {
        const list = el('div', { class: 'of-feed scroll', tabindex: 0, 'aria-label': tt('events') });
        const only = el('input', { type: 'checkbox', 'data-key': 'office-only', onchange: () => { feedOnlySelected = only.checked; update(); } });
        only.checked = feedOnlySelected;
        frame('feed', el('div', { class: 'of-body' }, el('label', { class: 'row of-small' }, only, tt('onlySelected')), list));
        updaters.feed = () => {
          const rows = AG.feed().filter((f) => !feedOnlySelected || f.agent === AG.state.selected).reverse();
          fill(list, JSON.stringify([feedOnlySelected, AG.state.selected, rows.length, rows[0]]), () => rows.length ? rows.map((f, i) => el('button', {
            type: 'button', class: 'of-event', 'data-k': f.time + f.agent + i, onclick: () => AG.select(f.agent) },
          el('span', { class: 'mono muted', text: AG.clock(f.time) }), el('b', { text: nameOf(f.agent) }), el('span', { text: f.text }))) :
            [el('p', { class: 'muted', text: tt('noEvents') })]);
        };
      }

      /* ----- Dock and zoom ----- */
      const dockButtons = {};
      const badge = el('span', { class: 'of-badge x-approvals' });
      const dock = el('div', { class: 'of-dock panel', role: 'toolbar', 'aria-label': tt('dock') });
      WINS.forEach((id) => {
        const b = el('button', { type: 'button', class: 'of-tab', 'data-key': 'office-tab-' + id, onclick: () => (isMin(id) ? open(id, true) : close(id)) }, icon(id), el('span', { text: tt('short.' + id) }), id === 'mission' ? badge : null);
        dockButtons[id] = b;
        if (id === 'feed') b.classList.add('x-log');
        dock.append(b);
      });
      const zoomBy = (factor) => { cam.zoom = Math.max(0.7, Math.min(2.6, cam.zoom * factor)); aim(); };
      const fit = () => { cam.zoom = AG.opt('zoom') / 100; cam.panX = 0; cam.panY = 0; aim(); };
      dock.append(el('span', { class: 'of-sep', 'aria-hidden': 'true' }),
        el('button', { class: 'of-tab', type: 'button', 'aria-label': tt('zoomOut'), title: tt('zoomOut'), onclick: () => zoomBy(1 / 1.2) }, icon('minus')),
        el('button', { class: 'of-tab', type: 'button', 'aria-label': tt('fit'), title: tt('fit'), onclick: fit }, icon('fit')),
        el('button', { class: 'of-tab', type: 'button', 'aria-label': tt('zoomIn'), title: tt('zoomIn'), onclick: () => zoomBy(1.2) }, icon('plus')));
      stage.append(dock);
      function syncDock() {
        const n = AG.perms().length;
        WINS.forEach((id) => {
          dockButtons[id].setAttribute('aria-pressed', String(!isMin(id)));
          dockButtons[id].setAttribute('aria-label', tt('window.' + id) + (id === 'mission' && n ? ', ' + tt('waiting', { n }) : ''));
          dockButtons[id].title = tt('window.' + id);
        });
        badge.textContent = n;
        badge.hidden = !n;
      }

      /* ----- Camera ----- */
      if (AG.opt('zoom') && AG.opt('zoom') !== zoomSetting) {
        zoomSetting = AG.opt('zoom');
        cam.zoom = zoomSetting / 100;
      }
      let target = { s: 1, x: 0, y: 0 };
      function aim() {
        if (!size.w) return;
        let left = 0;
        let right = 0;
        let bottom = 46;
        const held = (id) => !isMin(id) && !wins[id].moved;
        if (held('console') || held('notes')) left = dims('console').w;
        if (held('mission')) right = dims('mission').w;
        if (held('feed')) right = Math.max(right, dims('feed').w + (held('mission') ? dims('mission').w : 0) - 80);
        if (held('files')) bottom += dims('files').h * (narrow() ? 0.5 : 0.92);
        /* The corners of an isometric room are empty, so windows may overlap them a little. */
        const fw = Math.max(240, size.w - (left + right) * 0.88);
        const fh = Math.max(220, size.h - bottom);
        const s = Math.min(fw / pl.width, fh / pl.height, 3.4) * cam.zoom;
        target = { s, x: left * 0.88 + fw / 2 - pl.width * s / 2 + cam.panX, y: fh / 2 - pl.height * s / 2 + cam.panY };
        if (!view || !AG.motion()) view = { ...target };
        paintNow();
      }

      /* ----- Couriers: finished or running work walks to the parent's desk ----- */
      const seatOf = (id) => pl.seats.find((s) => s.a.id === id);
      function courierState(t) {
        const out = new Map();
        if (!AG.motion()) return out;
        const able = pl.seats.filter((s) => s.a.parent && !s.a.attached && seatOf(s.a.parent) && (s.a.status === 'run' || s.a.status === 'done') && s.a.id !== AG.state.selected);
        const lanes = Math.min(3, Math.ceil(able.length / 3));
        for (let lane = 0; lane < lanes; lane += 1) {
          const period = 11;
          const local = t + lane * period / lanes;
          const round = Math.floor(local / period);
          const s = able[(round * lanes + lane) % able.length];
          const k = (local % period) / period;
          if (k > 0.82 || out.has(s.a.id)) continue;
          const to = seatOf(s.a.parent);
          const path = [[s.x + 0.65, s.y + 0.4], [s.x - 0.25, s.y + 0.4], [s.x - 0.25, to.y + 2], [to.x + 0.9, to.y + 2]];
          const lens = path.slice(1).map((p, i) => Math.hypot(p[0] - path[i][0], p[1] - path[i][1]));
          const total = lens.reduce((a, b) => a + b, 0);
          const half = k / 0.41;
          let left = (half <= 1 ? half : 2 - half) * total;
          let i = 0;
          while (i < lens.length - 1 && left > lens[i]) { left -= lens[i]; i += 1; }
          const f = lens[i] ? left / lens[i] : 0;
          out.set(s.a.id, { s, x: path[i][0] + (path[i + 1][0] - path[i][0]) * f, y: path[i][1] + (path[i + 1][1] - path[i][1]) * f });
        }
        return out;
      }

      /* ----- Drawing ----- */
      function scene(t, walking) {
        wg.clearRect(0, 0, work.width, work.height);
        wg.drawImage(bg, 0, 0);
        /* Work links of the selected agent, with packets flowing towards the parent. */
        const sel = AG.state.selected;
        pl.seats.forEach((s) => {
          const p = s.a.parent && !s.a.attached && seatOf(s.a.parent);
          if (!p) return;
          const hot = s.a.id === sel || p.a.id === sel;
          const a = [s.x + 0.9, s.y + 1.8];
          const b = [p.x + 0.9, p.y + 1.8];
          const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const n = Math.max(2, Math.floor(len / 0.45));
          for (let i = 0; i <= n; i += 1) {
            const [px, py] = art.iso(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n);
            art.rect(px - 1, py, hot ? 3 : 2, hot ? 2 : 1, hot ? P.t.accent : P.mix(P.t.mute, P.floor, 0.55));
          }
          if (s.a.status === 'run' || hot) {
            const k = (t * 1.6 / Math.max(1, len) + s.seed * 0.23) % 1;
            const [px, py] = art.iso(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, 2);
            art.rect(px - 2, py - 2, 4, 4, P.t[s.a.status]);
            art.rect(px - 1, py - 1, 2, 2, P.L);
          }
        });
        const items = props(pl, P, art, t);
        pl.seats.forEach((s) => items.push({ d: s.x + s.y + 1.6, draw: () => desk(art, P, s, walking.has(s.a.id), t, s.a.id === sel) }));
        walking.forEach((w) => items.push({ d: w.x + w.y, draw: () => {
          const [px, py] = art.iso(w.x, w.y);
          art.rect(px - 6, py - 1, 12, 3, P.mix(P.floor, P.D, 0.4));
          person(art, P, px, py, w.s.seed, w.s.a.status, 'walk', t);
        } }));
        items.sort((a, b) => a.d - b.d).forEach((i) => i.draw());
      }

      const toScreen = (x, y, z) => {
        const [ax, ay] = art.iso(x, y, z);
        return [view.x + ax * view.s, view.y + ay * view.s];
      };
      const clipText = (text, max) => (text.length > max ? text.slice(0, max - 1) + '…' : text);
      const overlaps = (r) => labelRects.some((o) => r.x < o.x + o.w + 3 && o.x < r.x + r.w + 3 && r.y < o.y + o.h + 2 && o.y < r.y + r.h + 2);
      /* Try spots around the anchor until one is free, so labels never cover each other. */
      function slot(ax, ay, w, h, tries) {
        for (let i = 0; i < tries; i += 1) {
          const row = Math.ceil(i / 2) * (i % 2 ? -1 : 1);
          for (const dx of [0, -w * 0.55, w * 0.55, -w * 1.05, w * 1.05]) {
            const r = { x: Math.round(Math.max(2, Math.min(size.w - w - 2, ax - w / 2 + dx))), y: Math.round(Math.max(2, Math.min(size.h - h - 46, ay - h + row * (h + 3)))), w, h };
            if (!overlaps(r)) return r;
          }
        }
        return null;
      }
      function plate(r, fillColor, stroke, lw) {
        g.fillStyle = fillColor;
        g.fillRect(r.x, r.y, r.w, r.h);
        g.strokeStyle = stroke;
        g.lineWidth = lw;
        g.strokeRect(r.x + lw / 2, r.y + lw / 2, r.w - lw, r.h - lw);
      }
      function leader(r, x, y, c) {
        const cx = Math.max(r.x + 4, Math.min(r.x + r.w - 4, x));
        const cy = y < r.y ? r.y : r.y + r.h;
        if (Math.hypot(cx - x, cy - y) < 8) return;
        g.strokeStyle = c;
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(cx, cy);
        g.stroke();
      }
      function shape(status, x, y) {
        g.fillStyle = g.strokeStyle = P.t[status];
        g.lineWidth = 2;
        g.beginPath();
        if (status === 'run') { g.moveTo(x - 3, y - 4); g.lineTo(x + 4, y); g.lineTo(x - 3, y + 4); g.closePath(); g.fill(); }
        else if (status === 'wait') { g.fillRect(x - 3, y - 4, 2.5, 8); g.fillRect(x + 1, y - 4, 2.5, 8); }
        else if (status === 'err') { g.moveTo(x - 3, y - 3); g.lineTo(x + 3, y + 3); g.moveTo(x + 3, y - 3); g.lineTo(x - 3, y + 3); g.stroke(); }
        else if (status === 'idle') { g.fillRect(x - 4, y - 1, 8, 2); }
        else { g.moveTo(x - 4, y); g.lineTo(x - 1, y + 3); g.lineTo(x + 4, y - 3); g.stroke(); }
      }

      function labels(t, walking) {
        labelRects = [];
        const fs = Math.max(9, Math.round((narrow() ? 11 : 12) * AG.opt('nodeSize') / 100));
        const names = AG.opt('names');
        const h = fs + 8;
        const sel = AG.state.selected;
        const order = [...pl.seats].sort((a, b) => (walking.has(a.a.id) - walking.has(b.a.id)) || ((b.a.id === sel) - (a.a.id === sel)) || (a.x + a.y) - (b.x + b.y));
        const heads = new Map();
        g.textBaseline = 'middle';
        g.textAlign = 'left';
        g.font = '600 ' + fs + 'px ' + font;
        order.forEach((s) => {
          const w = walking.get(s.a.id);
          const [ax, ay] = w ? toScreen(w.x, w.y, 36) : toScreen(s.x + 0.65, s.y + 0.55, 38);
          const wide = names ? g.measureText(s.a.name).width + 26 : h; // without names only the status shape stays
          const r = slot(ax, ay, wide, h, 60) || { x: ax - wide / 2, y: ay, w: wide, h };
          labelRects.push(r);
          heads.set(s.a.id, { r, ax, ay });
          s.label = r;
          const on = s.a.id === sel;
          leader(r, ax, ay + 6, P.t[s.a.status]);
          plate(r, on ? P.t.accent : P.t.surface, on ? P.t.accent : P.t[s.a.status], 1);
          if (on) { g.fillStyle = P.t.surface; g.fillRect(r.x + 3, r.y + 3, 14, r.h - 6); }
          shape(s.a.status, r.x + 10, r.y + r.h / 2);
          g.fillStyle = on ? AG.color('accent-ink') : P.t.ink;
          if (names) g.fillText(s.a.name, r.x + 20, r.y + r.h / 2 + 0.5);
        });
        /* Speech bubbles are optional: they appear only where there is free room. */
        const speakers = [...pl.seats].sort((a, b) => ((b.a.id === sel) - (a.a.id === sel)) || RANK[a.a.status] - RANK[b.a.status]);
        let chatter = 0;
        g.font = fs + 'px ' + font;
        if (!AG.opt('bubbles')) speakers.length = 0;
        speakers.forEach((s) => {
          const a = s.a;
          const said = talk[a.id] && talk[a.id].until > Date.now() ? talk[a.id].text : null;
          const urgent = a.status === 'wait' || a.status === 'err' || a.id === sel;
          const turn = Math.floor(t / 5 + s.seed * 0.6) % 3 === 0;
          if (!said && !urgent && !(turn && chatter < 3)) return;
          if (!urgent) chatter += 1;
          const working = [AG.opt('show.action') && a.tool ? a.tool : tt('bubble.working'), AG.opt('show.progress') && a.progress !== null ? a.progress + '%' : null].filter(Boolean).join(' · ');
          const idle = { wait: tt('bubble.wait') + (AG.opt('show.action') && a.tool ? ': ' + a.tool : ''), err: tt('bubble.err'), done: tt('bubble.done'), idle: tt('bubble.idle') };
          let text = (AG.opt('show.log') && said) || idle[a.status] || working;
          text = clipText(text, narrow() ? 26 : 34);
          if (a.status === 'run' && !(AG.opt('show.log') && said) && AG.motion()) text += '.'.repeat(Math.floor(t * 3) % 4).padEnd(3, ' ');
          const { r: name, ax } = heads.get(a.id);
          const r = slot(ax, name.y - 7, g.measureText(text).width + 16, h + 2, 5);
          if (!r) return;
          labelRects.push(r);
          leader(r, name.x + name.w / 2, name.y, P.t[a.status]);
          plate(r, P.mix(P.t[a.status], P.t.surface, 0.86), P.t[a.status], a.status === 'run' ? 1 : 2);
          g.fillStyle = P.t.ink;
          g.fillText(text, r.x + 8, r.y + r.h / 2 + 0.5);
        });
        /* Room signs on the front corner of each rug. */
        g.font = '700 ' + fs + 'px ' + font;
        g.textAlign = 'center';
        pl.pods.forEach((pod) => {
          const text = shortGroup(pod.group);
          const [ax, ay] = toScreen(pod.x + 4.6, pod.y + 4.6, 0);
          const r = slot(ax, ay + 4, g.measureText(text).width + 14, h, 5);
          if (!r) return;
          labelRects.push(r);
          plate(r, P.mix(P.t.surface, P.floor, 0.35), P.t.line, 1);
          g.fillStyle = P.t.mute;
          g.fillText(text, r.x + r.w / 2, r.y + r.h / 2 + 0.5);
        });
      }

      function draw(t) {
        if (dead || !view) return;
        const dpr = Math.min(2, devicePixelRatio || 1) * AG.scale();
        const walking = courierState(t);
        scene(t, walking);
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, size.w, size.h);
        g.imageSmoothingEnabled = false;
        g.drawImage(work, Math.round(view.x), Math.round(view.y), Math.round(pl.width * view.s), Math.round(pl.height * view.s));
        labels(t, walking);
        pl.seats.forEach((s) => {
          const w = walking.get(s.a.id);
          const [px, py] = w ? toScreen(w.x, w.y, 34) : toScreen(s.x + 0.65, s.y + 0.55, 36);
          const b = s.button.style;
          b.left = Math.round(px - 11 * view.s) + 'px';
          b.top = Math.round(py) + 'px';
          b.width = Math.round(22 * view.s) + 'px';
          b.height = Math.round(32 * view.s) + 'px';
        });
      }
      const paintNow = () => draw(AG.motion() ? clockT : 0);

      /* ----- Selection by pointer and keyboard ----- */
      function choose(id) {
        AG.select(id);
        if (isMin('console')) open('console');
        else front('console');
      }
      /* One real button per agent lies over its sprite; buttons survive data refreshes. */
      const hitButtons = new Map();
      function seatButtons() {
        for (const s of pl.seats) {
          let button = hitButtons.get(s.a.id);
          if (!button) {
            const id = s.a.id;
            button = el('button', { type: 'button', class: 'of-hit', 'data-k': id, 'data-key': 'office-hit-' + id, onclick: () => choose(id) });
            hitButtons.set(id, button);
            hits.append(button);
          }
          s.button = button;
        }
        for (const [id, button] of hitButtons) {
          if (!seatOf(id)) { button.remove(); hitButtons.delete(id); }
        }
      }
      seatButtons();
      hits.addEventListener('keydown', (e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        const i = pl.seats.findIndex((s) => s.button === e.target);
        if (i < 0) return;
        e.preventDefault();
        const next = pl.seats[(i + step + pl.seats.length) % pl.seats.length];
        next.button.focus();
        AG.select(next.a.id);
      });

      let pan = null;
      const at = (e) => { const b = canvas.getBoundingClientRect(); return [(e.clientX - b.left) / AG.scale(), (e.clientY - b.top) / AG.scale()]; };
      const labelAt = ([x, y]) => pl.seats.find((s) => s.label && x >= s.label.x && x <= s.label.x + s.label.w && y >= s.label.y && y <= s.label.y + s.label.h);
      canvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        pan = { x: e.clientX, y: e.clientY, px: cam.panX, py: cam.panY, moved: false };
        canvas.setPointerCapture(e.pointerId);
      });
      canvas.addEventListener('pointermove', (e) => {
        if (!pan) { canvas.style.cursor = labelAt(at(e)) ? 'pointer' : 'grab'; return; }
        const dx = (e.clientX - pan.x) / AG.scale();
        const dy = (e.clientY - pan.y) / AG.scale();
        if (!pan.moved && Math.hypot(dx, dy) < 5) return;
        pan.moved = true;
        canvas.style.cursor = 'grabbing';
        cam.panX = Math.max(-size.w / 2, Math.min(size.w / 2, pan.px + dx));
        cam.panY = Math.max(-size.h / 2, Math.min(size.h / 2, pan.py + dy));
        aim();
        view = { ...target };
        paintNow();
      });
      canvas.addEventListener('pointerup', (e) => {
        if (pan && !pan.moved) { const s = labelAt(at(e)); if (s) choose(s.a.id); }
        pan = null;
      });
      canvas.addEventListener('pointercancel', () => { pan = null; });
      canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1); }, { passive: false });

      /* ----- Updates ----- */
      function update() {
        if (!size.w) return;
        WINS.forEach((id) => { if (!isMin(id)) updaters[id](); });
        syncDock();
        pl.seats.forEach((s) => {
          s.button.setAttribute('aria-label', s.a.name + ', ' + AG.STATUS[s.a.status] + '. ' + (s.a.task || ''));
          s.button.setAttribute('aria-pressed', String(s.a.id === AG.state.selected));
        });
      }
      const eventKey = (f) => (f ? f.time + f.agent + f.text : '');
      let seen = eventKey(AG.feed()[AG.feed().length - 1]);
      /* Every data refresh brings new agent objects, so the plan and the room are rebuilt. */
      function rebuild() {
        const last = AG.feed()[AG.feed().length - 1];
        if (last && eventKey(last) !== seen) talk[last.agent] = { text: last.text, until: Date.now() + 4000 };
        seen = eventKey(last);
        const { width, height } = pl;
        pl = plan();
        if (bg.width !== pl.width || bg.height !== pl.height) {
          bg.width = work.width = pl.width;
          bg.height = work.height = pl.height;
        }
        const room = bg.getContext('2d');
        room.clearRect(0, 0, bg.width, bg.height);
        drawRoom(room, P, pl);
        art = painter(wg, pl.ox, pl.oy);
        seatButtons();
        if (width !== pl.width || height !== pl.height) aim();
      }
      AG.on((e) => {
        if (e.type === 'data') rebuild();
        update();
        paintNow();
      });

      function resize() {
        const w = stage.clientWidth;
        const h = stage.clientHeight;
        if (!w || !h) return;
        size = { w, h };
        const dpr = Math.min(2, devicePixelRatio || 1) * AG.scale();
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        view = null;
        layoutWins();
        update();
        paintNow();
      }
      const observer = new ResizeObserver(resize);
      observer.observe(stage);
      resize();

      const off = AG.tick((t, dt) => {
        clockT = t;
        if (view) {
          const k = dt ? Math.min(1, dt * 9) : 1;
          view.s += (target.s - view.s) * k;
          view.x += (target.x - view.x) * k;
          view.y += (target.y - view.y) * k;
        }
        draw(t);
      });

      AG.reveal = () => AG.actions.revealApprovals();

      return () => {
        dead = true;
        off();
        observer.disconnect();
      };
    }
  });
}
