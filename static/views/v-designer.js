/* Agent designer view: team templates, a layered team graph and drafts that can be
   turned into real agents. Drafts are local; only "Create team" changes anything. */

const ICONS = {
  lead: 'M4 18h16M5 18l-1-10 5 4 3-7 3 7 5-4-1 10',
  code: 'M9 7l-5 5 5 5M15 7l5 5-5 5',
  layout: 'M4 5h16v14H4zM4 10h16M10 10v9',
  check: 'M12 3a9 9 0 100 18 9 9 0 000-18M8 12l3 3 5-6',
  db: 'M5 6c0-4 14-4 14 0s-14 4-14 0v12c0 4 14 4 14 0V6M5 12c0 4 14 4 14 0',
  shield: 'M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6zM12 9v4M12 16v.5',
  book: 'M4 5c3-2 6-1 8 1 2-2 5-3 8-1v13c-3-2-6-1-8 1-2-2-5-3-8-1zM12 6v13',
  gauge: 'M4 17a8 8 0 1116 0M12 17l4-6',
  globe: 'M12 3a9 9 0 100 18 9 9 0 000-18M3 12h18M12 3c-4 5-4 13 0 18M12 3c4 5 4 13 0 18',
  search: 'M11 4a7 7 0 100 14 7 7 0 000-14M16 16l5 5',
  bug: 'M8 9h8v6a4 4 0 01-8 0zM10 9a2 2 0 014 0M4 8l4 3M20 8l-4 3M4 19l4-3M20 19l-4-3M3 13h5M16 13h5',
  rocket: 'M12 3c4 3 5 8 3 13H9C7 11 8 6 12 3M9 13l-4 4v3l4-2M15 13l4 4v3l-4-2M12 8v3',
  stack: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5M3 17l9 5 9-5',
  link: 'M10 14l4-4M8 11l-3 3a3.5 3.5 0 005 5l3-3M16 13l3-3a3.5 3.5 0 00-5-5l-3 3',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  talk: 'M4 5h16v11H10l-5 4v-4H4z',
  trash: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13',
  clear: 'M5 5l14 14M19 5L5 19',
  doc: 'M6 3h9l4 4v14H6zM15 3v4h4M9 12h7M9 16h7',
  up: 'M12 16V4M7 9l5-5 5 5M5 20h14',
  down: 'M12 4v12M7 11l5 5 5-5M5 20h14',
  save: 'M5 4h12l3 3v13H5zM8 4v5h8V4M8 20v-6h9v6'
};

const STAGES = [{ key: 'strategy', tone: 'wait' }, { key: 'research', tone: 'accent-2' }, { key: 'build', tone: 'accent' }, { key: 'quality', tone: 'err' }];

/* role key: stage, icon */
const ROLES = {
  lead: [0, 'lead'], plan: [0, 'stack'],
  scout: [1, 'search'], docs: [1, 'book'], ux: [1, 'globe'], repro: [1, 'bug'],
  back: [2, 'code'], front: [2, 'layout'], data: [2, 'db'], writer: [2, 'doc'],
  test: [3, 'check'], review: [3, 'shield'], perf: [3, 'gauge'], judge: [3, 'lead']
};

const PRESETS = [
  { id: 'bug', size: 'small', icon: 'bug', roles: ['lead', 'repro', 'back', 'test'] },
  { id: 'mvp', size: 'small', icon: 'rocket', roles: ['lead', 'ux', 'back', 'front', 'test'] },
  { id: 'feature', size: 'medium', icon: 'stack', roles: ['lead', 'scout', 'docs', 'back', 'front', 'data', 'test', 'review'] },
  { id: 'hardening', size: 'medium', icon: 'shield', roles: ['lead', 'scout', 'docs', 'back', 'review', 'test', 'judge'] },
  { id: 'debate', size: 'large', icon: 'grid', roles: ['lead', 'plan', 'scout', 'docs', 'ux', 'back', 'front', 'data', 'writer', 'test', 'review', 'judge'] }
];

const STORE = 'agentorium.designer';
const LIMIT = 24; // agents in one imported or saved draft

