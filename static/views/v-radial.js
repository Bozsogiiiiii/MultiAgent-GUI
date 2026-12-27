/* Radial map view: hub and spoke diagram of worktrees and agents with a statistics panel. */

const PATHS = {
  lead: 'M4 18h16M5 15l-1-9 5 4 3-6 3 6 5-4-1 9z',
  branch: 'M7 4v16M7 14c0-5 10-2 10-8M7 4a2 2 0 100 .1M17 5a2 2 0 100 .1M7 20a2 2 0 100 .1',
  overview: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 8a4 4 0 100 8 4 4 0 000-8zM12 3v5M12 16v5M3 12h5M16 12h5',
  perms: 'M6 11V8a6 6 0 0112 0v3M5 11h14v10H5zM12 15v3',
  files: 'M6 3h9l4 4v14H6zM15 3v4h4',
  log: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  plus: 'M12 5v14M5 12h14',
  stop: 'M7 7h10v10H7z',
  prev: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
};
const ORDER = ['run', 'wait', 'err', 'done', 'idle'];
const PANES = ['overview', 'perms', 'files', 'log'];
const GROUP_TONES = ['var(--accent)', 'var(--accent-2)', 'var(--done)', 'var(--wait)', 'var(--run)', 'var(--mute)'];
const METRIC_IDS = ['running', 'waiting', 'progress', 'context', 'files'];

const point = (cx, cy, r, deg) => [cx + r * Math.cos(deg * Math.PI / 180), cy + r * Math.sin(deg * Math.PI / 180)];
const f1 = (n) => n.toFixed(1);
const xy = (p) => f1(p[0]) + ' ' + f1(p[1]);
const arc = (cx, cy, r, from, to) => 'M' + xy(point(cx, cy, r, from)) + 'A' + r + ' ' + r + ' 0 ' +
  (Math.abs(to - from) > 180 ? 1 : 0) + ' ' + (to > from ? 1 : 0) + ' ' + xy(point(cx, cy, r, to));
/* Only measured values count; null means that nothing was measured. */
const average = (list, key) => {
  const known = list.map((a) => a[key]).filter((v) => v !== null);
  return known.length ? Math.round(known.reduce((n, v) => n + v, 0) / known.length) : null;
};

