/* Personalisation: schema, storage, applying settings and the settings drawer. */
export default function installSettings(AG, header) {
  const { el, svg, t, root } = AG;
  const STORE = 'agentorium.viewSettings';
  const VIEWS = ['deck', 'radial', 'designer', 'tree', 'office'];
  const SECTIONS = ['size', 'layout', 'color', 'data', 'motion'];
  const COLOR_VARS = { bg: '--bg', surface: '--surface', text: '--ink', accent: '--accent', accent2: '--accent-2', run: '--run', wait: '--wait', err: '--err', done: '--done' };

  /* ---------- Schema ---------- */
  const schema = [];
  const add = (section, type, key, def, extra) => schema.push(Object.assign({ section, type, key, label: 'set.' + key, def }, extra));
  const range = (section, key, def, min, max, step, extra) => add(section, 'range', key, def, Object.assign({ min, max, step }, extra));
  /* options = [[value, translation key]]; a plain number is shown as it is. */
  const select = (section, key, values, extra) => add(section, 'select', key, values[0], Object.assign({
    options: values.map((value) => [value, /^\d+$/.test(value) ? null : 'opt.' + key + '.' + value]) }, extra));
  const toggle = (section, key, def, extra) => add(section, 'bool', key, def, extra);
  const only = (...views) => ({ views });

  range('size', 'uiScale', 100, 80, 140, 5);
  range('size', 'fontSize', null, 12, 19, 1);
  select('size', 'density', ['normal', 'compact', 'airy']);
  range('size', 'radius', null, 0, 24, 1);
  range('size', 'border', null, 0, 4, 1);
  range('size', 'sideW', null, 230, 440, 10);
  range('size', 'nodeSize', 100, 70, 140, 5, only('deck', 'radial'));
  range('size', 'nodeSize', 100, 70, 140, 5, Object.assign(only('tree'), { label: 'set.nodeSize.tree' }));
  range('size', 'nodeSize', 100, 80, 140, 5, Object.assign(only('office'), { label: 'set.nodeSize.office' }));

  select('layout', 'side', ['right', 'left', 'hidden'], only('deck', 'radial', 'tree', 'designer'));

  select('layout', 'cardStyle', ['detailed', 'compact', 'list'], only('deck'));
  select('layout', 'columns', ['auto', '1', '2', '3', '4'], only('deck'));
  select('layout', 'panelOrder', ['perms', 'log'], only('deck'));
  select('layout', 'filesPos', ['bottom', 'top', 'hidden'], only('deck'));

  select('layout', 'flow', ['vertical', 'horizontal'], only('designer'));
  range('layout', 'nodeW', 104, 80, 170, 2, only('designer'));
  range('layout', 'colGap', 100, 60, 160, 5, only('designer'));
  range('layout', 'rowGap', 100, 70, 100, 5, only('designer'));
  select('layout', 'edge', ['curved', 'straight', 'stepped'], only('designer'));
  toggle('layout', 'grid', false, only('designer'));
  toggle('layout', 'library', true, only('designer'));
  toggle('layout', 'minimap', true, only('designer'));

  range('layout', 'ringRadius', 100, 75, 110, 5, only('radial'));
  range('layout', 'startAngle', 0, 0, 355, 5, only('radial'));
  select('layout', 'labelPos', ['outer', 'node', 'off'], only('radial'));
  toggle('layout', 'guides', true, only('radial'));
  select('layout', 'centre', ['auto', '0', '1', '2', 'off'], only('radial'));

  select('layout', 'orientation', ['down', 'right'], only('tree'));
  range('layout', 'levelGap', 18, 8, 70, 2, only('tree'));
  range('layout', 'sibGap', 8, 2, 36, 2, only('tree'));
  select('layout', 'edge', ['stepped', 'curved', 'straight'], only('tree'));
  toggle('layout', 'menu', true, only('tree'));
  toggle('layout', 'bottom', true, only('tree'));

  range('layout', 'zoom', 100, 70, 260, 5, only('office'));
  select('layout', 'desks', ['auto', '1', '2', '3', '4'], only('office'));
  toggle('layout', 'names', true, only('office'));
  toggle('layout', 'bubbles', true, only('office'));
  select('layout', 'floor', ['checker', 'planks', 'plain'], only('office'));
  select('layout', 'daylight', ['theme', 'day', 'night'], only('office'));

  for (const role of Object.keys(COLOR_VARS)) add('color', 'color', 'color.' + role, null);
  range('color', 'glow', 100, 0, 200, 10);
  toggle('color', 'texture', true);

  for (const key of ['model', 'task', 'progress', 'elapsed', 'tokens', 'cost', 'action', 'log', 'stats', 'approvals']) {
    toggle('data', 'show.' + key, true);
  }

  toggle('motion', 'motion', null);
  range('motion', 'speed', 100, 50, 200, 10);
  for (const item of schema) if (item.key === 'centre') item.options.forEach((o) => { o[1] = 'opt.centre.' + o[0]; });

  const applies = (item, view) => !item.views || item.views.includes(view);
  const find = (view, key) => schema.find((i) => i.key === key && applies(i, view));
  /* Returns the cleaned value, or undefined when the value is not acceptable. */
  function clean(item, value) {
    if (item.type === 'bool') return typeof value === 'boolean' ? value : undefined;
    if (item.type === 'color') return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : undefined;
    if (item.type === 'select') return item.options.some((o) => o[0] === value) ? value : undefined;
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
    return Math.min(item.max, Math.max(item.min, Math.round(value)));
  }

  /* ---------- Storage ---------- */
  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const THEME_KEY = /^(mely|neon|jeg|foszfor|muszer|tervrajz)(-dark)?$/;
  let dropped = 0; // entries rejected by the last clean-up, reported after an import

  /* A layer is { values: {key: value}, colors: {themeKey: {role: hex}} }. */
  const emptyLayer = () => ({ values: {}, colors: {} });
  function cleanLayer(raw, view) {
    const layer = emptyLayer();
    if (!isObject(raw)) return layer;
    if (isObject(raw.values)) {
      for (const [key, value] of Object.entries(raw.values)) {
        const items = schema.filter((i) => i.key === key && i.type !== 'color' && (!view || applies(i, view)));
        const item = items.find((i) => clean(i, value) !== undefined);
        if (item) layer.values[key] = clean(item, value);
        else dropped += 1;
      }
    }
    if (isObject(raw.colors)) {
      for (const [theme, set] of Object.entries(raw.colors)) {
        if (!THEME_KEY.test(theme) || !isObject(set)) { dropped += 1; continue; }
        for (const [role, value] of Object.entries(set)) {
          const hex = Object.hasOwn(COLOR_VARS, role) ? clean({ type: 'color' }, value) : undefined;
          if (hex) (layer.colors[theme] ||= {})[role] = hex;
          else dropped += 1;
        }
      }
    }
    return layer;
  }
  function cleanSet(raw) {
    const views = {};
    for (const id of VIEWS) views[id] = cleanLayer(isObject(raw?.views) ? raw.views[id] : null, id);
    return { global: cleanLayer(raw?.global), views };
  }
  const cleanName = (name) => (typeof name === 'string' ? name.trim().slice(0, 40) : '');

  function load() {
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(STORE)); } catch { /* Corrupt or unavailable storage: use the defaults. */ }
    const data = cleanSet(raw);
    data.profiles = (Array.isArray(raw?.profiles) ? raw.profiles : [])
      .filter((p) => cleanName(p?.name)).slice(0, 30)
      .map((p) => ({ name: cleanName(p.name), data: cleanSet(p.data) }));
    return data;
  }
  const data = load();
  function save() {
    try { localStorage.setItem(STORE, JSON.stringify(data)); } catch { /* Storage may be blocked; keep working in memory. */ }
  }

  /* ---------- Resolution ---------- */
  const currentView = () => AG.current() || VIEWS[0];
  const themeKey = () => root.dataset.theme + (root.dataset.mode === 'dark' && root.dataset.theme === 'jeg' ? '-dark' : '');
  const layerOf = (scope) => (scope === 'global' ? data.global : data.views[scope]);

  function get(view, key) {
    const item = find(view, key);
    if (!item) return undefined;
    if (item.type === 'color') {
      const role = key.slice(6);
      return data.views[view]?.colors[themeKey()]?.[role] ?? data.global.colors[themeKey()]?.[role] ?? null;
    }
    for (const layer of [data.views[view], data.global]) {
      const value = layer?.values[key];
      if (value !== undefined && clean(item, value) !== undefined) return value;
    }
    return item.def;
  }
  function own(scope, key) {
    const layer = layerOf(scope);
    return key.startsWith('color.') ? layer.colors[themeKey()]?.[key.slice(6)] : layer.values[key];
  }
  function put(scope, key, value) {
    const layer = layerOf(scope);
    if (!layer) return false;
    const item = scope === 'global' ? schema.find((i) => i.key === key && (value == null || clean(i, value) !== undefined)) : find(scope, key);
    if (!item) return false;
    const isColor = item.type === 'color';
    const bag = isColor ? (layer.colors[themeKey()] ||= {}) : layer.values;
    const name = isColor ? key.slice(6) : key;
    if (value === null || value === undefined) delete bag[name];
    else {
      const next = clean(item, value);
      if (next === undefined) return false;
      bag[name] = next;
    }
    return true;
  }
  function set(scope, key, value) {
    if (!put(scope, key, value)) return false;
    commit();
    return true;
  }
  function reset(scope) {
    if (scope === 'all' || scope === 'global') data.global = emptyLayer();
    if (scope === 'all') for (const id of VIEWS) data.views[id] = emptyLayer();
    else if (scope !== 'global' && data.views[scope]) data.views[scope] = emptyLayer();
    commit();
  }

  /* ---------- Colour maths ---------- */
  const probe = document.createElement('canvas');
  probe.width = probe.height = 1;
  const paint = probe.getContext('2d', { willReadFrequently: true });
  function rgb(css) {
    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = '#000';
    paint.fillStyle = css;
    paint.fillRect(0, 0, 1, 1);
    return [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }
  const toHex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  const mix = (a, b, t) => toHex(rgb(a).map((v, i) => v * t + rgb(b)[i] * (1 - t)));
  const lum = (css) => rgb(css).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; })
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const readableOn = (css) => (contrast(css, '#000000') >= contrast(css, '#ffffff') ? '#000000' : '#ffffff');

  const PALETTES = [
    ['ocean', ['#06141f', '#0d2233', '#eaf6ff', '#38d6e8', '#7ab8ff', '#4ade9a', '#ffc24d', '#ff6b6b', '#8fb4c9']],
    ['forest', ['#0c1710', '#15261b', '#eef7ee', '#7ed957', '#e8c468', '#5ee6a8', '#ffb347', '#ff7a6e', '#9fbfa6']],
    ['ember', ['#1a0f0a', '#2a1a12', '#fff3e8', '#ff8a3d', '#ffd166', '#8ce07a', '#ffd23f', '#ff5d5d', '#c4ad9c']],
    ['light', ['#f3f6f8', '#ffffff', '#10202b', '#0b6b82', '#9a4d00', '#0f7a45', '#8a5a00', '#b3261e', '#4d6472']],
    ['contrast', ['#000000', '#0b0b0b', '#ffffff', '#ffe600', '#00e5ff', '#3dff7a', '#ffb000', '#ff5c5c', '#c8c8c8']]
  ];

  /* ---------- Applying ---------- */
  let applied = [];
  const prop = (name, value) => { root.style.setProperty(name, value); applied.push(name); };

  function apply(view) {
    // Remove everything set earlier, so overrides of another theme never linger.
    applied.forEach((name) => root.style.removeProperty(name));
    applied = [];
    const v = (key) => get(view, key);
    prop('--ui', v('uiScale') / 100);
    if (v('fontSize') !== null) prop('--fs', v('fontSize') + 'px');
    if (v('radius') !== null) {
      prop('--radius', v('radius') + 'px');
      prop('--radius-s', Math.round(v('radius') * 0.6) + 'px');
      prop('--clip', 'none');
    }
    if (v('border') !== null) prop('--bw', v('border') + 'px');
    if (v('sideW') !== null) prop('--side-w', v('sideW') + 'px');
    if (find(view, 'nodeSize')) prop('--node-scale', v('nodeSize') / 100);
    if (view === 'tree') {
      prop('--level-gap', v('levelGap') + 'px');
      prop('--sib-gap', v('sibGap') + 'px');
    }
    prop('--glow', v('glow') / 100);
    if (!v('texture')) prop('--texture', 'none');

    const colors = {};
    for (const role of Object.keys(COLOR_VARS)) colors[role] = v('color.' + role);
    for (const [role, value] of Object.entries(colors)) if (value) prop(COLOR_VARS[role], value);
    if (colors.bg || colors.surface || colors.text) {
      const ink = colors.text || toHex(rgb(AG.color('ink')));
      const surface = colors.surface || toHex(rgb(AG.color('surface')));
      prop('--surface-2', mix(ink, surface, 0.08));
      prop('--mute', mix(ink, surface, 0.72));
      prop('--line', mix(ink, surface, 0.24));
    }
    if (colors.accent) prop('--accent-ink', readableOn(colors.accent));

    root.dataset.view = view;
    root.dataset.density = v('density');
    root.dataset.side = find(view, 'side') ? v('side') : '';
    for (const item of schema) {
      if (item.type === 'bool' && item.key !== 'motion' && applies(item, view)) {
        root.classList.toggle('no-' + item.key.replace('show.', ''), !v(item.key));
      }
    }
    AG.setPrefs({ motion: v('motion'), speed: v('speed') / 100 });
  }

  let pending = 0;
  function commit() {
    save();
    syncPanel();
    if (!pending) {
      pending = requestAnimationFrame(() => {
        pending = 0;
        AG.show(currentView());
      });
    }
  }

  /* ---------- Drawer ---------- */
  let scope = 'view';
  let panel = null;
  let body = null;
  let builtFor = '';
  let syncers = [];
  let opener = null;
  const openSections = new Set(['size', 'layout']);
  const scopeId = () => (scope === 'view' ? currentView() : 'global');

  const resetButton = (key, label) => el('button', { type: 'button', class: 's-reset', title: t('set.reset'), 'aria-label': label + ': ' + t('set.reset'),
    onclick: (e) => { const row = e.target.closest('.s-row'); set(scopeId(), key, null); row.querySelector('input,select').focus(); }, text: '↺' });

  function control(item) {
    const id = 's-' + item.key.replace('.', '-');
    const view = currentView();
    const label = t(item.label);
    const undo = resetButton(item.key, label);
    const note = el('small', { class: 's-note' });
    const shown = () => (scope === 'view' ? get(view, item.key) : own('global', item.key) ?? item.def);
    let row;
    let update;
    if (item.type === 'range') {
      const input = el('input', { id, type: 'range', min: item.min, max: item.max, step: item.step, oninput: () => set(scopeId(), item.key, Number(input.value)) });
      const out = el('output', { for: id });
      row = [el('label', { for: id, text: label }), out, undo, input, note];
      update = () => {
        const value = shown();
        const effective = value ?? themeNumber(item.key);
        if (Number(input.value) !== effective) input.value = effective;
        out.textContent = value === null ? t('set.byTheme') : String(value);
      };
    } else if (item.type === 'select') {
      const input = el('select', { id, onchange: () => set(scopeId(), item.key, input.value) },
        item.options.map(([value, key]) => el('option', { value, text: key ? t(key) : value })));
      row = [el('label', { for: id, text: label }), input, undo, note];
      update = () => { input.value = shown(); };
    } else if (item.type === 'bool') {
      const input = el('input', { id, type: 'checkbox', onchange: () => set(scopeId(), item.key, input.checked) });
      row = [input, el('label', { for: id, text: label }), undo, note];
      update = () => { input.checked = item.key === 'motion' ? shown() ?? AG.motion() : shown(); };
    } else {
      const picker = el('input', { id, type: 'color', oninput: () => set(scopeId(), item.key, picker.value) });
      const hex = el('input', { type: 'text', class: 's-hex', maxlength: 7, spellcheck: 'false', 'aria-label': label + ': ' + t('set.hex'),
        onchange: () => {
          const ok = set(scopeId(), item.key, hex.value.trim());
          hex.setAttribute('aria-invalid', String(!ok));
        } });
      row = [el('label', { for: id, text: label }), picker, hex, undo, note];
      update = () => {
        const value = (scope === 'view' ? get(view, item.key) : own('global', item.key)) || toHex(rgb(AG.color(COLOR_VARS[item.key.slice(6)].slice(2))));
        picker.value = value;
        if (AG.active() !== hex) { hex.value = value; hex.removeAttribute('aria-invalid'); }
      };
    }
    syncers.push(() => {
      update();
      undo.hidden = own(scopeId(), item.key) === undefined;
      const hiddenByView = scope === 'global' && own(view, item.key) !== undefined;
      note.textContent = hiddenByView ? t('set.hiddenByView') : '';
      note.hidden = !hiddenByView;
    });
    return el('div', { class: 's-row s-' + item.type }, row);
  }
  function themeNumber(key) {
    const name = { fontSize: '--fs', radius: '--radius', border: '--bw', sideW: '--side-w' }[key];
    const value = parseFloat(getComputedStyle(root).getPropertyValue(name));
    return Number.isFinite(value) ? value : { sideW: 310, radius: 10, border: 1, fontSize: 14 }[key];
  }

  function contrastBlock() {
    const box = el('ul', { class: 's-contrast', 'aria-label': t('set.contrast') });
    syncers.push(() => {
      const pairs = [['textBg', 'ink', 'bg'], ['textPanel', 'ink', 'surface'], ['accentPanel', 'accent', 'surface'],
        ['buttonAccent', 'accent-ink', 'accent'], ['runPanel', 'run', 'surface'], ['waitPanel', 'wait', 'surface'],
        ['errPanel', 'err', 'surface'], ['donePanel', 'done', 'surface']];
      box.replaceChildren(...pairs.map(([label, a, b]) => {
        const ratio = contrast(AG.color(a), AG.color(b));
        const low = ratio < 4.5;
        return el('li', { class: low ? 'low' : null }, el('span', { text: t('pair.' + label) }),
          el('span', { text: ratio.toFixed(1) + ':1 ' + (low ? '⚠ ' + t('set.low') : '✓') }));
      }));
    });
    return box;
  }
  function paletteBlock() {
    return el('div', { class: 's-palettes', role: 'group', 'aria-label': t('set.palettes') },
      PALETTES.map(([name, values]) => el('button', { type: 'button', class: 'btn', onclick: () => {
        Object.keys(COLOR_VARS).forEach((role, i) => put(scopeId(), 'color.' + role, values[i]));
        commit();
      } }, el('span', { class: 's-swatch', 'aria-hidden': 'true', style: `background:linear-gradient(90deg,${values[0]} 34%,${values[3]} 34% 67%,${values[4]} 67%)` }), t('palette.' + name))),
      el('button', { type: 'button', class: 'btn', text: t('set.resetColors'), onclick: () => {
        Object.keys(COLOR_VARS).forEach((role) => put(scopeId(), 'color.' + role, null));
        commit();
      } }));
  }

  /* Destructive buttons need a second click within a few seconds. */
  function confirmButton(text, run) {
    let armed = 0;
    const button = el('button', { type: 'button', class: 'btn', text, onclick: () => {
      clearTimeout(armed);
      if (button.dataset.armed) { disarm(); run(); return; }
      button.dataset.armed = '1';
      button.textContent = t('set.sure');
      armed = setTimeout(disarm, 4000);
    } });
    function disarm() { delete button.dataset.armed; button.textContent = text; }
    return button;
  }

  /* ---------- Profiles, export and import ---------- */
  const snapshot = () => JSON.parse(JSON.stringify({ global: data.global, views: data.views }));
  function use(next) {
    data.global = next.global;
    data.views = next.views;
    commit();
  }
  function exportText() { return JSON.stringify({ app: 'agentorium-settings', version: 1, ...snapshot() }, null, 2); }
  function importText(text) {
    let raw;
    try { raw = JSON.parse(text); } catch { return t('set.badJson'); }
    if (!isObject(raw) || raw.app !== 'agentorium-settings' || raw.version !== 1 || !isObject(raw.global) || !isObject(raw.views)) {
      return t('set.badFile');
    }
    dropped = 0;
    use(cleanSet(raw));
    return dropped ? t('set.loadedSome', { n: dropped }) : t('set.loaded');
  }
  function download() {
    const url = URL.createObjectURL(new Blob([exportText()], { type: 'application/json' }));
    el('a', { href: url, download: 'agentorium-views.json' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function profileBlock() {
    const name = el('input', { id: 's-profile-name', type: 'text', maxlength: 40 });
    const list = el('ul', { class: 's-profiles' });
    const status = el('p', { class: 's-status', role: 'status' });
    const json = el('textarea', { id: 's-json', rows: 6, spellcheck: 'false' });
    const draw = () => list.replaceChildren(...data.profiles.map((profile) => el('li', null,
      el('span', { text: profile.name }),
      el('button', { type: 'button', class: 'btn', 'aria-label': profile.name + ': ' + t('set.load'), text: t('set.load'), onclick: () => { use(cleanSet(profile.data)); status.textContent = t('set.profileLoaded'); } }),
      el('button', { type: 'button', class: 'btn danger', 'aria-label': profile.name + ': ' + t('set.remove'), text: t('set.remove'), onclick: () => {
        data.profiles = data.profiles.filter((p) => p !== profile);
        save();
        draw();
        name.focus();
      } }))));
    const saveProfile = () => {
      const title = cleanName(name.value);
      if (!title) { status.textContent = t('set.nameProfile'); return; }
      data.profiles = data.profiles.filter((p) => p.name !== title);
      data.profiles.push({ name: title, data: snapshot() });
      data.profiles = data.profiles.slice(-30);
      save();
      draw();
      name.value = '';
      status.textContent = t('set.profileSaved');
    };
    draw();
    return el('div', { class: 's-profile' },
      el('label', { for: 's-profile-name', text: t('set.profileName') }),
      el('div', { class: 's-line' }, name, el('button', { type: 'button', class: 'btn', text: t('set.save'), onclick: saveProfile })),
      list,
      el('label', { for: 's-json', text: t('set.json') }), json,
      el('div', { class: 's-line' },
        el('button', { type: 'button', class: 'btn', text: t('set.export'), onclick: () => { json.value = exportText(); status.textContent = t('set.exported'); } }),
        el('button', { type: 'button', class: 'btn', text: t('set.copy'), onclick: () => {
          if (!json.value) json.value = exportText();
          json.select();
          const fail = () => { status.textContent = t('set.copyFailed'); };
          if (navigator.clipboard) navigator.clipboard.writeText(json.value).then(() => { status.textContent = t('set.copied'); }, fail);
          else fail();
        } }),
        el('button', { type: 'button', class: 'btn', text: t('set.download'), onclick: download }),
        el('button', { type: 'button', class: 'btn', text: t('set.import'), onclick: () => { status.textContent = importText(json.value); } })),
      status);
  }

  function section(id, title, ...kids) {
    const node = el('details', { open: openSections.has(id), ontoggle: () => { if (node.open) openSections.add(id); else openSections.delete(id); } },
      el('summary', { text: title }), kids);
    return node;
  }
  function buildPanel() {
    builtFor = currentView() + '|' + themeKey() + '|' + scope;
    syncers = [];
    const top = body.scrollTop;
    body.replaceChildren(
      ...SECTIONS.map((id) => {
        const title = t('section.' + id);
        const rows = schema.filter((i) => i.section === id && applies(i, currentView())).map(control);
        return id === 'color' ? section(id, title, paletteBlock(), rows, contrastBlock()) : section(id, title, rows);
      }),
      section('profiles', t('section.profiles'), profileBlock()),
      el('div', { class: 's-footer' },
        confirmButton(t('set.resetView'), () => reset(currentView())),
        confirmButton(t('set.resetAll'), () => reset('all'))));
    body.scrollTop = top;
    syncPanel();
  }
  function syncPanel() { if (panel && !panel.hidden) syncers.forEach((fn) => fn()); }

  function scopeRadio(value, text) {
    return el('label', null, el('input', { type: 'radio', name: 's-scope', value, checked: scope === value, onchange: () => { scope = value; buildPanel(); } }), el('span', { text }));
  }
  function open() {
    panel.hidden = false;
    root.classList.add('drawer-open');
    opener.setAttribute('aria-expanded', 'true');
    buildPanel();
    panel.querySelector('.s-close').focus();
  }
  function close() {
    panel.hidden = true;
    root.classList.remove('drawer-open');
    opener.setAttribute('aria-expanded', 'false');
    opener.focus();
  }

  function init() {
    const icon = svg('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'aria-hidden': 'true' },
      svg('path', { d: 'M4 6h9M19 6h1M4 12h2M12 12h8M4 18h11M20 18h0' }),
      svg('circle', { cx: 16, cy: 6, r: 2.4 }), svg('circle', { cx: 9, cy: 12, r: 2.4 }), svg('circle', { cx: 17.5, cy: 18, r: 2.4 }));
    const openerText = el('span', { text: t('set.title') });
    opener = el('button', { type: 'button', class: 'btn s-open', 'aria-expanded': 'false', 'aria-controls': 'settings', onclick: () => (panel.hidden ? open() : close()) },
      icon, openerText);
    body = el('div', { class: 's-body' });
    const title = el('h2', { text: t('set.title') });
    const closer = el('button', { type: 'button', class: 'btn s-close', text: t('set.close'), onclick: close });
    const legend = el('legend', { text: t('set.scope') });
    const thisView = scopeRadio('view', t('set.thisView'));
    const allViews = scopeRadio('global', t('set.allViews'));
    panel = el('aside', { id: 'settings', 'aria-label': t('set.title'), hidden: true },
      el('div', { class: 's-head' },
        title, closer,
        el('fieldset', { class: 's-scope' }, legend, thisView, allViews)),
      body);
    header.append(opener);
    root.append(panel);
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !panel.hidden && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); close(); }
    });
    AG.hooks.relabel = () => {
      openerText.textContent = title.textContent = t('set.title');
      panel.setAttribute('aria-label', t('set.title'));
      closer.textContent = t('set.close');
      legend.textContent = t('set.scope');
      thisView.lastChild.textContent = t('set.thisView');
      allViews.lastChild.textContent = t('set.allViews');
      if (!panel.hidden) buildPanel();
    };
  }

  AG.hooks.beforeMount = (view) => {
    AG.reveal = null; // the previous view's hook points at removed elements
    apply(view);
  };
  AG.hooks.afterMount = () => {
    if (!panel || panel.hidden) return;
    if (builtFor !== currentView() + '|' + themeKey() + '|' + scope) buildPanel();
    else syncPanel();
  };
  AG.hooks.motionToggle = (next) => {
    for (const layer of Object.values(data.views)) delete layer.values.motion;
    set('global', 'motion', next);
  };
  AG.opt = (key) => get(currentView(), key);
  init();

  AG.settings = { set, get, reset };
}
