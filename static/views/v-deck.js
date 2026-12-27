/* Command bridge view: metrics, live network, approvals, activity and changed files. */

const ICONS = {
  lead: 'M4 18h16M5 15l-1-9 5 4 3-6 3 6 5-4-1 9z',
  branch: 'M7 4v16M7 14c0-5 10-2 10-8M7 4a2 2 0 100 .1M17 5a2 2 0 100 .1M7 20a2 2 0 100 .1',
  agent: 'M12 4a3 3 0 100 6 3 3 0 000-6M5 20v-2a5 5 0 015-5h4a5 5 0 015 5v2',
  task: 'M3 12h4l3-8 4 16 3-8h4',
  online: 'M9 11a4 4 0 100-8 4 4 0 000 8zM2 21c0-9 14-9 14 0M16 4c4 1 4 6 0 7M19 15c2 1 3 3 3 6',
  done: 'M12 3a9 9 0 100 18 9 9 0 000-18zM8 12l3 3 5-6',
  file: 'M6 3h9l4 4v14H6zM15 3v4h4',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  plus: 'M12 5v14M5 12h14',
};
const HISTORY = 24;
/* Samples survive a redraw, so the sparklines only ever show observed values. */
const history = {};

export default function installDeck(AG) {
  const { el, svg, t } = AG;
  const tt = (key, params) => t('deck.' + key, params);
  const ui = { mode: 'group', composing: false, draft: '' };

  const icon = (name, size = 18) => svg('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, svg('path', { d: ICONS[name] }));
  const worst = (list) => ['err', 'wait', 'run', 'done', 'idle'].find((s) => list.some((a) => a.status === s)) || 'none';
  const nameOf = (id) => AG.agent(id)?.name || id || '—';
  const filesNow = () => AG.state.files.filter((f) => AG.agent(f.agent));

  /* Grid placement for the chosen side panel position, file position and visible parts. */
  function arrange(root, side, filePanel) {
    const panels = AG.opt('show.approvals') !== false || AG.opt('show.log') !== false;
    const where = panels ? AG.opt('side') || 'right' : 'hidden';
    const files = AG.opt('filesPos') || 'bottom';
    const stats = AG.opt('show.stats') !== false;
    side.hidden = where === 'hidden';
    filePanel.hidden = files === 'hidden';
    const row = (main) => '"' + (where === 'left' ? 'side ' + main : where === 'right' ? main + ' side' : main) + '"';
    const full = (name) => '"' + (where === 'hidden' ? name : name + ' ' + name) + '"';
    const body = files === 'top' ? ['files', 'net'] : files === 'hidden' ? ['net'] : ['net', 'files'];
    const sizes = { net: 'minmax(0,1fr)', files: 'var(--files-h)' };
    const wide = 'var(--side-w, var(--side-d))';
    root.style.gridTemplateColumns = where === 'left' ? wide + ' minmax(0,1fr)' : where === 'right' ? 'minmax(0,1fr) ' + wide : 'minmax(0,1fr)';
    root.style.gridTemplateAreas = [full('head'), ...(stats ? [full('kpi')] : []), ...body.map(row)].join(' ');
    root.style.gridTemplateRows = ['auto', ...(stats ? ['var(--kpi-h)'] : []), ...body.map((n) => sizes[n])].join(' ');
  }

  const metrics = () => {
    const list = AG.agents();
    return [
      { key: 'task', value: list.filter((a) => a.status === 'run' || a.status === 'wait').length, tone: 'accent' },
      { key: 'online', value: list.filter((a) => a.status !== 'err').length, tone: 'run', params: { n: list.length } },
      { key: 'done', value: list.filter((a) => a.status === 'done').length, tone: 'done' },
      { key: 'file', value: filesNow().length, tone: 'accent-2' },
    ];
  };
  function sample() {
    for (const m of metrics()) {
      const data = history[m.key] || (history[m.key] = [m.value]);
      if (data[data.length - 1] !== m.value) {
        data.push(m.value);
        if (data.length > HISTORY) data.shift();
      }
    }
  }

  AG.register({ id: 'deck', mount(root) {
    /* Header: a new task goes to the lead. */
    const alertBtn = el('button', { type: 'button', class: 'btn alert x-approvals', onclick: () => AG.actions.revealApprovals() });
    const input = el('input', { type: 'text', 'data-key': 'deck-task', 'aria-label': tt('taskLabel'), placeholder: tt('taskPlaceholder'),
      value: ui.draft, oninput: (e) => { ui.draft = e.target.value; } });
    const newBtn = el('button', { type: 'button', class: 'btn primary', 'aria-expanded': String(ui.composing),
      onclick: () => setComposer(!ui.composing) }, icon('plus', 16), ' ' + tt('newTask'));
    const form = el('form', { class: 'composer', hidden: !ui.composing, onsubmit: (e) => {
      e.preventDefault();
      const text = ui.draft;
      const sent = AG.send(AG.state.lead, text);
      if (!sent) { AG.toast(tt('typeFirst')); input.focus(); return; }
      sent.then((ok) => {
        if (!ok || ui.draft !== text) return;
        ui.draft = '';
        input.value = '';
        setComposer(false);
        AG.select(AG.state.lead);
      });
    } }, input, el('button', { class: 'btn primary', type: 'submit', text: tt('send') }));
    function setComposer(open) {
      ui.composing = open;
      form.hidden = !open;
      newBtn.setAttribute('aria-expanded', String(open));
      if (open) input.focus(); else newBtn.focus();
    }
    form.addEventListener('keydown', (e) => { if (e.key === 'Escape') setComposer(false); });
    const live = el('p', { class: 'muted clip x-log' });
    const head = el('header', { class: 'head' },
      el('div', { class: 'titles' }, el('h1', { text: AG.project() }), live),
      el('div', { class: 'row' }, form, alertBtn, newBtn));

    /* Metric cards */
    const cards = metrics().map((m) => {
      const value = el('strong');
      const hint = el('small', { class: 'muted clip' });
      const area = svg('path', { class: 'area' });
      const line = svg('path', { class: 'line' });
      const dot = svg('circle', { class: 'dot', r: 2.5 });
      const node = el('div', { class: 'panel kpi', style: '--tone:var(--' + m.tone + ')' },
        el('span', { class: 'kicon' }, icon(m.key, 20)),
        el('div', { class: 'ktext' }, el('span', { class: 'klabel clip', text: tt('stat.' + m.key) }), el('div', { class: 'kval' }, value, hint)),
        svg('svg', { class: 'spark', viewBox: '0 0 100 34', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, area, line, dot));
      return { node, value, hint, area, line, dot };
    });
    const kpis = el('section', { class: 'kpis x-stats', 'aria-label': tt('summary') }, cards.map((c) => c.node));
    function drawKpis() {
      sample();
      metrics().forEach((m, k) => {
        const c = cards[k];
        const data = history[m.key].length > 1 ? history[m.key] : [m.value, m.value];
        const max = Math.max(1, ...data) * 1.15;
        const points = data.map((v, i) => [i / (data.length - 1) * 98, 31 - v / max * 28]);
        const d = 'M' + points.map((p) => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('L');
        c.line.setAttribute('d', d);
        c.area.setAttribute('d', d + 'L98 34L0 34Z');
        c.dot.setAttribute('cx', points[points.length - 1][0]);
        c.dot.setAttribute('cy', points[points.length - 1][1]);
        c.value.textContent = m.value;
        c.hint.textContent = tt('hint.' + m.key, m.params);
      });
    }

    /* Network */
    const selBox = el('div', { class: 'selbox row', 'aria-live': 'polite' });
    const modeButtons = ['group', 'agent'].map((id) => el('button', { type: 'button', 'data-mode': id, 'aria-pressed': String(ui.mode === id),
      onclick: () => {
        ui.mode = id;
        modeButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === ui.mode)));
        buildNodes();
        draw(time);
      }, text: tt(id === 'group' ? 'groups' : 'agents') }));
    const canvas = el('canvas', { 'aria-hidden': 'true' });
    const layer = el('div', { class: 'layer' });
    const stage = el('div', { class: 'netstage' }, canvas, layer);
    const cardStyle = AG.opt('cardStyle') || 'detailed';
    const nodeScale = (AG.opt('nodeSize') || 100) / 100;
    const columns = AG.opt('columns') || 'auto';
    const factsRow = el('div', { class: 'netfacts' });
    const agentList = el('div', { class: 'nlist', role: 'group', 'aria-label': tt('listLabel') });
    const net = el('section', { class: 'panel net', 'aria-label': tt('network') },
      el('div', { class: 'panel-h' }, selBox,
        cardStyle === 'list' ? null : el('div', { class: 'seg', role: 'group', 'aria-label': tt('modeLabel') }, modeButtons)),
      factsRow, cardStyle === 'list' ? agentList : stage);

    let nodes = [];
    let links = [];
    let shape = '';
    let size = { w: 0, h: 0, d: 80 };
    const shapeOf = () => AG.agents().map((a) => [a.id, a.name, a.parent, a.group].join('\u0001')).join('\u0002');

    /* Rows spread from top to bottom; a long row wraps so that names stay readable. */
    function place(rows, perRow) {
      const wrapped = rows.filter((r) => r.length).flatMap((r) =>
        Array.from({ length: Math.ceil(r.length / perRow) }, (_, i) => r.slice(i * perRow, (i + 1) * perRow)));
      wrapped.forEach((row, d) => row.forEach((n, i) => {
        n.pos = [(i + .5) / row.length, wrapped.length === 1 ? .46 : .17 + d * (.64 / (wrapped.length - 1))];
      }));
    }

    function buildNodes() {
      shape = shapeOf();
      layer.replaceChildren();
      const list = AG.agents();
      const lead = AG.lead();
      if (ui.mode === 'group') {
        nodes = Object.keys(AG.GROUPS).map((g) => ({ id: g, label: AG.GROUPS[g].split('/').pop(), icon: lead && lead.group === g ? 'lead' : 'branch',
          members: () => AG.agents().filter((a) => a.group === g) }));
        nodes.sort((a, b) => (b.icon === 'lead') - (a.icon === 'lead'));
        place([nodes.slice(0, 1), nodes.slice(1)], 4);
      } else {
        const depth = (a, seen = new Set()) => {
          const parent = a.parent && !seen.has(a.id) ? AG.agent(a.parent) : null;
          return parent ? 1 + depth(parent, seen.add(a.id)) : 0;
        };
        nodes = list.map((a) => ({ id: a.id, label: a.name, icon: a.id === AG.state.lead ? 'lead' : 'agent', depth: depth(a),
          parent: a.parent || '', members: () => [AG.agent(a.id)].filter(Boolean) }));
        const levels = Math.max(0, ...nodes.map((n) => n.depth));
        place(Array.from({ length: levels + 1 }, (_, d) => nodes.filter((n) => n.depth === d)
          .sort((a, b) => a.parent.localeCompare(b.parent))), 6);
      }
      for (const n of nodes) {
        n.badge = el('span', { class: 'count' });
        n.el = el('button', { type: 'button', class: 'node ' + ui.mode, 'data-key': 'deck-node-' + n.id, onclick: () => {
          const m = n.members();
          if (!m.length) return;
          AG.select(m[(m.findIndex((a) => a.id === AG.state.selected) + 1) % m.length].id);
        } }, icon(n.icon, 24), el('span', { class: 'nname', text: n.label }), n.badge);
        layer.append(n.el);
      }
      buildLinks();
      layout();
      syncNodes();
    }
    function buildLinks() {
      const nodeOf = (a) => nodes.find((n) => n.id === (ui.mode === 'group' ? a.group : a.id));
      const map = new Map();
      for (const a of AG.agents()) {
        const parent = a.parent && !a.attached ? AG.agent(a.parent) : null;
        if (!parent) continue;
        const from = nodeOf(parent);
        const to = nodeOf(a);
        if (!from || !to || from === to) continue;
        const key = JSON.stringify([from.id, to.id].sort());
        if (!map.has(key)) map.set(key, { from, to, ids: [] });
        map.get(key).ids.push(a.id);
      }
      links = [...map.values()];
    }
    function layout() {
      const w = stage.clientWidth;
      const h = stage.clientHeight;
      if (!w || !h) return;
      const perRow = {};
      for (const n of nodes) perRow[n.pos[1]] = (perRow[n.pos[1]] || 0) + 1;
      const rows = Math.max(1, Object.keys(perRow).length);
      const widest = Math.max(1, ...Object.values(perRow));
      const base = ui.mode === 'group'
        ? Math.max(62, Math.min(128, w * .15, h * .265, h / (rows * 1.5)))
        : Math.max(36, Math.min(74, w / (widest * 1.6), h / (rows * 2)));
      const d = base * nodeScale * (cardStyle === 'compact' ? .7 : 1);
      size = { w, h, d };
      const dpr = (window.devicePixelRatio || 1) * AG.scale();
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
      for (const n of nodes) {
        n.x = n.pos[0] * w;
        n.y = n.pos[1] * h;
        n.el.style.left = n.x + 'px';
        n.el.style.top = n.y + 'px';
        n.el.style.setProperty('--d', d + 'px');
        n.el.style.setProperty('--lw', Math.max(40, Math.min(120, w / perRow[n.pos[1]] - 4)) + 'px');
      }
    }
    function syncNodes() {
      for (const n of nodes) {
        const m = n.members();
        if (!m.length) continue;
        const s = worst(m);
        const group = ui.mode === 'group';
        const badge = group ? String(m.length) : m[0].progress === null ? '' : m[0].progress + '%';
        n.el.dataset.s = s;
        n.el.setAttribute('aria-pressed', String(m.some((a) => a.id === AG.state.selected)));
        n.badge.classList.toggle('x-progress', !group);
        n.badge.hidden = !badge;
        n.badge.textContent = badge;
        n.el.setAttribute('aria-label', n.label + ', ' + (group ? tt('agentsCount', { n: m.length }) : AG.STATUS[s]));
        n.el.title = m.map((a) => a.name + ': ' + AG.STATUS[a.status]).join('\n');
      }
    }

    const bar = (a, cls) => (a.progress === null ? null : el('div', { class: cls, role: 'img',
      'aria-label': tt('progressLabel', { pct: a.progress }) }, el('i', { style: 'width:' + a.progress + '%' })));
    function syncSel() {
      const a = AG.agent(AG.state.selected);
      if (!a) { selBox.replaceChildren(); factsRow.replaceChildren(); return; }
      selBox.replaceChildren(...[AG.avatar(a), el('strong', { text: a.name }), AG.pill(a.status),
        el('span', { class: 'muted clip x-task', text: a.task || '—', title: a.task || '' }),
        bar(a, 'bar x-progress')].filter(Boolean));
      factsRow.replaceChildren(AG.facts(a));
    }
    function syncList() {
      if (cardStyle !== 'list') return;
      const scroll = agentList.scrollTop;
      const focused = AG.active()?.getAttribute('data-key');
      agentList.replaceChildren(...AG.agents().map((a) => el('button', { type: 'button', class: 'nrow', 'data-s': a.status,
        'data-key': 'deck-row-' + a.id, 'aria-pressed': String(a.id === AG.state.selected), onclick: () => AG.select(a.id) },
      el('span', { class: 'nr-head' }, AG.avatar(a), el('strong', { class: 'clip', text: a.name }), AG.pill(a.status)),
      el('span', { class: 'clip muted x-task', text: a.task || '—', title: a.task || '' }),
      el('span', { class: 'nr-prog x-progress' }, bar(a, 'bar'), el('span', { class: 'mono', text: AG.pct(a.progress) })),
      AG.facts(a))));
      agentList.scrollTop = scroll;
      if (focused) agentList.querySelector('[data-key="' + CSS.escape(focused) + '"]')?.focus({ preventScroll: true });
    }

    /* Background particles are decoration only. */
    const seeded = (i) => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
    const dots = Array.from({ length: 34 }, (_, i) => ({ x: seeded(i + 1), y: seeded(i + 51), v: .006 + seeded(i + 101) * .016, r: .8 + seeded(i + 151) * 1.6 }));
    let time = 0;
    function draw(now) {
      const { w, h } = size;
      if (!w) return;
      const g = canvas.getContext('2d');
      g.clearRect(0, 0, w, h);
      const c = { accent: AG.color('accent'), second: AG.color('accent-2'), line: AG.color('line'), run: AG.color('run'),
        wait: AG.color('wait'), err: AG.color('err'), done: AG.color('done'), idle: AG.color('mute') };
      dots.forEach((p, i) => {
        const y = (((p.y - now * p.v) % 1) + 1) % 1;
        g.globalAlpha = .18 + .3 * Math.abs(Math.sin(now * .8 + i));
        g.fillStyle = i % 3 ? c.accent : c.second;
        g.beginPath();
        g.arc(p.x * w + Math.sin(now * .3 + i) * 6, y * h, p.r, 0, 7);
        g.fill();
      });
      links.forEach((link, i) => {
        const { from, to } = link;
        const agents = link.ids.map((id) => AG.agent(id)).filter(Boolean);
        if (!agents.length) return;
        const hot = agents.some((a) => a.id === AG.state.selected);
        g.setLineDash([7, 5]);
        g.lineDashOffset = agents.some((a) => a.status === 'run') ? -now * 14 : 0;
        g.strokeStyle = c[worst(agents)];
        g.globalAlpha = hot ? 1 : .55;
        g.lineWidth = hot ? 2.2 : 1.2;
        g.beginPath();
        g.moveTo(from.x, from.y);
        g.lineTo(to.x, to.y);
        g.stroke();
        g.setLineDash([]);
        agents.forEach((a, k) => {
          let p = .5 + (k - (agents.length - 1) / 2) * .08;
          if (a.status === 'run') p = (now * .32 + i * .17 + k / agents.length) % 1;
          else if (a.status === 'done') p = 1 - ((now * .12 + i * .23) % 1);
          const x = from.x + (to.x - from.x) * p;
          const y = from.y + (to.y - from.y) * p;
          g.fillStyle = c[a.status];
          g.globalAlpha = .22;
          g.beginPath();
          g.arc(x, y, a.status === 'wait' ? 8 + 3 * Math.sin(now * 4) : 7, 0, 7);
          g.fill();
          g.globalAlpha = 1;
          g.beginPath();
          g.arc(x, y, 3, 0, 7);
          g.fill();
        });
      });
      g.globalAlpha = 1;
    }

    /* Approvals, activity, files */
    const permCount = el('span', { class: 'tag' });
    const permBox = el('div', { class: 'scroll permlist' });
    const permPanel = el('section', { class: 'panel approvals x-approvals', 'aria-label': tt('approvals') },
      el('div', { class: 'panel-h' }, el('h2', { text: tt('approvals') }), permCount), permBox);
    function syncPerms() {
      const list = AG.perms();
      permPanel.classList.toggle('pending', !!list.length);
      permCount.textContent = list.length ? tt('waiting', { n: list.length }) : tt('allClear');
      permBox.replaceChildren(...(list.length ? list.map(AG.permCard) : [el('p', { class: 'muted', text: tt('noPending') })]));
      alertBtn.hidden = !list.length;
      alertBtn.textContent = tt('approvalsWaiting', { n: list.length });
    }

    const feedList = el('ol', { class: 'scroll feed', 'aria-label': tt('events') });
    const feedPanel = el('section', { class: 'panel activity x-log' },
      el('div', { class: 'panel-h' }, el('h2', { text: tt('activity') }), el('span', { class: 'livedot mono', text: tt('live') })), feedList);
    let lastEntry = '';
    function syncFeed() {
      /* The feed is oldest first; the panel shows the newest on top. */
      const list = AG.feed();
      const key = (f) => (f ? f.time + f.agent + f.text : '');
      const newest = list[list.length - 1];
      const keep = feedList.scrollTop;
      feedList.replaceChildren(...(list.length ? list.slice().reverse().map((f) => {
        const a = AG.agent(f.agent);
        return el('li', { class: f === newest && lastEntry && key(f) !== lastEntry ? 'fresh' : '', 'data-s': a ? a.status : 'idle' },
          el('time', { class: 'mono', text: AG.clock(f.time) }),
          el('button', { type: 'button', class: 'who', disabled: !a, onclick: () => AG.select(f.agent), text: nameOf(f.agent) }),
          el('p', { class: 'mono', text: f.text }));
      }) : [el('li', { class: 'none muted', text: tt('noEvents') })]));
      feedList.scrollTop = keep;
      lastEntry = key(newest);
      live.textContent = newest ? nameOf(newest.agent) + ': ' + newest.text : tt('noEvents');
    }

    const fileCount = el('span', { class: 'tag' });
    const fileList = el('ul', { class: 'scroll files' });
    const filePanel = el('section', { class: 'panel filesp', 'aria-label': tt('files') },
      el('div', { class: 'panel-h' }, el('h2', { text: tt('files') }), fileCount), fileList);
    function syncFiles() {
      const list = filesNow();
      fileCount.textContent = tt('filesCount', { n: list.length });
      fileList.replaceChildren(...(list.length ? list.map((f) => el('li', {},
        el('span', { class: 'type mono', 'data-t': f.type, text: f.type }),
        el('div', { class: 'fmeta' }, el('strong', { class: 'clip', text: f.name, title: f.path }),
          el('small', { class: 'muted clip', text: nameOf(f.agent) })),
        el('button', { type: 'button', class: 'btn ib', 'aria-label': tt('copyPath', { path: f.path }),
          title: tt('copyPath', { path: f.path }), onclick: () => AG.actions.copy(f.path) }, icon('copy', 15))))
        : [el('li', { class: 'none muted', text: tt('noFiles') })]));
    }

    const panels = AG.opt('panelOrder') === 'log' ? [feedPanel, permPanel] : [permPanel, feedPanel];
    const side = el('aside', { class: 'side' }, panels);
    root.append(head, kpis, net, side, filePanel);
    arrange(root, side, filePanel);
    root.classList.toggle('cards-compact', cardStyle === 'compact');
    if (columns !== 'auto') {
      const template = 'repeat(' + columns + ',minmax(0,1fr))';
      fileList.style.gridTemplateColumns = template;
      agentList.style.gridTemplateColumns = template;
    }
    AG.reveal = () => AG.actions.revealApprovals();
    drawKpis(); syncPerms(); syncFeed(); syncFiles(); syncSel(); syncList(); buildNodes();

    AG.tick((now) => { time = now; draw(now); });
    const observer = new ResizeObserver(() => { layout(); draw(time); });
    observer.observe(stage);
    AG.on((e) => {
      if (e.type === 'select') { syncSel(); syncNodes(); syncList(); draw(time); }
      if (e.type === 'data') {
        syncPerms(); syncFiles(); syncSel(); syncList(); drawKpis(); syncFeed();
        if (shape !== shapeOf()) buildNodes(); else syncNodes();
        draw(time);
      }
    });
    return () => observer.disconnect();
  } });
}