export default function installRadial(AG) {
  const { el, svg, t } = AG;
  const tt = (key, params) => t('radial.' + key, params);
  const ui = { filter: 'all', pane: 'overview', metric: 0, draft: '' };

  const icon = (name, size = 18) => svg('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, svg('path', { d: PATHS[name] }));
  const worst = (list) => ['err', 'wait', 'run', 'done', 'idle'].find((s) => list.some((a) => a.status === s)) || 'none';
  const nameOf = (id) => AG.agent(id)?.name || id || '—';
  const filesNow = () => AG.state.files.filter((f) => AG.agent(f.agent));
  const shortGroup = (g) => AG.GROUPS[g].split('/').pop();
  const metricValue = (id) => ({
    running: () => AG.agents().filter((a) => a.status === 'run').length,
    waiting: () => AG.perms().length,
    progress: () => AG.pct(average(AG.agents(), 'progress')),
    context: () => AG.pct(average(AG.agents(), 'ctx')),
    files: () => filesNow().length,
  })[id]();

  AG.register({ id: 'radial', mount(root) {
    const rail = el('nav', { class: 'panel rail', 'aria-label': tt('railLabel') });
    const railButtons = PANES.map((id) => el('button', { type: 'button', 'data-pane': id, 'data-key': 'radial-pane-' + id,
      'aria-label': tt('pane.' + id), title: tt('pane.' + id),
      onclick: () => { ui.pane = id; syncSide(); side.scrollTop = 0; } },
    icon(id, 20), id === 'perms' ? el('span', { class: 'dotcount x-approvals' }) : null));
    rail.append(...railButtons);

    const tabs = ['all', ...ORDER].map((id) => el('button', { type: 'button', 'data-f': id, 'data-key': 'radial-filter-' + id,
      onclick: () => { ui.filter = id; syncTabs(); drawMap(); syncSide(); } },
    el('span', { text: id === 'all' ? tt('all') : AG.STATUS[id] }), el('b')));
    const tabBar = el('div', { class: 'tabs', role: 'group', 'aria-label': tt('filterLabel') }, tabs);
    function syncTabs() {
      for (const b of tabs) {
        const id = b.dataset.f;
        b.setAttribute('aria-pressed', String(ui.filter === id));
        b.lastChild.textContent = id === 'all' ? AG.agents().length : AG.agents().filter((a) => a.status === id).length;
      }
    }

    const art = svg('svg', { class: 'art', 'aria-hidden': 'true' });
    const layer = el('div', { class: 'layer' });
    const legend = el('div', { class: 'maplegend' }, ORDER.map((s) => el('span', { 'data-s': s, text: AG.STATUS[s] })));
    const map = el('div', { class: 'map' }, art, layer);
    const centre = el('section', { class: 'panel centre', 'aria-label': tt('title') },
      el('div', { class: 'panel-h' }, el('h2', { text: tt('title') }), tabBar,
        el('button', { type: 'button', class: 'btn add', 'aria-label': tt('newAgent'), title: tt('newAgent'),
          onclick: () => AG.actions.addAgent() }, icon('plus', 14))),
      map, legend);
    const side = el('aside', { class: 'panel side scroll', 'aria-label': tt('details') });
    root.append(rail, centre, side);

    /* Side panel position: the tool rail belongs to the panel, so both move or hide together. */
    const panelSide = AG.opt('side');
    rail.hidden = side.hidden = panelSide === 'hidden';
    side.style.order = panelSide === 'left' ? 1 : 3;
    centre.style.order = 2;
    root.style.gridTemplateColumns = panelSide === 'hidden' ? 'minmax(0,1fr)'
      : panelSide === 'left' ? 'var(--r-rail) var(--side-w, var(--r-side)) minmax(0,1fr)'
      : 'var(--r-rail) minmax(0,1fr) var(--side-w, var(--r-side))';
    for (const b of railButtons) {
      if (b.dataset.pane === 'log') b.classList.add('x-log');
      if (b.dataset.pane === 'perms') b.classList.add('x-approvals');
    }
    if (ui.pane === 'log' && AG.opt('show.log') === false) ui.pane = 'overview';
    if (ui.pane === 'perms' && AG.opt('show.approvals') === false) ui.pane = 'overview';

    let sweep = null;
    let flows = [];
    let size = { cx: 0, cy: 0 };
    let time = 0;

    /* Map: the SVG holds the drawing, real buttons lie on top of it. */
    function drawMap() {
      const w = map.clientWidth;
      const h = map.clientHeight;
      if (!w || !h) return;
      const active = AG.active();
      const focused = active && layer.contains(active) ? active.getAttribute('data-key') : null;
      const cx = w / 2;
      const cy = h / 2;
      const R = Math.max(150, Math.min(w, h) / 2 - 4);
      const r0 = Math.max(56, R * .235);
      const spread = (AG.opt('ringRadius') || 100) / 100;
      const zoom = (AG.opt('nodeSize') || 100) / 100;
      const start = AG.opt('startAngle') || 0;
      const labelPos = AG.opt('labelPos');
      const rg = R * .475 * spread;
      const ra = R * .72 * spread;
      const rim = R * .86 * Math.min(1, spread);
      const list = AG.agents();
      const groups = Object.keys(AG.GROUPS);
      const sector = 360 / Math.max(1, groups.length);
      const nodeR = Math.max(11, Math.min(18, R * .056)) * zoom * (list.length > 9 ? .85 : 1);
      const groupR = Math.max(15, Math.min(30, R * .092, 2 * Math.PI * rg / Math.max(1, groups.length) / 3)) * zoom;
      size = { cx, cy };
      art.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
      art.replaceChildren();
      layer.replaceChildren();
      flows = [];

      const labels = groups.map((g, i) => {
        const a = ((-90 + i * sector + start + 180) % 360 + 360) % 360 - 180;
        /* The label sits on an arc of its own sector, so long branch names are cut. */
        const room = Math.max(4, Math.floor((sector - 6) * Math.PI / 180 * R / 8.6) - 4);
        const full = shortGroup(g);
        const name = full.length > room ? full.slice(0, room - 1) + '…' : full;
        const text = name + ' · ' + list.filter((x) => x.group === g).length;
        return { g, text, a, half: (text.length * 4.9 + 10) / R * 180 / Math.PI };
      });

      if (AG.opt('guides') !== false) {
        for (const r of [rg, ra, rim]) art.append(svg('circle', { class: 'guide', cx, cy, r }));
        for (let i = 0; i < groups.length && groups.length > 1; i++) {
          const a = -90 + sector / 2 + i * sector + start;
          art.append(svg('path', { class: 'guide', d: 'M' + xy(point(cx, cy, r0 + 8, a)) + 'L' + xy(point(cx, cy, rim, a)) }));
        }
        let ticks = '';
        for (let d = -180; d < 180; d += 2) {
          if (labels.some((l) => Math.abs(((d - l.a + 540) % 360) - 180) < l.half)) continue;
          ticks += 'M' + xy(point(cx, cy, R - (d % 10 ? 9 : 14), d)) + 'L' + xy(point(cx, cy, R, d));
        }
        art.append(svg('path', { class: 'ticks', d: ticks }));
      }

      sweep = svg('g', { class: 'sweep' });
      for (let i = 0; i < 9; i++) {
        sweep.append(svg('path', { d: 'M' + cx + ' ' + cy + 'L' + xy(point(cx, cy, R * .86, -4 * (i + 1))) + 'A' + R * .86 + ' ' + R * .86 +
          ' 0 0 1 ' + xy(point(cx, cy, R * .86, -4 * i)) + 'Z', opacity: (.2 * (1 - i / 9)).toFixed(2) }));
      }
      sweep.append(svg('path', { class: 'blade', d: 'M' + cx + ' ' + cy + 'L' + xy(point(cx, cy, R * .86, 0)) }));
      sweep.style.display = 'none';
      art.append(sweep, svg('circle', { class: 'halo', cx, cy, r: r0 + 14 }), svg('circle', { class: 'hub', cx, cy, r: r0 }));

      const button = (key, cls, p, d, attrs, ...kids) => {
        const b = el('button', { type: 'button', class: cls, 'data-key': key,
          style: 'left:' + f1(p[0]) + 'px;top:' + f1(p[1]) + 'px;width:' + f1(d) + 'px;height:' + f1(d) + 'px', ...attrs }, ...kids);
        layer.append(b);
        return b;
      };

      const leadGroup = AG.lead()?.group;
      labels.forEach((label, i) => {
        const { g, a } = label;
        const members = list.filter((x) => x.group === g);
        if (!members.length) return;
        const down = Math.sin(a * Math.PI / 180) > .01;
        const pathId = 'radial-label-' + i;
        const rt = R - (down ? 3 : 12);
        const half = Math.min(80, sector / 2);
        art.append(svg('path', { id: pathId, fill: 'none', d: arc(cx, cy, rt, down ? a + half : a - half, down ? a - half : a + half) }),
          svg('text', { class: 'glabel' }, svg('textPath', { href: '#' + pathId, startOffset: '50%', 'text-anchor': 'middle', text: label.text })));

        const gp = point(cx, cy, rg, a);
        art.append(svg('path', { class: 'spoke', d: 'M' + xy(point(cx, cy, r0, a)) + 'L' + xy(gp) }));

        const gap = Math.min(members.length > 2 ? 19 : 25, (sector - 8) / Math.max(1, members.length - 1));
        members.forEach((agent, k) => {
          const angle = a + (k - (members.length - 1) / 2) * gap;
          /* Crowded sectors use two rings so neighbouring nodes do not overlap. */
          const radius = gap < 14 && k % 2 ? ra + nodeR * 2.2 : ra;
          const p = point(cx, cy, radius, angle);
          const c1 = point(cx, cy, rg + (radius - rg) * .6, a);
          const c2 = point(cx, cy, radius - (radius - rg) * .6, angle);
          const match = ui.filter === 'all' || agent.status === ui.filter;
          const dim = match ? '' : ' dim';
          const curve = svg('path', { class: 'branch' + dim + (agent.id === AG.state.selected ? ' sel' : ''), 'data-s': agent.status,
            d: 'M' + xy(gp) + 'C' + xy(c1) + ' ' + xy(c2) + ' ' + xy(p) });
          art.append(curve);
          if (match && agent.status === 'run') {
            const packet = svg('circle', { class: 'packet', r: 3.5, cx: -20, cy: -20 });
            art.append(packet);
            flows.push({ curve, packet, length: curve.getTotalLength(), phase: (i * 3 + k) * .19 });
          }
          const ring = nodeR + 4;
          const circumference = 2 * Math.PI * ring;
          if (agent.progress !== null) {
            art.append(svg('circle', { class: 'track x-progress' + dim, cx: p[0], cy: p[1], r: ring }),
              svg('circle', { class: 'progress x-progress' + dim, 'data-s': agent.status, cx: p[0], cy: p[1], r: ring,
                'stroke-dasharray': f1(circumference * agent.progress / 100) + ' ' + f1(circumference), transform: 'rotate(-90 ' + xy(p) + ')' }));
          }

          const cos = Math.cos(angle * Math.PI / 180);
          const sin = Math.sin(angle * Math.PI / 180);
          const anchor = labelPos === 'node' ? 'middle' : cos > .3 ? 'start' : cos < -.3 ? 'end' : 'middle';
          const tx = anchor === 'middle' ? p[0] : p[0] + (anchor === 'start' ? 1 : -1) * (ring + 6);
          const ty = anchor === 'middle' ? p[1] + (sin < 0 && labelPos !== 'node' ? -(ring + 8) : ring + 15) : p[1] + 4;
          if (labelPos !== 'off') art.append(svg('text', { class: 'alabel' + dim, x: tx, y: ty, 'text-anchor': anchor, text: agent.name }));

          const state = AG.STATUS[agent.status] + (agent.progress === null ? '' : ', ' + tt('progressLabel', { pct: agent.progress }));
          button('a-' + agent.id, 'anode' + dim, p, nodeR * 2, {
            'data-s': agent.status, 'aria-pressed': String(agent.id === AG.state.selected),
            'aria-label': agent.name + ', ' + state, title: agent.task || agent.name,
            onclick: () => { ui.pane = 'overview'; AG.select(agent.id); syncSide(); },
          }, el('span', { 'aria-hidden': 'true', text: agent.name.slice(0, 2) }));
        });

        const step = 360 / members.length;
        members.forEach((m, k) => {
          const from = -90 + k * step + (members.length > 1 ? 7 : 0);
          const to = from + step - (members.length > 1 ? 14 : .1);
          art.append(svg('path', { class: 'gring', 'data-s': m.status, d: arc(gp[0], gp[1], groupR + 4, from, to) }));
        });
        const groupLabel = tt('groupLabel', { name: AG.GROUPS[g], n: members.length });
        button('g-' + g, 'gnode', gp, groupR * 2, {
          'data-s': worst(members), 'aria-label': groupLabel, title: groupLabel,
          onclick: () => {
            ui.pane = 'overview';
            AG.select(members[(members.findIndex((m) => m.id === AG.state.selected) + 1) % members.length].id);
            syncSide();
          },
        }, icon(g === leadGroup ? 'lead' : 'branch', Math.round(groupR)));
      });

      const centreMode = AG.opt('centre') ?? 'auto';
      const shown = centreMode === 'auto' ? ui.metric : Number(centreMode) || 0;
      const step = (by) => { ui.metric = (ui.metric + by + METRIC_IDS.length) % METRIC_IDS.length; drawMap(); };
      if (centreMode !== 'off') {
        layer.append(el('div', { class: 'hubtext', style: 'left:' + f1(cx) + 'px;top:' + f1(cy) + 'px;width:' + f1(r0 * 1.8) + 'px' },
          el('strong', { text: metricValue(METRIC_IDS[shown]) }),
          el('span', { text: tt('metric.' + METRIC_IDS[shown]) }),
          centreMode === 'auto' ? el('div', { class: 'pager' },
            el('button', { type: 'button', class: 'arrow', 'data-key': 'radial-prev', 'aria-label': tt('prevMetric'), onclick: () => step(-1) }, icon('prev', 12)),
            METRIC_IDS.map((id, i) => el('button', { type: 'button', class: 'dot', 'data-key': 'radial-metric-' + i, 'aria-label': tt('metric.' + id),
              'aria-pressed': String(i === ui.metric), onclick: () => { ui.metric = i; drawMap(); } })),
            el('button', { type: 'button', class: 'arrow', 'data-key': 'radial-next', 'aria-label': tt('nextMetric'), onclick: () => step(1) }, icon('next', 12))) : null));
      }
      if (focused) layer.querySelector('[data-key="' + CSS.escape(focused) + '"]')?.focus({ preventScroll: true });
      animate(time);
    }

    function animate(now) {
      time = now;
      const moving = AG.motion() && now > 0;
      if (!sweep) return;
      const working = AG.agents().some((a) => a.status === 'run');
      sweep.style.display = moving && working ? '' : 'none';
      if (moving) sweep.setAttribute('transform', 'rotate(' + f1((now * 24) % 360) + ' ' + size.cx + ' ' + size.cy + ')');
      for (const flow of flows) {
        const p = flow.curve.getPointAtLength(flow.length * (moving ? (now * .4 + flow.phase) % 1 : .6));
        flow.packet.setAttribute('cx', p.x);
        flow.packet.setAttribute('cy', p.y);
      }
    }

    /* Side panel */
    const classed = (node, cls) => { node.classList.add(cls); return node; };
    const block = (title, ...kids) => el('section', { class: 'block' }, title ? el('h3', { text: title }) : null, ...kids);
    const split = (parts) => el('div', { class: 'split', 'aria-hidden': 'true' },
      parts.filter((p) => p.value).map((p) => el('i', { style: 'flex:' + p.value + ';background:' + p.tone })));
    const meter = (label, value, cls = '') => (value === null ? null : el('div', { class: 'meter ' + cls },
      el('span', { text: label }), el('b', { class: 'mono', text: value + '%' }),
      el('div', { class: 'bar' }, el('i', { style: 'width:' + value + '%' }))));
    const tile = (label, value, tone, onclick) => el(onclick ? 'button' : 'div', { type: onclick ? 'button' : null, class: 'tile',
      style: '--tone:' + tone, onclick }, el('span', { text: label }), el('strong', { text: value }));
    const legendItem = (label, value, tone, attrs) => el(attrs ? 'button' : 'div', { type: attrs ? 'button' : null, class: 'key',
      style: '--tone:' + tone, ...attrs }, el('span', { class: 'clip', text: label }), el('b', { text: value }));
    const empty = (text) => el('p', { class: 'muted', text });
    const filesList = () => el('ul', { class: 'plain' }, filesNow().map((f) => el('li', {},
      el('span', { class: 'mono ftype', text: f.type }),
      el('div', { class: 'grow' }, el('div', { class: 'clip', text: f.name, title: f.path }), el('small', { class: 'muted', text: nameOf(f.agent) })),
      el('button', { type: 'button', class: 'btn', 'aria-label': tt('copyPath', { path: f.path }), title: f.path,
        onclick: () => AG.actions.copy(f.path), text: tt('copy') }))));
    const logList = () => el('ul', { class: 'plain' }, AG.feed().slice().reverse().map((f) => el('li', {},
      el('time', { class: 'mono muted', text: AG.clock(f.time) }),
      el('div', { class: 'grow' }, el('strong', { text: nameOf(f.agent) }), el('div', { class: 'mono', text: f.text })))));

    function selectedBlock() {
      const a = AG.agent(AG.state.selected);
      if (!a) return null;
      const input = el('input', { type: 'text', 'data-key': 'radial-message', value: ui.draft, 'aria-label': tt('messageTo', { name: a.name }),
        placeholder: tt('messagePlaceholder'), oninput: (e) => { ui.draft = e.target.value; } });
      const chat = AG.state.chats[a.id] || [];
      const last = chat[chat.length - 1];
      return block(null,
        el('div', { class: 'row' }, AG.avatar(a), el('div', { class: 'grow' }, el('h3', { class: 'clip', text: a.name }),
          el('small', { class: 'muted' }, shortGroup(a.group), a.model ? el('span', { class: 'x-model', text: ' · ' + a.model }) : null)),
          AG.pill(a.status)),
        a.task ? el('p', { class: 'x-task', text: a.task }) : null,
        el('dl', {}, el('dt', { class: 'x-action', text: t('fact.action') }), el('dd', { class: 'mono x-action', text: a.tool || '—' }),
          el('dt', { text: tt('branch') }), el('dd', { class: 'mono clip', text: a.branch || '—', title: a.branch || '' })),
        AG.facts(a, ['elapsed', 'tokens', 'cost']),
        meter(tt('progress'), a.progress, 'x-progress'), meter(tt('context'), a.ctx),
        last ? el('p', { class: 'reply muted', text: (last.who === 'system' ? '' : (last.who === 'user' ? tt('you') : a.name) + ': ') + last.text }) : null,
        el('form', { class: 'row', onsubmit: (e) => {
          e.preventDefault();
          const text = ui.draft;
          const sent = AG.send(a.id, text);
          if (!sent) { AG.toast(tt('typeFirst')); return; }
          sent.then((ok) => {
            if (!ok || ui.draft !== text) return;
            ui.draft = '';
            input.value = '';
            const field = AG.root.querySelector('[data-key="' + CSS.escape(input.dataset.key) + '"]');
            if (field) field.value = '';
          });
        } }, input, el('button', { class: 'btn', type: 'submit', text: tt('send') })),
        a.running ? el('button', { type: 'button', class: 'btn stop', 'data-key': 'radial-stop', onclick: () => AG.actions.stop(a.id) },
          icon('stop', 12), ' ' + tt('stop')) : null);
    }

    function syncSide() {
      const list = AG.agents();
      const perms = AG.perms();
      const count = (s) => list.filter((a) => a.status === s).length;
      const scroll = side.scrollTop;
      const active = AG.active();
      const focused = active && side.contains(active) ? active.getAttribute('data-key') : null;
      for (const b of railButtons) b.setAttribute('aria-pressed', String(b.dataset.pane === ui.pane));
      const badge = rail.querySelector('.dotcount');
      badge.textContent = perms.length;
      badge.hidden = !perms.length;

      let content;
      if (ui.pane === 'perms') {
        content = [block(tt('pane.perms'), ...(perms.length ? perms.map(AG.permCard) : [empty(tt('noPending'))]))];
      } else if (ui.pane === 'files') {
        content = [block(tt('pane.files'), filesNow().length ? filesList() : empty(tt('noFiles')))];
      } else if (ui.pane === 'log') {
        content = [block(tt('pane.log'), AG.feed().length ? logList() : empty(tt('noEvents')))];
      } else {
        const stuck = count('wait') + count('err');
        const groups = Object.keys(AG.GROUPS).map((g, i) => ({ g, label: shortGroup(g),
          members: list.filter((a) => a.group === g), tone: GROUP_TONES[i % GROUP_TONES.length] }));
        const openPane = (id) => () => { ui.pane = id; syncSide(); };
        content = [
          perms.length ? classed(block(tt('needsYou'), AG.permCard(perms[0]),
            perms.length > 1 ? el('button', { type: 'button', class: 'btn', onclick: openPane('perms'),
              text: tt('moreRequests', { n: perms.length - 1 }) }) : null), 'x-approvals') : null,
          selectedBlock(),
          classed(block(tt('teamNow'),
            split([{ value: list.length - stuck, tone: 'var(--accent)' }, { value: stuck, tone: 'var(--wait)' }]),
            el('div', { class: 'tiles' },
              tile(tt('fine'), list.length - stuck, 'var(--accent)'),
              tile(tt('stuck'), stuck, 'var(--wait)'),
              classed(tile(tt('metric.progress'), AG.pct(average(list, 'progress')), 'var(--run)'), 'x-progress'),
              tile(tt('metric.context'), AG.pct(average(list, 'ctx')), 'var(--accent-2)'),
              tile(tt('pane.files'), filesNow().length, 'var(--done)', openPane('files')),
              classed(tile(tt('pane.perms'), perms.length, 'var(--wait)', openPane('perms')), 'x-approvals'))), 'x-stats'),
          classed(block(tt('byStatus'),
            split(ORDER.map((s) => ({ value: count(s), tone: s === 'idle' ? 'var(--mute)' : 'var(--' + s + ')' }))),
            el('div', { class: 'keys' }, ORDER.map((s) => legendItem(AG.STATUS[s], count(s), s === 'idle' ? 'var(--mute)' : 'var(--' + s + ')', {
              'data-key': 'radial-key-' + s, 'aria-pressed': String(ui.filter === s),
              onclick: () => { ui.filter = ui.filter === s ? 'all' : s; syncTabs(); drawMap(); syncSide(); },
            })))), 'x-stats'),
          classed(block(tt('byWorktree'),
            split(groups.map((g) => ({ value: g.members.length, tone: g.tone }))),
            el('div', { class: 'keys' }, groups.map((g) => legendItem(g.label, g.members.length, g.tone)))), 'x-stats'),
        ];
      }
      side.replaceChildren(...content.filter(Boolean));
      side.scrollTop = scroll;
      if (focused) side.querySelector('[data-key="' + CSS.escape(focused) + '"]')?.focus({ preventScroll: true });
    }

    AG.reveal = () => AG.actions.revealApprovals();
    syncTabs();
    syncSide();
    drawMap();
    AG.tick(animate);
    const observer = new ResizeObserver(() => drawMap());
    observer.observe(map);
    AG.on((e) => {
      if (e.type === 'select') { ui.draft = ''; syncSide(); drawMap(); }
      if (e.type === 'data') { syncTabs(); syncSide(); drawMap(); }
    });
    return () => observer.disconnect();
  } });
}
