// Shared state and helpers for the views. The data comes from the app snapshot
// through model.js; every action goes back to the app through `actions`.
import { toView } from './model.js';

const SVGNS = 'http://www.w3.org/2000/svg';
const STORE = 'agentorium.views';
const THEME_IDS = ['mely', 'neon', 'jeg', 'foszfor', 'muszer', 'tervrajz'];
const WITH_DARK = ['jeg']; // light themes that also have a dark variant
const REFRESH_MS = 250;

function build(node, attrs, kids) {
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'text') node.textContent = value;
    else if (key === 'style') node.style.cssText = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

function read() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE));
    if (saved && typeof saved === 'object') return saved;
  } catch {
    // Corrupt or unavailable storage: use the defaults.
  }
  return {};
}

export function createCore({ root, header, stage, toastNode, actions, i18n }) {
  const el = (tag, attrs, ...kids) => build(document.createElement(tag), attrs, kids);
  const svg = (tag, attrs, ...kids) => build(document.createElementNS(SVGNS, tag), attrs, kids);
  const t = (key, params) => i18n.t('views.' + key, params);
  const shadow = root.getRootNode();
  const active = () => shadow.activeElement;

  const state = { selected: null, lead: null, agents: [], perms: [], feed: [], files: [], chats: {}, projectDir: '' };
  const STATUS = {};
  const GROUPS = {};
  const THEMES = {};
  const listeners = new Set();
  const ticks = new Set();
  const views = [];
  const hooks = {}; // filled in by settings.js
  const saved = read();
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  let current = null;
  let cleanup = null;
  let unsubs = [];
  let motionChoice = null; // null follows the system setting
  let speed = 1;
  let clockTime = 0; // animation time, scaled by the speed setting
  let frame = 0;
  let last = 0;
  let visible = false;
  let dirty = false;
  let timer = 0;
  let toastTimer = 0;
  let signature = '';
  let snapshot = null;
  let shownLead = null;
  let api = null;

  const agents = () => state.agents;
  const agent = (id) => state.agents.find((a) => a.id === id);
  const lead = () => agent(state.lead);
  const children = (id) => state.agents.filter((a) => a.parent === id);
  const perms = () => state.perms.filter((p) => agent(p.agent));
  const feed = () => state.feed;
  const motion = () => motionChoice ?? !reduce.matches;
  const color = (name) => getComputedStyle(root).getPropertyValue('--' + name).trim();

  /* ---------- formatting: a dash stands for "not measured" ---------- */
  const DASH = '—';
  const pct = (value) => (value === null ? DASH : value + '%');
  const count = (value) => {
    if (value === null) return DASH;
    if (value < 1000) return String(value);
    return value < 1e6 ? Math.round(value / 1000) + 'k' : (value / 1e6).toFixed(1) + 'M';
  };
  const duration = (ms) => {
    if (ms === null) return DASH;
    const minutes = Math.floor(ms / 60000);
    if (minutes < 60) return t('minutes', { m: minutes });
    return t('hours', { h: Math.floor(minutes / 60), m: minutes % 60 });
  };
  const money = (value) => (value === null ? DASH : '$' + value.toFixed(2));
  const clock = (iso) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' : date.toTimeString().slice(0, 8);
  };
  const project = () => state.projectDir.split(/[\\/]/).filter(Boolean).pop() || DASH;

  function relabel() {
    for (const id of ['run', 'wait', 'err', 'done', 'idle']) STATUS[id] = t('status.' + id);
    for (const id of THEME_IDS) THEMES[id] = t('theme.' + id);
  }

  /* ---------- events and animation ---------- */
  function emit(type) {
    for (const fn of [...listeners]) fn({ type });
    if (hooks.data) hooks.data();
  }
  /* Listeners registered through on() are removed automatically when the view changes. */
  function on(fn) {
    listeners.add(fn);
    const off = () => listeners.delete(fn);
    unsubs.push(off);
    return off;
  }
  /* Frame callbacks get (seconds, delta). Runs once when motion is off, so canvases still paint. */
  function tick(fn) {
    ticks.add(fn);
    if (motion()) run(); else requestAnimationFrame(() => fn(0, 0));
    return () => ticks.delete(fn);
  }
  function loop(now) {
    frame = 0;
    if (!visible || !motion() || !ticks.size) return;
    const dt = Math.min(0.05, (now - last) / 1000 || 0) * speed;
    last = now;
    clockTime += dt;
    for (const fn of ticks) fn(clockTime, dt);
    run();
  }
  function run() { if (!frame && visible && motion()) frame = requestAnimationFrame(loop); }
  function repaint() { if (motion()) run(); else for (const fn of ticks) fn(0, 0); }

  function toast(text) {
    toastNode.textContent = text;
    toastNode.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastNode.classList.remove('show'), 2400);
  }

  /* ---------- data ---------- */
  function apply() {
    const next = toView(snapshot);
    Object.assign(state, {
      lead: next.lead, agents: next.agents, perms: next.perms, feed: next.feed, files: next.files,
      projectDir: next.projectDir,
      chats: Object.fromEntries(next.agents.map((a) => [a.id,
        a.messages.map((m) => ({ who: m.sender === 'user' || m.sender === 'agent' ? m.sender : 'system', text: m.text }))])),
    });
    for (const key of Object.keys(GROUPS)) delete GROUPS[key];
    for (const a of next.agents) GROUPS[a.group] = a.group || DASH;
    state.selected = agent(next.selected) ? next.selected : (agent(state.selected) ? state.selected : next.lead);
  }

  /* Redraw without losing the focused field or a half typed text. */
  function redraw() {
    timer = 0;
    if (!visible) { dirty = true; return; }
    const focus = active();
    // An open drop-down would close under the user's pointer. A rebuild leaves the header's alone.
    if (focus?.tagName === 'SELECT' && stage.contains(focus) && !focus.dataset.picked) { schedule(); return; }
    dirty = false;
    const key = focus?.getAttribute('data-key');
    const range = key && typeof focus.selectionStart === 'number' ? [focus.selectionStart, focus.selectionEnd] : null;
    apply();
    emit('data');
    repaint();
    if (!key) return;
    const field = stage.querySelector('[data-key="' + CSS.escape(key) + '"]');
    if (!field) return;
    if (field !== active()) field.focus({ preventScroll: true });
    if (range && typeof field.setSelectionRange === 'function') field.setSelectionRange(...range);
  }
  function schedule() { if (!timer) timer = setTimeout(redraw, REFRESH_MS); }

  function update(next) {
    snapshot = next;
    const text = JSON.stringify([next.agents, next.permissions, next.activities?.[0]?.id, next.projectDir]);
    const selected = next.selectedAgentId;
    if (text !== signature) {
      signature = text;
      if (current) schedule();
      else apply();
    } else if (selected && selected !== state.selected && agent(selected)) {
      state.selected = selected;
      emit('select');
      repaint();
    }
  }

  /* ---------- actions ---------- */
  function select(id) {
    if (!agent(id) || state.selected === id) return;
    state.selected = id;
    emit('select');
    repaint();
    actions.select(id);
  }
  function send(agentId, text) {
    const clean = String(text || '').trim();
    if (!clean || !agent(agentId)) return false;
    // Resolves to false when the server refused it, so the form keeps the text.
    return Promise.resolve(actions.send(agentId, clean));
  }
  /* The views only point at a pending request. Approving happens in the app's own strip. */
  function permCard(p) {
    return el('div', { class: 'perm x-approvals' },
      el('strong', { text: t('permAsks', { name: agent(p.agent)?.name || p.agent, tool: p.tool }) }),
      el('code', { text: p.detail }),
      el('div', { class: 'row' },
        el('button', { type: 'button', class: 'btn primary', onclick: actions.revealApprovals, text: t('permReview') })));
  }
  const pill = (status) => el('span', { class: 'pill', 'data-s': status, text: STATUS[status] });
  const avatar = (a) => el('span', { class: 'ava', 'data-s': a.status, 'aria-hidden': 'true', text: a.name.slice(0, 2) });

  function usage(a) {
    return {
      model: a.model || DASH, action: a.tool || DASH, elapsed: duration(a.elapsed),
      tokens: a.tokens === null ? DASH : t('tokens', { n: count(a.tokens) }), cost: money(a.cost),
    };
  }
  /* One line of optional facts; each part can be switched off in the settings. */
  const facts = (a, keys = ['model', 'action', 'elapsed', 'tokens', 'cost']) => {
    const u = usage(a);
    return el('span', { class: 'facts' }, keys.map((k) => el('span', { class: 'x-' + k, title: t('fact.' + k), text: u[k] })));
  };
  const scale = () => Number(root.style.getPropertyValue('--ui')) || 1;

  /* ---------- view switching and appearance ---------- */
  function store() {
    try {
      localStorage.setItem(STORE, JSON.stringify({ view: current?.id, theme: root.dataset.theme, mode: root.dataset.mode }));
    } catch {
      // Storage may be blocked; keep working in memory.
    }
  }

  const nav = el('nav', { class: 'views' });
  const themeSelect = el('select', { onchange: () => setTheme(themeSelect.value) });
  const themeLabel = el('span');
  const darkButton = el('button', { type: 'button', class: 'btn', onclick: () => {
    root.dataset.mode = root.dataset.mode === 'dark' ? 'light' : 'dark';
    syncHeader();
    show(current.id);
  } });
  const motionButton = el('button', { type: 'button', class: 'btn', onclick: () => {
    if (hooks.motionToggle) hooks.motionToggle(!motion());
    else setPrefs({ motion: !motion(), speed });
  } });
  header.append(nav, el('label', { class: 'pick' }, themeLabel, themeSelect), darkButton, motionButton);

  function syncHeader() {
    const { theme, mode } = root.dataset;
    themeLabel.textContent = t('theme.label');
    themeSelect.value = theme;
    darkButton.hidden = !WITH_DARK.includes(theme);
    darkButton.setAttribute('aria-pressed', String(mode === 'dark'));
    darkButton.textContent = t(mode === 'dark' ? 'darkOn' : 'darkOff');
    motionButton.setAttribute('aria-pressed', String(motion()));
    motionButton.textContent = t(motion() ? 'motionOn' : 'motionOff');
    root.classList.toggle('still', !motion());
    for (const b of nav.children) b.setAttribute('aria-current', String(b.dataset.view === current?.id));
  }
  function setPrefs(prefs) {
    motionChoice = prefs.motion;
    speed = prefs.speed;
    syncHeader();
    repaint();
  }
  function fillHeader() {
    relabel();
    nav.setAttribute('aria-label', t('title'));
    nav.replaceChildren(...views.map((v) => el('button', {
      type: 'button', 'data-view': v.id, onclick: () => show(v.id), text: t('view.' + v.id),
    })));
    themeSelect.replaceChildren(...THEME_IDS.map((id) => el('option', { value: id, text: THEMES[id] })));
    syncHeader();
  }

  /* view = { id, mount(root) => optional cleanup function } */
  function register(view) { views.push(view); }
  function unmount() {
    if (cleanup) cleanup();
    cleanup = null;
    unsubs.forEach((off) => off());
    unsubs = [];
    ticks.clear();
    stage.replaceChildren();
  }
  function show(id) {
    const view = views.find((v) => v.id === id) || views[0];
    unmount();
    current = view;
    if (snapshot) apply();
    if (hooks.beforeMount) hooks.beforeMount(view.id);
    const node = el('div', { class: 'view view-' + view.id });
    stage.append(node);
    syncHeader();
    store();
    shownLead = state.lead;
    if (state.lead) cleanup = view.mount(node) || null;
    else node.append(el('p', { class: 'empty muted', text: t('empty') }));
    if (hooks.afterMount) hooks.afterMount(view.id);
    requestAnimationFrame(() => stage.getAnimations({ subtree: true }).forEach((a) => { a.playbackRate = speed; }));
  }
  function setTheme(id) {
    if (!THEME_IDS.includes(id)) return;
    root.dataset.theme = id;
    store();
    if (current) show(current.id);
  }
  function setVisible(next) {
    if (visible === next) return;
    visible = next;
    if (!next) return;
    if (!current) start();
    else if (dirty) redraw();
    run();
  }
  function start() {
    fillHeader();
    if (snapshot) apply();
    show(saved.view);
  }

  root.dataset.theme = THEME_IDS.includes(saved.theme) ? saved.theme : 'mely';
  root.dataset.mode = saved.mode === 'dark' ? 'dark' : 'light';
  // A drop-down that has a new value is closed, so the view may redraw under it.
  stage.addEventListener('change', (e) => { if (e.target.tagName === 'SELECT') e.target.dataset.picked = '1'; });
  stage.addEventListener('pointerdown', (e) => { if (e.target.tagName === 'SELECT') delete e.target.dataset.picked; });
  relabel();
  reduce.addEventListener('change', () => { syncHeader(); repaint(); });
  i18n.onChange(() => {
    signature = '';
    fillHeader();
    if (current) show(current.id);
    if (hooks.relabel) hooks.relabel();
  });
  // Elapsed times move even when nothing else changes.
  setInterval(() => { if (visible && current && state.agents.some((a) => a.status === 'run')) schedule(); }, 30000);
  // A view mounted before the first agent arrived shows the empty text; mount it again.
  listeners.add(() => {
    if (Boolean(state.lead) === Boolean(shownLead)) return;
    shownLead = state.lead;
    queueMicrotask(() => show(current.id));
  });

  api = {
    el, svg, t, state, STATUS, GROUPS, THEMES, root, active, actions,
    agents, agent, lead, children, perms, feed, motion, color, statusColor: color,
    on, tick, repaint, toast, select, send, permCard, pill, avatar, register, show, setTheme, setVisible, update,
    hooks, facts, usage, scale, setPrefs, pct, count, duration, money, clock, project,
    current: () => current && current.id, views: () => views.map((v) => v.id), opt: () => undefined,
  };
  return api;
}
