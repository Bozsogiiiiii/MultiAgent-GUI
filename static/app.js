/* Claude Mission Control — Vanilla ES6+ Real-Time UI */
(() => {
  'use strict';

  const POOL_ORDER = ['cliproxy', 'ccr', 'groq', 'ai_studio', 'modal_vllm', 'claude_cli'];
  const POOL_DEFAULT_LABELS = {
    cliproxy: 'CLIProxyAPI',
    ccr: 'CCR Router',
    groq: 'Groq Free',
    ai_studio: 'AI Studio',
    modal_vllm: 'Modal vLLM',
    claude_cli: 'Claude CLI',
  };

  const AVATAR_CLASSES = [
    'avatar-cyan',
    'avatar-violet',
    'avatar-emerald',
    'avatar-amber',
    'avatar-blue',
    'avatar-rose',
  ];

  const MAX_ACTIVITIES = 250;

  const state = {
    projectDir: '',
    demoRunning: false,
    agents: new Map(),
    permissions: new Map(),
    activities: [],
    worktrees: [],
    pool: {},
    selectedAgentId: null,
    activeTab: 'mission',
    sseConnected: false,
    eventSource: null,
    reconnectTimer: null,
    reconnectDelay: 1200,
    drafts: new Map(), // Preserve inline prompt drafts across re-renders
    resolvingPerms: new Set(),
    sendingAgents: new Set(),
    connectorRaf: null,
  };

  // DOM Cache
  const els = {
    sseIndicator: document.getElementById('sse-indicator'),
    sseLabel: document.getElementById('sse-label'),
    tabBtns: Array.from(document.querySelectorAll('.tab-btn')),
    tabViews: {
      mission: document.getElementById('view-mission'),
      designer: document.getElementById('view-designer'),
      office: document.getElementById('view-office'),
    },
    tabMissionAlert: document.getElementById('tab-mission-alert'),
    projectForm: document.getElementById('project-form'),
    projectInput: document.getElementById('project-path-input'),
    btnSetProject: document.getElementById('btn-set-project'),
    agentsCounterText: document.getElementById('agents-counter-text'),
    blockedCounter: document.getElementById('blocked-counter'),
    blockedCounterText: document.getElementById('blocked-counter-text'),
    btnDemoStart: document.getElementById('btn-demo-start'),
    btnDemoStop: document.getElementById('btn-demo-stop'),
    btnEmptyDemo: document.getElementById('btn-empty-demo'),
    btnNewAgent: document.getElementById('btn-new-agent'),
    btnEmptyNew: document.getElementById('btn-empty-new'),
    poolPills: document.getElementById('pool-pills'),
    btnRefreshPool: document.getElementById('btn-refresh-pool'),
    permissionStrip: document.getElementById('permission-strip'),
    permCountBadge: document.getElementById('perm-count-badge'),
    permissionCards: document.getElementById('permission-cards'),
    treeViewport: document.getElementById('tree-viewport'),
    treeCanvas: document.getElementById('tree-canvas'),
    treeConnectors: document.getElementById('tree-connectors'),
    treeLevels: document.getElementById('tree-levels'),
    emptyTree: document.getElementById('empty-tree'),
    chatAvatar: document.getElementById('chat-avatar'),
    chatAgentName: document.getElementById('chat-agent-name'),
    chatAgentStatus: document.getElementById('chat-agent-status'),
    chatAgentMeta: document.getElementById('chat-agent-meta'),
    chatHeaderTags: document.getElementById('chat-header-tags'),
    chatMessages: document.getElementById('chat-messages'),
    chatComposer: document.getElementById('chat-composer'),
    chatInput: document.getElementById('chat-input'),
    chatSendBtn: document.getElementById('chat-send-btn'),
    dockPanel: document.getElementById('dock-panel'),
    dockTabs: Array.from(document.querySelectorAll('.dock-tab')),
    activityCount: document.getElementById('activity-count'),
    worktreeCount: document.getElementById('worktree-count'),
    activityList: document.getElementById('activity-list'),
    worktreeList: document.getElementById('worktree-list'),
    btnRefreshWorktrees: document.getElementById('btn-refresh-worktrees'),
    iframeDesigner: document.getElementById('iframe-designer'),
    iframeOffice: document.getElementById('iframe-office'),
    btnDesignerSpawn: document.getElementById('btn-designer-spawn'),
    btnDesignerReload: document.getElementById('btn-designer-reload'),
    btnOfficeReload: document.getElementById('btn-office-reload'),
    agentModal: document.getElementById('agent-modal'),
    agentForm: document.getElementById('agent-form'),
    agentParentSelect: document.getElementById('agent-parent'),
    worktreePresets: document.getElementById('worktree-presets'),
    btnCloseModal: document.getElementById('btn-close-modal'),
    btnCancelModal: document.getElementById('btn-cancel-modal'),
    btnSubmitAgent: document.getElementById('btn-submit-agent'),
    toastContainer: document.getElementById('toast-container'),
  };

  /* -------------------- Utilities -------------------- */

  function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatTime(ts) {
    if (!ts) return '';
    let date;
    if (typeof ts === 'number') {
      date = new Date(ts < 1e12 ? ts * 1000 : ts);
    } else {
      date = new Date(ts);
    }
    if (Number.isNaN(date.getTime())) return String(ts).slice(0, 8);
    return date.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function hashString(str) {
    let hash = 0;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
    }
    return Math.abs(hash);
  }

  function getInitials(name) {
    const cleaned = String(name || '?').trim();
    if (!cleaned) return '?';
    const parts = cleaned.split(/[\s_-]+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return cleaned.slice(0, 2).toUpperCase();
  }

  function getAvatarClass(agent) {
    if (!agent) return AVATAR_CLASSES[0];
    if (!agent.parent_id) return 'avatar-cyan';
    return AVATAR_CLASSES[hashString(agent.id || agent.name) % AVATAR_CLASSES.length];
  }

  function normalizeStatus(status) {
    const s = String(status || 'Waiting').trim();
    const low = s.toLowerCase();
    if (low === 'running' || low === 'active' || low === 'working') return 'Running';
    if (low === 'blocked' || low === 'permission') return 'Blocked';
    if (low === 'completed' || low === 'done' || low === 'stopped' || low === 'idle') return low === 'idle' ? 'Waiting' : 'Completed';
    return 'Waiting';
  }

  function formatToolInput(toolInput) {
    if (toolInput === null || toolInput === undefined || toolInput === '') return '(no input payload)';
    if (typeof toolInput === 'string') return toolInput;
    try {
      return JSON.stringify(toolInput, null, 2);
    } catch {
      return String(toolInput);
    }
  }

  function parseJsonSafe(raw) {
    if (!raw) return null;
    if (typeof raw === 'object') return raw;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  function showToast(message, type = 'info', duration = 3600) {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = String(message || '');
    els.toastContainer.appendChild(el);
    window.setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      el.style.transition = 'opacity 180ms ease, transform 180ms ease';
      window.setTimeout(() => el.remove(), 200);
    }, duration);
  }

  async function apiFetch(url, options = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    if (!res.ok) {
      const msg = (data && (data.error || data.message || data.detail)) || `HTTP ${res.status}`;
      throw new Error(msg);
    }
    return data;
  }

  function svgIcon(pathMarkup, size = 13) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    // Static trusted icon path definitions only
    svg.innerHTML = pathMarkup;
    return svg;
  }

  /* -------------------- State Normalization -------------------- */

  function arrayFromCollection(val) {
    if (!val) return [];
    if (Array.isArray(val)) return val;
    if (typeof val === 'object') return Object.values(val);
    return [];
  }

  function upsertAgent(raw) {
    if (!raw || !raw.id) return null;
    const prev = state.agents.get(raw.id);
    const messages = Array.isArray(raw.messages)
      ? raw.messages.slice()
      : (prev && Array.isArray(prev.messages) ? prev.messages.slice() : []);
    const merged = {
      ...(prev || {}),
      ...raw,
      status: normalizeStatus(raw.status || (prev && prev.status) || 'Waiting'),
      messages,
    };
    state.agents.set(merged.id, merged);
    return merged;
  }

  function upsertPermission(raw) {
    if (!raw || !raw.request_id) return null;
    const prev = state.permissions.get(raw.request_id);
    const merged = { ...(prev || {}), ...raw };
    state.permissions.set(merged.request_id, merged);
    return merged;
  }

  function pushActivity(item, toFront = true) {
    if (!item) return;
    if (item.id && state.activities.some((a) => a.id === item.id)) return;
    if (toFront) {
      state.activities.unshift(item);
    } else {
      state.activities.push(item);
    }
    if (state.activities.length > MAX_ACTIVITIES) {
      state.activities.length = MAX_ACTIVITIES;
    }
  }

  function applySnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;

    if (typeof snapshot.project_dir === 'string') {
      state.projectDir = snapshot.project_dir;
      if (document.activeElement !== els.projectInput) {
        els.projectInput.value = state.projectDir;
      }
    }

    if (typeof snapshot.demo_running === 'boolean') {
      state.demoRunning = snapshot.demo_running;
    }

    if (snapshot.agents !== undefined) {
      state.agents.clear();
      for (const a of arrayFromCollection(snapshot.agents)) {
        upsertAgent(a);
      }
    }

    if (snapshot.permissions !== undefined) {
      state.permissions.clear();
      for (const p of arrayFromCollection(snapshot.permissions)) {
        upsertPermission(p);
      }
    }

    if (Array.isArray(snapshot.activities)) {
      const sorted = snapshot.activities.slice().sort((a, b) => {
        const ta = new Date(a.ts || 0).getTime();
        const tb = new Date(b.ts || 0).getTime();
        if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return tb - ta;
        return 0;
      });
      state.activities = sorted.slice(0, MAX_ACTIVITIES);
    }

    if (snapshot.worktrees !== undefined) {
      state.worktrees = Array.isArray(snapshot.worktrees) ? snapshot.worktrees : [];
    }

    if (snapshot.pool && typeof snapshot.pool === 'object') {
      state.pool = snapshot.pool;
    }

    ensureSelectedAgent();
    renderAll();
  }

  function ensureSelectedAgent() {
    if (state.selectedAgentId && state.agents.has(state.selectedAgentId)) return;
    const all = Array.from(state.agents.values());
    if (all.length === 0) {
      state.selectedAgentId = null;
      return;
    }
    const root = all.find((a) => !a.parent_id);
    state.selectedAgentId = root ? root.id : all[0].id;
  }

  function getPendingPermissions() {
    return Array.from(state.permissions.values()).filter((p) => p.status === 'pending');
  }

  function getPendingCountForAgent(agentId) {
    let count = 0;
    for (const p of state.permissions.values()) {
      if (p.status === 'pending' && p.agent_id === agentId) count++;
    }
    return count;
  }

  /* -------------------- Rendering -------------------- */

  function renderAll() {
    renderCountersAndDemo();
    renderPool();
    renderPermissions();
    renderTree();
    renderChatHeader();
    renderChatMessages(true);
    renderActivities();
    renderWorktrees();
    updateModalDatalists();
  }

  function renderCountersAndDemo() {
    const agents = Array.from(state.agents.values());
    const runningCount = agents.filter((a) => a.status === 'Running').length;
    const pendingCount = getPendingPermissions().length;
    const blockedCount = Math.max(
      agents.filter((a) => a.status === 'Blocked').length,
      pendingCount
    );

    els.agentsCounterText.textContent = `${runningCount} Running / ${agents.length} Total`;

    if (blockedCount > 0) {
      els.blockedCounter.classList.remove('hidden');
      els.blockedCounterText.textContent = `${blockedCount} Blocked`;
    } else {
      els.blockedCounter.classList.add('hidden');
    }

    if (pendingCount > 0) {
      els.tabMissionAlert.classList.remove('hidden');
      els.tabMissionAlert.textContent = String(pendingCount);
    } else {
      els.tabMissionAlert.classList.add('hidden');
    }

    if (state.demoRunning) {
      els.btnDemoStop.classList.remove('hidden');
      els.btnDemoStart.disabled = true;
      els.btnDemoStart.querySelector('span').textContent = 'Demo Running...';
    } else {
      els.btnDemoStop.classList.add('hidden');
      els.btnDemoStart.disabled = false;
      els.btnDemoStart.querySelector('span').textContent = 'Demo Raj Indítása';
    }
  }

  function renderPool() {
    const frag = document.createDocumentFragment();
    const keys = new Set([...POOL_ORDER, ...Object.keys(state.pool || {})]);

    for (const key of keys) {
      const entry = (state.pool && state.pool[key]) || {
        label: POOL_DEFAULT_LABELS[key] || key,
        status: 'unconfigured',
        detail: 'Waiting for status check',
      };
      const status = String(entry.status || 'unconfigured').toLowerCase();

      const pill = document.createElement('div');
      pill.className = 'pool-pill';
      pill.setAttribute('data-status', status);
      pill.setAttribute('tabindex', '0');

      const dot = document.createElement('span');
      dot.className = 'pool-dot';
      pill.appendChild(dot);

      const label = document.createElement('span');
      label.textContent = entry.label || POOL_DEFAULT_LABELS[key] || key;
      pill.appendChild(label);

      if (entry.port) {
        const port = document.createElement('span');
        port.className = 'pool-port';
        port.textContent = `:${entry.port}`;
        pill.appendChild(port);
      }

      const tooltip = document.createElement('div');
      tooltip.className = 'pool-tooltip';
      const tipHead = document.createElement('div');
      tipHead.className = 'pool-tooltip-status';
      const tipName = document.createElement('span');
      tipName.textContent = key;
      const tipStatus = document.createElement('span');
      tipStatus.textContent = status;
      tipHead.appendChild(tipName);
      tipHead.appendChild(tipStatus);
      const tipDetail = document.createElement('div');
      tipDetail.className = 'pool-tooltip-detail';
      tipDetail.textContent = entry.detail || (entry.port ? `127.0.0.1:${entry.port}` : status);
      tooltip.appendChild(tipHead);
      tooltip.appendChild(tipDetail);
      pill.appendChild(tooltip);

      frag.appendChild(pill);
    }

    els.poolPills.replaceChildren(frag);
  }

  function renderPermissions() {
    const pending = getPendingPermissions();
    if (pending.length === 0) {
      els.permissionStrip.classList.add('hidden');
      els.permissionCards.replaceChildren();
      scheduleConnectors();
      return;
    }

    els.permissionStrip.classList.remove('hidden');
    els.permCountBadge.textContent = String(pending.length);

    const frag = document.createDocumentFragment();
    for (const req of pending) {
      const card = document.createElement('div');
      card.className = 'perm-card';
      card.dataset.requestId = req.request_id;

      const info = document.createElement('div');
      info.className = 'perm-card-info';

      const top = document.createElement('div');
      top.className = 'perm-card-top';

      const agentEl = document.createElement('span');
      agentEl.className = 'perm-agent-name';
      agentEl.textContent = req.agent_name || req.agent_id || 'Agent';
      top.appendChild(agentEl);

      const toolEl = document.createElement('span');
      toolEl.className = 'perm-tool-badge';
      toolEl.textContent = req.tool_name || 'Tool';
      top.appendChild(toolEl);

      if (req.created_at) {
        const timeEl = document.createElement('span');
        timeEl.className = 'activity-time';
        timeEl.textContent = formatTime(req.created_at);
        top.appendChild(timeEl);
      }

      info.appendChild(top);

      if (req.summary) {
        const summary = document.createElement('div');
        summary.className = 'perm-summary';
        summary.textContent = req.summary;
        info.appendChild(summary);
      }

      const pre = document.createElement('pre');
      pre.className = 'perm-input-pre';
      pre.textContent = formatToolInput(req.tool_input);
      info.appendChild(pre);

      const actions = document.createElement('div');
      actions.className = 'perm-card-actions';

      const isResolving = state.resolvingPerms.has(req.request_id);

      const approveBtn = document.createElement('button');
      approveBtn.type = 'button';
      approveBtn.className = 'btn btn-approve';
      approveBtn.disabled = isResolving;
      approveBtn.appendChild(svgIcon('<path d="M20 6 9 17l-5-5" />', 13));
      const approveLabel = document.createElement('span');
      approveLabel.textContent = isResolving ? 'Sending...' : 'Approve';
      approveBtn.appendChild(approveLabel);
      approveBtn.addEventListener('click', () => resolvePermission(req.request_id, 'allow'));

      const denyBtn = document.createElement('button');
      denyBtn.type = 'button';
      denyBtn.className = 'btn btn-deny';
      denyBtn.disabled = isResolving;
      denyBtn.appendChild(svgIcon('<path d="M18 6 6 18M6 6l12 12" />', 13));
      const denyLabel = document.createElement('span');
      denyLabel.textContent = 'Deny';
      denyBtn.appendChild(denyLabel);
      denyBtn.addEventListener('click', () => resolvePermission(req.request_id, 'deny'));

      actions.appendChild(approveBtn);
      actions.appendChild(denyBtn);

      card.appendChild(info);
      card.appendChild(actions);
      frag.appendChild(card);
    }

    els.permissionCards.replaceChildren(frag);
    scheduleConnectors();
  }

  function buildTreeLevels(agents) {
    const byId = new Map(agents.map((a) => [a.id, a]));
    const childrenMap = new Map();
    const roots = [];

    for (const a of agents) {
      if (!a.parent_id || !byId.has(a.parent_id) || a.parent_id === a.id) {
        roots.push(a);
      } else {
        if (!childrenMap.has(a.parent_id)) childrenMap.set(a.parent_id, []);
        childrenMap.get(a.parent_id).push(a);
      }
    }

    // Fallback if a cycle prevented roots
    if (roots.length === 0 && agents.length > 0) {
      roots.push(agents[0]);
    }

    const levels = [];
    const visited = new Set();
    let current = roots;

    while (current.length > 0) {
      const next = [];
      const row = [];
      for (const node of current) {
        if (visited.has(node.id)) continue;
        visited.add(node.id);
        row.push(node);
        const kids = childrenMap.get(node.id) || [];
        for (const kid of kids) {
          if (!visited.has(kid.id)) next.push(kid);
        }
      }
      if (row.length > 0) levels.push(row);
      current = next;
    }

    // Include any unvisited nodes cleanly in the last row
    const leftovers = agents.filter((a) => !visited.has(a.id));
    if (leftovers.length > 0) levels.push(leftovers);

    return levels;
  }

  function renderTree() {
    const agents = Array.from(state.agents.values());
    if (agents.length === 0) {
      els.treeCanvas.classList.add('hidden');
      els.emptyTree.classList.remove('hidden');
      els.treeLevels.replaceChildren();
      els.treeConnectors.replaceChildren();
      return;
    }

    els.emptyTree.classList.add('hidden');
    els.treeCanvas.classList.remove('hidden');

    // Preserve active inline input focus & selection before re-render
    const activeEl = document.activeElement;
    let focusAgentId = null;
    let focusRange = null;
    if (activeEl && activeEl.classList.contains('inline-prompt-input')) {
      focusAgentId = activeEl.dataset.agentId || null;
      focusRange = [activeEl.selectionStart, activeEl.selectionEnd];
    }

    const levels = buildTreeLevels(agents);
    const frag = document.createDocumentFragment();

    levels.forEach((row, levelIdx) => {
      const levelEl = document.createElement('div');
      levelEl.className = 'tree-level';
      levelEl.dataset.level = String(levelIdx);

      for (const agent of row) {
        levelEl.appendChild(createAgentCard(agent, levelIdx === 0));
      }
      frag.appendChild(levelEl);
    });

    els.treeLevels.replaceChildren(frag);

    if (focusAgentId) {
      const restored = els.treeLevels.querySelector(
        `.inline-prompt-input[data-agent-id="${CSS.escape(focusAgentId)}"]`
      );
      if (restored) {
        restored.focus({ preventScroll: true });
        if (focusRange && focusRange[0] !== null) {
          try {
            restored.setSelectionRange(focusRange[0], focusRange[1]);
          } catch {
            // ignore
          }
        }
      }
    }

    scheduleConnectors();
  }

  function createAgentCard(agent, isRootLevel) {
    const status = normalizeStatus(agent.status);
    const statusKey = status.toLowerCase();
    const pendingCount = getPendingCountForAgent(agent.id);
    const isSelected = state.selectedAgentId === agent.id;

    const card = document.createElement('article');
    card.className = `agent-card status-${statusKey}`;
    if (isRootLevel && !agent.parent_id) card.classList.add('is-root');
    if (isSelected) card.classList.add('selected');
    card.dataset.agentId = agent.id;
    if (agent.parent_id) card.dataset.parentId = agent.parent_id;

    card.addEventListener('click', (e) => {
      if (e.target.closest('form') || e.target.closest('button') || e.target.closest('input')) {
        return;
      }
      selectAgent(agent.id);
    });

    if (pendingCount > 0) {
      const permBadge = document.createElement('div');
      permBadge.className = 'agent-card-perm-badge';
      permBadge.textContent = pendingCount === 1 ? 'Permission Needed' : `${pendingCount} Permissions`;
      card.appendChild(permBadge);
    }

    // Header row
    const head = document.createElement('div');
    head.className = 'agent-card-head';

    const identity = document.createElement('div');
    identity.className = 'agent-identity';

    const avatar = document.createElement('div');
    avatar.className = `agent-avatar ${getAvatarClass(agent)}`;
    avatar.textContent = getInitials(agent.name);
    identity.appendChild(avatar);

    const titles = document.createElement('div');
    titles.className = 'agent-titles';
    const nameEl = document.createElement('div');
    nameEl.className = 'agent-name';
    nameEl.textContent = agent.name || agent.id;
    nameEl.title = agent.name || agent.id;
    const roleEl = document.createElement('div');
    roleEl.className = 'agent-role';
    roleEl.textContent = agent.role || (!agent.parent_id ? 'Project Manager' : 'Subagent');
    roleEl.title = roleEl.textContent;
    titles.appendChild(nameEl);
    titles.appendChild(roleEl);
    identity.appendChild(titles);

    const badge = document.createElement('span');
    badge.className = `status-badge ${statusKey}`;
    badge.textContent = status;

    head.appendChild(identity);
    head.appendChild(badge);
    card.appendChild(head);

    // Meta row (model, provider, worktree)
    const meta = document.createElement('div');
    meta.className = 'agent-meta-row';

    if (agent.model) {
      const modelChip = document.createElement('span');
      modelChip.className = 'meta-chip model';
      modelChip.textContent = agent.model;
      modelChip.title = `Model: ${agent.model}`;
      meta.appendChild(modelChip);
    }

    if (agent.provider) {
      const providerChip = document.createElement('span');
      providerChip.className = 'meta-chip provider';
      providerChip.textContent = agent.provider;
      providerChip.title = `Provider: ${agent.provider}`;
      meta.appendChild(providerChip);
    }

    if (agent.worktree) {
      const wtChip = document.createElement('span');
      wtChip.className = 'meta-chip worktree';
      wtChip.appendChild(svgIcon('<line x1="6" y1="3" x2="6" y2="15" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M18 9a9 9 0 0 1-9 9" />', 11));
      const wtText = document.createElement('span');
      wtText.textContent = agent.worktree;
      wtChip.appendChild(wtText);
      wtChip.title = agent.worktree_path ? `${agent.worktree} (${agent.worktree_path})` : agent.worktree;
      meta.appendChild(wtChip);
    }

    if (meta.childNodes.length > 0) {
      card.appendChild(meta);
    }

    // Last tool call chip
    const toolChip = document.createElement('div');
    toolChip.className = 'tool-chip';
    const toolPrefix = document.createElement('span');
    toolPrefix.className = 'tool-chip-prefix';
    toolPrefix.textContent = '>_';
    const toolText = document.createElement('span');
    toolText.className = 'tool-chip-text';
    toolText.textContent = agent.last_tool || 'Idle — no tool calls yet';
    toolText.title = toolText.textContent;
    toolChip.appendChild(toolPrefix);
    toolChip.appendChild(toolText);
    card.appendChild(toolChip);

    // Inline prompt input + Send
    const form = document.createElement('form');
    form.className = 'inline-prompt-form';
    form.setAttribute('autocomplete', 'off');

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'inline-prompt-input';
    input.dataset.agentId = agent.id;
    input.placeholder = 'Enter prompt for this agent...';
    input.value = state.drafts.get(agent.id) || '';
    input.addEventListener('input', () => {
      state.drafts.set(agent.id, input.value);
    });
    input.addEventListener('click', (e) => e.stopPropagation());

    const isSending = state.sendingAgents.has(agent.id);
    const sendBtn = document.createElement('button');
    sendBtn.type = 'submit';
    sendBtn.className = 'inline-send-btn';
    sendBtn.disabled = isSending;
    sendBtn.textContent = isSending ? '...' : 'Send';
    sendBtn.addEventListener('click', (e) => e.stopPropagation());

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const prompt = input.value.trim();
      if (!prompt) return;
      selectAgent(agent.id);
      const ok = await sendPrompt(agent.id, prompt);
      if (ok) {
        state.drafts.set(agent.id, '');
        input.value = '';
      }
    });

    form.appendChild(input);
    form.appendChild(sendBtn);
    card.appendChild(form);

    return card;
  }

  function scheduleConnectors() {
    if (state.connectorRaf !== null) return;
    state.connectorRaf = window.requestAnimationFrame(() => {
      state.connectorRaf = null;
      drawConnectors();
    });
  }

  function drawConnectors() {
    const svg = els.treeConnectors;
    if (!svg || state.activeTab !== 'mission') return;

    const canvasRect = els.treeCanvas.getBoundingClientRect();
    if (canvasRect.width === 0 || canvasRect.height === 0) return;

    const width = Math.ceil(els.treeCanvas.scrollWidth);
    const height = Math.ceil(els.treeCanvas.scrollHeight);
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));

    const cards = Array.from(els.treeLevels.querySelectorAll('.agent-card'));
    const cardMap = new Map(cards.map((el) => [el.dataset.agentId, el]));
    const frag = document.createDocumentFragment();

    for (const childCard of cards) {
      const parentId = childCard.dataset.parentId;
      if (!parentId || !cardMap.has(parentId)) continue;
      const parentCard = cardMap.get(parentId);
      const pRect = parentCard.getBoundingClientRect();
      const cRect = childCard.getBoundingClientRect();

      const x1 = pRect.left - canvasRect.left + pRect.width / 2;
      const y1 = pRect.bottom - canvasRect.top;
      const x2 = cRect.left - canvasRect.left + cRect.width / 2;
      const y2 = cRect.top - canvasRect.top;

      const deltaY = Math.max(24, Math.abs(y2 - y1) * 0.55);
      const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${x1.toFixed(1)} ${(y1 + deltaY).toFixed(1)}, ${x2.toFixed(1)} ${(y2 - deltaY).toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;

      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);

      const childAgent = state.agents.get(childCard.dataset.agentId);
      const cls = ['connector-path'];
      if (childAgent && childAgent.status === 'Blocked') cls.push('blocked');
      else if (childAgent && childAgent.id === state.selectedAgentId) cls.push('selected');
      else if (childAgent && childAgent.status === 'Running') cls.push('active');
      path.setAttribute('class', cls.join(' '));

      frag.appendChild(path);

      // Anchor dot at child top
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('cx', x2.toFixed(1));
      dot.setAttribute('cy', y2.toFixed(1));
      dot.setAttribute('r', '3');
      dot.setAttribute(
        'fill',
        childAgent && childAgent.status === 'Blocked'
          ? '#f43f5e'
          : childAgent && childAgent.status === 'Running'
          ? '#10b981'
          : '#22d3ee'
      );
      frag.appendChild(dot);
    }

    svg.replaceChildren(frag);
  }

  function renderChatHeader() {
    const agent = state.selectedAgentId ? state.agents.get(state.selectedAgentId) : null;
    if (!agent) {
      els.chatAvatar.className = 'agent-avatar sm avatar-cyan';
      els.chatAvatar.textContent = '--';
      els.chatAgentName.textContent = 'Select an agent';
      els.chatAgentStatus.classList.add('hidden');
      els.chatAgentMeta.textContent = 'Click a card in the hierarchy tree to inspect messages';
      els.chatHeaderTags.replaceChildren();
      els.chatInput.disabled = true;
      els.chatSendBtn.disabled = true;
      els.chatInput.placeholder = 'Select an agent first...';
      return;
    }

    const status = normalizeStatus(agent.status);
    els.chatAvatar.className = `agent-avatar sm ${getAvatarClass(agent)}`;
    els.chatAvatar.textContent = getInitials(agent.name);
    els.chatAgentName.textContent = agent.name || agent.id;
    els.chatAgentStatus.className = `status-badge ${status.toLowerCase()}`;
    els.chatAgentStatus.textContent = status;
    els.chatAgentMeta.textContent = agent.role || 'Agent';

    const tagsFrag = document.createDocumentFragment();
    if (agent.model) {
      const m = document.createElement('span');
      m.className = 'meta-chip model';
      m.textContent = agent.model;
      tagsFrag.appendChild(m);
    }
    if (agent.provider) {
      const p = document.createElement('span');
      p.className = 'meta-chip provider';
      p.textContent = agent.provider;
      tagsFrag.appendChild(p);
    }
    if (agent.worktree) {
      const w = document.createElement('span');
      w.className = 'meta-chip worktree';
      w.textContent = agent.worktree;
      tagsFrag.appendChild(w);
    }
    els.chatHeaderTags.replaceChildren(tagsFrag);

    const sending = state.sendingAgents.has(agent.id);
    els.chatInput.disabled = false;
    els.chatSendBtn.disabled = sending;
    els.chatInput.placeholder = `Message ${agent.name || agent.id}... (Enter to send)`;
  }

  function renderChatMessages(forceScroll = false) {
    const agent = state.selectedAgentId ? state.agents.get(state.selectedAgentId) : null;
    if (!agent) {
      const empty = document.createElement('div');
      empty.className = 'chat-empty';
      empty.textContent = 'Select an agent card to view its live conversation and tool calls.';
      els.chatMessages.replaceChildren(empty);
      return;
    }

    const messages = Array.isArray(agent.messages) ? agent.messages : [];
    const container = els.chatMessages;
    const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 64;

    if (messages.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'chat-empty';
      empty.textContent = `No messages yet for ${agent.name || agent.id}. Send a prompt below to start.`;
      container.replaceChildren(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const msg of messages) {
      const sender = String(msg.sender || 'system').toLowerCase();
      const item = document.createElement('div');
      item.className = `msg-item ${['user', 'agent', 'tool', 'system'].includes(sender) ? sender : 'system'}`;

      if (sender !== 'system') {
        const meta = document.createElement('div');
        meta.className = 'msg-meta';
        const tag = document.createElement('span');
        tag.className = 'msg-sender-tag';
        tag.textContent = sender === 'user' ? 'You' : sender === 'agent' ? (agent.name || 'Agent') : 'Tool';
        meta.appendChild(tag);
        if (msg.ts) {
          const time = document.createElement('span');
          time.textContent = formatTime(msg.ts);
          meta.appendChild(time);
        }
        item.appendChild(meta);
      }

      const bubble = document.createElement('div');
      bubble.className = 'msg-bubble';
      bubble.textContent = typeof msg.text === 'string' ? msg.text : JSON.stringify(msg.text || '');
      item.appendChild(bubble);

      frag.appendChild(item);
    }

    container.replaceChildren(frag);
    if (forceScroll || nearBottom) {
      container.scrollTop = container.scrollHeight;
    }
  }

  function renderActivities() {
    els.activityCount.textContent = String(state.activities.length);
    if (state.activities.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'list-empty';
      empty.textContent = 'Waiting for hook events, tool calls, and prompts...';
      els.activityList.replaceChildren(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const act of state.activities) {
      const item = document.createElement('div');
      item.className = 'activity-item';
      item.dataset.type = String(act.type || 'hook').toLowerCase();

      const dot = document.createElement('span');
      dot.className = 'activity-dot';
      item.appendChild(dot);

      const content = document.createElement('div');
      content.className = 'activity-content';

      const top = document.createElement('div');
      top.className = 'activity-top';

      const who = document.createElement('span');
      who.className = 'activity-agent';
      who.textContent = act.agent_name || act.agent_id || act.type || 'System';
      top.appendChild(who);

      const time = document.createElement('span');
      time.className = 'activity-time';
      time.textContent = formatTime(act.ts);
      top.appendChild(time);

      const msg = document.createElement('div');
      msg.className = 'activity-msg';
      msg.textContent = act.message || '';

      content.appendChild(top);
      content.appendChild(msg);
      item.appendChild(content);
      frag.appendChild(item);
    }

    els.activityList.replaceChildren(frag);
  }

  function renderWorktrees() {
    els.worktreeCount.textContent = String(state.worktrees.length);
    if (state.worktrees.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'list-empty';
      empty.textContent = 'No Git worktrees detected for the current project path.';
      els.worktreeList.replaceChildren(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const wt of state.worktrees) {
      const item = document.createElement('div');
      item.className = 'worktree-item';

      const top = document.createElement('div');
      top.className = 'worktree-top';

      const branch = document.createElement('span');
      branch.className = 'wt-branch';
      branch.appendChild(svgIcon('<line x1="6" y1="3" x2="6" y2="15" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M18 9a9 9 0 0 1-9 9" />', 12));
      const bText = document.createElement('span');
      bText.textContent = wt.branch || '(detached)';
      branch.appendChild(bText);

      const badges = document.createElement('div');
      badges.className = 'wt-badges';

      if (wt.is_main) {
        const mainB = document.createElement('span');
        mainB.className = 'wt-badge main';
        mainB.textContent = 'main';
        badges.appendChild(mainB);
      }

      if (wt.head) {
        const headB = document.createElement('span');
        headB.className = 'wt-badge';
        headB.textContent = String(wt.head).slice(0, 7);
        badges.appendChild(headB);
      }

      const dirtyB = document.createElement('span');
      dirtyB.className = `wt-badge ${wt.dirty ? 'dirty' : 'clean'}`;
      dirtyB.textContent = wt.dirty ? 'dirty' : 'clean';
      badges.appendChild(dirtyB);

      top.appendChild(branch);
      top.appendChild(badges);

      const pathEl = document.createElement('div');
      pathEl.className = 'wt-path';
      pathEl.textContent = wt.path || '';

      item.appendChild(top);
      item.appendChild(pathEl);
      frag.appendChild(item);
    }

    els.worktreeList.replaceChildren(frag);
  }

  function updateModalDatalists() {
    // Parent select options
    const prevParent = els.agentParentSelect.value;
    const parentFrag = document.createDocumentFragment();
    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = 'None (Root Agent)';
    parentFrag.appendChild(noneOpt);

    for (const agent of state.agents.values()) {
      const opt = document.createElement('option');
      opt.value = agent.id;
      opt.textContent = `${agent.name || agent.id}${agent.role ? ` — ${agent.role}` : ''}`;
      parentFrag.appendChild(opt);
    }
    els.agentParentSelect.replaceChildren(parentFrag);

    if (prevParent && state.agents.has(prevParent)) {
      els.agentParentSelect.value = prevParent;
    } else {
      const root = Array.from(state.agents.values()).find((a) => !a.parent_id);
      if (root) els.agentParentSelect.value = root.id;
    }

    // Worktree datalist
    const wtFrag = document.createDocumentFragment();
    for (const wt of state.worktrees) {
      if (!wt.branch) continue;
      const opt = document.createElement('option');
      opt.value = wt.branch;
      wtFrag.appendChild(opt);
    }
    els.worktreePresets.replaceChildren(wtFrag);
  }

  function selectAgent(agentId) {
    if (!agentId || !state.agents.has(agentId)) return;
    if (state.selectedAgentId === agentId) return;
    state.selectedAgentId = agentId;

    // Update card selection classes without full tree rebuild
    for (const card of els.treeLevels.querySelectorAll('.agent-card')) {
      card.classList.toggle('selected', card.dataset.agentId === agentId);
    }
    scheduleConnectors();
    renderChatHeader();
    renderChatMessages(true);
  }

  /* -------------------- Actions -------------------- */

  async function resolvePermission(requestId, decision) {
    if (state.resolvingPerms.has(requestId)) return;
    state.resolvingPerms.add(requestId);
    renderPermissions();
    try {
      await apiFetch(`/api/permission/${encodeURIComponent(requestId)}/resolve`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          reason: decision === 'allow' ? 'Approved via Mission Control UI' : 'Denied via Mission Control UI',
        }),
      });
      const existing = state.permissions.get(requestId);
      if (existing) {
        existing.status = decision;
        state.permissions.set(requestId, existing);
      }
      showToast(
        decision === 'allow' ? 'Permission approved — agent unblocked.' : 'Permission denied — agent paused.',
        decision === 'allow' ? 'success' : 'warning'
      );
    } catch (err) {
      showToast(`Failed to resolve permission: ${err.message}`, 'error');
    } finally {
      state.resolvingPerms.delete(requestId);
      renderPermissions();
      renderCountersAndDemo();
    }
  }

  async function sendPrompt(agentId, prompt) {
    const clean = String(prompt || '').trim();
    if (!agentId || !clean) return false;
    state.sendingAgents.add(agentId);
    renderTree();
    renderChatHeader();
    try {
      await apiFetch('/api/prompt', {
        method: 'POST',
        body: JSON.stringify({ agent_id: agentId, prompt: clean }),
      });
      showToast(`Prompt dispatched to ${state.agents.get(agentId)?.name || agentId}`, 'info', 2200);
      return true;
    } catch (err) {
      showToast(`Prompt failed: ${err.message}`, 'error');
      return false;
    } finally {
      state.sendingAgents.delete(agentId);
      renderTree();
      renderChatHeader();
    }
  }

  async function setProjectPath(path) {
    const clean = String(path || '').trim();
    if (!clean) return;
    els.btnSetProject.disabled = true;
    try {
      const res = await apiFetch('/api/project', {
        method: 'POST',
        body: JSON.stringify({ path: clean }),
      });
      if (res && typeof res.project_dir === 'string') {
        state.projectDir = res.project_dir;
        els.projectInput.value = state.projectDir;
      }
      if (res && Array.isArray(res.worktrees)) {
        state.worktrees = res.worktrees;
        renderWorktrees();
        updateModalDatalists();
      }
      showToast(`Project directory updated`, 'success');
    } catch (err) {
      showToast(`Invalid project path: ${err.message}`, 'error');
    } finally {
      els.btnSetProject.disabled = false;
    }
  }

  async function startDemo() {
    els.btnDemoStart.disabled = true;
    try {
      await apiFetch('/api/demo/start', { method: 'POST' });
      state.demoRunning = true;
      renderCountersAndDemo();
      showToast('Demo Raj Elindítva — watch the swarm & approval prompt!', 'success');
    } catch (err) {
      showToast(`Failed to start demo: ${err.message}`, 'error');
      renderCountersAndDemo();
    }
  }

  async function stopDemo() {
    els.btnDemoStop.disabled = true;
    try {
      await apiFetch('/api/demo/stop', { method: 'POST' });
      state.demoRunning = false;
      renderCountersAndDemo();
      showToast('Demo swarm stopped.', 'info');
    } catch (err) {
      showToast(`Failed to stop demo: ${err.message}`, 'error');
    } finally {
      els.btnDemoStop.disabled = false;
    }
  }

  async function refreshPool() {
    els.btnRefreshPool.classList.add('spinning');
    try {
      const data = await apiFetch('/api/pool');
      state.pool = (data && data.pool) ? data.pool : (data || {});
      renderPool();
      showToast('Provider pool status refreshed.', 'info', 1800);
    } catch (err) {
      showToast(`Pool refresh failed: ${err.message}`, 'error');
    } finally {
      window.setTimeout(() => els.btnRefreshPool.classList.remove('spinning'), 300);
    }
  }

  async function refreshWorktrees() {
    els.btnRefreshWorktrees.classList.add('spinning');
    try {
      const data = await apiFetch('/api/worktrees');
      state.worktrees = Array.isArray(data) ? data : (Array.isArray(data?.worktrees) ? data.worktrees : []);
      renderWorktrees();
      updateModalDatalists();
      showToast('Git worktrees refreshed.', 'info', 1800);
    } catch (err) {
      showToast(`Worktrees refresh failed: ${err.message}`, 'error');
    } finally {
      window.setTimeout(() => els.btnRefreshWorktrees.classList.remove('spinning'), 300);
    }
  }

  function openNewAgentModal() {
    updateModalDatalists();
    els.agentModal.classList.remove('hidden');
    window.setTimeout(() => {
      const nameInput = document.getElementById('agent-name');
      if (nameInput) nameInput.focus();
    }, 30);
  }

  function closeNewAgentModal() {
    els.agentModal.classList.add('hidden');
  }

  async function submitNewAgent(e) {
    e.preventDefault();
    const formData = new FormData(els.agentForm);
    const payload = {
      name: String(formData.get('name') || '').trim(),
      role: String(formData.get('role') || '').trim() || 'Subagent',
      model: String(formData.get('model') || '').trim() || 'claude-sonnet-4-5',
      provider: String(formData.get('provider') || '').trim() || 'CLIProxyAPI #1',
      parent_id: String(formData.get('parent_id') || '').trim() || null,
      worktree: String(formData.get('worktree') || '').trim() || '',
    };
    if (!payload.name) return;

    els.btnSubmitAgent.disabled = true;
    try {
      const res = await apiFetch('/api/agents', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const created = (res && res.agent) ? res.agent : res;
      if (created && created.id) {
        upsertAgent(created);
        state.selectedAgentId = created.id;
      }
      els.agentForm.reset();
      document.getElementById('agent-model').value = 'claude-sonnet-4-5';
      document.getElementById('agent-provider').value = 'CLIProxyAPI #1';
      closeNewAgentModal();
      renderAll();
      showToast(`Agent "${payload.name}" spawned.`, 'success');
      if (state.activeTab !== 'mission') {
        switchTab('mission');
      }
    } catch (err) {
      showToast(`Failed to spawn agent: ${err.message}`, 'error');
    } finally {
      els.btnSubmitAgent.disabled = false;
    }
  }

  /* -------------------- Tabs & Iframes -------------------- */

  function switchTab(tabName) {
    if (!els.tabViews[tabName]) return;
    state.activeTab = tabName;

    for (const btn of els.tabBtns) {
      const isActive = btn.dataset.tab === tabName;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    }

    for (const [name, view] of Object.entries(els.tabViews)) {
      view.classList.toggle('active', name === tabName);
    }

    // Lazy-load iframes once on first visit so switching tabs preserves state
    if (tabName === 'designer' && !els.iframeDesigner.getAttribute('src')) {
      els.iframeDesigner.setAttribute('src', els.iframeDesigner.dataset.src || '/designer');
    }
    if (tabName === 'office' && !els.iframeOffice.getAttribute('src')) {
      els.iframeOffice.setAttribute('src', els.iframeOffice.dataset.src || '/office');
    }

    if (tabName === 'mission') {
      scheduleConnectors();
    }
  }

  /* -------------------- SSE Connection -------------------- */

  function setSseStatus(connected, label) {
    state.sseConnected = connected;
    els.sseIndicator.classList.toggle('connected', connected);
    els.sseIndicator.classList.toggle('reconnecting', !connected);
    els.sseLabel.textContent = label || (connected ? 'Connected' : 'Reconnecting');
  }

  function handleSseEvent(type, rawData) {
    const data = parseJsonSafe(rawData);
    if (data === null || data === undefined) return;

    switch (type) {
      case 'state_snapshot':
        applySnapshot(data);
        break;

      case 'agent_update': {
        const agent = data.agent || data;
        upsertAgent(agent);
        ensureSelectedAgent();
        renderCountersAndDemo();
        renderTree();
        updateModalDatalists();
        if (agent.id === state.selectedAgentId) {
          renderChatHeader();
          if (Array.isArray(agent.messages)) {
            renderChatMessages(false);
          }
        }
        break;
      }

      case 'activity': {
        const act = data.activity || data;
        pushActivity(act, true);
        renderActivities();
        break;
      }

      case 'chat_message': {
        const agentId = data.agent_id || (data.message && data.message.agent_id);
        const message = data.message || {
          id: data.id,
          sender: data.sender || 'system',
          text: data.text || '',
          ts: data.ts || new Date().toISOString(),
        };
        if (agentId) {
          let agent = state.agents.get(agentId);
          if (!agent) {
            agent = upsertAgent({ id: agentId, name: data.agent_name || agentId, messages: [] });
          }
          if (!Array.isArray(agent.messages)) agent.messages = [];
          const isDup = message.id && agent.messages.some((m) => m.id === message.id);
          if (!isDup) {
            agent.messages.push(message);
          }
          if (state.selectedAgentId === agentId) {
            renderChatMessages(true);
          }
        }
        break;
      }

      case 'permission_request': {
        const req = data.permission || data;
        upsertPermission(req);
        if (req.agent_id && state.agents.has(req.agent_id)) {
          const ag = state.agents.get(req.agent_id);
          ag.status = 'Blocked';
        }
        renderPermissions();
        renderCountersAndDemo();
        renderTree();
        renderChatHeader();
        showToast(
          `Approval needed: ${req.agent_name || req.agent_id || 'Agent'} wants ${req.tool_name || 'tool'}`,
          'warning',
          5000
        );
        break;
      }

      case 'permission_resolved': {
        const requestId = data.request_id || (data.permission && data.permission.request_id);
        if (requestId && state.permissions.has(requestId)) {
          const p = state.permissions.get(requestId);
          p.status = data.decision || data.status || (data.permission && data.permission.status) || 'resolved';
          state.permissions.set(requestId, p);
        }
        if (data.agent_id && state.agents.has(data.agent_id)) {
          const ag = state.agents.get(data.agent_id);
          if (data.agent_status) ag.status = normalizeStatus(data.agent_status);
          else if (ag.status === 'Blocked' && getPendingCountForAgent(ag.id) === 0) {
            ag.status = data.decision === 'allow' ? 'Running' : 'Waiting';
          }
        }
        renderPermissions();
        renderCountersAndDemo();
        renderTree();
        renderChatHeader();
        break;
      }

      case 'pool_status':
        state.pool = data.pool || data || {};
        renderPool();
        break;

      case 'worktrees_update':
        state.worktrees = Array.isArray(data) ? data : (Array.isArray(data.worktrees) ? data.worktrees : []);
        renderWorktrees();
        updateModalDatalists();
        break;

      case 'project_changed':
        if (typeof data.project_dir === 'string' || typeof data.path === 'string') {
          state.projectDir = data.project_dir || data.path;
          els.projectInput.value = state.projectDir;
        }
        if (Array.isArray(data.worktrees)) {
          state.worktrees = data.worktrees;
          renderWorktrees();
          updateModalDatalists();
        }
        break;

      case 'demo_status': {
        const running = typeof data.demo_running === 'boolean' ? data.demo_running : Boolean(data.running);
        state.demoRunning = running;
        renderCountersAndDemo();
        break;
      }

      default:
        break;
    }
  }

  function connectSse() {
    if (state.reconnectTimer) {
      window.clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }

    const es = new EventSource('/api/events');
    state.eventSource = es;

    es.onopen = () => {
      state.reconnectDelay = 1200;
      setSseStatus(true, 'Connected');
    };

    const eventNames = [
      'state_snapshot',
      'agent_update',
      'activity',
      'chat_message',
      'permission_request',
      'permission_resolved',
      'pool_status',
      'worktrees_update',
      'project_changed',
      'demo_status',
    ];

    for (const evtName of eventNames) {
      es.addEventListener(evtName, (evt) => handleSseEvent(evtName, evt.data));
    }

    es.onmessage = (evt) => {
      const parsed = parseJsonSafe(evt.data);
      if (parsed && parsed.event) {
        handleSseEvent(parsed.event, parsed.data || parsed);
      }
    };

    es.onerror = () => {
      setSseStatus(false, 'Reconnecting');
      es.close();
      state.eventSource = null;
      const delay = state.reconnectDelay;
      state.reconnectDelay = Math.min(state.reconnectDelay * 1.5, 10000);
      state.reconnectTimer = window.setTimeout(connectSse, delay);
    };
  }

  /* -------------------- Event Wiring -------------------- */

  function bindEvents() {
    // Tabs
    for (const btn of els.tabBtns) {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    }

    // Dock sub-tabs
    for (const btn of els.dockTabs) {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.dock;
        els.dockPanel.dataset.dockMode = mode;
        for (const t of els.dockTabs) {
          const active = t === btn;
          t.classList.toggle('active', active);
          t.setAttribute('aria-selected', active ? 'true' : 'false');
        }
      });
    }

    // Project directory form
    els.projectForm.addEventListener('submit', (e) => {
      e.preventDefault();
      setProjectPath(els.projectInput.value);
    });

    // Demo controls
    els.btnDemoStart.addEventListener('click', startDemo);
    els.btnEmptyDemo.addEventListener('click', startDemo);
    els.btnDemoStop.addEventListener('click', stopDemo);

    // Refresh buttons
    els.btnRefreshPool.addEventListener('click', refreshPool);
    els.btnRefreshWorktrees.addEventListener('click', refreshWorktrees);

    // Modal controls
    els.btnNewAgent.addEventListener('click', openNewAgentModal);
    els.btnEmptyNew.addEventListener('click', openNewAgentModal);
    els.btnDesignerSpawn.addEventListener('click', openNewAgentModal);
    els.btnCloseModal.addEventListener('click', closeNewAgentModal);
    els.btnCancelModal.addEventListener('click', closeNewAgentModal);
    els.agentModal.addEventListener('click', (e) => {
      if (e.target === els.agentModal) closeNewAgentModal();
    });
    els.agentForm.addEventListener('submit', submitNewAgent);

    // Embed reload buttons
    els.btnDesignerReload.addEventListener('click', () => {
      els.iframeDesigner.setAttribute('src', `/designer?t=${Date.now()}`);
    });
    els.btnOfficeReload.addEventListener('click', () => {
      els.iframeOffice.setAttribute('src', `/office?t=${Date.now()}`);
    });

    // Right panel chat composer
    els.chatInput.addEventListener('input', () => {
      els.chatInput.style.height = 'auto';
      els.chatInput.style.height = `${Math.min(els.chatInput.scrollHeight, 110)}px`;
    });

    els.chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        els.chatComposer.requestSubmit();
      }
    });

    els.chatComposer.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.selectedAgentId) return;
      const text = els.chatInput.value.trim();
      if (!text) return;
      const ok = await sendPrompt(state.selectedAgentId, text);
      if (ok) {
        els.chatInput.value = '';
        els.chatInput.style.height = 'auto';
      }
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !els.agentModal.classList.contains('hidden')) {
        closeNewAgentModal();
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        const tag = (document.activeElement && document.activeElement.tagName) || '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (e.key === '1') { e.preventDefault(); switchTab('mission'); }
        if (e.key === '2') { e.preventDefault(); switchTab('designer'); }
        if (e.key === '3') { e.preventDefault(); switchTab('office'); }
      }
    });

    // Keep SVG hierarchy connectors crisp on resize/scroll
    window.addEventListener('resize', scheduleConnectors);
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(scheduleConnectors);
      ro.observe(els.treeCanvas);
      ro.observe(els.treeViewport);
    }
  }

  /* -------------------- Bootstrap -------------------- */

  async function init() {
    bindEvents();
    renderPool();
    renderAll();

    try {
      const snapshot = await apiFetch('/api/state');
      applySnapshot(snapshot);
    } catch (err) {
      showToast(`Initial state load failed: ${err.message}. Retrying via SSE...`, 'warning');
    }

    connectSse();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
