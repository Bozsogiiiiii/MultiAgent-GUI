/* Hierarchy view: agent tree with inline prompts, delegation flow and agent panel. */

const ICONS = {
  agents: 'M12 4a3 3 0 100 6 3 3 0 000-6M5 20v-2a5 5 0 015-5h4a5 5 0 015 5v2',
  chat: 'M4 5h16v11H10l-5 4v-4H4z',
  branch: 'M7 4v16M7 14c0-5 10-2 10-8M7 4a2 2 0 100 .1M17 5a2 2 0 100 .1M7 20a2 2 0 100 .1',
  project: 'M3 6h7l2 2h9v11H3z',
  files: 'M6 3h9l4 4v14H6zM15 3v4h4',
  search: 'M11 4a7 7 0 100 14 7 7 0 000-14M16 16l5 5',
  model: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4',
  send: 'M4 12l16-8-6 16-3-6z',
  plus: 'M12 5v14M5 12h14',
  stop: 'M7 7h10v10H7z',
  fold: 'M5 9l7-5 7 5M5 15l7 5 7-5',
  deps: 'M5 5h5v5H5zM14 14h5v5h-5zM10 7.500h6.500V14',
  chevron: 'M6 9l6 6 6-6',
  close: 'M6 6l12 12M18 6L6 18',
};
const TONES = ['accent', 'accent-2', 'done', 'wait'];
const STATES = ['run', 'wait', 'err', 'done', 'idle'];
const TABS = ['chat', 'context', 'worktree', 'files', 'model'];