export default function installDesigner(AG) {
  const { el, svg, t } = AG;
  const tt = (key, params) => t('designer.' + key, params);
  const icon = (name, size) => svg('svg', { viewBox: '0 0 24 24', width: size || 18, height: size || 18, fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, svg('path', { d: ICONS[name] || ICONS.code }));
  const text = (value, max = 60) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

  /* A draft read from storage or pasted by the user is reduced to known fields. */
  function cleanDraft(data) {
    const list = Array.isArray(data?.agents) ? data.agents : (Array.isArray(data?.roles) ? data.roles.map((kind) => ({ kind })) : []);
    const seen = new Set();
    const agents = [];
    for (const raw of list.slice(0, LIMIT)) {
      const kind = Object.hasOwn(ROLES, raw?.kind) ? raw.kind : null;
      const name = text(raw?.name);
      const role = text(raw?.role, 80);
      if (!kind && !name) continue;
      let id = text(raw?.id, 40) || kind || name;
      while (seen.has(id)) id += '-2';
      seen.add(id);
      const stage = kind ? ROLES[kind][0] : Math.trunc(Math.min(3, Math.max(0, Number(raw?.stage) || 0)));
      agents.push({ id, kind, name, role, stage, route: text(raw?.route, 160) });
    }
    const links = Array.isArray(data?.links)
      ? data.links.filter((l) => Array.isArray(l) && seen.has(l[0]) && seen.has(l[1]) && l[0] !== l[1]).map((l) => [l[0], l[1]]) : null;
    return { name: text(data?.name, 60), agents, links };
  }

  function loadStore() {
    try {
      const data = JSON.parse(localStorage.getItem(STORE));
      return { prompt: text(data?.prompt, 2000), saved: (Array.isArray(data?.saved) ? data.saved : []).slice(0, 20).map(cleanDraft).filter((d) => d.agents.length) };
    } catch {
      return { prompt: '', saved: [] };
    }
  }

  const store = loadStore();
  const persist = () => {
    try { localStorage.setItem(STORE, JSON.stringify(store)); } catch { /* the draft then lasts for this session only */ }
  };
  const ui = { tab: 'presets', team: 'live', dialog: true, picked: null, imported: null };
  const designs = {};
  const design = (key) => (designs[key] ||= { pos: {}, links: null, gone: new Set(), routes: {} });
  let models = null;

  const presetOf = (key) => PRESETS.find((p) => p.id === key);
  const savedOf = (key) => (key.startsWith('saved:') ? store.saved[Number(key.slice(6))] : null);
  const isLive = () => ui.team === 'live';

  function info(key) {
    const preset = presetOf(key);
    if (preset) return { name: tt('preset.' + key), sub: tt('presetSub.' + key), desc: tt('presetDesc.' + key), when: tt('presetWhen.' + key), icon: preset.icon };
    if (key === 'import') return { name: ui.imported?.name || tt('imported'), sub: tt('importedSub'), desc: tt('importedDesc'), icon: 'down' };
    const saved = savedOf(key);
    if (saved) return { name: saved.name, sub: tt('savedSub'), desc: tt('savedDesc'), icon: 'save' };
    return { name: tt('live'), sub: tt('liveSub'), desc: tt('liveDesc'), icon: 'lead' };
  }

  const roleName = (kind) => tt('role.' + kind);
  const draftNode = (a) => ({ id: a.id, kind: a.kind, name: a.name || roleName(a.kind), role: a.role || (a.kind ? roleName(a.kind) : ''),
    task: a.kind ? tt('roleTask.' + a.kind) : a.role, stage: a.stage, icon: a.kind ? ROLES[a.kind][1] : 'code', route: a.route || '', status: null, progress: null, live: false });

  function depth(a) {
    let d = 0;
    for (let p = a.parent; p && d < STAGES.length - 1; p = AG.agent(p)?.parent) d += 1;
    return d;
  }
  function baseNodes(key) {
    const preset = presetOf(key);
    if (preset) return preset.roles.map((kind) => draftNode({ id: kind, kind, stage: ROLES[kind][0] }));
    if (key === 'import') return (ui.imported?.agents || []).map(draftNode);
    const saved = savedOf(key);
    if (saved) return saved.agents.map(draftNode);
    return AG.agents().map((a) => ({ id: a.id, name: a.name, role: a.role, task: a.task || a.role, stage: depth(a), parent: a.attached ? null : a.parent,
      icon: a.parent && !a.attached ? 'code' : 'lead', model: a.model, route: '', status: a.status, progress: a.progress, live: true }));
  }
  function defaultLinks(nodes) {
    if (nodes.some((n) => n.live)) return nodes.filter((n) => n.parent).map((n) => [n.parent, n.id]);
    const links = [];
    const used = {};
    for (const n of nodes) {
      let from = [];
      for (let s = n.stage - 1; s >= 0 && !from.length; s -= 1) from = nodes.filter((m) => m.stage === s);
      if (!from.length) continue;
      const pick = from.reduce((best, m) => ((used[m.id] || 0) < (used[best.id] || 0) ? m : best), from[0]);
      used[pick.id] = (used[pick.id] || 0) + 1;
      links.push([pick.id, n.id]);
    }
    return links;
  }

  const modelName = (n) => (n.live ? n.model || '—' : models?.find((m) => m.value === n.route)?.label || n.route || tt('defaultModel'));

  AG.register({ id: 'designer', mount(root) {
    let nodes = [];
    let links = [];
    const boxes = new Map();
    const places = new Map();
    let size = { w: 0, h: 0 };
    let cardSize = { w: 92, h: 78 };
    let connect = false;
    let source = null;
    let dragging = false;
    let stale = false;
    let dead = false;

    /* ---------- skeleton ---------- */
    const promptInput = el('input', { type: 'text', class: 'd-prompt', 'data-key': 'designer-prompt', placeholder: tt('promptPlaceholder'), 'aria-label': tt('promptLabel'), maxlength: 2000,
      oninput: (e) => { store.prompt = e.target.value; persist(); } });
    promptInput.value = store.prompt;
    const createButton = el('button', { type: 'button', class: 'btn primary', 'data-key': 'designer-create', text: tt('create'), onclick: () => showCreate() });
    const topButton = (ic, key, label, fn) => el('button', { type: 'button', class: 'btn d-top-btn', 'data-key': 'designer-' + key, 'aria-label': label, title: label, onclick: fn }, icon(ic, 15), el('span', { text: label }));
    const top = el('div', { class: 'd-top panel' }, promptInput, createButton,
      topButton('doc', 'final', tt('finalPrompt'), () => showPrompt()),
      topButton('up', 'export', tt('export'), () => showExport()),
      topButton('down', 'import', tt('import'), () => showImport()));

    const tabs = el('div', { class: 'd-tabs', role: 'tablist' });
    const list = el('div', { class: 'd-list scroll' });
    const side = el('aside', { class: 'd-side panel', 'aria-label': tt('library') }, tabs, list);

    const canvas = el('canvas', { class: 'd-sky', 'aria-hidden': 'true' });
    const layer = el('div', { class: 'd-nodes' });
    const stages = el('ol', { class: 'd-stages', 'aria-label': tt('stages') });
    const hint = el('div', { class: 'd-hint', role: 'status', hidden: true });
    const empty = el('div', { class: 'd-empty', hidden: true }, el('p', { text: tt('empty') }),
      el('button', { type: 'button', class: 'btn primary', text: tt('reset'), onclick: () => { delete designs[ui.team]; reload(); } }));
    const tool = (ic, key, label, fn, cls) => el('button', { type: 'button', class: 'btn d-tool ' + (cls || ''), 'data-key': 'designer-' + key, 'aria-label': label, title: label, onclick: fn }, icon(ic, 14), el('span', { text: label }));
    const connectButton = tool('link', 'connect', tt('connect'), () => { connect = !connect; source = null; syncTools(); });
    const talkButton = tool('talk', 'talk', tt('activity'), () => { ui.dialog = !ui.dialog; syncTools(); resize(); });
    const removeButton = tool('trash', 'remove', tt('remove'), () => remove());
    const clearButton = tool('clear', 'clear', tt('clear'), () => { nodes.forEach((n) => design(ui.team).gone.add(n.id)); reload(); }, 'danger');
    const toolbar = el('div', { class: 'd-toolbar', role: 'toolbar', 'aria-label': tt('tools') },
      connectButton,
      tool('grid', 'arrange', tt('arrange'), () => { design(ui.team).pos = {}; place(); }),
      talkButton, removeButton, clearButton);
    const mini = el('canvas', { class: 'd-mini', width: 108, height: 60, 'aria-hidden': 'true' });
    const board = el('div', { class: 'd-board' }, canvas, layer, stages, hint, empty, toolbar, mini);
    const logList = el('div', { class: 'd-log panel scroll', role: 'log', 'aria-label': tt('activity'), tabindex: 0 });
    const center = el('main', { class: 'd-center' }, el('div', { class: 'd-boardwrap panel' }, board), logList);

    const detail = el('div', { class: 'd-detail scroll' });
    const right = el('aside', { class: 'd-right panel', 'aria-label': tt('details') }, el('div', { class: 'panel-h' }, el('h2', { text: tt('details') })), detail);
    const status = el('footer', { class: 'd-status panel' });
    const modal = el('div', { class: 'd-modal', hidden: true, onclick: (e) => { if (e.target === modal) closeModal(); },
      onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeModal(); } } });
    root.append(top, side, center, right, status, modal);

    /* ---------- layout settings ---------- */
    const horizontal = AG.opt('flow') === 'horizontal';
    const edgeStyle = AG.opt('edge');
    const detailSide = AG.opt('side');
    side.hidden = !AG.opt('library');
    right.hidden = detailSide === 'hidden';
    mini.hidden = !AG.opt('minimap');
    board.classList.toggle('grid', !!AG.opt('grid'));
    talkButton.classList.add('x-log');
    logList.classList.add('x-log');
    const columns = [side.hidden ? null : ['side', 'var(--d-lib)'], ['center', 'minmax(0,1fr)']].filter(Boolean);
    if (!right.hidden) {
      const column = ['right', 'var(--side-w, var(--d-side))'];
      if (detailSide === 'left') columns.unshift(column); else columns.push(column);
    }
    const areas = columns.map(([name]) => name).join(' ');
    const full = (name) => columns.map(() => name).join(' ');
    root.style.gridTemplateColumns = columns.map(([, width]) => width).join(' ');
    root.style.gridTemplateAreas = '"' + full('top') + '" "' + areas + '" "' + full('status') + '"';
    const posKey = (id) => (horizontal ? 'h:' : '') + id;

    /* Rebuilt lists keep the keyboard focus on the control with the same key. */
    function keepFocus(box, render) {
      const active = AG.active();
      const key = active && box.contains(active) ? active.dataset.key : null;
      render();
      if (key) [...box.querySelectorAll('[data-key]')].find((node) => node.dataset.key === key)?.focus();
    }

    /* ---------- library ---------- */
    function row(key, ic, name, sub, count, current, fn) {
      return el('button', { type: 'button', class: 'd-item', 'data-key': 'designer-item-' + key, 'aria-current': String(!!current), onclick: fn },
        el('span', { class: 'd-ico' }, icon(ic, 17)),
        el('span', { class: 'd-txt' }, el('b', { class: 'clip', text: name }), el('small', { class: 'clip', text: sub })),
        el('span', { class: 'd-count', text: count }));
    }
    function load(key) {
      ui.team = key;
      ui.picked = null;
      connect = false;
      source = null;
      reload();
      renderList();
      syncTools();
    }
    function renderList() {
      keepFocus(tabs, () => tabs.replaceChildren(...['agents', 'presets', 'saved'].map((id) =>
        el('button', { type: 'button', role: 'tab', 'data-key': 'designer-tab-' + id, 'aria-selected': String(ui.tab === id), text: tt('tab.' + id), onclick: () => { ui.tab = id; renderList(); } }))));
      const out = [];
      const heading = (label) => el('h3', { class: 'd-group', text: label });
      if (ui.tab === 'agents') {
        for (const [gid, gname] of Object.entries(AG.GROUPS)) {
          const group = AG.agents().filter((a) => a.group === gid);
          if (!group.length) continue;
          out.push(heading(gname));
          for (const a of group) {
            out.push(row(a.id, a.parent ? 'code' : 'lead', a.name, a.task || a.role || '', a.progress === null ? '' : AG.pct(a.progress), isLive() && AG.state.selected === a.id, () => {
              if (!isLive()) load('live');
              pick(a.id);
              renderList();
            }));
          }
        }
      } else if (ui.tab === 'presets') {
        let last = '';
        for (const p of PRESETS) {
          if (p.size !== last) { out.push(heading(tt('size.' + p.size))); last = p.size; }
          const meta = info(p.id);
          out.push(row(p.id, p.icon, meta.name, meta.sub, p.roles.length, ui.team === p.id, () => load(p.id)));
        }
      } else {
        out.push(heading(tt('current')));
        out.push(row('live', 'lead', tt('live'), tt('liveSub'), AG.agents().length, isLive(), () => load('live')));
        if (ui.imported) out.push(row('import', 'down', info('import').name, tt('importedSub'), ui.imported.agents.length, ui.team === 'import', () => load('import')));
        if (store.saved.length) out.push(heading(tt('mine')));
        store.saved.forEach((s, i) => out.push(row('saved' + i, 'save', s.name, tt('savedSub'), s.agents.length, ui.team === 'saved:' + i, () => load('saved:' + i))));
        out.push(el('button', { type: 'button', class: 'btn d-save', 'data-key': 'designer-save', text: tt('save'), onclick: () => save() }));
        if (savedOf(ui.team)) out.push(el('button', { type: 'button', class: 'btn d-save', 'data-key': 'designer-forget', text: tt('forget'), onclick: (e) => {
          // Deleting cannot be undone, so it needs a second click.
          if (!e.currentTarget.dataset.armed) {
            e.currentTarget.dataset.armed = '1';
            e.currentTarget.textContent = AG.t('set.sure');
            return;
          }
          store.saved.splice(Number(ui.team.slice(6)), 1);
          persist();
          for (const key of Object.keys(designs)) if (key.startsWith('saved:')) delete designs[key];
          load('live');
        } }));
      }
      keepFocus(list, () => list.replaceChildren(...out));
    }

    /* The current graph as plain data: what is saved, exported and created. */
    function draft(name) {
      return { name, agents: nodes.map((n) => ({ id: n.id, kind: n.kind || null, name: n.name, role: n.role || '', stage: n.stage, route: n.route || '' })),
        links: links.map((l) => [...l]) };
    }
    function save() {
      if (!nodes.length) return AG.toast(tt('nothingToSave'));
      if (store.saved.length >= 20) return AG.toast(tt('savedFull'));
      store.saved.push(cleanDraft(draft(tt('savedName', { n: store.saved.length + 1 }))));
      persist();
      renderList();
      AG.toast(tt('savedDone'));
    }

    /* ---------- graph ---------- */
    function reload() {
      if (dragging) { stale = true; return; }
      const d = design(ui.team);
      nodes = baseNodes(ui.team).filter((n) => !d.gone.has(n.id));
      for (const n of nodes) if (!n.live && d.routes[n.id] !== undefined) n.route = d.routes[n.id];
      const ids = new Set(nodes.map((n) => n.id));
      const stored = isLive() ? null : d.links || (ui.team === 'import' ? ui.imported?.links : savedOf(ui.team)?.links);
      links = (stored || defaultLinks(nodes)).filter(([a, b]) => ids.has(a) && ids.has(b));
      if (ui.picked && !ids.has(ui.picked)) ui.picked = null;
      if (isLive()) ui.picked = ids.has(AG.state.selected) ? AG.state.selected : null;
      empty.hidden = nodes.length > 0 || isLive();
      createButton.disabled = isLive() || !nodes.length;
      createButton.title = isLive() ? tt('createLive') : '';
      renderNodes();
      renderStages();
      place();
      renderDetail();
      renderStatus();
      renderLog();
    }
    function renderNodes() {
      keepFocus(layer, () => {
        boxes.clear();
        layer.replaceChildren(...nodes.map((n) => {
          const box = el('button', { type: 'button', class: 'd-node', 'data-key': 'designer-node-' + n.id, style: '--tone:var(--' + STAGES[n.stage].tone + ')',
            'aria-label': [n.name, modelName(n), n.status ? AG.STATUS[n.status] : null, tt('movable')].filter(Boolean).join(', ') },
            el('span', { class: 'd-node-ico' }, icon(n.icon, 18)),
            el('b', { class: 'clip', text: n.name }),
            el('span', { class: 'd-tag clip x-model', text: modelName(n) }),
            n.progress === null ? null : el('span', { class: 'd-prog x-progress' }, el('i', { style: 'width:' + n.progress + '%' })),
            n.status ? el('span', { class: 'd-dot', 'data-s': n.status }) : null);
          bindDrag(box, n);
          boxes.set(n.id, box);
          return box;
        }));
      });
      mark();
    }
    function mark() {
      for (const n of nodes) {
        const box = boxes.get(n.id);
        box.classList.toggle('sel', ui.picked === n.id);
        box.classList.toggle('src', source === n.id);
      }
    }
    function stageName(i) { return isLive() ? tt('level', { n: i + 1 }) : tt('stage.' + STAGES[i].key); }
    function renderStages() {
      stages.replaceChildren(...STAGES.map((s, i) => [s, i, nodes.filter((n) => n.stage === i).length])
        .filter(([, , count]) => count)
        .map(([s, i, count]) => el('li', { style: '--tone:var(--' + s.tone + ')' }, el('span', { text: stageName(i) }), el('b', { text: count }))));
    }
    function place() {
      if (!size.w) return;
      places.clear();
      const topPad = 40;
      const bottomPad = 72;
      const room = Math.max(120, size.h - topPad - bottomPad);
      const nodeW = AG.opt('nodeW') || 104;
      const gapX = (AG.opt('colGap') || 100) / 100;
      const gapY = (AG.opt('rowGap') || 100) / 100;
      /* A "lane" holds the agents of one stage: a row when the flow runs down, a column when it runs right. */
      const perLane = Math.max(1, Math.floor(horizontal ? room / 52 : size.w / 92));
      const lanes = [];
      STAGES.forEach((_, s) => {
        const group = nodes.filter((n) => n.stage === s);
        for (let i = 0; i < group.length; i += perLane) lanes.push(group.slice(i, i + perLane));
      });
      const count = Math.max(1, lanes.length);
      /* A crowded draft scrolls instead of stacking its cards on each other. */
      board.style.minHeight = horizontal ? '' : count * 56 + 112 + 'px';
      const widest = Math.max(1, ...lanes.map((lane) => lane.length));
      const cell = horizontal ? size.w / count : room / count;
      const stepX = cell * (0.4 + gapX / 4);
      const rowH = (horizontal ? room / widest : cell) * gapY;
      const fit = horizontal ? Math.floor(Math.min(cell, stepX)) - 10 : Math.floor(size.w / widest) - 8;
      const compact = size.h < 420;
      cardSize = { w: Math.max(56, Math.min(nodeW, fit)), h: Math.min(compact ? 60 : 82, Math.max(44, rowH - 22)) };
      board.classList.toggle('compact', cardSize.h < 76);
      board.classList.toggle('tiny', cardSize.h < 56);
      const d = design(ui.team);
      lanes.forEach((lane, l) => {
        const base = Math.min(160, size.w / lane.length);
        const step = horizontal ? rowH : Math.min(size.w / lane.length, base * gapX);
        const offset = (i) => (i - (lane.length - 1) / 2) * step;
        lane.forEach((n, i) => {
          const saved = d.pos[posKey(n.id)];
          const auto = horizontal
            ? { x: size.w / 2 + (l - (count - 1) / 2) * stepX, y: topPad + room / 2 + offset(i) }
            : { x: size.w / 2 + offset(i), y: topPad + room / 2 + (l - (count - 1) / 2) * rowH };
          places.set(n.id, clamp(saved ? { x: saved.x * size.w, y: saved.y * size.h } : auto));
        });
      });
      for (const n of nodes) position(n.id);
      AG.repaint();
      draw(0);
    }
    function clamp(p) {
      return { x: Math.min(size.w - cardSize.w / 2 - 2, Math.max(cardSize.w / 2 + 2, p.x)),
        y: Math.min(size.h - cardSize.h / 2 - 2, Math.max(cardSize.h / 2 + 2, p.y)) };
    }
    function position(id) {
      const p = places.get(id);
      const box = boxes.get(id);
      box.style.width = cardSize.w + 'px';
      box.style.height = cardSize.h + 'px';
      box.style.left = Math.round(p.x - cardSize.w / 2) + 'px';
      box.style.top = Math.round(p.y - cardSize.h / 2) + 'px';
    }
    function moveTo(id, x, y) {
      const p = clamp({ x, y });
      places.set(id, p);
      design(ui.team).pos[posKey(id)] = { x: p.x / size.w, y: p.y / size.h };
      position(id);
      AG.repaint();
      draw(0);
    }
    function bindDrag(box, n) {
      let start = null;
      let moved = false;
      box.addEventListener('pointerdown', (e) => {
        if (e.button) return;
        const p = places.get(n.id);
        start = { x: e.clientX, y: e.clientY, px: p.x, py: p.y };
        moved = false;
        dragging = true;
        box.setPointerCapture(e.pointerId);
      });
      box.addEventListener('pointermove', (e) => {
        if (!start) return;
        const dx = (e.clientX - start.x) / AG.scale();
        const dy = (e.clientY - start.y) / AG.scale();
        if (!moved && Math.hypot(dx, dy) < 4) return;
        moved = true;
        moveTo(n.id, start.px + dx, start.py + dy);
      });
      const end = () => {
        start = null;
        dragging = false;
      };
      /* A refresh that arrived during the drag is applied after the click has been handled. */
      const flush = () => { if (stale && !dead) { stale = false; reload(); } };
      box.addEventListener('pointerup', () => { end(); setTimeout(flush); });
      box.addEventListener('pointercancel', () => { end(); flush(); });
      box.addEventListener('click', () => { if (!moved) pick(n.id); moved = false; });
      box.addEventListener('keydown', (e) => {
        const step = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] }[e.key];
        if (e.key === 'Delete' && !isLive()) { ui.picked = n.id; remove(); }
        if (!step) return;
        e.preventDefault();
        const p = places.get(n.id);
        moveTo(n.id, p.x + step[0], p.y + step[1]);
      });
    }
    function pick(id) {
      if (connect) {
        if (!source) source = id;
        else if (source !== id) {
          const i = links.findIndex(([a, b]) => (a === source && b === id) || (a === id && b === source));
          if (i >= 0) links.splice(i, 1); else links.push([source, id]);
          design(ui.team).links = links.map((l) => [...l]);
          source = null;
          renderStatus();
          renderDetail();
          draw(0);
        } else source = null;
        syncTools();
        return;
      }
      ui.picked = id;
      if (isLive()) AG.select(id);
      mark();
      renderDetail();
      draw(0);
    }
    function remove() {
      if (!ui.picked) return AG.toast(tt('pickFirst'));
      design(ui.team).gone.add(ui.picked);
      ui.picked = null;
      reload();
    }
    function syncTools() {
      /* The running team is what it is: only drafts can be rewired or trimmed. */
      for (const button of [connectButton, removeButton, clearButton]) button.hidden = isLive();
      connectButton.setAttribute('aria-pressed', String(connect));
      talkButton.setAttribute('aria-pressed', String(ui.dialog));
      hint.hidden = !connect;
      hint.textContent = source ? tt('pickTarget') : tt('pickSource');
      logList.hidden = !ui.dialog;
      mark();
    }

    /* ---------- drawing ---------- */
    let stars = [];
    function resize() {
      const w = board.clientWidth;
      const h = board.clientHeight;
      if (!w || !h) return;
      size = { w, h };
      const ratio = (window.devicePixelRatio || 1) * AG.scale();
      canvas.width = w * ratio;
      canvas.height = h * ratio;
      canvas.getContext('2d').setTransform(ratio, 0, 0, ratio, 0, 0);
      stars = Array.from({ length: Math.round(w * h / 3800) }, (_, i) => ({
        x: (i * 137.508 * 3.1) % w, y: (i * 89.77 * 2.3 + (i * i) % 53) % h, r: i % 11 === 0 ? 1.5 : 0.8, p: (i * 1.7) % 6.28 }));
      place();
    }
    /* Control points of an edge: it follows the flow between lanes and runs sideways within one lane. */
    function curve(a, b) {
      const hw = cardSize.w / 2;
      const hh = cardSize.h / 2;
      const sameRow = Math.abs(a.y - b.y) < cardSize.h;
      if (horizontal ? Math.abs(a.x - b.x) >= cardSize.w : sameRow) {
        const dir = b.x > a.x ? 1 : -1;
        const p0 = { x: a.x + dir * hw, y: a.y };
        const p3 = { x: b.x - dir * hw, y: b.y };
        return [p0, { x: (p0.x + p3.x) / 2, y: p0.y }, { x: (p0.x + p3.x) / 2, y: p3.y }, p3];
      }
      const dir = b.y > a.y ? 1 : -1;
      const p0 = { x: a.x, y: a.y + dir * hh };
      const p3 = { x: b.x, y: b.y - dir * (hh + 1) };
      const mid = (p0.y + p3.y) / 2;
      return [p0, { x: p0.x, y: mid }, { x: p3.x, y: mid }, p3];
    }
    const lerp = (p, q, f) => ({ x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f });
    const at = (c, f) => {
      if (edgeStyle === 'straight') return lerp(c[0], c[3], f);
      if (edgeStyle === 'stepped') {
        const lengths = [0, 1, 2].map((i) => Math.hypot(c[i + 1].x - c[i].x, c[i + 1].y - c[i].y));
        let left = f * (lengths[0] + lengths[1] + lengths[2]);
        let i = 0;
        while (i < 2 && left > lengths[i]) left -= lengths[i++];
        return lerp(c[i], c[i + 1], lengths[i] ? left / lengths[i] : 0);
      }
      const u = 1 - f;
      const k = [u * u * u, 3 * u * u * f, 3 * u * f * f, f * f * f];
      return { x: c.reduce((s, p, i) => s + p.x * k[i], 0), y: c.reduce((s, p, i) => s + p.y * k[i], 0) };
    };
    function draw(time) {
      if (!size.w) return;
      const g = canvas.getContext('2d');
      const moving = AG.motion();
      const tone = STAGES.map((s) => AG.color(s.tone));
      const line = AG.color('line');
      const ink = AG.color('ink');
      g.clearRect(0, 0, size.w, size.h);
      g.fillStyle = ink;
      for (const s of stars) {
        g.globalAlpha = 0.16 + (moving ? 0.14 * Math.sin(time * 0.8 + s.p) : 0.05);
        g.fillRect(s.x, s.y, s.r, s.r);
      }
      const byId = new Map(nodes.map((n) => [n.id, n]));
      links.forEach(([from, to], i) => {
        const a = places.get(from);
        const b = places.get(to);
        const target = byId.get(to);
        if (!a || !b || !target) return;
        const c = curve(a, b);
        const touched = ui.picked === from || ui.picked === to;
        g.globalAlpha = touched ? 1 : 0.75;
        g.strokeStyle = touched ? tone[target.stage] : line;
        g.lineWidth = touched ? 2 : 1.3;
        g.setLineDash([5, 5]);
        g.beginPath();
        g.moveTo(c[0].x, c[0].y);
        if (edgeStyle === 'curved') g.bezierCurveTo(c[1].x, c[1].y, c[2].x, c[2].y, c[3].x, c[3].y);
        else {
          if (edgeStyle === 'stepped') { g.lineTo(c[1].x, c[1].y); g.lineTo(c[2].x, c[2].y); }
          g.lineTo(c[3].x, c[3].y);
        }
        g.stroke();
        g.setLineDash([]);
        const before = at(c, 0.97);
        const angle = Math.atan2(c[3].y - before.y, c[3].x - before.x);
        g.fillStyle = g.strokeStyle;
        g.beginPath();
        g.moveTo(c[3].x, c[3].y);
        g.lineTo(c[3].x - 8 * Math.cos(angle - 0.45), c[3].y - 8 * Math.sin(angle - 0.45));
        g.lineTo(c[3].x - 8 * Math.cos(angle + 0.45), c[3].y - 8 * Math.sin(angle + 0.45));
        g.fill();
        if (moving && target.status === 'run') {
          const p = at(c, (time * 0.35 + i * 0.23) % 1);
          g.globalAlpha = 1;
          g.fillStyle = tone[target.stage];
          g.shadowColor = g.fillStyle;
          g.shadowBlur = 9 * (AG.opt('glow') ?? 100) / 100;
          g.beginPath();
          g.arc(p.x, p.y, 2.6, 0, 7);
          g.fill();
          g.shadowBlur = 0;
        }
      });
      g.globalAlpha = 1;
      const m = mini.getContext('2d');
      m.clearRect(0, 0, mini.width, mini.height);
      const to = (p) => ({ x: p.x / size.w * mini.width, y: p.y / size.h * mini.height });
      m.strokeStyle = line;
      for (const [a, b] of links) {
        if (!places.has(a) || !places.has(b)) continue;
        const p = to(places.get(a));
        const q = to(places.get(b));
        m.beginPath(); m.moveTo(p.x, p.y); m.lineTo(q.x, q.y); m.stroke();
      }
      for (const n of nodes) {
        if (!places.has(n.id)) continue;
        const p = to(places.get(n.id));
        m.fillStyle = tone[n.stage];
        m.fillRect(p.x - 3, p.y - 3, 6, 6);
        if (ui.picked === n.id) { m.strokeStyle = ink; m.strokeRect(p.x - 5, p.y - 5, 10, 10); }
      }
    }

    /* ---------- activity ---------- */
    function renderLog() {
      const rows = AG.feed().slice(-8).map((f) => {
        const a = AG.agent(f.agent);
        return el('p', {}, el('time', { text: AG.clock(f.time) }), el('b', { text: a ? a.name : f.agent || '—' }), el('span', { class: 'clip', text: f.text }));
      });
      logList.replaceChildren(...(rows.length ? rows : [el('p', { class: 'muted', text: tt('noActivity') })]));
      logList.scrollTop = logList.scrollHeight;
    }

    /* ---------- details ---------- */
    function modelPicker(node) {
      const current = node ? node.route : (nodes.every((n) => n.route === nodes[0]?.route) ? nodes[0]?.route || '' : null);
      const select = el('select', { 'data-key': 'designer-model', disabled: !models || null, 'aria-label': node ? tt('modelFor', { name: node.name }) : tt('modelAll'),
        onchange: (e) => setModel(node, e.target.value) });
      /* A running agent shows its model; choosing a route replaces it. */
      if (node?.live) select.append(el('option', { value: '', text: node.model || '—' }));
      else {
        if (current === null) select.append(el('option', { value: '*', text: tt('mixed') }));
        select.append(el('option', { value: '', text: tt('defaultModel') }));
      }
      const groups = new Map();
      for (const m of models || []) {
        if (!groups.has(m.group)) groups.set(m.group, el('optgroup', { label: m.group }));
        groups.get(m.group).append(el('option', { value: m.value, text: m.label }));
      }
      select.append(...groups.values());
      select.value = node?.live ? '' : current === null ? '*' : current;
      return select;
    }
    function setModel(node, route) {
      if (route === '*') return;
      if (node?.live) {
        if (route) AG.actions.setModel(node.id, route);
        return;
      }
      for (const n of node ? [node] : nodes) {
        n.route = route;
        design(ui.team).routes[n.id] = route;
      }
      renderNodes();
      place();
      renderDetail();
    }
    function renderDetail() {
      const active = AG.active();
      /* An open list of models must not be replaced under the pointer. */
      if (active && active.tagName === 'SELECT' && detail.contains(active) && active.dataset.stay) return;
      const scroll = detail.scrollTop;
      const meta = info(ui.team);
      const node = nodes.find((n) => n.id === ui.picked);
      const heading = (label) => el('h3', { class: 'd-sub', text: label });
      const agent = node?.live ? AG.agent(node.id) : null;
      const mix = new Map();
      for (const n of nodes) mix.set(modelName(n), (mix.get(modelName(n)) || 0) + 1);
      const picker = !isLive() || node ? modelPicker(node) : null;
      if (picker) {
        picker.addEventListener('focus', () => { picker.dataset.stay = '1'; });
        picker.addEventListener('change', () => { delete picker.dataset.stay; });
        picker.addEventListener('blur', () => { delete picker.dataset.stay; });
      }
      keepFocus(detail, () => detail.replaceChildren(...[
        ...AG.perms().map((x) => AG.permCard(x)),
        el('div', { class: 'd-head' }, el('span', { class: 'd-ico big' }, icon(meta.icon, 22)),
          el('div', {}, el('h2', { text: meta.name }), el('small', { class: 'muted', text: tt('counts', { agents: nodes.length, links: links.length }) }))),
        node ? el('section', { class: 'd-card' }, el('div', { class: 'row' }, el('b', { class: 'clip', text: node.name }), node.status ? AG.pill(node.status) : null),
          node.task ? el('p', { class: 'x-task', text: node.task }) : null,
          el('small', { class: 'muted', text: stageName(node.stage) })) : null,
        agent ? el('div', { class: 'd-now-row' }, AG.facts(agent, ['action', 'elapsed', 'tokens', 'cost'])) : null,
        heading(tt('about')), el('p', { text: meta.desc }),
        meta.when ? heading(tt('when')) : null, meta.when ? el('p', { text: meta.when }) : null,
        nodes.length ? el('h3', { class: 'd-sub x-model', text: tt('models') }) : null,
        nodes.length ? el('div', { class: 'd-legend x-model' }, [...mix].map(([name, n]) => el('span', { text: n + ' × ' + name }))) : null,
        picker ? heading(node ? tt('modelFor', { name: node.name }) : tt('modelAll')) : null,
        picker
      ].filter(Boolean)));
      detail.scrollTop = scroll;
    }
    function renderStatus() {
      const count = (s) => nodes.filter((n) => n.status === s).length;
      const pending = AG.perms().length;
      const item = (label, value, cls = 'x-stats') => el('span', { class: cls }, label + ' ', el('b', { text: value }));
      const live = isLive() ? nodes.map((n) => AG.agent(n.id)).filter(Boolean) : [];
      const sum = (key) => {
        const known = live.map((a) => a[key]).filter((v) => v !== null);
        return known.length ? known.reduce((s, v) => s + v, 0) : null;
      };
      keepFocus(status, () => status.replaceChildren(...[
        item(tt('agentsLabel'), nodes.length), item(tt('linksLabel'), links.length),
        ...['run', 'wait', 'err', 'done', 'idle'].filter(count).map((s) => el('span', { class: 'd-st x-stats', 'data-s': s, title: AG.STATUS[s], 'aria-label': AG.STATUS[s] + ': ' + count(s), text: '● ' + count(s) })),
        isLive() ? item(t('fact.tokens'), AG.count(sum('tokens')), 'x-tokens') : null,
        isLive() ? item(t('fact.cost'), AG.money(sum('cost')), 'x-cost') : null,
        pending ? el('button', { type: 'button', class: 'd-pending x-approvals', 'data-key': 'designer-pending', text: tt('waiting', { n: pending }), onclick: () => AG.actions.revealApprovals() }) : null,
        el('span', { class: 'd-now clip', text: info(ui.team).name })
      ].filter(Boolean)));
    }

    /* ---------- dialogs ---------- */
    let opener = null;
    function openModal(title, body, actions) {
      opener = AG.active();
      const close = el('button', { type: 'button', class: 'btn', text: tt('close'), onclick: closeModal });
      modal.replaceChildren(el('div', { class: 'panel d-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        el('div', { class: 'panel-h' }, el('h2', { text: title }), close),
        body, el('div', { class: 'row d-actions' }, actions)));
      modal.hidden = false;
      (modal.querySelector('textarea') || close).focus();
    }
    function closeModal() { modal.hidden = true; modal.replaceChildren(); opener?.focus(); }
    function textDialog(title, value) {
      const area = el('textarea', { class: 'mono', readonly: true, 'aria-label': title });
      area.value = value;
      openModal(title, area, el('button', { type: 'button', class: 'btn primary', text: tt('copy'), onclick: () => AG.actions.copy(value) }));
    }
    function showPrompt() {
      const lines = [tt('promptTask', { task: store.prompt || tt('promptEmpty') }), tt('promptTeam', { name: info(ui.team).name }), ''];
      let step = 0;
      STAGES.forEach((_, i) => {
        const group = nodes.filter((n) => n.stage === i);
        if (!group.length) return;
        step += 1;
        lines.push(step + '. ' + stageName(i));
        for (const n of group) lines.push('   - ' + n.name + ' (' + modelName(n) + ')' + (n.task ? ': ' + n.task : ''));
      });
      lines.push('', tt('promptHandover'));
      textDialog(tt('finalPrompt'), lines.join('\n'));
    }
    function showExport() {
      textDialog(tt('exportTitle'), JSON.stringify(draft(info(ui.team).name), null, 2));
    }
    function showImport() {
      const area = el('textarea', { class: 'mono', 'aria-label': tt('importLabel'), placeholder: '{ "roles": ["lead", "scout", "back", "test"] }' });
      openModal(tt('importTitle'), area, [el('button', { type: 'button', class: 'btn primary', text: tt('read'), onclick: () => {
        let data = null;
        try { data = cleanDraft(JSON.parse(area.value)); } catch { data = null; }
        if (!data?.agents.length) return AG.toast(tt('importFailed'));
        ui.imported = data;
        delete designs.import;
        closeModal();
        load('import');
      } }), el('small', { class: 'muted', text: tt('roleList', { roles: Object.keys(ROLES).join(', ') }) })]);
    }
    /* Creating agents is the one change this view makes, so it is confirmed first. */
    function showCreate() {
      if (isLive() || !nodes.length) return;
      const name = info(ui.team).name;
      const team = draft(name);
      const stamp = Date.now().toString(36);
      const ids = new Map(team.agents.map((a, i) => [a.id, 'team-' + stamp + '-' + (i + 1)]));
      const agents = team.agents.map((a) => {
        const from = team.links.find(([, to]) => to === a.id);
        const spec = { id: ids.get(a.id), name: a.name, role: a.role || a.name };
        if (from) spec.parent_id = ids.get(from[0]);
        if (a.route) spec.route_primary = a.route;
        return spec;
      });
      const body = el('div', { class: 'd-confirm scroll' }, el('p', { text: tt('createBody', { n: agents.length }) }),
        el('ul', {}, nodes.map((n) => el('li', { text: n.name + ' · ' + modelName(n) }))));
      const confirm = el('button', { type: 'button', class: 'btn primary', text: tt('createConfirm'), onclick: async () => {
        confirm.disabled = true;
        await AG.actions.deployTeam({ name, agents });
        if (dead) return;
        closeModal();
        load('live');
      } });
      openModal(tt('create'), body, [confirm]);
    }

    /* ---------- wiring ---------- */
    renderList();
    reload();
    syncTools();
    const observer = new ResizeObserver(resize);
    observer.observe(board);
    AG.tick(draw);
    AG.on(({ type }) => {
      if (type === 'select') {
        if (isLive()) { ui.picked = AG.state.selected; mark(); renderDetail(); draw(0); }
        if (ui.tab === 'agents') renderList();
      } else if (type === 'data') { reload(); renderList(); }
    });
    AG.reveal = () => AG.actions.revealApprovals();
    if (!models) {
      AG.actions.models().then((found) => {
        models = found;
        if (!dead) reload();
      }).catch(() => AG.toast(tt('modelsFailed')));
    }
    return () => { dead = true; observer.disconnect(); };
  } });
}