export default function installTree(AG) {
  const { el, svg, t } = AG;
  const icon = (name, size) => svg('svg', { viewBox: '0 0 24 24', width: size || 15, height: size || 15, fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, svg('path', { d: ICONS[name] }));
  const tt = (key, params) => t('tree.' + key, params);
  const ui = { tab: 'chat', open: [], folded: new Set(), big: false, drafts: {}, query: '', models: null };

  const branchOf = (a) => a.branch || '—';
  const taskOf = (a) => a.task || '—';
  const bar = (value, label) => (value === null ? null : el('div', { class: 'bar x-progress', role: 'progressbar', 'aria-label': label || t('fact.progress'),
    'aria-valuenow': value, 'aria-valuemin': 0, 'aria-valuemax': 100 }, el('i', { style: 'width:' + value + '%' })));
  const percent = (a) => el('b', { class: 'mono x-progress', title: t('fact.progress'), text: AG.pct(a.progress) });
  /* Every agent below this one, in tree order, however deep. */
  const below = (id) => AG.children(id).flatMap((child) => [child, ...below(child.id)]);

  AG.register({ id: 'tree', mount(root) {
    const nav = el('nav', { class: 't-side panel', 'aria-label': tt('menu') });
    const head = el('div', { class: 't-head' });
    const tree = el('div', { class: 't-tree scroll' });
    const flowSvg = svg('svg', { class: 't-flow-svg', role: 'img', 'aria-label': tt('flowLabel') });
    const flowBox = el('div', { class: 't-flow-box' }, flowSvg);
    const flow = el('section', { class: 't-flow panel' }, el('div', { class: 't-flow-h' }, el('h3', { text: tt('flow') })), flowBox);
    const quick = el('section', { class: 't-actions panel', 'aria-label': tt('quick') });
    const bottom = el('div', { class: 't-bottom' }, flow, quick);
    const center = el('main', { class: 't-center' }, head, tree, bottom);
    const rightHead = el('div', { class: 't-r-head' });
    const rightTabs = el('div', { class: 't-r-tabs', role: 'tablist' });
    const rightBody = el('div', { class: 't-r-body scroll' });
    const right = el('aside', { class: 't-right panel', 'aria-label': tt('selected') }, rightHead, rightTabs, rightBody);
    const dock = el('div', { class: 't-dock panel' });
    root.append(nav, center, right, dock);

    /* Layout settings: which side panels exist and where the agent panel sits. */
    const panelSide = AG.opt('side') || 'right';
    const showMenu = AG.opt('menu') !== false;
    nav.hidden = !showMenu;
    right.hidden = panelSide === 'hidden';
    bottom.hidden = AG.opt('bottom') === false;
    const columns = [['center', 'minmax(0,1fr)']];
    if (showMenu) columns.unshift(['side', 'var(--t-nav)']);
    if (panelSide === 'right') columns.push(['right', 'var(--side-w, var(--t-side))']);
    if (panelSide === 'left') columns.splice(showMenu ? 1 : 0, 0, ['right', 'var(--side-w, var(--t-side))']);
    root.style.gridTemplateColumns = columns.map((c) => c[1]).join(' ');
    root.style.gridTemplateAreas = '"' + columns.map((c) => c[0]).join(' ') + '" "' + columns.map(() => 'dock').join(' ') + '"';
    const orientation = AG.opt('orientation') || 'down';
    const edgeStyle = AG.opt('edge') || 'stepped';
    const showAgentPanel = () => {
      if (right.hidden && AG.settings) { AG.settings.set('tree', 'side', 'right'); return false; }
      return true;
    };

    const cards = new Map();
    let edges = null;

    /* ---------- prompt form, shared by cards and chat ---------- */
    function promptForm(a, where, big) {
      const key = where + ':' + a.id;
      const field = el(big ? 'textarea' : 'input', { type: big ? null : 'text', 'data-key': key, rows: big ? 2 : null,
        placeholder: tt(big ? 'askLong' : 'ask'), 'aria-label': tt('askLabel', { name: a.name }),
        oninput: (e) => { ui.drafts[key] = e.target.value; },
        onkeydown: (e) => { if (big && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } } });
      field.value = ui.drafts[key] || '';
      const form = el('form', { class: 't-prompt' + (big ? ' big' : ''), onsubmit: (e) => {
        e.preventDefault();
        const text = field.value;
        const sent = AG.send(a.id, text);
        if (!sent) return AG.toast(tt('typeFirst'));
        sent.then((ok) => {
          if (!ok || ui.drafts[key] !== text) return;
          ui.drafts[key] = '';
          field.value = '';
          const shown = AG.root.querySelector('[data-key="' + CSS.escape(key) + '"]');
          if (shown) shown.value = '';
        });
      } }, field, el('button', { class: 'btn primary', type: 'submit', 'aria-label': tt('sendTo', { name: a.name }) }, icon('send', 14)));
      return form;
    }

    /* ---------- tree ---------- */
    function card(a, level, tone) {
      const kids = below(a.id);
      const folded = ui.folded.has(a.id);
      const node = el('article', { class: 't-card l' + level, 'data-id': a.id, 'data-s': a.status, style: '--tone:var(--' + tone + ')',
        onclick: (e) => { if (!e.target.closest('button,input,form')) AG.select(a.id); } },
        el('div', { class: 't-card-top' },
          el('button', { class: 't-name', onclick: () => AG.select(a.id), 'aria-label': tt('selectAgent', { name: a.name }) }, AG.avatar(a), el('span', { class: 'clip', text: a.name })),
          kids.length && level === 1 ? el('button', { class: 't-fold', 'aria-expanded': String(!folded), 'aria-label': tt(folded ? 'expand' : 'collapse', { name: a.name }),
            onclick: () => { if (folded) ui.folded.delete(a.id); else ui.folded.add(a.id); renderTree(); renderActions(); } }, icon('chevron', 14)) : null),
        el('div', { class: 't-card-state' }, AG.pill(a.status), percent(a)),
        el('p', { class: 't-task x-task', text: taskOf(a), title: taskOf(a) }),
        el('div', { class: 't-meta' },
          level < 2 ? el('span', { text: tt('helpers', { n: kids.length }) }) : null,
          el('span', { class: 't-branch mono clip', title: branchOf(a) }, icon('branch', 12), ' ' + branchOf(a))),
        AG.facts(a),
        bar(a.progress),
        promptForm(a, 'card', false));
      cards.set(a.id, node);
      return node;
    }
    function renderTree() {
      const scroll = [tree.scrollLeft, tree.scrollTop];
      cards.clear();
      const lead = AG.lead();
      const leads = AG.children(lead.id);
      edges = svg('svg', { class: 't-edges', 'aria-hidden': 'true' });
      const inner = el('div', { class: 't-inner' + (orientation === 'right' ? ' right' : '') }, edges,
        el('div', { class: 't-lead' }, card(lead, 0, 'accent')),
        leads.length ? el('div', { class: 't-cols', style: '--n:' + leads.length }, leads.map((a, i) => {
          const kids = below(a.id);
          const tone = TONES[i % TONES.length];
          return el('div', { class: 't-col' }, card(a, 1, tone),
            ui.folded.has(a.id)
              ? (kids.length ? el('button', { class: 't-more', text: tt('showHelpers', { n: kids.length }), onclick: () => { ui.folded.delete(a.id); renderTree(); renderActions(); } }) : null)
              : el('div', { class: 't-subs' }, kids.map((k) => card(k, 2, tone))));
        })) : el('p', { class: 't-solo muted', text: tt('solo') }));
      tree.replaceChildren(inner);
      [tree.scrollLeft, tree.scrollTop] = scroll;
      mark();
      drawEdges();
    }
    function drawEdges() {
      const inner = tree.firstChild;
      if (!inner || !edges) return;
      const base = inner.getBoundingClientRect();
      if (!base.width) return;
      /* Rects are in zoomed pixels; the SVG is drawn in unzoomed ones. */
      const k = AG.scale();
      const rect = (id) => {
        const r = cards.get(id).getBoundingClientRect();
        const l = (r.left - base.left) / k, top = (r.top - base.top) / k, w = r.width / k, h = r.height / k;
        return { l, r: l + w, t: top, b: top + h, x: l + w / 2, y: top + h / 2 };
      };
      edges.setAttribute('width', inner.scrollWidth);
      edges.setAttribute('height', inner.scrollHeight);
      const paths = [];
      const add = (d, tone, a, tip) => {
        paths.push(svg('path', { d, class: a.status === 'run' ? 'flow' : '', style: 'stroke:var(--' + tone + ')' }),
          svg('path', { d: tip, class: 'tip', style: 'fill:var(--' + tone + ')' }));
      };
      const down = (x, y) => 'M' + (x - 4) + ' ' + (y - 6) + 'L' + x + ' ' + y + 'L' + (x + 4) + ' ' + (y - 6) + 'Z';
      const across = (x, y) => 'M' + (x - 6) + ' ' + (y - 4) + 'L' + x + ' ' + y + 'L' + (x - 6) + ' ' + (y + 4) + 'Z';
      const vertical = (x0, y0, x1, y1) => {
        const mid = (y0 + y1) / 2;
        if (edgeStyle === 'curved') return 'M' + x0 + ' ' + y0 + 'C' + x0 + ' ' + mid + ' ' + x1 + ' ' + mid + ' ' + x1 + ' ' + (y1 - 5);
        if (edgeStyle === 'straight') return 'M' + x0 + ' ' + y0 + 'L' + x1 + ' ' + (y1 - 5);
        return 'M' + x0 + ' ' + y0 + 'V' + mid + 'H' + x1 + 'V' + (y1 - 5);
      };
      const horizontal = (x0, y0, x1, y1) => {
        const mid = (x0 + x1) / 2;
        if (edgeStyle === 'curved') return 'M' + x0 + ' ' + y0 + 'C' + mid + ' ' + y0 + ' ' + mid + ' ' + y1 + ' ' + (x1 - 5) + ' ' + y1;
        if (edgeStyle === 'straight') return 'M' + x0 + ' ' + y0 + 'L' + (x1 - 5) + ' ' + y1;
        return 'M' + x0 + ' ' + y0 + 'H' + mid + 'V' + y1 + 'H' + (x1 - 5);
      };
      /* A sub-agent indented under its lead hangs from a spine on the left. */
      const indented = (x, y0, x1, y1) => {
        if (edgeStyle === 'curved') return 'M' + x + ' ' + y0 + 'Q' + x + ' ' + y1 + ' ' + (x1 - 5) + ' ' + y1;
        if (edgeStyle === 'straight') return 'M' + x + ' ' + y0 + 'L' + (x1 - 5) + ' ' + y1;
        return 'M' + x + ' ' + y0 + 'V' + y1 + 'H' + (x1 - 5);
      };
      const lead = AG.lead();
      const top = rect(lead.id);
      AG.children(lead.id).forEach((a, i) => {
        const tone = TONES[i % TONES.length];
        const r = rect(a.id);
        // No line for an agent that never reported a parent.
        if (!a.attached) {
          if (orientation === 'right') add(horizontal(top.r, top.y, r.l, r.y), tone, a, across(r.l, r.y));
          else add(vertical(top.x, top.b, r.x, r.t), tone, a, down(r.x, r.t));
        }
        for (const child of below(a.id)) {
          if (!cards.has(child.id)) continue;
          const from = rect(child.parent);
          const to = rect(child.id);
          if (orientation === 'right') {
            add(horizontal(from.r, from.y, to.l, to.y), tone, child, across(to.l, to.y));
          } else if (to.l > from.l + 6 && to.r - to.l < (from.r - from.l) * 0.97 && to.r <= from.r + 1 && to.r - to.l > (from.r - from.l) * 0.6) {
            add(indented(from.l + 6, from.b, to.l, to.y), tone, child, across(to.l, to.y));
          } else {
            add(vertical(from.x, from.b, to.x, to.t), tone, child, down(to.x, to.t));
          }
        }
      });
      edges.replaceChildren(...paths);
    }
    function mark() {
      const q = ui.query.trim().toLowerCase();
      for (const [id, node] of cards) {
        const a = AG.agent(id);
        node.classList.toggle('sel', AG.state.selected === id);
        node.classList.toggle('dim', !!q && !(a.name + ' ' + a.task + ' ' + a.branch).toLowerCase().includes(q));
      }
    }

    /* ---------- header, sidebar, actions ---------- */
    const count = (s) => AG.agents().filter((a) => a.status === s).length;
    const search = el('input', { type: 'text', class: 't-search', 'data-key': 'search', placeholder: tt('search'), 'aria-label': tt('search'),
      oninput: (e) => { ui.query = e.target.value; mark(); } });
    search.value = ui.query;
    const title = el('div', { class: 't-title' });
    const revealPerm = () => {
      const first = AG.perms()[0];
      if (!first) return;
      AG.select(first.agent);
      rightBody.scrollTop = 0;
      rightBody.querySelector('.perm button')?.focus();
    };
    const pending = el('button', { class: 'btn t-pending x-approvals', onclick: () => {
      if (right.hidden) AG.actions.revealApprovals();
      else revealPerm();
    } });
    head.append(title, pending, search,
      el('button', { class: 'btn primary t-new', 'aria-label': tt('newAgent'), onclick: () => AG.actions.addAgent() }, icon('plus'), el('span', { text: ' ' + tt('newAgent') })));
    function renderHead() {
      const branches = new Set(AG.agents().map((a) => a.branch).filter(Boolean)).size;
      const busy = count('run') ? 'run' : 'idle';
      title.replaceChildren(el('div', { class: 'row' }, el('h2', { class: 'clip', text: AG.project() }), AG.pill(busy)),
        el('small', { class: 'muted clip x-stats', text: tt('summary', { agents: AG.agents().length, branches, run: count('run'), err: count('err'), done: count('done') }) }));
      const n = AG.perms().length;
      pending.hidden = !n;
      pending.textContent = tt('approvals', { n });
    }
    function renderNav() {
      const open = (tab) => { ui.tab = tab; if (showAgentPanel()) renderRight(); };
      const items = [
        ['agents', () => { tree.scrollTop = 0; search.value = ui.query = ''; mark(); }, true],
        ['chat', () => open('chat')],
        ['branch', () => open('worktree'), false, 'worktree'],
        ['project', () => open('context'), false, 'context'],
        ['files', () => open('files')],
        ['search', () => search.focus()],
        ['model', () => open('model')],
      ];
      nav.replaceChildren(
        el('div', { class: 't-menu' }, items.map(([name, fn, current]) => el('button', { 'aria-current': current ? 'page' : null, onclick: fn }, icon(name), el('span', { class: 'clip', text: tt('nav.' + name) })))),
        el('h3', { class: 'x-stats', text: tt('statuses') }),
        el('ul', { class: 't-counts x-stats' }, STATES.map((s) => el('li', {}, el('button', { 'data-s': s, disabled: !count(s),
          onclick: () => { const a = AG.agents().find((x) => x.status === s); if (a) { AG.select(a.id); cards.get(a.id)?.scrollIntoView({ block: 'nearest' }); } } },
          el('i'), el('span', { text: AG.STATUS[s] }), el('b', { text: count(s) }))))),
        el('div', { class: 't-project' }, el('small', { class: 'muted', text: tt('project') }), el('b', { class: 'clip', title: AG.state.projectDir, text: AG.project() })));
    }
    function renderActions() {
      const act = (name, label, fn, pressed) => el('button', { class: 'btn', 'aria-pressed': pressed === undefined ? null : String(pressed), title: label, onclick: fn }, icon(name), el('span', { class: 'clip', text: label }));
      const leads = AG.children(AG.lead().id).filter((a) => AG.children(a.id).length);
      const allFolded = leads.length > 0 && leads.every((a) => ui.folded.has(a.id));
      quick.replaceChildren(el('h3', { text: tt('quick') }),
        act('plus', tt('newAgent'), () => AG.actions.addAgent()),
        act('deps', tt('bigFlow'), () => { ui.big = !ui.big; applyBig(); renderActions(); }, ui.big),
        act('fold', tt(allFolded ? 'expandAll' : 'collapseAll'), () => {
          if (allFolded) ui.folded.clear(); else leads.forEach((a) => ui.folded.add(a.id));
          renderTree(); renderActions();
        }));
    }
    const applyBig = () => center.classList.toggle('big', ui.big);

    /* ---------- delegation flow ---------- */
    function drawFlow() {
      const W = flowBox.clientWidth;
      const H = flowBox.clientHeight;
      if (!W || !H) return;
      flowSvg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
      const lead = AG.lead();
      const leads = AG.children(lead.id);
      const subs = leads.flatMap((a) => below(a.id).map((s) => ({ a: s, top: a.id })));
      const gap = Math.max(16, W * 0.08);
      const nw = Math.min(140, (W - gap * 2 - 4) / 3);
      const x = (col) => 2 + col * ((W - 4 - nw) / 2);
      const nh = (n) => Math.min(24, Math.max(12, H / Math.max(1, n) - 3));
      const ys = (i, n) => H * (i + 0.5) / n;
      const chars = Math.max(4, Math.floor((nw - 16) / 6.2));
      const lines = [];
      const boxes = [];
      const link = (x1, y1, x2, y2, tone, live) => {
        const mid = (x1 + x2) / 2;
        lines.push(svg('path', { d: 'M' + x1 + ' ' + y1 + 'C' + mid + ' ' + y1 + ' ' + mid + ' ' + y2 + ' ' + x2 + ' ' + y2, class: 'del' + (live ? ' flow' : ''), style: 'stroke:var(--' + tone + ')' }),
          svg('path', { d: 'M' + (x2 - 5) + ' ' + (y2 - 3) + 'L' + x2 + ' ' + y2 + 'L' + (x2 - 5) + ' ' + (y2 + 3) + 'Z', style: 'fill:var(--' + tone + ')' }));
      };
      const box = (a, col, y, h, tone) => {
        const short = a.name.length > chars ? a.name.slice(0, chars - 1) + '…' : a.name;
        boxes.push(svg('g', { class: 'n' + (a.id === AG.state.selected ? ' sel' : ''), style: '--tone:var(--' + tone + ')', tabindex: 0, role: 'button', 'aria-label': a.name,
          onclick: () => AG.select(a.id), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); AG.select(a.id); } } },
          svg('title', { text: a.name }),
          svg('rect', { x: x(col), y: y - h / 2, width: nw, height: h, rx: 'var(--radius-s)' }),
          svg('circle', { cx: x(col) + 7, cy: y, r: 2.5 }),
          svg('text', { x: x(col) + 13, y: y + 4, text: short })));
      };
      box(lead, 0, H / 2, 28, 'accent');
      const leadY = new Map();
      leads.forEach((a, i) => {
        const y = ys(i, leads.length);
        const tone = TONES[i % TONES.length];
        leadY.set(a.id, y);
        box(a, 1, y, nh(leads.length), tone);
        link(x(0) + nw, H / 2, x(1), y, tone, a.status === 'run');
      });
      subs.forEach(({ a, top }, j) => {
        const tone = TONES[leads.findIndex((l) => l.id === top) % TONES.length];
        const y = ys(j, subs.length);
        box(a, 2, y, nh(subs.length), tone);
        link(x(1) + nw, leadY.get(top), x(2), y, tone, a.status === 'run');
      });
      flowSvg.replaceChildren(...lines, ...boxes);
    }

    /* ---------- right panel ---------- */
    const h = (key) => el('h3', { class: 't-h', text: tt(key) });
    const classed = (node, cls) => { node.classList.add(cls); return node; };
    const note = (text) => el('small', { class: 'muted', text });
    const linkRow = (a, extra) => el('button', { class: 't-row', onclick: () => AG.select(a.id) }, AG.avatar(a), el('span', { class: 'clip', text: a.name }), extra, percent(a));
    const fileRow = (file, extra) => el('li', {}, el('button', { class: 'mono', title: tt('copyPath', { path: file.path }), onclick: () => AG.actions.copy(file.path) },
      icon('files', 12), el('span', { class: 'clip', text: file.name }), extra));
    function changes(a) {
      const mine = AG.state.files.filter((f) => f.agent === a.id);
      return mine.length ? el('ul', { class: 't-files' }, mine.map((f) => fileRow(f))) : note(tt('noFiles'));
    }
    function worktree(a) {
      return el('div', { class: 't-box' },
        el('div', { class: 'mono clip' }, icon('branch', 12), ' ' + branchOf(a)),
        a.worktreePath ? el('button', { class: 'btn', title: a.worktreePath, text: tt('copyFolder'), onclick: () => AG.actions.copy(a.worktreePath) }) : null);
    }
    const chatBox = el('div', { class: 't-chat', role: 'log', 'aria-label': tt('nav.chat') });
    function renderChat() {
      const a = AG.agent(AG.state.selected);
      const messages = AG.state.chats[a.id] || [];
      chatBox.replaceChildren(...(messages.length ? messages.slice(-12).map((m) => el('div', { class: 't-msg ' + m.who },
        m.who === 'system' ? null : el('small', { text: m.who === 'user' ? tt('you') : a.name }), el('p', { text: m.text }))) : [note(tt('noMessages'))]));
    }
    function loadModels() {
      if (ui.models) return;
      ui.models = [];
      AG.actions.models().then((list) => { ui.models = list.length ? list : null; if (list.length && ui.tab === 'model') renderRight(); })
        .catch(() => { ui.models = null; });
    }
    const PANES = {
      chat: (a) => {
        renderChat();
        const kids = AG.children(a.id);
        const parent = a.parent && !a.attached && AG.agent(a.parent);
        return [chatBox, h('changed'), changes(a),
          a.progress === null ? null : el('div', { class: 't-box t-progress x-progress' },
            el('div', { class: 'row' }, el('span', { text: tt('todos', { done: a.todos.done, total: a.todos.total }) }), percent(a)), bar(a.progress)),
          promptForm(a, 'chat', true),
          h('subagents'),
          kids.length ? kids.map((k) => linkRow(k, AG.pill(k.status))) : note(tt('noSubagents')),
          parent ? [h('parent'), linkRow(parent, AG.pill(parent.status))] : null,
          h('worktree'), worktree(a)];
      },
      context: (a) => [classed(h('task'), 'x-task'), el('p', { class: 'x-task', text: taskOf(a) }), h('contextWindow'),
        bar(a.ctx, tt('contextWindow')),
        note(a.ctx !== null ? tt('contextPct', { pct: a.ctx }) : a.ctxTokens !== null ? t('tokens', { n: AG.count(a.ctxTokens) }) : '—'),
        classed(h('events'), 'x-log'),
        el('ul', { class: 't-events x-log' }, AG.feed().filter((f) => f.agent === a.id).slice(-8).reverse()
          .map((f) => el('li', {}, el('time', { class: 'mono muted', text: AG.clock(f.time) }), el('span', { text: f.text }))))],
      worktree: (a) => [h('worktree'), worktree(a), h('allWorktrees'), AG.agents().map((x) => linkRow(x, el('small', { class: 'mono muted clip', text: branchOf(x) })))],
      files: (a) => [el('h3', { class: 't-h', text: tt('changedBy', { name: a.name }) }), changes(a), h('allFiles'),
        AG.state.files.length ? el('ul', { class: 't-files' }, AG.state.files.map((f) => fileRow(f, el('small', { class: 'muted', text: AG.agent(f.agent)?.name || '' }))))
          : note(tt('noFiles'))],
      model: (a) => {
        loadModels();
        const list = ui.models || [];
        const known = list.some((m) => m.value === a.route);
        const groups = [...new Set(list.map((m) => m.group))];
        return [h('model'), el('select', { 'aria-label': tt('model'), onchange: (e) => { const value = e.target.value; e.target.blur(); AG.actions.setModel(a.id, value); } },
          known ? null : el('option', { value: a.route, selected: true, text: a.model || '—' }),
          groups.map((g) => el('optgroup', { label: g }, list.filter((m) => m.group === g)
            .map((m) => el('option', { value: m.value, selected: m.value === a.route, text: m.label })))))];
      },
    };
    function renderRight() {
      const a = AG.agent(AG.state.selected);
      const focus = AG.active();
      const key = focus && right.contains(focus) ? focus.getAttribute('data-key') : null;
      const scroll = rightBody.scrollTop;
      rightHead.replaceChildren(AG.avatar(a), el('div', {}, el('div', { class: 'row' }, el('h2', { class: 'clip', text: a.name }), AG.pill(a.status)),
        el('small', { class: 'muted' }, el('span', { class: 'x-task', text: taskOf(a) })),
        AG.facts(a),
        a.running ? el('button', { class: 'btn', onclick: () => AG.actions.stop(a.id) }, icon('stop', 12), ' ' + tt('stop')) : null));
      rightTabs.replaceChildren(...TABS.map((id) => el('button', { role: 'tab', 'aria-selected': String(ui.tab === id), text: tt('tab.' + id),
        onclick: () => { ui.tab = id; rightBody.scrollTop = 0; renderRight(); rightTabs.querySelector('[aria-selected=true]').focus(); } })));
      /* Requests of the selected agent come first; the others stay reachable below. */
      const perms = [...AG.perms()].sort((x, y) => (y.agent === a.id) - (x.agent === a.id));
      rightBody.replaceChildren(...[...perms.map((p) => AG.permCard(p)), PANES[ui.tab](a)].flat(2).filter(Boolean));
      rightBody.scrollTop = scroll;
      if (key) rightBody.querySelector('[data-key="' + CSS.escape(key) + '"]')?.focus();
    }

    /* ---------- bottom agent tabs ---------- */
    function renderDock() {
      const known = ui.open.filter((id) => AG.agent(id));
      dock.replaceChildren(
        el('div', { class: 't-docktabs' }, known.map((id) => {
          const a = AG.agent(id);
          return el('span', { class: 't-tab' + (AG.state.selected === id ? ' on' : '') },
            el('button', { 'aria-current': String(AG.state.selected === id), onclick: () => AG.select(id) }, el('i', { 'data-s': a.status, title: AG.STATUS[a.status] }), el('span', { class: 'clip', text: a.name })),
            known.length > 1 ? el('button', { class: 'x', 'aria-label': tt('closeTab', { name: a.name }), onclick: () => {
              ui.open = ui.open.filter((x) => x !== id);
              if (AG.state.selected === id) AG.select(ui.open.find((x) => AG.agent(x)) || AG.lead().id);
              renderDock();
            } }, icon('close', 11)) : null);
        })),
        el('button', { class: 't-add', 'aria-label': tt('openAnother'), onclick: () => {
          const next = AG.agents().find((a) => !ui.open.includes(a.id));
          if (!next) return AG.toast(tt('allOpen'));
          ui.open.push(next.id);
          AG.select(next.id);
          renderDock();
        } }, icon('plus', 13)),
        el('span', { class: 't-running muted x-stats', text: tt('running', { n: count('run') }) }));
    }
    function ensureOpen() {
      const id = AG.state.selected;
      if (!ui.open.includes(id)) ui.open = [...ui.open.slice(-4), id];
    }

    function renderAll() {
      renderNav(); renderHead(); renderActions(); renderTree(); renderRight(); renderDock(); drawFlow();
    }
    AG.reveal = revealPerm;
    applyBig();
    ensureOpen();
    renderAll();
    const observer = new ResizeObserver(() => { drawEdges(); drawFlow(); });
    observer.observe(tree);
    observer.observe(flowBox);
    const frame = requestAnimationFrame(() => { drawEdges(); drawFlow(); });
    AG.on(({ type }) => {
      if (type === 'select') { ensureOpen(); mark(); renderRight(); renderDock(); drawFlow(); }
      else if (type === 'data' && AG.lead()) renderAll();
    });
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  } });
}
