(() => {
  'use strict';

  const POOL_ORDER = [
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

  const POOL_DEFAULT_LABELS = {
    cliproxy: 'CLIProxyAPI',
    ccr: 'CCR Router',
    opencode_go: 'OpenCode Go',
    nvidia: 'NVIDIA NIM',
    github_models: 'GitHub Models',
    cerebras: 'Cerebras',
    mistral: 'Mistral AI',
    groq: 'Groq Free',
    ai_studio: 'AI Studio',
    openrouter: 'OpenRouter',
    modal_vllm: 'Modal vLLM',
    claude_cli: 'Claude CLI',
  };

  const t = (key, params) => window.I18N.t(key, params);

  const VISUAL_MODES = ['loom', 'normal', 'office3d', 'office2d', 'views'];
  const VISUAL_MODE_STORAGE_KEY = 'mc:visual_mode';
  const VISUAL_MODE_HINTS = {
    loom: 'hint.loom',
    normal: 'hint.normal',
    office3d: 'hint.office3d',
    office2d: 'hint.office2d',
    views: 'mode.viewsHint',
  };
  const DEFAULT_CLAW3D_PORT = 3000;

  const TEAM_PRESETS = [
    {
      id: 'fullstack-squad',
      name: 'Full-Stack Squad',
      descriptionKey: 'preset.fullstack',
      agents: [
        { name: 'Architect', role: 'System Design & Contracts', model: 'claude-opus-4-5', provider: 'CLIProxyAPI #1', worktree: 'feat/arch' },
        { name: 'Backend Engineer', role: 'API, DB & Services', model: 'deepseek-v4.1-flash', provider: 'OpenCode Go', worktree: 'feat/backend' },
        { name: 'Frontend Engineer', role: 'UI, UX & Accessibility', model: 'openai/gpt-4.1', provider: 'GitHub Models', worktree: 'feat/frontend' },
        { name: 'QA & Test', role: 'Verification & Regression', model: 'qwen-3.8-27b', provider: 'Cerebras', worktree: 'feat/qa' },
      ],
    },
    {
      id: 'five-minds',
      name: 'Five Minds Protocol',
      descriptionKey: 'preset.fiveMinds',
      agents: [
        { name: 'Analyst', role: 'Evidence & Systems Thinking', model: 'deepseek-v4-pro', provider: 'OpenCode Go', worktree: 'minds/analyst' },
        { name: "Devil's Advocate", role: 'Risk & Edge-Case Critique', model: 'moonshotai/kimi-k3.1-pro', provider: 'NVIDIA NIM', worktree: 'minds/devil' },
        { name: 'Innovator', role: 'Novel Architecture & Ideas', model: 'openai/gpt-5', provider: 'GitHub Models', worktree: 'minds/innovator' },
        { name: 'Pragmatist', role: 'Scope, Cost & Delivery', model: 'qwen-3.8-27b', provider: 'Cerebras', worktree: 'minds/pragmatist' },
        { name: 'User Advocate', role: 'UX Clarity & Flow', model: 'gemini-3.5-flash-lite', provider: 'AI Studio', worktree: 'minds/user' },
      ],
    },
    {
      id: 'cascade-cost',
      name: 'Cascade Cost Team',
      descriptionKey: 'preset.cascade',
      agents: [
        { name: 'Lead Orchestrator', role: 'Planning & Delegation', model: 'claude-opus-4-5', provider: 'CLIProxyAPI #1', worktree: 'main' },
        { name: 'Core Coder', role: 'High-Throughput Coding', model: 'deepseek-v4.1-flash', provider: 'OpenCode Go', worktree: 'feat/core' },
        { name: 'Fast Researcher', role: 'Repo Search & Summaries', model: 'qwen-3.8-27b', provider: 'Cerebras', worktree: 'feat/research' },
        { name: 'Free Reviewer', role: 'Diff & Lint Verification', model: 'codestral-latest', provider: 'Mistral AI', worktree: 'feat/review' },
      ],
    },
  ];

  const AVATAR_CLASSES = [
    'avatar-cyan',
    'avatar-violet',
    'avatar-emerald',
    'avatar-amber',
    'avatar-blue',
    'avatar-rose',
  ];

  const MAX_ACTIVITIES = 250;

  function isValidVisualMode(mode) {
    return VISUAL_MODES.includes(mode);
  }

  function readStoredVisualMode() {
    try {
      const saved = window.localStorage.getItem(VISUAL_MODE_STORAGE_KEY);
      if (isValidVisualMode(saved)) return saved;
    } catch {
    }
    return 'loom';
  }

  function writeStoredVisualMode(mode) {
    if (!isValidVisualMode(mode)) return;
    try {
      window.localStorage.setItem(VISUAL_MODE_STORAGE_KEY, mode);
    } catch {
    }
  }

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
    visualMode: readStoredVisualMode(),
    sseConnected: false,
    eventSource: null,
    reconnectTimer: null,
    reconnectDelay: 1200,
    drafts: new Map(),
    resolvingPerms: new Set(),
    sendingAgents: new Set(),
    stoppingAgents: new Set(),
    connectorRaf: null,
    office2dMounted: false,
    deployingTeam: false,
    claw3dPort: DEFAULT_CLAW3D_PORT,
    claw3dUrl: `http://127.0.0.1:${DEFAULT_CLAW3D_PORT}/office?embed=mc`,
    claw3dOrigin: `http://127.0.0.1:${DEFAULT_CLAW3D_PORT}`,
    claw3dStatus: null,
    claw3dLoaded: false,
    claw3dStarting: false,
    claw3dChecking: false,
    claw3dAutoStartTried: false,
    claw3dPollTimer: null,
  };

  const els = {
    sseIndicator: document.getElementById('sse-indicator'),
    sseLabel: document.getElementById('sse-label'),
    tabBtns: Array.from(document.querySelectorAll('.tab-btn')),
    tabViews: {
      mission: document.getElementById('view-mission'),
      designer: document.getElementById('view-designer'),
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
    btnClearSession: document.getElementById('btn-clear-session'),
    poolPills: document.getElementById('pool-pills'),
    btnRefreshPool: document.getElementById('btn-refresh-pool'),
    permissionStrip: document.getElementById('permission-strip'),
    permCountBadge: document.getElementById('perm-count-badge'),
    permissionCards: document.getElementById('permission-cards'),
    modeBtns: Array.from(document.querySelectorAll('.visual-mode-btn')),
    stageModeHint: document.getElementById('stage-mode-hint'),
    treeViewport: document.getElementById('tree-viewport'),
    treeCanvas: document.getElementById('tree-canvas'),
    treeConnectors: document.getElementById('tree-connectors'),
    treeLevels: document.getElementById('tree-levels'),
    emptyTree: document.getElementById('empty-tree'),
    office3dViewport: document.getElementById('office3d-viewport'),
    iframeClaw3d: document.getElementById('iframe-claw3d'),
    claw3dOverlay: document.getElementById('claw3d-overlay'),
    claw3dOverlayIcon: document.getElementById('claw3d-overlay-icon'),
    claw3dOverlayTitle: document.getElementById('claw3d-overlay-title'),
    claw3dOverlayMsg: document.getElementById('claw3d-overlay-msg'),
    claw3dOverlayDetail: document.getElementById('claw3d-overlay-detail'),
    btnClaw3dStart: document.getElementById('btn-claw3d-start'),
    btnClaw3dSwitch2d: document.getElementById('btn-claw3d-switch-2d'),
    claw3dStageTools: document.getElementById('claw3d-stage-tools'),
    claw3dStatusPill: document.getElementById('claw3d-status-pill'),
    claw3dStatusLabel: document.getElementById('claw3d-status-label'),
    btnClaw3dReload: document.getElementById('btn-claw3d-reload'),
    office2dViewport: document.getElementById('office2d-viewport'),
    officeQuickPromptBar: document.getElementById('office-quick-prompt-bar'),
    quickPromptForm: document.getElementById('quick-prompt-form'),
    quickPromptAgent: document.getElementById('quick-prompt-agent'),
    quickPromptInput: document.getElementById('quick-prompt-input'),
    quickPromptSend: document.getElementById('quick-prompt-send'),
    quickPromptStop: document.getElementById('quick-prompt-stop'),
    chatAvatar: document.getElementById('chat-avatar'),
    chatAgentName: document.getElementById('chat-agent-name'),
    chatAgentStatus: document.getElementById('chat-agent-status'),
    chatAgentMeta: document.getElementById('chat-agent-meta'),
    chatHeaderTags: document.getElementById('chat-header-tags'),
    chatMessages: document.getElementById('chat-messages'),
    chatComposer: document.getElementById('chat-composer'),
    chatInput: document.getElementById('chat-input'),
    chatSendBtn: document.getElementById('chat-send-btn'),
    chatStopBtn: document.getElementById('chat-stop-btn'),
    dockPanel: document.getElementById('dock-panel'),
    dockTabs: Array.from(document.querySelectorAll('.dock-tab')),
    activityCount: document.getElementById('activity-count'),
    worktreeCount: document.getElementById('worktree-count'),
    activityList: document.getElementById('activity-list'),
    worktreeList: document.getElementById('worktree-list'),
    btnRefreshWorktrees: document.getElementById('btn-refresh-worktrees'),
    iframeDesigner: document.getElementById('iframe-designer'),
    btnDesignerSpawn: document.getElementById('btn-designer-spawn'),
    btnDesignerReload: document.getElementById('btn-designer-reload'),
    teamPresetDropdown: document.getElementById('team-preset-dropdown'),
    btnDeployTeamToggle: document.getElementById('btn-deploy-team-toggle'),
    teamPresetMenu: document.getElementById('team-preset-menu'),
    agentModal: document.getElementById('agent-modal'),
    agentForm: document.getElementById('agent-form'),
    agentParentSelect: document.getElementById('agent-parent'),
    worktreePresets: document.getElementById('worktree-presets'),
    btnCloseModal: document.getElementById('btn-close-modal'),
    btnCancelModal: document.getElementById('btn-cancel-modal'),
    btnSubmitAgent: document.getElementById('btn-submit-agent'),
    btnOpenSettings: document.getElementById('btn-open-settings'),
    btnPoolSettings: document.getElementById('btn-pool-settings'),
    settingsModal: document.getElementById('settings-modal'),
    btnCloseSettings: document.getElementById('btn-close-settings'),
    btnCloseSettingsFooter: document.getElementById('btn-close-settings-footer'),
    settingsTabs: Array.from(document.querySelectorAll('.settings-tab')),
    settingsAccountsCount: document.getElementById('settings-accounts-count'),
    settingsApisCount: document.getElementById('settings-apis-count'),
    settingsPaneOAuth: document.getElementById('settings-pane-oauth'),
    settingsPaneApiKeys: document.getElementById('settings-pane-apikeys'),
    btnOpenAddAccount: document.getElementById('btn-open-add-account'),
    accountsList: document.getElementById('accounts-list'),
    oauthJobBanner: document.getElementById('oauth-job-banner'),
    oauthJobTitle: document.getElementById('oauth-job-title'),
    oauthJobStatusPill: document.getElementById('oauth-job-status-pill'),
    btnOAuthCancel: document.getElementById('btn-oauth-cancel'),
    oauthDeviceBox: document.getElementById('oauth-device-box'),
    oauthDeviceCode: document.getElementById('oauth-device-code'),
    btnCopyDeviceCode: document.getElementById('btn-copy-device-code'),
    oauthUrlRow: document.getElementById('oauth-url-row'),
    oauthAuthLink: document.getElementById('oauth-auth-link'),
    btnCopyAuthUrl: document.getElementById('btn-copy-auth-url'),
    oauthJobMsg: document.getElementById('oauth-job-msg'),
    settingsLiveModelsCount: document.getElementById('settings-live-models-count'),
    settingsLiveModels: document.getElementById('settings-live-models'),
    btnOpenAddApi: document.getElementById('btn-open-add-api'),
    apiEntriesList: document.getElementById('api-entries-list'),
    btnRefreshUsage: document.getElementById('btn-refresh-usage'),
    btnSettingsSync: document.getElementById('btn-settings-sync'),
    settingsPaneRouting: document.getElementById('settings-pane-routing'),
    claudeAppModeBadge: document.getElementById('claude-app-mode-badge'),
    claudeAppModeHint: document.getElementById('claude-app-mode-hint'),
    btnClaudeModeNative: document.getElementById('btn-claude-mode-native'),
    btnClaudeModeCcr: document.getElementById('btn-claude-mode-ccr'),
    settingsRoutingForm: document.getElementById('settings-routing-form'),
    routeGlobalPrimary: document.getElementById('route-global-primary'),
    routeGlobalThink: document.getElementById('route-global-think'),
    routeGlobalFb1: document.getElementById('route-global-fb1'),
    routeGlobalFb2: document.getElementById('route-global-fb2'),
    routeGlobalFb3: document.getElementById('route-global-fb3'),
    routeGlobalBg: document.getElementById('route-global-bg'),
    btnSaveRouting: document.getElementById('btn-save-routing'),
    settingsAgentsRoutingList: document.getElementById('settings-agents-routing-list'),
    agentRoutePrimary: document.getElementById('agent-route-primary'),
    agentRouteFb1: document.getElementById('agent-route-fb1'),
    agentRouteFb2: document.getElementById('agent-route-fb2'),
    agentRouteFb3: document.getElementById('agent-route-fb3'),
    agentModelModal: document.getElementById('agent-model-modal'),
    agentModelModalSub: document.getElementById('agent-model-modal-sub'),
    btnCloseAgentModel: document.getElementById('btn-close-agent-model'),
    btnCancelAgentModel: document.getElementById('btn-cancel-agent-model'),
    agentModelForm: document.getElementById('agent-model-form'),
    agentCfgPrimary: document.getElementById('agent-cfg-primary'),
    agentCfgFb1: document.getElementById('agent-cfg-fb1'),
    agentCfgFb2: document.getElementById('agent-cfg-fb2'),
    agentCfgFb3: document.getElementById('agent-cfg-fb3'),
    agentCfgSyncGlobalWrap: document.getElementById('agent-cfg-sync-global-wrap'),
    agentCfgSyncGlobal: document.getElementById('agent-cfg-sync-global'),
    btnSubmitAgentModel: document.getElementById('btn-submit-agent-model'),
    addAccountModal: document.getElementById('add-account-modal'),
    btnCloseAddAccount: document.getElementById('btn-close-add-account'),
    btnCancelAddAccount: document.getElementById('btn-cancel-add-account'),
    addAccountForm: document.getElementById('add-account-form'),
    addAccountProviderGrid: document.getElementById('add-account-provider-grid'),
    newAccountName: document.getElementById('new-account-name'),
    newAccountMode: document.getElementById('new-account-mode'),
    btnSubmitAddAccount: document.getElementById('btn-submit-add-account'),
    addApiModal: document.getElementById('add-api-modal'),
    addApiTitle: document.getElementById('add-api-title'),
    btnCloseAddApi: document.getElementById('btn-close-add-api'),
    btnCancelAddApi: document.getElementById('btn-cancel-add-api'),
    addApiForm: document.getElementById('add-api-form'),
    newApiProvider: document.getElementById('new-api-provider'),
    newApiLabel: document.getElementById('new-api-label'),
    newApiKey: document.getElementById('new-api-key'),
    btnToggleNewApiKey: document.getElementById('btn-toggle-new-api-key'),
    newApiExtraFields: document.getElementById('new-api-extra-fields'),
    newApiUrl: document.getElementById('new-api-url'),
    newApiModelsWrap: document.getElementById('new-api-models-wrap'),
    newApiModels: document.getElementById('new-api-models'),
    btnSubmitAddApi: document.getElementById('btn-submit-add-api'),
    toastContainer: document.getElementById('toast-container'),
  };

  const settingsState = {
    open: false,
    activeTab: 'oauth',
    data: null,
    pollTimer: null,
    saving: false,
    syncing: false,
    selectedOAuthProvider: 'claude',
    editingApiEntryId: '',
    lastJobKey: '',
    usage: null,
    usageLoading: false,
    catalog: null,
    editingAgentId: '',
  };

  function formatTime(ts) {
    if (!ts) return '';
    const date = typeof ts === 'number'
      ? new Date(ts < 1e12 ? ts * 1000 : ts)
      : new Date(ts);
    if (Number.isNaN(date.getTime())) return String(ts).slice(0, 8);
    return date.toLocaleTimeString(window.I18N.locale, { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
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
    if (low === 'completed' || low === 'done' || low === 'stopped' || low === 'idle') {
      return low === 'idle' ? 'Waiting' : 'Completed';
    }
    return 'Waiting';
  }

  function formatToolInput(toolInput) {
    if (toolInput === null || toolInput === undefined || toolInput === '') return t('perm.noInput');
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
    if (type === 'error') logClientError(String(message));
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.setAttribute('role', type === 'error' || type === 'warning' ? 'alert' : 'status');
    const text = document.createElement('span');
    text.className = 'toast-text';
    text.textContent = String(message || '');
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'toast-dismiss';
    dismiss.textContent = '×';
    dismiss.setAttribute('aria-label', t('common.close'));
    el.append(text, dismiss);
    els.toastContainer.appendChild(el);

    let remaining = type === 'error' ? Math.max(duration, 12000) : duration;
    let startedAt = 0;
    let timer = 0;
    const remove = () => {
      window.clearTimeout(timer);
      el.remove();
    };
    const resume = () => {
      window.clearTimeout(timer);
      startedAt = Date.now();
      timer = window.setTimeout(() => {
        el.style.opacity = '0';
        el.style.transform = 'translateY(8px)';
        el.style.transition = 'opacity 180ms ease, transform 180ms ease';
        timer = window.setTimeout(remove, 200);
      }, remaining);
    };
    const pause = () => {
      if (!startedAt) return;
      window.clearTimeout(timer);
      remaining = Math.max(1500, remaining - (Date.now() - startedAt));
      startedAt = 0;
      el.style.opacity = '';
      el.style.transform = '';
    };
    dismiss.addEventListener('click', remove);
    el.addEventListener('mouseenter', pause);
    el.addEventListener('mouseleave', resume);
    el.addEventListener('focusin', pause);
    el.addEventListener('focusout', resume);
    resume();
  }

  const dialogStack = [];

  function isShown(el) {
    return Boolean(el && el.isConnected && !el.classList.contains('hidden'));
  }

  function topDialog() {
    for (let i = dialogStack.length - 1; i >= 0; i -= 1) {
      if (isShown(dialogStack[i].el)) return dialogStack[i];
    }
    return null;
  }

  function dialogFocusables(root) {
    const nodes = root.querySelectorAll('a[href], button, input, select, textarea, [tabindex]');
    return Array.from(nodes).filter((el) => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length > 0);
  }

  function openDialog(el, close = null) {
    if (dialogStack.some((entry) => entry.el === el)) return;
    const opener = document.activeElement;
    const agentId = opener?.closest?.('[data-agent-id]')?.dataset.agentId || '';
    dialogStack.push({ el, close, opener, agentId });
  }

  function releaseDialog(el) {
    const index = dialogStack.findIndex((entry) => entry.el === el);
    if (index < 0) return;
    const [{ opener, agentId }] = dialogStack.splice(index, 1);
    const usable = (node) => Boolean(node && node !== document.body && node.isConnected && node.getClientRects().length > 0);
    let target = usable(opener) ? opener : null;
    if (!target && agentId) {
      target = els.treeLevels.querySelector(`[data-agent-id="${CSS.escape(agentId)}"]`);
    }
    if (!usable(target)) {
      const below = topDialog();
      const items = below ? dialogFocusables(below.el) : [els.btnOpenSettings];
      target = items.find((node) => node?.dataset.focusKey && node.dataset.focusKey === wizard.focusKey) || items[0];
    }
    target?.focus?.({ preventScroll: true });
  }

  function handleDialogKey(e) {
    const top = topDialog();
    if (!top) return false;
    if (e.key === 'Escape') {
      e.preventDefault();
      top.close?.();
      return true;
    }
    if (e.key !== 'Tab') return false;
    const items = dialogFocusables(top.el);
    const active = document.activeElement;
    const side = e.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
    const hasNext = top.el.contains(active) && items.some((el) => el !== active && (active.compareDocumentPosition(el) & side));
    if (!hasNext) {
      e.preventDefault();
      items[e.shiftKey ? items.length - 1 : 0]?.focus();
    }
    return true;
  }

  function syncRovingTabs(list) {
    for (const tab of list.querySelectorAll('[role="tab"]')) {
      tab.tabIndex = tab.getAttribute('aria-selected') === 'true' ? 0 : -1;
    }
  }

  function bindTabKeys(list) {
    syncRovingTabs(list);
    list.addEventListener('click', () => syncRovingTabs(list));
    list.addEventListener('keydown', (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const tabs = Array.from(list.querySelectorAll('[role="tab"]'));
      const index = tabs.indexOf(document.activeElement);
      if (index < 0) return;
      const next = {
        ArrowRight: (index + 1) % tabs.length,
        ArrowLeft: (index - 1 + tabs.length) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
      }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      tabs[next].focus();
      tabs[next].click();
    });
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
      const code = data && (data.code || (data.explain && data.explain.code));
      throw new Error(code && window.I18N.has(`err.${code}.title`)
        ? `${t(`err.${code}.title`)}: ${t(`err.${code}.text`)}`
        : msg);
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
    svg.innerHTML = pathMarkup;
    return svg;
  }

  function getOfficeSnapshot() {
    return {
      agents: Array.from(state.agents.values()),
      permissions: Array.from(state.permissions.values()),
      pool: state.pool || {},
      selectedAgentId: state.selectedAgentId,
      projectDir: state.projectDir,
    };
  }

  function applyClaw3dStatusMeta(status) {
    if (!status || typeof status !== 'object') return;
    state.claw3dStatus = status;
    const port = Number(status.port) || DEFAULT_CLAW3D_PORT;
    const base = (typeof status.url === 'string' && status.url.trim())
      ? status.url.trim().replace(/\/+$/, '')
      : `http://127.0.0.1:${port}`;
    state.claw3dPort = port;
    state.claw3dOrigin = base;
    state.claw3dUrl = `${base}/office?embed=mc`;
  }

  function updateClaw3dToolbar(mode, labelKey) {
    if (!els.claw3dStageTools || !els.claw3dStatusPill || !els.claw3dStatusLabel) return;
    const inOffice3d = state.visualMode === 'office3d';
    els.claw3dStageTools.classList.toggle('hidden', !inOffice3d);
    els.claw3dStatusPill.classList.remove('online', 'starting', 'offline');
    const pillMode = mode === 'online' || mode === 'starting' ? mode : 'offline';
    els.claw3dStatusPill.classList.add(pillMode);
    state.claw3dToolbar = [mode, labelKey];
    const defaultKey = pillMode === 'starting' ? 'claw.starting' : 'claw.offline';
    const params = { port: state.claw3dPort };
    if (labelKey) {
      els.claw3dStatusLabel.textContent = t(labelKey, params);
    } else if (pillMode === 'online') {
      els.claw3dStatusLabel.textContent = `Claw3D :${state.claw3dPort}`;
    } else {
      els.claw3dStatusLabel.textContent = t(defaultKey, params);
    }
  }

  function showClaw3dOverlay(build) {
    if (!els.claw3dOverlay) return;
    state.claw3dOverlayBuild = build;
    const { mode = 'offline', title, message, detail = '', showStart = true, startLabel = t('claw.start'), startDisabled = false, showSwitch2d = true } = build();
    els.claw3dOverlay.classList.remove('hidden', 'starting', 'error', 'offline');
    els.claw3dOverlay.classList.add(mode);
    if (els.claw3dOverlayTitle && title) els.claw3dOverlayTitle.textContent = title;
    if (els.claw3dOverlayMsg && message) els.claw3dOverlayMsg.textContent = message;
    if (els.claw3dOverlayDetail) {
      if (detail) {
        els.claw3dOverlayDetail.textContent = detail;
        els.claw3dOverlayDetail.classList.remove('hidden');
      } else {
        els.claw3dOverlayDetail.textContent = '';
        els.claw3dOverlayDetail.classList.add('hidden');
      }
    }
    if (els.btnClaw3dStart) {
      els.btnClaw3dStart.classList.toggle('hidden', !showStart);
      els.btnClaw3dStart.disabled = Boolean(startDisabled);
      const labelSpan = els.btnClaw3dStart.querySelector('span');
      if (labelSpan) labelSpan.textContent = startLabel;
    }
    if (els.btnClaw3dSwitch2d) {
      els.btnClaw3dSwitch2d.classList.toggle('hidden', !showSwitch2d);
    }
    if (els.iframeClaw3d && mode !== 'online') {
      if (!state.claw3dLoaded) {
        els.iframeClaw3d.classList.add('hidden');
      }
    }
  }

  function hideClaw3dOverlay() {
    if (els.claw3dOverlay) {
      els.claw3dOverlay.classList.add('hidden');
      els.claw3dOverlay.classList.remove('starting', 'error');
    }
  }

  function stopClaw3dPolling() {
    if (state.claw3dPollTimer !== null) {
      window.clearTimeout(state.claw3dPollTimer);
      state.claw3dPollTimer = null;
    }
  }

  function postFocusAgentToClaw3d(agentId) {
    if (!agentId || !state.claw3dLoaded || !els.iframeClaw3d || !els.iframeClaw3d.contentWindow) return;
    try {
      els.iframeClaw3d.contentWindow.postMessage(
        { type: 'mc:focus_agent', agentId: String(agentId) },
        state.claw3dOrigin || '*'
      );
    } catch (err) {
      console.warn('Claw3D postMessage focus failed:', err);
    }
  }

  function loadClaw3dIframe(forceReload = false) {
    if (!els.iframeClaw3d) return;
    const baseUrl = state.claw3dUrl || `http://127.0.0.1:${state.claw3dPort}/office?embed=mc`;
    const targetUrl = forceReload
      ? `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}t=${Date.now()}`
      : baseUrl;

    if (window.location.port !== '8787') {
      els.iframeClaw3d.classList.add('hidden');
      updateClaw3dToolbar('online');
      showClaw3dOverlay(() => ({
        mode: 'offline',
        title: t('claw.embedTitle'),
        message: t('claw.embedMsg'),
        detail: baseUrl,
        showStart: false,
      }));
      return;
    }

    if (forceReload || !state.claw3dLoaded || !els.iframeClaw3d.getAttribute('src')) {
      els.iframeClaw3d.setAttribute('src', targetUrl);
      state.claw3dLoaded = true;
    }

    els.iframeClaw3d.classList.remove('hidden');
    hideClaw3dOverlay();
    updateClaw3dToolbar('online');

    if (!forceReload && state.selectedAgentId) {
      postFocusAgentToClaw3d(state.selectedAgentId);
    }
  }

  function pollClaw3dUntilReady(attemptsLeft = 45) {
    stopClaw3dPolling();
    if (attemptsLeft <= 0) {
      state.claw3dStarting = false;
      updateClaw3dToolbar('offline');
      showClaw3dOverlay(() => ({
        mode: 'error',
        title: t('claw.timeoutTitle'),
        message: t('claw.timeoutMsg', { port: state.claw3dPort }),
        detail: `http://127.0.0.1:${state.claw3dPort}/office?embed=mc`,
        showStart: true,
        startLabel: t('claw.retry'),
        startDisabled: false,
      }));
      return;
    }

    state.claw3dPollTimer = window.setTimeout(async () => {
      state.claw3dPollTimer = null;
      try {
        const status = await apiFetch('/api/claw3d/status');
        applyClaw3dStatusMeta(status);
        if (status && status.running) {
          state.claw3dStarting = false;
          updateClaw3dToolbar('online');
          loadClaw3dIframe(false);
          return;
        }
        showClaw3dOverlay(() => ({
          mode: 'starting',
          title: t('claw.startingTitle'),
          message: t('claw.bootMsg'),
          detail: status && status.bridge_running
            ? t('claw.bridgeOnline', { bridge: status.bridge_port || 18789, port: state.claw3dPort })
            : t('claw.bridgeStarting', { port: state.claw3dPort }),
          showStart: true,
          startLabel: t('claw.startingButton'),
          startDisabled: true,
        }));
      } catch {
      }
      pollClaw3dUntilReady(attemptsLeft - 1);
    }, 1000);
  }

  async function startClaw3d(manual = false) {
    if (state.claw3dStarting) return;
    stopClaw3dPolling();
    state.claw3dStarting = true;
    state.claw3dAutoStartTried = true;
    updateClaw3dToolbar('starting');
    showClaw3dOverlay(() => ({
      mode: 'starting',
      title: t('claw.startingTitle'),
      message: t('claw.launchMsg'),
      detail: t('claw.target', { url: state.claw3dUrl }),
      showStart: true,
      startLabel: t('claw.startingButton'),
      startDisabled: true,
    }));

    try {
      const res = await apiFetch('/api/claw3d/start', { method: 'POST' });
      const status = (res && res.status) || null;
      if (status) applyClaw3dStatusMeta(status);
      if (status && status.running) {
        state.claw3dStarting = false;
        updateClaw3dToolbar('online');
        loadClaw3dIframe(false);
        if (manual) showToast(t('claw.online', { port: state.claw3dPort }), 'success', 2400);
        return;
      }
      pollClaw3dUntilReady(45);
    } catch (err) {
      state.claw3dStarting = false;
      updateClaw3dToolbar('offline');
      showClaw3dOverlay(() => ({
        mode: 'error',
        title: t('claw.failTitle'),
        message: t('claw.failMsg'),
        detail: err.message || t('common.unknownError'),
        showStart: true,
        startDisabled: false,
      }));
      if (manual) showToast(t('claw.startFailed', { error: err.message }), 'error');
    }
  }

  async function checkClaw3dAndActivate(options = {}) {
    const autoStart = options.autoStart !== false;
    if (state.claw3dStarting || state.claw3dChecking) return;

    if (!state.claw3dLoaded) {
      updateClaw3dToolbar('starting', 'claw.checkingShort');
      showClaw3dOverlay(() => ({
        mode: 'starting',
        title: t('claw.connectingTitle'),
        message: t('claw.connectingMsg', { port: state.claw3dPort }),
        detail: '',
        showStart: false,
        showSwitch2d: true,
      }));
    }

    state.claw3dChecking = true;
    try {
      const status = await apiFetch('/api/claw3d/status');
      applyClaw3dStatusMeta(status);

      if (status && status.running) {
        stopClaw3dPolling();
        state.claw3dStarting = false;
        updateClaw3dToolbar('online');
        loadClaw3dIframe(false);
        return;
      }

      if (state.claw3dLoaded) {
        state.claw3dLoaded = false;
        if (els.iframeClaw3d) {
          els.iframeClaw3d.classList.add('hidden');
          els.iframeClaw3d.removeAttribute('src');
        }
      }

      if (!status || !status.installed) {
        updateClaw3dToolbar('offline', 'claw.missingShort');
        showClaw3dOverlay(() => ({
          mode: 'offline',
          title: t('claw.notInstalledTitle'),
          message: t('claw.notInstalledMsg'),
          detail: `${t('claw.expected')} vendor/claw3d/server/index.js`,
          showStart: false,
          showSwitch2d: true,
        }));
        return;
      }

      if (!status.built) {
        updateClaw3dToolbar('offline', 'claw.notBuiltShort');
        showClaw3dOverlay(() => ({
          mode: 'offline',
          title: t('claw.buildTitle'),
          message: t('claw.buildMsg'),
          detail: `${t('claw.buildMissing')} vendor/claw3d/.next`,
          showStart: false,
          showSwitch2d: true,
        }));
        return;
      }

      if (autoStart && !state.claw3dAutoStartTried) {
        state.claw3dChecking = false;
        await startClaw3d(false);
        return;
      }

      updateClaw3dToolbar('offline');
      showClaw3dOverlay(() => ({
        mode: 'offline',
        title: t('claw.offlineTitle'),
        message: t('claw.offlineMsg'),
        detail: `http://127.0.0.1:${state.claw3dPort}/office?embed=mc`,
        showStart: true,
        startDisabled: false,
        showSwitch2d: true,
      }));
    } catch (err) {
      if (!state.claw3dLoaded) {
        updateClaw3dToolbar('offline');
        showClaw3dOverlay(() => ({
          mode: 'error',
          title: t('claw.statusFailTitle'),
          message: t('claw.statusFailMsg'),
          detail: err.message || t('common.networkError'),
          showStart: true,
          startDisabled: false,
          showSwitch2d: true,
        }));
      }
    } finally {
      state.claw3dChecking = false;
    }
  }

  async function reloadClaw3d() {
    if (els.btnClaw3dReload) els.btnClaw3dReload.classList.add('spinning');
    try {
      const status = await apiFetch('/api/claw3d/status');
      applyClaw3dStatusMeta(status);
      if (status && status.running) {
        state.claw3dLoaded = false;
        loadClaw3dIframe(true);
        showToast(t('claw.reloaded'), 'info', 1800);
      } else {
        await startClaw3d(true);
      }
    } catch (err) {
      showToast(t('claw.reloadFailed', { error: err.message }), 'error');
    } finally {
      if (els.btnClaw3dReload) {
        window.setTimeout(() => els.btnClaw3dReload.classList.remove('spinning'), 300);
      }
    }
  }

  const loomView = document.getElementById('loom-view');
  const roster = document.getElementById('loom-roster');
  const filterActivity = document.getElementById('loom-focus');
  const reduced = document.getElementById('loom-reduced');
  const low = document.getElementById('loom-low');
  const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
  let loom, loadingLoom, loomFailed = false;
  let rosterKey;

  function applyLoomOptions() {
    loom?.setOptions({ reduced: reduced.checked, low: low.checked });
  }
  reduced.checked = motionPreference.matches;
  motionPreference.addEventListener('change', () => {
    reduced.checked = motionPreference.matches;
    applyLoomOptions();
  });
  reduced.addEventListener('change', applyLoomOptions);
  low.addEventListener('change', applyLoomOptions);
  filterActivity.addEventListener('change', renderActivities);
  roster.addEventListener('change', () => {
    const id = roster.value;
    selectAgent(id);
    loom?.focus(id);
  });
  document.getElementById('loom-reset').addEventListener('click', () => loom?.resetCamera());

  function loomFallback() {
    loomFailed = true;
    loom = null;
    if (state.visualMode !== 'loom') return;
    setVisualMode('normal', { persist: false, syncLocalStorage: false });
    showToast(t('loom.failed'), 'warning');
  }

  async function loadLoom() {
    if (loom || loadingLoom || loomFailed) return;
    loadingLoom = true;
    try {
      const { mount } = await import('./loom.js');
      if (state.visualMode !== 'loom' || state.activeTab !== 'mission') return;
      loom = mount(document.getElementById('loom-stage'), { selectAgent, t, onError: loomFallback });
      applyLoomOptions();
      loom.setVisible(true);
      syncVisualRenderers();
    } catch {
      loomFallback();
    } finally {
      loadingLoom = false;
    }
  }

  function syncLoom(snapshot) {
    const names = snapshot.agents.map(a => [a.id, a.name || a.id]);
    const key = JSON.stringify(names);
    if (key !== rosterKey) {
      rosterKey = key;
      roster.replaceChildren(...names.map(([id, name]) => new Option(name, id)));
      roster.disabled = !names.length;
      document.getElementById('loom-empty').hidden = !!names.length;
    }
    roster.value = snapshot.selectedAgentId || '';
    loom?.updateState({ ...snapshot, permissions: getPendingPermissions(), activities: state.activities });
  }

  const viewsView = document.getElementById('views-view');
  let views, loadingViews, viewsFailed = false;

  const viewActions = {
    select: (id) => selectAgent(id),
    send: (id, text) => sendPrompt(id, text),
    stop: (id) => stopAgent(id),
    addAgent: () => openNewAgentModal(),
    models: async () => {
      const catalog = await loadModelsCatalog();
      return (catalog?.groups || []).flatMap((group) => (group.options || [])
        .map((item) => ({ value: item.route, label: item.model, group: group.label || group.group_id })));
    },
    setModel: async (id, route) => {
      try {
        const res = await apiFetch('/api/agents/config', {
          method: 'POST',
          body: JSON.stringify({ agent_id: id, route_primary: route }),
        });
        if (res?.agent) upsertAgent(res.agent);
        renderAll();
        syncVisualRenderers();
      } catch (err) {
        showToast(t('views.modelFailed', { error: err.message }), 'error');
      }
    },
    deployTeam: (team) => deployTeamPreset(team),
    copy: async (text) => {
      try {
        await navigator.clipboard.writeText(text);
        showToast(t('views.copied'), 'success', 2000);
      } catch {
        showToast(t('views.copyFailed'), 'error');
      }
    },
    // Approving stays in the permission strip; a view only takes the user there.
    revealApprovals: () => {
      const strip = document.getElementById('permission-strip');
      strip.scrollIntoView({ block: 'nearest' });
      strip.querySelector('button')?.focus();
    },
  };

  function viewsFallback() {
    viewsFailed = true;
    views = null;
    if (state.visualMode !== 'views') return;
    setVisualMode('normal', { persist: false, syncLocalStorage: false });
    showToast(t('views.failed'), 'warning');
  }

  async function loadViews() {
    if (views || loadingViews || viewsFailed) return;
    loadingViews = true;
    try {
      const { mount } = await import('./views/index.js');
      views = await mount(document.getElementById('views-stage'), viewActions, window.I18N);
      updateRendererVisibility();
      syncVisualRenderers();
    } catch (err) {
      console.error('Failed to mount the views:', err);
      viewsFallback();
    } finally {
      loadingViews = false;
    }
  }

  function syncVisualRenderers() {
    const snapshot = getOfficeSnapshot();
    if (state.visualMode === 'loom') syncLoom(snapshot);
    if (state.visualMode === 'views') {
      views?.update({ ...snapshot, permissions: getPendingPermissions(), activities: state.activities });
    }
    if (state.office2dMounted && window.MissionOffice2D && typeof window.MissionOffice2D.updateState === 'function') {
      try {
        window.MissionOffice2D.updateState(snapshot);
      } catch (err) {
        console.warn('MissionOffice2D.updateState error:', err);
      }
    }
  }

  function updateRendererVisibility() {
    const inMission = state.activeTab === 'mission';
    const showLoom = inMission && state.visualMode === 'loom';
    if (showLoom) loadLoom();
    loom?.setVisible(showLoom);
    const showViews = inMission && state.visualMode === 'views';
    if (showViews) loadViews();
    views?.setVisible(showViews);
    const show2d = inMission && state.visualMode === 'office2d';

    if (state.office2dMounted && window.MissionOffice2D && typeof window.MissionOffice2D.setVisible === 'function') {
      try {
        window.MissionOffice2D.setVisible(show2d);
      } catch (err) {
        console.warn('MissionOffice2D.setVisible error:', err);
      }
    }
  }

  function mountOffice2DIfReady() {
    if (state.office2dMounted) return;
    if (!els.office2dViewport || !window.MissionOffice2D || typeof window.MissionOffice2D.mount !== 'function') {
      return;
    }
    try {
      window.MissionOffice2D.mount(els.office2dViewport, {
        onSelectAgent: (agentId) => selectAgent(agentId),
      });
      state.office2dMounted = true;
      window.MissionOffice2D.updateState(getOfficeSnapshot());
      updateRendererVisibility();
    } catch (err) {
      console.error('Failed to mount MissionOffice2D:', err);
    }
  }

  async function persistVisualMode(mode) {
    try {
      await apiFetch('/api/prefs', {
        method: 'POST',
        body: JSON.stringify({ visual_mode: mode }),
      });
    } catch {
    }
  }

  function setVisualMode(mode, options = {}) {
    const next = isValidVisualMode(mode) ? mode : 'normal';
    const persist = options.persist !== false;
    const syncStorage = options.syncLocalStorage !== false;

    if ((next === 'loom' && loomFailed) || (next === 'views' && viewsFailed)) {
      if (persist) showToast(t(next === 'views' ? 'views.failed' : 'loom.failed'), 'warning');
      else if (state.visualMode !== 'normal') setVisualMode('normal', { persist: false, syncLocalStorage: false });
      return;
    }
    state.visualMode = next;
    loomView.classList.toggle('hidden', next !== 'loom');
    viewsView.classList.toggle('hidden', next !== 'views');
    renderActivities();
    if (syncStorage) writeStoredVisualMode(next);

    for (const btn of els.modeBtns) {
      const isActive = btn.dataset.visualMode === next;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    }

    if (els.stageModeHint) {
      els.stageModeHint.textContent = VISUAL_MODE_HINTS[next] ? t(VISUAL_MODE_HINTS[next]) : '';
    }

    if (els.claw3dStageTools) {
      els.claw3dStageTools.classList.toggle('hidden', next !== 'office3d');
    }

    if (els.treeViewport) els.treeViewport.classList.toggle('hidden', next !== 'normal');
    if (els.office3dViewport) els.office3dViewport.classList.toggle('hidden', next !== 'office3d');
    if (els.office2dViewport) els.office2dViewport.classList.toggle('hidden', next !== 'office2d');
    if (els.officeQuickPromptBar) els.officeQuickPromptBar.classList.toggle('hidden', next === 'normal' || next === 'views');

    if (next === 'office3d') {
      if (state.claw3dLoaded) {
        updateClaw3dToolbar('online');
      }
      checkClaw3dAndActivate({ autoStart: true });
    }
    if (next === 'office2d') mountOffice2DIfReady();

    updateRendererVisibility();
    syncVisualRenderers();
    updateQuickPromptBar();

    if (next === 'normal' && state.activeTab === 'mission') {
      scheduleConnectors();
    }

    if (persist) {
      persistVisualMode(next);
    }
  }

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
    if (!merged.run_active) state.stoppingAgents.delete(merged.id);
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

    if (snapshot.ui_prefs && isValidVisualMode(snapshot.ui_prefs.visual_mode)) {
      setVisualMode(snapshot.ui_prefs.visual_mode, { persist: false, syncLocalStorage: true });
    }

    renderAll();
    syncVisualRenderers();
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

  function renderAll() {
    renderCountersAndDemo();
    renderPool();
    renderPermissions();
    renderTree();
    renderChatHeader();
    renderChatMessages(true);
    updateQuickPromptBar();
    renderActivities();
    renderWorktrees();
    updateModalDatalists();
    syncVisualRenderers();
  }

  function renderCountersAndDemo() {
    const agents = Array.from(state.agents.values());
    const runningCount = agents.filter((a) => a.status === 'Running').length;
    const pendingCount = getPendingPermissions().length;
    const blockedCount = Math.max(
      agents.filter((a) => a.status === 'Blocked').length,
      pendingCount
    );

    els.agentsCounterText.textContent = t('counter.agents', { running: runningCount, total: agents.length });

    if (blockedCount > 0) {
      els.blockedCounter.classList.remove('hidden');
      els.blockedCounterText.textContent = t('counter.blocked', { count: blockedCount });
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
      els.btnDemoStart.querySelector('span').textContent = t('demo.running');
    } else {
      els.btnDemoStop.classList.add('hidden');
      els.btnDemoStart.disabled = false;
      els.btnDemoStart.querySelector('span').textContent = t('demo.start');
    }
  }

  let showAllPool = false;

  function renderPool() {
    const frag = document.createDocumentFragment();
    let hiddenPool = 0;
    let extraPool = 0;
    const keys = new Set([...POOL_ORDER, ...Object.keys(state.pool || {})]);
    const focusedKey = document.activeElement?.closest?.('.pool-pill')?.dataset.key;

    for (const key of keys) {
      const entry = (state.pool && state.pool[key]) || {
        label: POOL_DEFAULT_LABELS[key] || key,
        status: 'unconfigured',
        detail: t('pool.waitingCheck'),
      };
      const status = String(entry.status || 'unconfigured').toLowerCase();

      const pill = document.createElement('div');
      pill.className = 'pool-pill';
      pill.setAttribute('data-status', status);
      pill.setAttribute('data-key', key);
      pill.setAttribute('tabindex', '0');
      pill.setAttribute('role', 'group');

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
      tooltip.id = `pool-tip-${key}`;
      tooltip.setAttribute('role', 'tooltip');
      pill.setAttribute('aria-describedby', tooltip.id);
      const tipHead = document.createElement('div');
      tipHead.className = 'pool-tooltip-status';
      const tipName = document.createElement('span');
      tipName.textContent = key;
      const tipStatus = document.createElement('span');
      const statusText = window.I18N.has(`pool.status.${status}`) ? t(`pool.status.${status}`) : status;
      tipStatus.textContent = statusText;
      pill.setAttribute('aria-label', `${label.textContent}: ${statusText}`);
      tipHead.appendChild(tipName);
      tipHead.appendChild(tipStatus);
      const tipDetail = document.createElement('div');
      tipDetail.className = 'pool-tooltip-detail';
      tipDetail.textContent = entry.detail || (entry.port ? `127.0.0.1:${entry.port}` : statusText);
      tooltip.appendChild(tipHead);
      tooltip.appendChild(tipDetail);
      pill.appendChild(tooltip);

      if (status === 'unconfigured' && !showAllPool) {
        hiddenPool += 1;
        continue;
      }
      if (status === 'unconfigured') extraPool += 1;
      frag.appendChild(pill);
    }

    const toggle = document.createElement('button');
    {
      toggle.type = 'button';
      toggle.className = 'pool-more';
      toggle.setAttribute('aria-expanded', String(showAllPool));
      toggle.textContent = showAllPool ? t('pool.showLess') : t('pool.showMore', { count: hiddenPool });
      toggle.addEventListener('click', () => {
        showAllPool = !showAllPool;
        renderPool();
        els.poolPills.querySelector('.pool-more')?.focus({ preventScroll: true });
      });
      frag.appendChild(toggle);
    }

    els.poolPills.replaceChildren(frag);
    if (!showAllPool) fitPoolToOneRow(toggle, hiddenPool);
    else if (!extraPool && toggle.offsetTop <= els.poolPills.firstElementChild.offsetTop + 14) toggle.remove();
    if (focusedKey) {
      els.poolPills.querySelector(`[data-key="${CSS.escape(focusedKey)}"]`)?.focus({ preventScroll: true });
    }
  }

  function fitPoolToOneRow(toggle, hidden) {
    const pills = [...els.poolPills.querySelectorAll('.pool-pill')];
    const wraps = () => pills.length > 1 && toggle.offsetTop > pills[0].offsetTop + pills[0].offsetHeight / 2;
    let count = hidden;
    toggle.textContent = t('pool.showMore', { count });
    while (wraps()) {
      pills.pop().remove();
      count += 1;
      toggle.textContent = t('pool.showMore', { count });
    }
    if (!count) toggle.remove();
  }

  let permissionGate = null;

  function permissionText(value, formattedJson = false) {
    // Tabs and Windows line endings are ordinary whitespace; a lone carriage return is still revealed.
    return String(value).replace(/\r\n/g, '\n').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (ch) => {
      if (ch === '\t') return ch;
      // JSON.stringify escapes embedded line breaks, leaving only formatting newlines.
      if (ch === '\n') return formattedJson ? ch : '[U+000A]\n';
      return `[U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}]`;
    });
  }

  function renderPermissions() {
    const pending = getPendingPermissions();
    const req = pending[0];
    els.permCountBadge.textContent = String(pending.length);
    const key = JSON.stringify([window.I18N.locale, req]);
    // Keep focus, scroll position and the original deadline across unrelated SSE updates.
    if (permissionGate?.key === key) {
      permissionGate.update();
      return;
    }
    if (permissionGate) {
      clearTimeout(permissionGate.timer);
      permissionGate.observer.disconnect();
      permissionGate = null;
    }
    els.permissionStrip.classList.toggle('hidden', !req);
    if (!req) {
      els.permissionCards.replaceChildren();
      scheduleConnectors();
      return;
    }

    const gate = { key, ready: false };
    permissionGate = gate;
    const card = createPermissionCard(req, gate);
    els.permissionCards.replaceChildren(card);
    gate.update();
    scheduleConnectors();
  }

  function createPermissionCard(req, gate) {
    const card = document.createElement('div');
    card.className = 'perm-card';
    card.dataset.requestId = req.request_id;

    const info = document.createElement('div');
    info.className = 'perm-card-info';
    const top = document.createElement('div');
    top.className = 'perm-card-top';

    const agentEl = document.createElement('span');
    agentEl.className = 'perm-agent-name';
    agentEl.textContent = permissionText(req.agent_name || req.agent_id || t('common.agent'));
    const toolEl = document.createElement('span');
    toolEl.className = 'perm-tool-badge';
    toolEl.textContent = permissionText(req.tool_name || t('common.tool'));
    top.append(agentEl, toolEl);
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
      summary.textContent = permissionText(req.summary);
      info.appendChild(summary);
    }

    const pre = document.createElement('pre');
    pre.className = 'perm-input-pre';
    pre.tabIndex = 0;
    pre.textContent = permissionText(formatToolInput(req.tool_input), typeof req.tool_input === 'object');
    const hint = document.createElement('div');
    hint.className = 'perm-scroll-hint';
    hint.textContent = t('perm.scrollEnd');
    info.append(pre, hint);

    const actions = document.createElement('div');
    actions.className = 'perm-card-actions';
    const approveBtn = document.createElement('button');
    approveBtn.type = 'button';
    approveBtn.className = 'btn btn-approve';
    const approveLabel = document.createElement('span');
    approveBtn.append(svgIcon('<path d="M20 6 9 17l-5-5" />', 13), approveLabel);
    approveBtn.addEventListener('click', () => resolvePermission(req.request_id, 'allow', gate));

    const denyBtn = document.createElement('button');
    denyBtn.type = 'button';
    denyBtn.className = 'btn btn-deny';
    const denyLabel = document.createElement('span');
    denyLabel.textContent = t('common.deny');
    denyBtn.append(svgIcon('<path d="M18 6 6 18M6 6l12 12" />', 13), denyLabel);
    denyBtn.addEventListener('click', () => resolvePermission(req.request_id, 'deny', gate));
    actions.append(approveBtn, denyBtn);
    card.append(info, actions);

    gate.update = () => {
      const visible = !document.hidden && state.activeTab === 'mission' && card.getClientRects().length > 0;
      if (gate.visible !== visible) {
        gate.visible = visible;
        gate.ready = false;
        clearTimeout(gate.timer);
        if (visible) gate.timer = setTimeout(() => {
          gate.ready = true;
          gate.update();
        }, 600);
      }
      const busy = state.resolvingPerms.has(req.request_id);
      const atEnd = pre.clientHeight > 0 && pre.scrollHeight - pre.clientHeight - pre.scrollTop <= 1;
      hint.hidden = atEnd;
      denyBtn.disabled = !gate.ready || busy;
      approveBtn.disabled = denyBtn.disabled || !atEnd;
      const label = t(busy ? 'common.sending' : 'common.approve');
      if (approveLabel.textContent !== label) approveLabel.textContent = label;
    };
    gate.canSubmit = (decision) => {
      gate.update();
      return card.isConnected && !(decision === 'allow' ? approveBtn : denyBtn).disabled;
    };
    pre.addEventListener('scroll', gate.update);
    gate.observer = new ResizeObserver(gate.update);
    gate.observer.observe(pre);
    return card;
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
      permBadge.textContent = pendingCount === 1 ? t('perm.needed') : t('perm.count', { count: pendingCount });
      card.appendChild(permBadge);
    }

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
    roleEl.textContent = agent.role || (!agent.parent_id ? t('card.pm') : t('card.subagent'));
    roleEl.title = roleEl.textContent;
    titles.appendChild(nameEl);
    titles.appendChild(roleEl);
    identity.appendChild(titles);

    const badge = document.createElement('span');
    badge.className = `status-badge ${statusKey}`;
    badge.textContent = t(`status.${statusKey}`);

    head.appendChild(identity);
    head.appendChild(badge);
    card.appendChild(head);

    const meta = document.createElement('div');
    meta.className = 'agent-meta-row';

    if (agent.model) {
      const modelChip = document.createElement('span');
      modelChip.className = 'meta-chip model';
      modelChip.textContent = agent.model;
      modelChip.title = t('card.modelTitle', { value: agent.model });
      meta.appendChild(modelChip);
    }

    if (agent.provider) {
      const providerChip = document.createElement('span');
      providerChip.className = 'meta-chip provider';
      providerChip.textContent = agent.provider;
      providerChip.title = t('card.providerTitle', { value: agent.provider });
      meta.appendChild(providerChip);
    }

    const fbCount = [agent.route_fallback_1, agent.route_fallback_2, agent.route_fallback_3].filter(Boolean).length;
    if (fbCount > 0) {
      const fbChip = document.createElement('span');
      fbChip.className = 'meta-chip fallback';
      fbChip.textContent = `+${fbCount} FB`;
      fbChip.title = [
        agent.route_fallback_1_label || agent.route_fallback_1,
        agent.route_fallback_2_label || agent.route_fallback_2,
        agent.route_fallback_3_label || agent.route_fallback_3,
      ].filter(Boolean).map((x, i) => `FB${i + 1}: ${x}`).join('\n');
      meta.appendChild(fbChip);
    }

    const modelBtn = document.createElement('button');
    modelBtn.type = 'button';
    modelBtn.className = 'btn-agent-model';
    modelBtn.textContent = t('card.modelButton');
    modelBtn.title = t('card.modelButtonTitle');
    modelBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openAgentModelModal(agent.id);
    });
    meta.appendChild(modelBtn);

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

    const toolChip = document.createElement('div');
    toolChip.className = 'tool-chip';
    const toolPrefix = document.createElement('span');
    toolPrefix.className = 'tool-chip-prefix';
    toolPrefix.textContent = '>_';
    const toolText = document.createElement('span');
    toolText.className = 'tool-chip-text';
    toolText.textContent = agent.last_tool || t('card.idle');
    toolText.title = toolText.textContent;
    toolChip.appendChild(toolPrefix);
    toolChip.appendChild(toolText);
    card.appendChild(toolChip);

    const form = document.createElement('form');
    form.className = 'inline-prompt-form';
    form.setAttribute('autocomplete', 'off');

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'inline-prompt-input';
    input.dataset.agentId = agent.id;
    input.placeholder = t('card.promptPlaceholder');
    input.setAttribute('aria-label', t('card.promptPlaceholder'));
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
    sendBtn.textContent = isSending ? '…' : t('common.send');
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
    if (agent.run_active) {
      const isStopping = state.stoppingAgents.has(agent.id);
      const stopBtn = document.createElement('button');
      stopBtn.type = 'button';
      stopBtn.className = 'inline-send-btn inline-stop-btn';
      stopBtn.disabled = isStopping;
      stopBtn.textContent = isStopping ? t('run.stopping') : t('run.stop');
      stopBtn.setAttribute('aria-label', t('run.stopAgent', { name: agent.name || agent.id }));
      stopBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        stopAgent(agent.id);
      });
      form.appendChild(stopBtn);
    } else {
      form.appendChild(sendBtn);
    }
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
    if (!svg || state.activeTab !== 'mission' || state.visualMode !== 'normal') return;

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

  function updateQuickPromptBar() {
    if (!els.quickPromptAgent || !els.quickPromptInput || !els.quickPromptSend) return;
    const agent = state.selectedAgentId ? state.agents.get(state.selectedAgentId) : null;
    const nameEl = els.quickPromptAgent.querySelector('.qp-name');

    if (!agent) {
      els.quickPromptAgent.className = 'quick-prompt-target empty';
      if (nameEl) nameEl.textContent = t('quick.noAgent');
      els.quickPromptInput.disabled = true;
      els.quickPromptSend.disabled = true;
      toggleStopButton(els.quickPromptStop, els.quickPromptSend, els.quickPromptInput, null);
      els.quickPromptInput.placeholder = t('quick.placeholder');
      return;
    }

    const status = normalizeStatus(agent.status);
    const label = agent.name || agent.id;
    const sending = state.sendingAgents.has(agent.id);
    els.quickPromptAgent.className = `quick-prompt-target status-${status.toLowerCase()}`;
    if (nameEl) nameEl.textContent = label;
    els.quickPromptInput.disabled = false;
    els.quickPromptSend.disabled = sending;
    toggleStopButton(els.quickPromptStop, els.quickPromptSend, els.quickPromptInput, agent);
    els.quickPromptInput.placeholder = t('quick.sendTo', { name: label });
  }

  // While a run is active the Stop button takes the place of Send.
  function toggleStopButton(stopBtn, sendBtn, input, agent) {
    if (!stopBtn) return;
    const active = Boolean(agent && agent.run_active);
    const hadFocus = document.activeElement === stopBtn || document.activeElement === sendBtn;
    const wasActive = !stopBtn.classList.contains('hidden');
    stopBtn.classList.toggle('hidden', !active);
    sendBtn.classList.toggle('hidden', active);
    // Not `disabled`: that would drop keyboard focus before it can move to the input.
    stopBtn.setAttribute('aria-disabled', String(Boolean(agent && state.stoppingAgents.has(agent.id))));
    if (hadFocus && active !== wasActive) input.focus({ preventScroll: true });
  }

  function renderChatHeader() {
    const agent = state.selectedAgentId ? state.agents.get(state.selectedAgentId) : null;
    if (!agent) {
      els.chatAvatar.className = 'agent-avatar sm avatar-cyan';
      els.chatAvatar.textContent = '--';
      els.chatAgentName.textContent = t('chat.selectAgent');
      els.chatAgentStatus.classList.add('hidden');
      els.chatAgentMeta.textContent = t('chat.selectHint');
      els.chatHeaderTags.replaceChildren();
      els.chatInput.disabled = true;
      els.chatSendBtn.disabled = true;
      toggleStopButton(els.chatStopBtn, els.chatSendBtn, els.chatInput, null);
      els.chatInput.placeholder = t('chat.selectFirst');
      updateQuickPromptBar();
      return;
    }

    const status = normalizeStatus(agent.status);
    els.chatAvatar.className = `agent-avatar sm ${getAvatarClass(agent)}`;
    els.chatAvatar.textContent = getInitials(agent.name);
    els.chatAgentName.textContent = agent.name || agent.id;
    els.chatAgentStatus.className = `status-badge ${status.toLowerCase()}`;
    els.chatAgentStatus.textContent = t(`status.${status.toLowerCase()}`);
    els.chatAgentMeta.textContent = agent.role || t('common.agent');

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
    const hdrModelBtn = document.createElement('button');
    hdrModelBtn.type = 'button';
    hdrModelBtn.className = 'btn-agent-model';
    hdrModelBtn.textContent = t('chat.modelFallback');
    hdrModelBtn.addEventListener('click', () => openAgentModelModal(agent.id));
    tagsFrag.appendChild(hdrModelBtn);
    els.chatHeaderTags.replaceChildren(tagsFrag);

    const sending = state.sendingAgents.has(agent.id);
    els.chatInput.disabled = false;
    els.chatSendBtn.disabled = sending;
    toggleStopButton(els.chatStopBtn, els.chatSendBtn, els.chatInput, agent);
    els.chatInput.placeholder = t('chat.messageTo', { name: agent.name || agent.id });
    updateQuickPromptBar();
  }

  function renderChatMessages(forceScroll = false) {
    const agent = state.selectedAgentId ? state.agents.get(state.selectedAgentId) : null;
    if (!agent) {
      const empty = document.createElement('div');
      empty.className = 'chat-empty';
      empty.textContent = t('chat.emptyNoAgent');
      els.chatMessages.replaceChildren(empty);
      return;
    }

    const messages = Array.isArray(agent.messages) ? agent.messages : [];
    const container = els.chatMessages;
    const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 64;

    if (messages.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'chat-empty';
      empty.textContent = t('chat.emptyAgent', { name: agent.name || agent.id });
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
        tag.textContent = sender === 'user' ? t('chat.you') : sender === 'agent' ? (agent.name || t('common.agent')) : t('common.tool');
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
      if (msg.explain) {
        const box = makeEl('div', 'error-explain');
        const { code, title, text: explanation } = msg.explain;
        const known = window.I18N.has(`err.${code}.title`);
        box.append(
          makeEl('strong', '', `${code} — ${known ? t(`err.${code}.title`) : title}`),
          makeEl('span', '', known ? t(`err.${code}.text`) : explanation),
        );
        item.appendChild(box);
      }
      if (msg.error && msg.id) item.appendChild(buildReportButton(agent.id, msg.id));

      frag.appendChild(item);
    }

    container.replaceChildren(frag);
    if (forceScroll || nearBottom) {
      container.scrollTop = container.scrollHeight;
    }
  }

  function renderActivities() {
    const activities = state.visualMode === 'loom' && filterActivity.checked && state.selectedAgentId
      ? state.activities.filter(act => act.agent_id === state.selectedAgentId) : state.activities;
    els.activityCount.textContent = String(activities.length);
    if (activities.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'list-empty';
      empty.textContent = t('activity.empty');
      els.activityList.replaceChildren(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const act of activities) {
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
      who.textContent = act.agent_name || act.agent_id || act.type || t('activity.system');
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
      empty.textContent = t('worktree.empty');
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
      bText.textContent = wt.branch || t('worktree.detached');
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
      dirtyB.textContent = wt.dirty ? t('worktree.dirty') : t('worktree.clean');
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
    const prevParent = els.agentParentSelect.value;
    const parentFrag = document.createDocumentFragment();
    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = t('modal.rootAgent');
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

    const wtFrag = document.createDocumentFragment();
    for (const wt of state.worktrees) {
      if (!wt.branch) continue;
      const opt = document.createElement('option');
      opt.value = wt.branch;
      wtFrag.appendChild(opt);
    }
    els.worktreePresets.replaceChildren(wtFrag);
  }

  function renderTeamPresetMenu() {
    if (!els.teamPresetMenu) return;
    const frag = document.createDocumentFragment();

    const header = document.createElement('div');
    header.className = 'preset-menu-header';
    header.textContent = t('preset.header');
    frag.appendChild(header);

    for (const preset of TEAM_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-option';
      btn.setAttribute('role', 'menuitem');
      btn.dataset.presetId = preset.id;
      btn.disabled = state.deployingTeam;

      const top = document.createElement('div');
      top.className = 'preset-option-top';

      const nameEl = document.createElement('span');
      nameEl.className = 'preset-option-name';
      nameEl.textContent = preset.name;
      top.appendChild(nameEl);

      const countEl = document.createElement('span');
      countEl.className = 'preset-option-count';
      countEl.textContent = t('preset.count', { count: preset.agents.length });
      top.appendChild(countEl);

      const descEl = document.createElement('div');
      descEl.className = 'preset-option-desc';
      descEl.textContent = t(preset.descriptionKey);

      const membersEl = document.createElement('div');
      membersEl.className = 'preset-option-members';
      membersEl.textContent = preset.agents.map((a) => a.name).join(' · ');

      btn.appendChild(top);
      btn.appendChild(descEl);
      btn.appendChild(membersEl);
      btn.addEventListener('click', () => deployTeamPreset(preset));

      frag.appendChild(btn);
    }

    els.teamPresetMenu.replaceChildren(frag);
  }

  function toggleTeamPresetMenu(forceOpen) {
    if (!els.teamPresetMenu || !els.btnDeployTeamToggle) return;
    const isHidden = els.teamPresetMenu.classList.contains('hidden');
    const nextOpen = typeof forceOpen === 'boolean' ? forceOpen : isHidden;
    els.teamPresetMenu.classList.toggle('hidden', !nextOpen);
    els.btnDeployTeamToggle.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
  }

  function selectAgent(agentId, options = {}) {
    if (!agentId || !state.agents.has(agentId)) return;
    const changed = state.selectedAgentId !== agentId;
    state.selectedAgentId = agentId;

    for (const card of els.treeLevels.querySelectorAll('.agent-card')) {
      card.classList.toggle('selected', card.dataset.agentId === agentId);
    }
    if (changed) {
      scheduleConnectors();
      if (filterActivity.checked) renderActivities();
      renderChatHeader();
      renderChatMessages(true);
      syncVisualRenderers();
    } else {
      updateQuickPromptBar();
    }
    if (!options.fromClaw3d) {
      postFocusAgentToClaw3d(agentId);
    }
  }

  async function resolvePermission(requestId, decision, gate) {
    const current = getPendingPermissions()[0];
    if (!gate || gate !== permissionGate || current?.request_id !== requestId ||
        gate.key !== JSON.stringify([window.I18N.locale, current]) || !gate.canSubmit(decision)) return;
    state.resolvingPerms.add(requestId);
    renderPermissions();
    try {
      const result = await apiFetch(`/api/permission/${encodeURIComponent(requestId)}/resolve`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          reason: decision === 'allow' ? 'Approved via Agentorium UI' : 'Denied via Agentorium UI',
        }),
      });
      // A timeout or another client may have won the race even on HTTP 200.
      const existing = state.permissions.get(requestId);
      const resolved = result?.permission;
      if (!existing || resolved?.request_id !== requestId || !resolved.status || resolved.status === 'pending') {
        showToast(t('perm.stale'), 'warning');
        return;
      }
      if (existing.status === 'pending') existing.status = resolved.status;
      if (existing.status !== decision || resolved.status !== decision) {
        showToast(t('perm.stale'), 'warning');
        return;
      }
      showToast(
        decision === 'allow' ? t('perm.approved') : t('perm.denied'),
        decision === 'allow' ? 'success' : 'warning'
      );
    } catch (err) {
      showToast(t('perm.resolveFailed', { error: err.message }), 'error');
    } finally {
      state.resolvingPerms.delete(requestId);
      renderPermissions();
      renderCountersAndDemo();
      syncVisualRenderers();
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
      showToast(t('prompt.sent', { name: state.agents.get(agentId)?.name || agentId }), 'info', 2200);
      return true;
    } catch (err) {
      showToast(t('prompt.failed', { error: err.message }), 'error');
      return false;
    } finally {
      state.sendingAgents.delete(agentId);
      renderTree();
      renderChatHeader();
      syncVisualRenderers();
    }
  }

  async function stopAgent(agentId) {
    if (!agentId || state.stoppingAgents.has(agentId)) return;
    state.stoppingAgents.add(agentId);
    renderTree();
    renderChatHeader();
    try {
      await apiFetch(`/api/agents/${encodeURIComponent(agentId)}/stop`, { method: 'POST', body: '{}' });
    } catch (err) {
      state.stoppingAgents.delete(agentId);
      showToast(t('run.stopFailed', { error: err.message }), 'error');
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
      syncVisualRenderers();
      showToast(t('project.updated'), 'success');
    } catch (err) {
      showToast(t('project.invalid', { error: err.message }), 'error');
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
      showToast(t('demo.started'), 'success');
    } catch (err) {
      showToast(t('demo.startFailed', { error: err.message }), 'error');
      renderCountersAndDemo();
    }
  }

  async function stopDemo() {
    els.btnDemoStop.disabled = true;
    try {
      await apiFetch('/api/demo/stop', { method: 'POST' });
      state.demoRunning = false;
      renderCountersAndDemo();
      showToast(t('demo.stopped'), 'info');
    } catch (err) {
      showToast(t('demo.stopFailed', { error: err.message }), 'error');
    } finally {
      els.btnDemoStop.disabled = false;
    }
  }

  async function clearSession() {
    if (!els.btnClearSession) return;
    if (!window.confirm(t('session.clearConfirm'))) return;
    els.btnClearSession.disabled = true;
    try {
      await apiFetch('/api/state/reset', { method: 'POST' });
      state.agents.clear();
      state.permissions.clear();
      state.activities = [];
      state.selectedAgentId = null;
      state.demoRunning = false;
      state.drafts.clear();
      renderAll();
      showToast(t('session.cleared'), 'info');
    } catch (err) {
      showToast(t('session.clearFailed', { error: err.message }), 'error');
    } finally {
      els.btnClearSession.disabled = false;
    }
  }

  async function deployTeamPreset(preset) {
    if (!preset || state.deployingTeam) return;
    state.deployingTeam = true;
    renderTeamPresetMenu();
    toggleTeamPresetMenu(false);

    try {
      const res = await apiFetch('/api/team/deploy', {
        method: 'POST',
        body: JSON.stringify({
          team_name: preset.name,
          agents: preset.agents,
        }),
      });
      if (res && Array.isArray(res.agents)) {
        for (const a of res.agents) upsertAgent(a);
        ensureSelectedAgent();
        renderAll();
      }
      switchTab('mission');
      const count = (res && typeof res.count === 'number') ? res.count : preset.agents.length;
      showToast(t('preset.deployed', { name: preset.name, count }), 'success');
    } catch (err) {
      showToast(t('preset.failed', { error: err.message }), 'error');
    } finally {
      state.deployingTeam = false;
      renderTeamPresetMenu();
    }
  }

  async function refreshPool(opts = {}) {
    const silent = Boolean(opts && opts.silent);
    if (!silent) els.btnRefreshPool.classList.add('spinning');
    try {
      const data = await apiFetch('/api/pool');
      state.pool = (data && data.pool) ? data.pool : (data || {});
      renderPool();
      syncVisualRenderers();
      if (!silent) showToast(t('pool.refreshed'), 'info', 1800);
    } catch (err) {
      if (!silent) showToast(t('pool.refreshFailed', { error: err.message }), 'error');
    } finally {
      if (!silent) window.setTimeout(() => els.btnRefreshPool.classList.remove('spinning'), 300);
    }
  }

  async function refreshWorktrees() {
    els.btnRefreshWorktrees.classList.add('spinning');
    try {
      const data = await apiFetch('/api/worktrees');
      state.worktrees = Array.isArray(data) ? data : (Array.isArray(data?.worktrees) ? data.worktrees : []);
      renderWorktrees();
      updateModalDatalists();
      showToast(t('worktree.refreshed'), 'info', 1800);
    } catch (err) {
      showToast(t('worktree.refreshFailed', { error: err.message }), 'error');
    } finally {
      window.setTimeout(() => els.btnRefreshWorktrees.classList.remove('spinning'), 300);
    }
  }

  async function openNewAgentModal() {
    updateModalDatalists();
    openDialog(els.agentModal, closeNewAgentModal);
    els.agentModal.classList.remove('hidden');
    document.getElementById('agent-name')?.focus();
    await loadModelsCatalog();
    const groups = (settingsState.catalog && settingsState.catalog.groups) || [];
    const defRoute = (settingsState.catalog && settingsState.catalog.routing && settingsState.catalog.routing.primary) || '';
    populateRouteSelect(els.agentRoutePrimary, groups, defRoute, { allowEmpty: true, emptyLabel: t('modal.defaultCcr') });
    populateRouteSelect(els.agentRouteFb1, groups, '', { allowEmpty: true, emptyLabel: t('common.none') });
    populateRouteSelect(els.agentRouteFb2, groups, '', { allowEmpty: true, emptyLabel: t('common.none') });
    populateRouteSelect(els.agentRouteFb3, groups, '', { allowEmpty: true, emptyLabel: t('common.none') });
  }

  function closeNewAgentModal() {
    els.agentModal.classList.add('hidden');
    releaseDialog(els.agentModal);
  }

  async function submitNewAgent(e) {
    e.preventDefault();
    const formData = new FormData(els.agentForm);
    const routePrimary = String(formData.get('route_primary') || '').trim();
    const byRoute = (settingsState.catalog && settingsState.catalog.by_route) || {};
    const primaryInfo = routePrimary ? byRoute[routePrimary] : null;
    const payload = {
      name: String(formData.get('name') || '').trim(),
      role: String(formData.get('role') || '').trim() || 'Subagent',
      model: (primaryInfo && primaryInfo.model) || String(formData.get('model') || '').trim() || 'claude-sonnet-5-6',
      provider: (primaryInfo && primaryInfo.provider) || String(formData.get('provider') || '').trim() || 'CLIProxyAPI',
      route_primary: routePrimary,
      route_fallback_1: String(formData.get('route_fallback_1') || '').trim(),
      route_fallback_2: String(formData.get('route_fallback_2') || '').trim(),
      route_fallback_3: String(formData.get('route_fallback_3') || '').trim(),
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
      showToast(t('modal.spawned', { name: payload.name }), 'success');
      if (state.activeTab !== 'mission') {
        switchTab('mission');
      }
    } catch (err) {
      showToast(t('modal.spawnFailed', { error: err.message }), 'error');
    } finally {
      els.btnSubmitAgent.disabled = false;
    }
  }

  document.addEventListener('visibilitychange', () => permissionGate?.update());

  function switchTab(tabName) {
    if (!els.tabViews[tabName]) return;
    state.activeTab = tabName;
    toggleTeamPresetMenu(false);

    for (const btn of els.tabBtns) {
      const isActive = btn.dataset.tab === tabName;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      btn.tabIndex = isActive ? 0 : -1;
    }

    for (const [name, view] of Object.entries(els.tabViews)) {
      view.classList.toggle('active', name === tabName);
    }

    if (tabName === 'designer' && !els.iframeDesigner.getAttribute('src')) {
      els.iframeDesigner.setAttribute('src', els.iframeDesigner.dataset.src || '/designer');
    }

    permissionGate?.update();
    updateRendererVisibility();

    if (tabName === 'mission' && state.visualMode === 'normal') {
      scheduleConnectors();
    }
  }

  function setSseStatus(connected) {
    state.sseConnected = connected;
    state.sseKnown = true;
    els.sseIndicator.classList.toggle('connected', connected);
    els.sseIndicator.classList.toggle('reconnecting', !connected);
    renderSseLabel();
  }

  function renderSseLabel() {
    if (!els.sseLabel) return;
    const key = !state.sseKnown ? 'sse.connecting' : state.sseConnected ? 'sse.connected' : 'sse.reconnecting';
    els.sseLabel.textContent = t(key);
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
        syncVisualRenderers();
        break;
      }

      case 'activity': {
        const act = data.activity || data;
        pushActivity(act, true);
        if (state.visualMode === 'views' || (loom && state.visualMode === 'loom')) syncVisualRenderers();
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
        syncVisualRenderers();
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
        syncVisualRenderers();
        showToast(
          t('perm.wants', { agent: req.agent_name || req.agent_id || t('common.agent'), tool: req.tool_name || t('common.tool') }),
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
        syncVisualRenderers();
        break;
      }

      case 'pool_status':
        state.pool = data.pool || data || {};
        renderPool();
        syncVisualRenderers();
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
        syncVisualRenderers();
        break;

      case 'demo_status': {
        const running = typeof data.demo_running === 'boolean' ? data.demo_running : Boolean(data.running);
        state.demoRunning = running;
        renderCountersAndDemo();
        break;
      }

      case 'prefs_update': {
        const prefs = data.ui_prefs || data;
        if (prefs && isValidVisualMode(prefs.visual_mode)) {
          setVisualMode(prefs.visual_mode, { persist: false, syncLocalStorage: true });
        }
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
      setSseStatus(true);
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
      'prefs_update',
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
      setSseStatus(false);
      es.close();
      state.eventSource = null;
      const delay = state.reconnectDelay;
      state.reconnectDelay = Math.min(state.reconnectDelay * 1.5, 10000);
      state.reconnectTimer = window.setTimeout(connectSse, delay);
    };
  }

  async function copyText(text, successMsg) {
    const val = String(text || '').trim();
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      showToast(successMsg || t('copy.done'), 'info', 2200);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = val;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        showToast(successMsg || t('copy.done'), 'info', 2200);
      } catch {
        showToast(t('copy.failed'), 'warning');
      }
      ta.remove();
    }
  }

  function stopOAuthPolling() {
    if (settingsState.pollTimer) {
      window.clearInterval(settingsState.pollTimer);
      settingsState.pollTimer = null;
    }
  }

  function startOAuthPolling() {
    if (settingsState.pollTimer) return;
    settingsState.pollTimer = window.setInterval(pollOAuthStatus, 900);
  }

  function switchSettingsTab(tab) {
    const target = ['apikeys', 'routing', 'updates'].includes(tab) ? tab : 'oauth';
    settingsState.activeTab = target;
    for (const btn of els.settingsTabs) {
      const active = btn.dataset.settingsTab === target;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.tabIndex = active ? 0 : -1;
    }
    if (els.settingsPaneOAuth) els.settingsPaneOAuth.classList.toggle('hidden', target !== 'oauth');
    if (els.settingsPaneApiKeys) els.settingsPaneApiKeys.classList.toggle('hidden', target !== 'apikeys');
    if (els.settingsPaneRouting) els.settingsPaneRouting.classList.toggle('hidden', target !== 'routing');
    const updatesPane = document.getElementById('settings-pane-updates');
    if (updatesPane) updatesPane.classList.toggle('hidden', target !== 'updates');
    if (target === 'routing') {
      loadModelsCatalog().then(() => renderRoutingTab());
    }
  }

  function openSettingsModal(initialTab = 'oauth') {
    if (!els.settingsModal) return;
    openDialog(els.settingsModal, closeSettingsModal);
    settingsState.open = true;
    els.settingsModal.classList.remove('hidden');
    switchSettingsTab(initialTab);
    els.btnCloseSettings?.focus();
    loadSettingsProviders();
    loadSettingsUsage(false);
    loadModelsCatalog().then(() => {
      if (settingsState.activeTab === 'routing') renderRoutingTab();
    });
  }

  function priceText(item) {
    const key = `pricing.${item.pricing}`;
    return item.pricing && window.I18N.has(key) ? t(key) : (item.pricing_label || '');
  }

  function populateRouteSelect(selectEl, groups, selectedValue = '', opts = {}) {
    if (!selectEl) return;
    const allowEmpty = opts.allowEmpty !== false;
    const emptyLabel = opts.emptyLabel || t('common.none');
    selectEl.replaceChildren();
    if (allowEmpty) {
      const emptyOpt = document.createElement('option');
      emptyOpt.value = '';
      emptyOpt.textContent = emptyLabel;
      selectEl.appendChild(emptyOpt);
    }
    let found = !selectedValue;
    for (const g of (groups || [])) {
      const og = document.createElement('optgroup');
      og.label = g.label || g.group_id || t('common.provider');
      for (const item of (g.options || [])) {
        const opt = document.createElement('option');
        opt.value = item.route;
        const price = priceText(item);
        opt.textContent = price ? `${item.model} [${price}]` : item.model;
        if (item.route === selectedValue) found = true;
        og.appendChild(opt);
      }
      if (og.children.length > 0) selectEl.appendChild(og);
    }
    if (selectedValue && !found) {
      const extra = document.createElement('option');
      extra.value = selectedValue;
      extra.textContent = t('common.current', { value: selectedValue });
      selectEl.appendChild(extra);
    }
    selectEl.value = selectedValue || '';
  }

  async function loadModelsCatalog() {
    try {
      const data = await apiFetch('/api/settings/models-catalog');
      settingsState.catalog = data;
      return data;
    } catch {
      return settingsState.catalog;
    }
  }

  function renderClaudeAppMode(info) {
    if (!els.claudeAppModeBadge || !els.btnClaudeModeNative || !els.btnClaudeModeCcr) return;
    const st = info || (settingsState.catalog && settingsState.catalog.claude_app_mode) || (settingsState.data && settingsState.data.claude_app_mode) || null;
    if (!st) return;
    const isNative = st.mode === 'native';
    els.claudeAppModeBadge.className = `pricing-badge ${isNative ? 'is-free' : 'is-freemium'}`;
    els.claudeAppModeBadge.textContent = isNative ? t('claude.nativeName') : t('claude.ccrName');
    els.btnClaudeModeNative.classList.toggle('active', isNative);
    els.btnClaudeModeCcr.classList.toggle('active', !isNative);
    if (els.claudeAppModeHint) {
      if (st.claude_desktop_running) {
        els.claudeAppModeHint.textContent = t('claude.running');
        els.claudeAppModeHint.classList.remove('hidden');
      } else {
        els.claudeAppModeHint.textContent = '';
        els.claudeAppModeHint.classList.add('hidden');
      }
    }
  }

  async function switchClaudeAppMode(mode) {
    if (!els.btnClaudeModeNative || !els.btnClaudeModeCcr) return;
    els.btnClaudeModeNative.disabled = true;
    els.btnClaudeModeCcr.disabled = true;
    try {
      const res = await apiFetch('/api/settings/claude-app-mode', {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      if (res.catalog) {
        settingsState.catalog = res.catalog;
      }
      if (res.claude_app_mode && settingsState.data) {
        settingsState.data.claude_app_mode = res.claude_app_mode;
      }
      renderClaudeAppMode(res.claude_app_mode);
      renderRoutingTab();
      const running = Boolean(res.claude_app_mode && res.claude_app_mode.claude_desktop_running);
      const baseMsg = mode === 'native'
        ? t('claude.nativeOn')
        : t('claude.ccrOn');
      showToast(running ? `${baseMsg} ${t('claude.restartHint')}` : baseMsg, 'success');
    } catch (err) {
      showToast(t('claude.switchFailed', { error: err.message }), 'error');
    } finally {
      els.btnClaudeModeNative.disabled = false;
      els.btnClaudeModeCcr.disabled = false;
    }
  }

  function renderRoutingTab() {
    const cat = settingsState.catalog;
    if (!cat) return;
    renderClaudeAppMode(cat.claude_app_mode);
    const groups = cat.groups || [];
    const r = cat.routing || {};
    populateRouteSelect(els.routeGlobalPrimary, groups, r.primary || '', { allowEmpty: true, emptyLabel: t('common.automatic') });
    populateRouteSelect(els.routeGlobalThink, groups, r.think || '', { allowEmpty: true, emptyLabel: t('common.automatic') });
    populateRouteSelect(els.routeGlobalFb1, groups, r.fallback1 || '', { allowEmpty: true, emptyLabel: t('common.none') });
    populateRouteSelect(els.routeGlobalFb2, groups, r.fallback2 || '', { allowEmpty: true, emptyLabel: t('common.none') });
    populateRouteSelect(els.routeGlobalFb3, groups, r.fallback3 || '', { allowEmpty: true, emptyLabel: t('common.none') });
    populateRouteSelect(els.routeGlobalBg, groups, r.background || '', { allowEmpty: true, emptyLabel: t('common.automatic') });

    if (!els.settingsAgentsRoutingList) return;
    els.settingsAgentsRoutingList.replaceChildren();
    const agents = Array.from(state.agents.values());
    if (agents.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'accounts-empty-card';
      empty.textContent = t('routing.noAgents');
      els.settingsAgentsRoutingList.appendChild(empty);
      return;
    }
    for (const a of agents) {
      const card = document.createElement('div');
      card.className = 'account-card';
      const headRow = document.createElement('div');
      headRow.className = 'account-card-head';
      const main = document.createElement('div');
      main.className = 'account-card-main';
      const top = document.createElement('div');
      top.className = 'account-card-top';
      const nameEl = document.createElement('span');
      nameEl.className = 'account-display-name';
      nameEl.textContent = a.name || a.id;
      const badge = document.createElement('span');
      badge.className = 'account-provider-badge';
      badge.textContent = a.route_primary_label || `${a.model || t('routing.defaultModel')} (${a.provider || 'CCR'})`;
      top.append(nameEl, badge);
      const chainParts = [
        a.route_fallback_1 ? `FB1: ${a.route_fallback_1_label || a.route_fallback_1}` : '',
        a.route_fallback_2 ? `FB2: ${a.route_fallback_2_label || a.route_fallback_2}` : '',
        a.route_fallback_3 ? `FB3: ${a.route_fallback_3_label || a.route_fallback_3}` : '',
      ].filter(Boolean);
      const sub = document.createElement('div');
      sub.className = 'fallback-chain-line';
      sub.textContent = chainParts.length > 0 ? chainParts.join('  →  ') : t('routing.globalChain');
      main.append(top, sub);

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn-secondary btn-xs';
      editBtn.textContent = t('routing.configure');
      editBtn.addEventListener('click', () => openAgentModelModal(a.id));
      headRow.append(main, editBtn);
      card.appendChild(headRow);
      els.settingsAgentsRoutingList.appendChild(card);
    }
  }

  async function saveGlobalRouting(e) {
    e.preventDefault();
    if (!els.btnSaveRouting) return;
    els.btnSaveRouting.disabled = true;
    els.btnSaveRouting.textContent = t('routing.applying');
    try {
      const payload = await apiFetch('/api/settings/routing', {
        method: 'POST',
        body: JSON.stringify({
          primary: els.routeGlobalPrimary ? els.routeGlobalPrimary.value : '',
          think: els.routeGlobalThink ? els.routeGlobalThink.value : '',
          background: els.routeGlobalBg ? els.routeGlobalBg.value : '',
          fallback1: els.routeGlobalFb1 ? els.routeGlobalFb1.value : '',
          fallback2: els.routeGlobalFb2 ? els.routeGlobalFb2.value : '',
          fallback3: els.routeGlobalFb3 ? els.routeGlobalFb3.value : '',
        }),
      });
      settingsState.catalog = payload;
      renderRoutingTab();
      showToast(t('routing.saved'), 'success');
    } catch (err) {
      showToast(t('routing.saveFailed', { error: err.message }), 'error');
    } finally {
      els.btnSaveRouting.disabled = false;
      els.btnSaveRouting.textContent = t('routing.saveApply');
    }
  }

  async function openAgentModelModal(agentId) {
    const agent = state.agents.get(agentId);
    if (!agent || !els.agentModelModal) return;
    settingsState.editingAgentId = agentId;
    if (els.agentModelModalSub) {
      els.agentModelModalSub.textContent = `${agent.name || agentId} · ${agent.role || t('common.agent')}`;
    }
    if (els.agentCfgSyncGlobalWrap) {
      els.agentCfgSyncGlobalWrap.classList.toggle('hidden', agentId !== 'pm');
    }
    if (els.agentCfgSyncGlobal) {
      els.agentCfgSyncGlobal.checked = agentId === 'pm';
    }
    openDialog(els.agentModelModal, closeAgentModelModal);
    els.agentModelModal.classList.remove('hidden');
    els.agentCfgPrimary?.focus();
    await loadModelsCatalog();
    const groups = (settingsState.catalog && settingsState.catalog.groups) || [];
    populateRouteSelect(els.agentCfgPrimary, groups, agent.route_primary || '', { allowEmpty: true, emptyLabel: t('modal.defaultCcr') });
    populateRouteSelect(els.agentCfgFb1, groups, agent.route_fallback_1 || '', { allowEmpty: true, emptyLabel: t('common.none') });
    populateRouteSelect(els.agentCfgFb2, groups, agent.route_fallback_2 || '', { allowEmpty: true, emptyLabel: t('common.none') });
    populateRouteSelect(els.agentCfgFb3, groups, agent.route_fallback_3 || '', { allowEmpty: true, emptyLabel: t('common.none') });
  }

  function closeAgentModelModal() {
    if (els.agentModelModal) els.agentModelModal.classList.add('hidden');
    releaseDialog(els.agentModelModal);
    settingsState.editingAgentId = '';
  }

  async function submitAgentModelConfig(e) {
    e.preventDefault();
    const aid = settingsState.editingAgentId;
    if (!aid || !els.btnSubmitAgentModel) return;
    els.btnSubmitAgentModel.disabled = true;
    try {
      const res = await apiFetch('/api/agents/config', {
        method: 'POST',
        body: JSON.stringify({
          agent_id: aid,
          route_primary: els.agentCfgPrimary ? els.agentCfgPrimary.value : '',
          route_fallback_1: els.agentCfgFb1 ? els.agentCfgFb1.value : '',
          route_fallback_2: els.agentCfgFb2 ? els.agentCfgFb2.value : '',
          route_fallback_3: els.agentCfgFb3 ? els.agentCfgFb3.value : '',
          sync_as_global_default: Boolean(aid === 'pm' && els.agentCfgSyncGlobal && els.agentCfgSyncGlobal.checked),
        }),
      });
      if (res && res.agent) {
        upsertAgent(res.agent);
      }
      closeAgentModelModal();
      renderAll();
      if (settingsState.activeTab === 'routing') {
        await loadModelsCatalog();
        renderRoutingTab();
      }
      showToast(t('agentModel.saved'), 'success');
    } catch (err) {
      showToast(t('save.failed', { error: err.message }), 'error');
    } finally {
      els.btnSubmitAgentModel.disabled = false;
    }
  }

  function closeSettingsModal() {
    closeAddAccountModal();
    closeAddApiModal();
    if (!els.settingsModal) return;
    settingsState.open = false;
    els.settingsModal.classList.add('hidden');
    stopOAuthPolling();
    const setup = byId('onboarding');
    const resumeSetup = Boolean(setup && setup.classList.contains('hidden'));
    if (resumeSetup) setup.classList.remove('hidden');
    releaseDialog(els.settingsModal);
    if (resumeSetup) refreshWizard(true).catch(() => {});
  }

  function renderOAuthJobBanner(job) {
    if (!els.oauthJobBanner) return;
    settingsState.oauthJob = job;
    if (!job || !job.status || job.status === 'idle') {
      els.oauthJobBanner.classList.add('hidden');
      return;
    }
    els.oauthJobBanner.classList.remove('hidden');
    els.oauthJobBanner.classList.toggle('is-success', job.status === 'success');
    els.oauthJobBanner.classList.toggle('is-error', job.status === 'error');

    const label = job.provider_label || job.provider || 'OAuth';
    const customPart = job.account_name ? ` · ${job.account_name}` : '';
    const modeLabel = t(`oauth.mode.${job.mode === 'device' ? 'device' : job.mode === 'no_browser' ? 'incognito' : 'browser'}`);
    els.oauthJobTitle.textContent = `${label}${customPart} (${modeLabel})`;
    els.oauthJobStatusPill.textContent = window.I18N.has(`oauth.status.${job.status}`) ? t(`oauth.status.${job.status}`) : job.status;

    const active = job.status === 'starting' || job.status === 'waiting';
    els.btnOAuthCancel.classList.toggle('hidden', !active);

    if (job.device_code) {
      els.oauthDeviceBox.classList.remove('hidden');
      els.oauthDeviceCode.textContent = job.device_code;
    } else {
      els.oauthDeviceBox.classList.add('hidden');
      els.oauthDeviceCode.textContent = '';
    }

    if (job.auth_url) {
      els.oauthUrlRow.classList.remove('hidden');
      els.oauthAuthLink.href = job.auth_url;
      els.oauthAuthLink.textContent = job.auth_url.length > 90
        ? `${job.auth_url.slice(0, 88)}…`
        : job.auth_url;
    } else {
      els.oauthUrlRow.classList.add('hidden');
      els.oauthAuthLink.href = '#';
    }

    if (job.status === 'success') {
      els.oauthJobMsg.textContent = job.saved_file
        ? t('oauth.savedFile', { file: job.saved_file })
        : t('oauth.saved');
    } else if (job.status === 'error') {
      els.oauthJobMsg.textContent = job.error || t('oauth.failed');
    } else if (job.status === 'cancelled') {
      els.oauthJobMsg.textContent = t('oauth.stopped');
    } else {
      const logs = Array.isArray(job.logs) ? job.logs : [];
      els.oauthJobMsg.textContent = logs.length > 0 ? logs[logs.length - 1] : t('oauth.waitingProxy');
    }
  }

  function renderLiveModelsStrip(models) {
    if (!els.settingsLiveModels || !els.settingsLiveModelsCount) return;
    const list = Array.isArray(models) ? models : [];
    settingsState.liveModels = list;
    els.settingsLiveModelsCount.textContent = String(list.length);
    els.settingsLiveModels.replaceChildren();
    if (list.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'provider-account-empty';
      empty.textContent = t('oauth.noLiveModels');
      els.settingsLiveModels.appendChild(empty);
      return;
    }
    for (const m of list) {
      const chip = document.createElement('span');
      chip.className = 'model-chip';
      chip.textContent = String(m);
      els.settingsLiveModels.appendChild(chip);
    }
  }

  function formatCompactNumber(num) {
    const n = Number(num) || 0;
    if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return String(Math.round(n));
  }

  function formatResetTime(val) {
    if (val === null || val === undefined || val === '') return '';
    let dt = null;
    if (typeof val === 'number') {
      dt = new Date(val > 1e12 ? val : val * 1000);
    } else if (typeof val === 'string') {
      const parsed = Date.parse(val);
      if (!Number.isNaN(parsed)) dt = new Date(parsed);
    }
    if (!dt || Number.isNaN(dt.getTime())) return '';
    const now = new Date();
    const sameDay = dt.toDateString() === now.toDateString();
    try {
      if (sameDay) {
        return dt.toLocaleTimeString(window.I18N.locale, { hour: '2-digit', minute: '2-digit' });
      }
      return dt.toLocaleString(window.I18N.locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  function buildUsageMetersBlock(usageEntry, loading) {
    const wrap = document.createElement('div');
    wrap.className = 'usage-meters';

    if (!usageEntry) {
      const line = document.createElement('div');
      line.className = 'usage-ccr-line';
      line.textContent = loading ? t('usage.loading') : t('usage.notLoaded');
      wrap.appendChild(line);
      return wrap;
    }

    if (usageEntry.summary) {
      const sum = document.createElement('div');
      sum.className = 'usage-summary-line';
      sum.textContent = usageEntry.summary;
      wrap.appendChild(sum);
    }

    const meters = Array.isArray(usageEntry.meters) ? usageEntry.meters : [];
    for (const m of meters) {
      const remPct = Math.max(0, Math.min(100, Number(m.remaining_pct) || 0));
      const row = document.createElement('div');
      row.className = 'usage-meter-row';

      const head = document.createElement('div');
      head.className = 'usage-meter-head';
      const lbl = document.createElement('span');
      lbl.className = 'usage-meter-label';
      lbl.textContent = m.label || '';

      const detail = document.createElement('span');
      detail.className = 'usage-meter-detail';
      const rst = formatResetTime(m.resets_at);
      detail.textContent = `${m.detail || t('usage.remaining', { pct: remPct })}${rst ? ` · ${t('usage.reset', { time: rst })}` : ''}`;
      head.append(lbl, detail);

      const track = document.createElement('div');
      track.className = 'usage-bar-track';
      const fill = document.createElement('div');
      const tone = remPct >= 50 ? 'is-ok' : remPct >= 20 ? 'is-warn' : 'is-low';
      fill.className = `usage-bar-fill ${tone}`;
      fill.style.width = `${remPct}%`;
      track.appendChild(fill);

      row.append(head, track);
      wrap.appendChild(row);
    }

    if (usageEntry.error) {
      const err = document.createElement('div');
      err.className = 'usage-error-line';
      err.textContent = t('usage.queryFailed', { error: usageEntry.error });
      wrap.appendChild(err);
    } else if (usageEntry.note && meters.length === 0 && !usageEntry.summary) {
      const note = document.createElement('div');
      note.className = 'usage-ccr-line';
      note.textContent = usageEntry.note;
      wrap.appendChild(note);
    }

    const todayReq = Number(usageEntry.ccr_today_requests) || 0;
    const totalReq = Number(usageEntry.ccr_total_requests) || 0;
    if (todayReq > 0 || totalReq > 0) {
      const todayTok = formatCompactNumber(usageEntry.ccr_today_tokens || 0);
      const todayCost = Number(usageEntry.ccr_today_cost_usd) || 0;
      const costPart = todayCost > 0.0001 ? ` · $${todayCost.toFixed(4)}` : '';
      const ccrLine = document.createElement('div');
      ccrLine.className = 'usage-ccr-line';
      ccrLine.textContent = t('usage.ccrLine', {
        requests: todayReq.toLocaleString(window.I18N.locale),
        tokens: todayTok,
        cost: costPart,
        total: totalReq.toLocaleString(window.I18N.locale),
      });
      wrap.appendChild(ccrLine);
    }

    return wrap;
  }

  async function loadSettingsUsage(forceRefresh = false) {
    if (settingsState.usageLoading && !forceRefresh) return;
    settingsState.usageLoading = true;
    if (els.btnRefreshUsage) {
      els.btnRefreshUsage.disabled = true;
      els.btnRefreshUsage.textContent = t('usage.refreshing');
    }
    try {
      const payload = await apiFetch(`/api/settings/usage${forceRefresh ? '?refresh=1' : ''}`);
      settingsState.usage = payload;
      if (settingsState.data) {
        const flatAccounts = Array.isArray(settingsState.data.accounts)
          ? settingsState.data.accounts
          : (settingsState.data.oauth_providers || []).flatMap((p) => p.accounts || []);
        renderConnectedAccounts(flatAccounts);
        renderConfiguredApis(settingsState.data.configured_apis || []);
      }
      if (forceRefresh) {
        showToast(t('usage.refreshed'), 'success', 2000);
      }
    } catch (err) {
      if (forceRefresh) {
        showToast(t('usage.refreshFailed', { error: err.message }), 'error');
      }
    } finally {
      settingsState.usageLoading = false;
      if (els.btnRefreshUsage) {
        els.btnRefreshUsage.disabled = false;
        els.btnRefreshUsage.textContent = t('usage.refresh');
      }
    }
  }

  function renderConnectedAccounts(accounts) {
    if (!els.accountsList) return;
    const list = Array.isArray(accounts) ? accounts : [];
    if (els.settingsAccountsCount) {
      els.settingsAccountsCount.textContent = String(list.length);
    }
    els.accountsList.replaceChildren();

    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'accounts-empty-card';
      const txt = document.createElement('div');
      txt.textContent = t('accounts.empty');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-primary btn-sm';
      btn.textContent = t('accounts.new');
      btn.addEventListener('click', openAddAccountModal);
      empty.append(txt, btn);
      els.accountsList.appendChild(empty);
      return;
    }

    const usageMap = (settingsState.usage && settingsState.usage.accounts) || {};

    for (const acc of list) {
      const card = document.createElement('div');
      card.className = 'account-card';

      const headRow = document.createElement('div');
      headRow.className = 'account-card-head';

      const main = document.createElement('div');
      main.className = 'account-card-main';

      const top = document.createElement('div');
      top.className = 'account-card-top';
      const badge = document.createElement('span');
      badge.className = 'account-provider-badge';
      badge.textContent = acc.provider_label || acc.provider;
      const nameEl = document.createElement('span');
      nameEl.className = 'account-display-name';
      nameEl.textContent = acc.display_name || acc.label || acc.filename;
      top.append(badge, nameEl);

      const uEntry = usageMap[acc.filename] || null;
      if (uEntry && uEntry.tier) {
        const tierPill = document.createElement('span');
        tierPill.className = 'usage-tier-pill';
        tierPill.textContent = uEntry.tier;
        top.appendChild(tierPill);
      }

      const meta = document.createElement('div');
      meta.className = 'account-card-meta';
      const emailPart = acc.account_email && acc.account_email !== acc.display_name ? `${acc.account_email} · ` : '';
      meta.textContent = `${emailPart}${acc.filename}`;

      main.append(top, meta);

      const btns = document.createElement('div');
      btns.className = 'provider-account-btns';

      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'btn btn-ghost btn-xs';
      renameBtn.textContent = t('accounts.rename');
      renameBtn.addEventListener('click', () => renameOAuthAccount(acc));

      const switchBtn = document.createElement('button');
      switchBtn.type = 'button';
      switchBtn.className = 'btn btn-secondary btn-xs';
      switchBtn.title = t('accounts.switchTitle');
      switchBtn.textContent = t('accounts.switch');
      switchBtn.addEventListener('click', () => {
        switchOAuthAccount(acc.filename, acc.provider, acc.switch_mode || 'no_browser', acc.custom_name || '');
      });

      const logoutBtn = document.createElement('button');
      logoutBtn.type = 'button';
      logoutBtn.className = 'btn btn-danger btn-xs';
      logoutBtn.title = t('accounts.logoutTitle');
      logoutBtn.textContent = t('accounts.logout');
      logoutBtn.addEventListener('click', () => deleteOAuthAccount(acc.filename, acc.display_name || acc.filename));

      btns.append(renameBtn, switchBtn, logoutBtn);
      headRow.append(main, btns);
      card.append(headRow, buildUsageMetersBlock(uEntry, settingsState.usageLoading));
      els.accountsList.appendChild(card);
    }
  }

  function renderConfiguredApis(apis) {
    if (!els.apiEntriesList) return;
    const list = Array.isArray(apis) ? apis : [];
    if (els.settingsApisCount) {
      els.settingsApisCount.textContent = String(list.length);
    }
    els.apiEntriesList.replaceChildren();

    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'accounts-empty-card';
      const txt = document.createElement('div');
      txt.textContent = t('api.empty');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-primary btn-sm';
      btn.textContent = t('api.addButton');
      btn.addEventListener('click', () => openAddApiModal(null));
      empty.append(txt, btn);
      els.apiEntriesList.appendChild(empty);
      return;
    }

    const usageMap = (settingsState.usage && settingsState.usage.apis) || {};

    for (const api of list) {
      const card = document.createElement('div');
      card.className = 'api-entry-card';

      const headRow = document.createElement('div');
      headRow.className = 'account-card-head';

      const main = document.createElement('div');
      main.className = 'account-card-main';

      const top = document.createElement('div');
      top.className = 'account-card-top';
      const badge = document.createElement('span');
      badge.className = 'account-provider-badge';
      badge.textContent = api.provider_id === 'custom' ? t('api.customProvider') : (api.label || api.provider_id);
      top.appendChild(badge);
      if (api.pricing_label || api.pricing) {
        const priceBadge = document.createElement('span');
        const pTier = ['free', 'freemium', 'paid', 'custom'].includes(api.pricing) ? api.pricing : 'custom';
        priceBadge.className = `pricing-badge is-${pTier}`;
        priceBadge.textContent = priceText(api);
        top.appendChild(priceBadge);
      }
      if (api.custom_label) {
        const nameEl = document.createElement('span');
        nameEl.className = 'account-display-name';
        nameEl.textContent = api.custom_label;
        top.appendChild(nameEl);
      }
      if (api.masked) {
        const keyEl = document.createElement('span');
        keyEl.className = 'api-entry-key';
        keyEl.textContent = api.masked;
        top.appendChild(keyEl);
      }

      const meta = document.createElement('div');
      meta.className = 'account-card-meta';
      const modelsTxt = Array.isArray(api.models) && api.models.length > 0 ? ` · ${api.models.slice(0, 3).join(', ')}` : '';
      meta.textContent = `${api.base_url || api.env_key}${modelsTxt}`;

      main.append(top, meta);

      const btns = document.createElement('div');
      btns.className = 'provider-account-btns';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn-secondary btn-xs';
      editBtn.textContent = t('common.edit');
      editBtn.addEventListener('click', () => openAddApiModal(api));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-danger btn-xs';
      delBtn.textContent = t('common.delete');
      delBtn.addEventListener('click', () => deleteApiProvider(api));

      btns.append(editBtn, delBtn);
      headRow.append(main, btns);
      card.append(headRow, buildUsageMetersBlock(usageMap[api.entry_id] || null, settingsState.usageLoading));
      els.apiEntriesList.appendChild(card);
    }
  }

  function updateAddAccountModeOptions(providerId) {
    if (!els.newAccountMode) return;
    const providers = (settingsState.data && settingsState.data.oauth_providers) || [];
    const spec = providers.find((p) => p.id === providerId);
    const modes = spec && Array.isArray(spec.modes) ? spec.modes : ['browser'];
    const labels = {
      browser: t('add.mode.browser'),
      no_browser: t('add.mode.noBrowser'),
      device: t('add.mode.device'),
    };
    els.newAccountMode.replaceChildren();
    for (const m of modes) {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = labels[m] || m;
      els.newAccountMode.appendChild(opt);
    }
    const existingCount = spec && Array.isArray(spec.accounts) ? spec.accounts.length : 0;
    if (modes.includes('device')) {
      els.newAccountMode.value = 'device';
    } else if (existingCount > 0 && modes.includes('no_browser')) {
      els.newAccountMode.value = 'no_browser';
    } else {
      els.newAccountMode.value = modes[0];
    }
  }

  function renderAddAccountProviderGrid() {
    if (!els.addAccountProviderGrid) return;
    const providers = (settingsState.data && settingsState.data.oauth_providers) || [];
    els.addAccountProviderGrid.replaceChildren();
    for (const p of providers) {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = `provider-pick-tile${settingsState.selectedOAuthProvider === p.id ? ' selected' : ''}`;
      tile.setAttribute('aria-pressed', settingsState.selectedOAuthProvider === p.id ? 'true' : 'false');
      const nm = document.createElement('span');
      nm.className = 'provider-pick-name';
      nm.textContent = p.short_label || p.label || p.id;
      const sub = document.createElement('span');
      sub.className = 'provider-pick-sub';
      const cnt = Array.isArray(p.accounts) ? p.accounts.length : 0;
      sub.textContent = cnt > 0 ? t('add.activeCount', { count: cnt }) : t('add.oauthSignIn');
      tile.append(nm, sub);
      tile.addEventListener('click', () => {
        settingsState.selectedOAuthProvider = p.id;
        for (const el of els.addAccountProviderGrid.querySelectorAll('.provider-pick-tile')) {
          el.classList.remove('selected');
          el.setAttribute('aria-pressed', 'false');
        }
        tile.classList.add('selected');
        tile.setAttribute('aria-pressed', 'true');
        updateAddAccountModeOptions(p.id);
      });
      els.addAccountProviderGrid.appendChild(tile);
    }
  }

  function openAddAccountModal() {
    if (!els.addAccountModal) return;
    if (els.newAccountName) els.newAccountName.value = '';
    renderAddAccountProviderGrid();
    updateAddAccountModeOptions(settingsState.selectedOAuthProvider);
    openDialog(els.addAccountModal, closeAddAccountModal);
    els.addAccountModal.classList.remove('hidden');
    if (els.newAccountName) els.newAccountName.focus();
  }

  function closeAddAccountModal() {
    if (els.addAccountModal) els.addAccountModal.classList.add('hidden');
    releaseDialog(els.addAccountModal);
  }

  function updateAddApiExtraFields() {
    if (!els.newApiProvider || !els.newApiExtraFields) return;
    const catalog = (settingsState.data && settingsState.data.api_catalog) || [];
    const spec = catalog.find((p) => p.id === els.newApiProvider.value);
    const needsUrl = Boolean(spec && spec.needs_url);
    const needsModels = Boolean(spec && spec.needs_models);
    els.newApiExtraFields.classList.toggle('hidden', !needsUrl && !needsModels);
    if (els.newApiModelsWrap) {
      els.newApiModelsWrap.classList.toggle('hidden', !needsModels);
    }
    if (els.newApiKey) {
      els.newApiKey.placeholder = settingsState.editingApiEntryId
        ? t('api.keyKeep')
        : t('api.keyPlaceholder');
    }
  }

  function apiProviderText(p) {
    const name = p.id === 'custom' ? t('api.customProvider') : p.label;
    const price = priceText(p);
    return price ? `${name} [${price}]` : name;
  }

  function relabelAddApiModal() {
    const catalog = (settingsState.data && settingsState.data.api_catalog) || [];
    for (const opt of els.newApiProvider.options) {
      const spec = catalog.find((p) => p.id === opt.value);
      if (spec) opt.textContent = apiProviderText(spec);
    }
    const editing = settingsState.editingApiEntry;
    if (els.addApiTitle) {
      els.addApiTitle.textContent = editing ? t('api.editTitle', { name: editing.label }) : t('api.addTitle');
    }
    if (els.btnSubmitAddApi) els.btnSubmitAddApi.textContent = editing ? t('common.save') : t('common.add');
    if (els.btnToggleNewApiKey && els.newApiKey) {
      els.btnToggleNewApiKey.textContent = els.newApiKey.type === 'text' ? t('common.hide') : t('common.show');
    }
    updateAddApiExtraFields();
  }

  function openAddApiModal(editEntry = null) {
    if (!els.addApiModal || !els.newApiProvider) return;
    const catalog = (settingsState.data && settingsState.data.api_catalog) || [];
    els.newApiProvider.replaceChildren();
    for (const p of catalog) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = apiProviderText(p);
      els.newApiProvider.appendChild(opt);
    }

    if (editEntry) {
      settingsState.editingApiEntryId = editEntry.entry_id || '';
      settingsState.editingApiEntry = editEntry;
      els.newApiProvider.value = editEntry.provider_id || catalog[0]?.id || '';
      els.newApiProvider.disabled = true;
      if (els.newApiLabel) els.newApiLabel.value = editEntry.custom_label || '';
      if (els.newApiKey) {
        els.newApiKey.value = '';
        els.newApiKey.type = 'password';
      }
      if (els.newApiUrl) els.newApiUrl.value = editEntry.base_url || '';
      if (els.newApiModels) els.newApiModels.value = Array.isArray(editEntry.models) ? editEntry.models.join(', ') : '';
    } else {
      settingsState.editingApiEntryId = '';
      settingsState.editingApiEntry = null;
      els.newApiProvider.disabled = false;
      els.newApiProvider.value = catalog.find((p) => p.id === 'deepseek')?.id || catalog[0]?.id || '';
      if (els.newApiLabel) els.newApiLabel.value = '';
      if (els.newApiKey) {
        els.newApiKey.value = '';
        els.newApiKey.type = 'password';
      }
      if (els.newApiUrl) els.newApiUrl.value = '';
      if (els.newApiModels) els.newApiModels.value = '';
    }
    relabelAddApiModal();
    openDialog(els.addApiModal, closeAddApiModal);
    els.addApiModal.classList.remove('hidden');
    els.newApiKey?.focus();
  }

  function closeAddApiModal() {
    if (els.addApiModal) els.addApiModal.classList.add('hidden');
    releaseDialog(els.addApiModal);
    settingsState.editingApiEntryId = '';
  }

  function applySettingsPayload(payload) {
    if (!payload) return;
    settingsState.data = payload;
    const flatAccounts = Array.isArray(payload.accounts)
      ? payload.accounts
      : (payload.oauth_providers || []).flatMap((p) => p.accounts || []);
    renderConnectedAccounts(flatAccounts);
    renderConfiguredApis(payload.configured_apis || []);
    renderLiveModelsStrip(payload.live_cliproxy_models || []);
    renderOAuthJobBanner(payload.oauth_job || null);
    renderClaudeAppMode(payload.claude_app_mode || null);

    const job = payload.oauth_job;
    if (job && (job.status === 'starting' || job.status === 'waiting')) {
      startOAuthPolling();
    } else {
      stopOAuthPolling();
    }
  }

  async function loadSettingsProviders() {
    try {
      const payload = await apiFetch('/api/settings/providers');
      applySettingsPayload(payload);
    } catch (err) {
      showToast(t('settings.loadFailed', { error: err.message }), 'error');
    }
  }

  async function pollOAuthStatus() {
    if (!settingsState.open) {
      stopOAuthPolling();
      return;
    }
    try {
      const payload = await apiFetch('/api/settings/oauth/status');
      const job = payload.oauth_job || null;
      renderOAuthJobBanner(job);
      renderLiveModelsStrip(payload.live_cliproxy_models || []);
      const jobKey = job ? `${job.job_id}:${job.status}` : '';
      if (job && (job.status === 'success' || job.status === 'error' || job.status === 'cancelled')) {
        stopOAuthPolling();
        if (jobKey && jobKey !== settingsState.lastJobKey) {
          settingsState.lastJobKey = jobKey;
          if (job.status === 'success') {
            showToast(t('oauth.successToast', { name: job.account_name || job.provider_label || job.provider }), 'success');
          } else if (job.status === 'error') {
            showToast(t('oauth.errorToast', { error: job.error || t('common.unknownError') }), 'error');
          }
          await loadSettingsProviders();
          refreshPool({ silent: true });
        }
      }
    } catch {
    }
  }

  async function startOAuthLogin(provider, mode, accountName = '') {
    try {
      const res = await apiFetch('/api/settings/oauth/start', {
        method: 'POST',
        body: JSON.stringify({ provider, mode, account_name: accountName }),
      });
      settingsState.lastJobKey = '';
      renderOAuthJobBanner(res.oauth_job);
      startOAuthPolling();
      if (res.oauth_job && res.oauth_job.auth_url) {
        showToast(
          mode === 'no_browser'
            ? t('oauth.linkReady')
            : t('oauth.pageOpened'),
          'info',
          3200
        );
      }
    } catch (err) {
      showToast(t('oauth.startFailed', { error: err.message }), 'error');
    }
  }

  async function submitAddAccount(e) {
    e.preventDefault();
    const provider = settingsState.selectedOAuthProvider || 'claude';
    const mode = els.newAccountMode ? els.newAccountMode.value : 'browser';
    const name = els.newAccountName ? els.newAccountName.value.trim() : '';
    closeAddAccountModal();
    await startOAuthLogin(provider, mode, name);
  }

  async function cancelOAuthLogin() {
    try {
      const res = await apiFetch('/api/settings/oauth/cancel', { method: 'POST', body: '{}' });
      stopOAuthPolling();
      renderOAuthJobBanner(res.oauth_job);
      showToast(t('oauth.cancelled'), 'info');
    } catch (err) {
      showToast(t('oauth.cancelFailed', { error: err.message }), 'error');
    }
  }

  async function renameOAuthAccount(acc) {
    const next = window.prompt(t('accounts.renamePrompt'), acc.custom_name || acc.display_name || '');
    if (next === null) return;
    try {
      const payload = await apiFetch('/api/settings/oauth/rename', {
        method: 'POST',
        body: JSON.stringify({ filename: acc.filename, name: next.trim() }),
      });
      applySettingsPayload(payload);
      showToast(t('accounts.renamed'), 'success');
    } catch (err) {
      showToast(t('accounts.renameFailed', { error: err.message }), 'error');
    }
  }

  async function deleteOAuthAccount(filename, label, opts = {}) {
    const skipConfirm = Boolean(opts.skipConfirm);
    if (!skipConfirm) {
      const ok = window.confirm(t('accounts.deleteConfirm', { name: label || filename }));
      if (!ok) return false;
    }
    try {
      const payload = await apiFetch('/api/settings/oauth/delete', {
        method: 'POST',
        body: JSON.stringify({ filename }),
      });
      applySettingsPayload(payload);
      refreshPool({ silent: true });
      if (!opts.silentToast) {
        showToast(t('accounts.disconnected', { name: label || filename }), 'success');
      }
      return true;
    } catch (err) {
      showToast(t('accounts.disconnectFailed', { error: err.message }), 'error');
      return false;
    }
  }

  async function switchOAuthAccount(filename, provider, mode, customName = '') {
    const removed = await deleteOAuthAccount(filename, customName || filename, { skipConfirm: false, silentToast: true });
    if (!removed) return;
    showToast(t('accounts.switching'), 'info', 2200);
    await startOAuthLogin(provider, mode, customName);
  }

  async function submitAddApi(e) {
    e.preventDefault();
    if (settingsState.saving) return;
    const providerId = els.newApiProvider ? els.newApiProvider.value : '';
    const apiKey = els.newApiKey ? els.newApiKey.value.trim() : '';
    const label = els.newApiLabel ? els.newApiLabel.value.trim() : '';
    const baseUrl = els.newApiUrl ? els.newApiUrl.value.trim() : '';
    const models = els.newApiModels ? els.newApiModels.value.trim() : '';
    const entryId = settingsState.editingApiEntryId || '';

    settingsState.saving = true;
    if (els.btnSubmitAddApi) els.btnSubmitAddApi.disabled = true;
    try {
      const payload = await apiFetch('/api/settings/api-providers/add', {
        method: 'POST',
        body: JSON.stringify({
          provider_id: providerId,
          api_key: apiKey,
          label,
          base_url: baseUrl,
          models,
          entry_id: entryId,
        }),
      });
      closeAddApiModal();
      applySettingsPayload(payload);
      refreshPool({ silent: true });
      showToast(t('api.saved'), 'success');
    } catch (err) {
      showToast(t('save.failed', { error: err.message }), 'error');
    } finally {
      settingsState.saving = false;
      if (els.btnSubmitAddApi) els.btnSubmitAddApi.disabled = false;
    }
  }

  async function deleteApiProvider(api) {
    const ok = window.confirm(t('api.deleteConfirm', { name: api.custom_label || api.label }));
    if (!ok) return;
    try {
      const payload = await apiFetch('/api/settings/api-providers/delete', {
        method: 'POST',
        body: JSON.stringify({
          provider_id: api.provider_id,
          entry_id: api.entry_id,
        }),
      });
      applySettingsPayload(payload);
      refreshPool({ silent: true });
      showToast(t('api.deleted', { name: api.custom_label || api.label }), 'success');
    } catch (err) {
      showToast(t('api.deleteFailed', { error: err.message }), 'error');
    }
  }

  async function syncCcrFromSettings() {
    if (settingsState.syncing) return;
    settingsState.syncing = true;
    if (els.btnSettingsSync) {
      els.btnSettingsSync.disabled = true;
      els.btnSettingsSync.textContent = t('sync.busy');
    }
    try {
      const payload = await apiFetch('/api/settings/sync', { method: 'POST', body: '{}' });
      applySettingsPayload(payload);
      refreshPool({ silent: true });
      showToast(
        payload.sync && payload.sync.ccr_restarted
          ? t('sync.restarted')
          : t('sync.done'),
        'success'
      );
    } catch (err) {
      showToast(t('sync.failed', { error: err.message }), 'error');
    } finally {
      settingsState.syncing = false;
      if (els.btnSettingsSync) {
        els.btnSettingsSync.disabled = false;
        els.btnSettingsSync.textContent = t('sync.button');
      }
    }
  }

  function bindEvents() {
    for (const btn of els.tabBtns) {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    }

    for (const btn of els.modeBtns) {
      btn.addEventListener('click', () => setVisualMode(btn.dataset.visualMode, { persist: true }));
    }

    if (els.btnClaw3dStart) {
      els.btnClaw3dStart.addEventListener('click', () => startClaw3d(true));
    }
    if (els.btnClaw3dSwitch2d) {
      els.btnClaw3dSwitch2d.addEventListener('click', () => setVisualMode('office2d', { persist: true }));
    }
    if (els.btnClaw3dReload) {
      els.btnClaw3dReload.addEventListener('click', reloadClaw3d);
    }
    if (els.iframeClaw3d) {
      els.iframeClaw3d.addEventListener('load', () => {
        if (state.claw3dLoaded && state.selectedAgentId) {
          postFocusAgentToClaw3d(state.selectedAgentId);
        }
      });
    }

    window.addEventListener('message', (e) => {
      if (!e || !e.data || typeof e.data !== 'object') return;
      if (e.data.type !== 'mc:select_agent' || !e.data.agentId) return;
      const fromIframe = els.iframeClaw3d && e.source === els.iframeClaw3d.contentWindow;
      const originMatches = !e.origin
        || e.origin === state.claw3dOrigin
        || e.origin === `http://127.0.0.1:${state.claw3dPort}`
        || e.origin === `http://localhost:${state.claw3dPort}`;
      if (!fromIframe && !originMatches) return;
      selectAgent(String(e.data.agentId), { fromClaw3d: true });
    });

    for (const btn of els.dockTabs) {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.dock;
        els.dockPanel.dataset.dockMode = mode;
        for (const t of els.dockTabs) {
          const active = t === btn;
          t.classList.toggle('active', active);
          t.setAttribute('aria-selected', active ? 'true' : 'false');
          t.tabIndex = active ? 0 : -1;
        }
      });
    }

    els.projectForm.addEventListener('submit', (e) => {
      e.preventDefault();
      setProjectPath(els.projectInput.value);
    });

    els.btnDemoStart.addEventListener('click', startDemo);
    els.btnEmptyDemo.addEventListener('click', startDemo);
    els.btnDemoStop.addEventListener('click', stopDemo);
    if (els.btnClearSession) {
      els.btnClearSession.addEventListener('click', clearSession);
    }

    els.btnRefreshPool.addEventListener('click', () => refreshPool());
    els.btnRefreshWorktrees.addEventListener('click', refreshWorktrees);

    els.btnNewAgent.addEventListener('click', openNewAgentModal);
    els.btnEmptyNew.addEventListener('click', openNewAgentModal);
    els.btnDesignerSpawn.addEventListener('click', openNewAgentModal);
    els.btnCloseModal.addEventListener('click', closeNewAgentModal);
    els.btnCancelModal.addEventListener('click', closeNewAgentModal);
    els.agentModal.addEventListener('click', (e) => {
      if (e.target === els.agentModal) closeNewAgentModal();
    });
    els.agentForm.addEventListener('submit', submitNewAgent);

    els.btnDesignerReload.addEventListener('click', () => {
      els.iframeDesigner.setAttribute('src', `/designer?t=${Date.now()}`);
    });
    if (els.btnDeployTeamToggle) {
      els.btnDeployTeamToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleTeamPresetMenu();
      });
    }
    document.addEventListener('click', (e) => {
      if (els.teamPresetDropdown && !els.teamPresetDropdown.contains(e.target)) {
        toggleTeamPresetMenu(false);
      }
    });

    if (els.quickPromptForm) {
      els.quickPromptForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!state.selectedAgentId) return;
        const text = els.quickPromptInput.value.trim();
        if (!text) return;
        const ok = await sendPrompt(state.selectedAgentId, text);
        if (ok) {
          els.quickPromptInput.value = '';
        }
      });
    }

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

    for (const stopBtn of [els.chatStopBtn, els.quickPromptStop]) {
      if (stopBtn) stopBtn.addEventListener('click', () => stopAgent(state.selectedAgentId));
    }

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

    if (els.btnOpenSettings) {
      els.btnOpenSettings.addEventListener('click', () => openSettingsModal('oauth'));
    }
    if (els.btnPoolSettings) {
      els.btnPoolSettings.addEventListener('click', () => openSettingsModal('oauth'));
    }
    if (els.btnCloseSettings) {
      els.btnCloseSettings.addEventListener('click', closeSettingsModal);
    }
    if (els.btnCloseSettingsFooter) {
      els.btnCloseSettingsFooter.addEventListener('click', closeSettingsModal);
    }
    if (els.settingsModal) {
      els.settingsModal.addEventListener('click', (e) => {
        if (e.target === els.settingsModal) closeSettingsModal();
      });
    }
    for (const btn of els.settingsTabs) {
      btn.addEventListener('click', () => switchSettingsTab(btn.dataset.settingsTab));
    }
    if (els.btnOAuthCancel) {
      els.btnOAuthCancel.addEventListener('click', cancelOAuthLogin);
    }
    if (els.btnCopyDeviceCode) {
      els.btnCopyDeviceCode.addEventListener('click', () => {
        copyText(els.oauthDeviceCode.textContent, t('copy.deviceCode'));
      });
    }
    if (els.btnCopyAuthUrl) {
      els.btnCopyAuthUrl.addEventListener('click', () => {
        copyText(els.oauthAuthLink.href, t('copy.link'));
      });
    }
    if (els.btnOpenAddAccount) {
      els.btnOpenAddAccount.addEventListener('click', openAddAccountModal);
    }
    if (els.btnCloseAddAccount) {
      els.btnCloseAddAccount.addEventListener('click', closeAddAccountModal);
    }
    if (els.btnCancelAddAccount) {
      els.btnCancelAddAccount.addEventListener('click', closeAddAccountModal);
    }
    if (els.addAccountModal) {
      els.addAccountModal.addEventListener('click', (e) => {
        if (e.target === els.addAccountModal) closeAddAccountModal();
      });
    }
    if (els.addAccountForm) {
      els.addAccountForm.addEventListener('submit', submitAddAccount);
    }
    if (els.btnOpenAddApi) {
      els.btnOpenAddApi.addEventListener('click', () => openAddApiModal(null));
    }
    if (els.btnCloseAddApi) {
      els.btnCloseAddApi.addEventListener('click', closeAddApiModal);
    }
    if (els.btnCancelAddApi) {
      els.btnCancelAddApi.addEventListener('click', closeAddApiModal);
    }
    if (els.addApiModal) {
      els.addApiModal.addEventListener('click', (e) => {
        if (e.target === els.addApiModal) closeAddApiModal();
      });
    }
    if (els.newApiProvider) {
      els.newApiProvider.addEventListener('change', updateAddApiExtraFields);
    }
    if (els.btnToggleNewApiKey && els.newApiKey) {
      els.btnToggleNewApiKey.addEventListener('click', () => {
        const showing = els.newApiKey.type === 'text';
        els.newApiKey.type = showing ? 'password' : 'text';
        els.btnToggleNewApiKey.textContent = showing ? t('common.show') : t('common.hide');
      });
    }
    if (els.addApiForm) {
      els.addApiForm.addEventListener('submit', submitAddApi);
    }
    if (els.btnRefreshUsage) {
      els.btnRefreshUsage.addEventListener('click', () => loadSettingsUsage(true));
    }
    if (els.btnSettingsSync) {
      els.btnSettingsSync.addEventListener('click', syncCcrFromSettings);
    }
    if (els.btnClaudeModeNative) {
      els.btnClaudeModeNative.addEventListener('click', () => switchClaudeAppMode('native'));
    }
    if (els.btnClaudeModeCcr) {
      els.btnClaudeModeCcr.addEventListener('click', () => switchClaudeAppMode('ccr_3p'));
    }
    if (els.settingsRoutingForm) {
      els.settingsRoutingForm.addEventListener('submit', saveGlobalRouting);
    }
    if (els.btnCloseAgentModel) {
      els.btnCloseAgentModel.addEventListener('click', closeAgentModelModal);
    }
    if (els.btnCancelAgentModel) {
      els.btnCancelAgentModel.addEventListener('click', closeAgentModelModal);
    }
    if (els.agentModelModal) {
      els.agentModelModal.addEventListener('click', (e) => {
        if (e.target === els.agentModelModal) closeAgentModelModal();
      });
    }
    if (els.agentModelForm) {
      els.agentModelForm.addEventListener('submit', submitAgentModelConfig);
    }

    for (const list of document.querySelectorAll('[role="tablist"]')) bindTabKeys(list);

    window.addEventListener('keydown', (e) => {
      if (handleDialogKey(e)) return;
      if (e.key === 'Escape') {
        if (state.visualMode === 'loom' && state.activeTab === 'mission') loom?.resetCamera();
        toggleTeamPresetMenu(false);
        return;
      }

      const tag = (document.activeElement && document.activeElement.tagName) || '';
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.key === '1') { e.preventDefault(); switchTab('mission'); setVisualMode('normal', { persist: true }); }
        if (e.key === '2') { e.preventDefault(); switchTab('mission'); setVisualMode('office3d', { persist: true }); }
        if (e.key === '4') { e.preventDefault(); switchTab('mission'); setVisualMode('loom'); }
        if (e.key === '3') { e.preventDefault(); switchTab('mission'); setVisualMode('office2d', { persist: true }); }
        if (e.key === '5') { e.preventDefault(); switchTab('mission'); setVisualMode('views', { persist: true }); }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && !typing) {
        if (e.key === '1') { e.preventDefault(); switchTab('mission'); }
        if (e.key === '2') { e.preventDefault(); switchTab('designer'); }
      }
    });

    window.addEventListener('resize', scheduleConnectors);
    if (typeof ResizeObserver !== 'undefined') {
      let poolWidth = 0;
      new ResizeObserver(([entry]) => {
        const width = Math.round(entry.contentRect.width);
        if (width === poolWidth) return;
        poolWidth = width;
        window.requestAnimationFrame(renderPool);
      }).observe(els.poolPills);
    }
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(scheduleConnectors);
      ro.observe(els.treeCanvas);
      ro.observe(els.treeViewport);
    }
  }

  const reportedMessages = new Set();
  let reportDialog = null;

  function makeEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  }

  function buildReportButton(agentId, messageId) {
    const done = reportedMessages.has(messageId);
    const btn = makeEl('button', 'btn btn-secondary btn-xs report-btn', done ? t('report.done') : t('report.button'));
    btn.type = 'button';
    btn.disabled = done;
    btn.addEventListener('click', () => openReportDialog(agentId, messageId));
    return btn;
  }

  async function openReportDialog(agentId, messageId) {
    const ids = { agent_id: agentId, message_id: messageId };
    const post = (path, body) => apiFetch(path, { method: 'POST', body: JSON.stringify(body) });
    let preview;
    try {
      preview = await post('/api/report/preview', ids);
    } catch (err) {
      showToast(t('report.buildFailed', { error: err.message }), 'error');
      return;
    }

    closeReportDialog();
    const backdrop = makeEl('div', 'modal-backdrop');
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    const card = makeEl('div', 'modal-card report-card');
    const text = makeEl('pre', 'report-preview', preview.report);
    const note = makeEl('textarea', 'report-note');
    note.maxLength = 500;
    const status = makeEl('div', 'settings-section-sub');
    status.setAttribute('role', 'status');
    const heading = makeEl('h2');
    heading.id = 'report-dialog-title';
    backdrop.setAttribute('aria-labelledby', heading.id);
    const send = makeEl('button', 'btn btn-primary btn-sm');
    const copy = makeEl('button', 'btn btn-secondary btn-sm');
    const close = makeEl('button', 'btn btn-ghost btn-sm');
    for (const b of [send, copy, close]) b.type = 'button';
    const actions = makeEl('div', 'update-actions');
    actions.append(send, copy, close);
    card.append(heading, text, note, status, actions);
    backdrop.appendChild(card);

    let statusText = () => t(preview.configured ? 'report.privacy' : 'report.noTarget');
    const relabel = () => {
      heading.textContent = t('report.title');
      note.placeholder = t('report.notePlaceholder');
      note.setAttribute('aria-label', t('report.notePlaceholder'));
      send.textContent = t('common.send');
      copy.textContent = t('report.copy');
      close.textContent = t('common.close');
      status.textContent = statusText();
    };
    relabel();
    reportDialog = { backdrop, relabel };

    close.addEventListener('click', closeReportDialog);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeReportDialog();
    });
    copy.addEventListener('click', () => {
      const extra = note.value.trim() ? `\n\n${t('report.note')}\n${note.value.trim()}` : '';
      copyText(preview.report + extra, t('report.copied'));
    });
    send.addEventListener('click', async () => {
      send.disabled = true;
      try {
        const res = await post('/api/report/send', { ...ids, note: note.value });
        if (!res.ok) throw new Error(res.error);
        statusText = () => res.message;
        status.textContent = statusText();
        if (res.delivered) {
          reportedMessages.add(messageId);
          renderChatMessages();
          showToast(res.message, 'success');
          closeReportDialog();
        }
      } catch (err) {
        statusText = () => t('report.error', { error: err.message });
        status.textContent = statusText();
        send.disabled = false;
      }
    });
    openDialog(backdrop, closeReportDialog);
    document.body.appendChild(backdrop);
    note.focus();
  }

  function closeReportDialog() {
    if (!reportDialog) return;
    const { backdrop } = reportDialog;
    reportDialog = null;
    backdrop.remove();
    releaseDialog(backdrop);
  }

  let githubTimer = 0;
  let loggedClientErrors = 0;

  function logClientError(message) {
    if (loggedClientErrors >= 50) return;
    loggedClientErrors += 1;
    fetch('/api/log/client', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
    }).catch(() => {});
  }

  window.addEventListener('error', (e) => logClientError(`${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener('unhandledrejection', (e) => logClientError(`Unhandled: ${e.reason && (e.reason.stack || e.reason)}`));

  function removeGithubGate() {
    const gate = byId('github-gate');
    if (!gate) return;
    gate.remove();
    releaseDialog(gate);
  }

  function renderGithub(data) {
    let gate = byId('github-gate');
    const locked = data.required && !data.logged_in && !byId('onboarding');
    byId('github-account').textContent = data.logged_in
      ? t('github.signedIn', { login: data.login })
      : t(data.required ? 'github.signedOut' : 'github.notSetUp');
    byId('btn-github-logout').classList.toggle('hidden', !data.logged_in);
    if (!locked) {
      removeGithubGate();
      return;
    }
    if (!gate) {
      gate = makeEl('div', 'modal-backdrop github-gate');
      gate.id = 'github-gate';
      gate.setAttribute('role', 'dialog');
      gate.setAttribute('aria-modal', 'true');
      const card = makeEl('div', 'modal-card report-card');
      const code = makeEl('code', 'github-code');
      const link = makeEl('a', 'oauth-auth-link', t('github.openPage'));
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      const button = makeEl('button', 'btn btn-primary', t('github.signInButton'));
      button.type = 'button';
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          renderGithub(await apiFetch('/api/github/login', { method: 'POST', body: '{}' }));
        } catch (err) {
          showToast(t('github.signInError', { error: err.message }), 'error');
          button.disabled = false;
        }
      });
      const heading = makeEl('h2', '', t('github.gateTitle'));
      heading.id = 'github-gate-title';
      gate.setAttribute('aria-labelledby', heading.id);
      card.append(
        heading,
        makeEl('p', '', t('github.gateText')),
        button, code, link, makeEl('div', 'settings-section-sub'),
      );
      gate.appendChild(card);
      openDialog(gate);
      document.body.appendChild(gate);
      button.focus();
    }
    const card = gate.firstChild;
    const waiting = data.state === 'waiting';
    card.querySelector('button').disabled = waiting;
    const code = card.querySelector('code');
    code.textContent = data.user_code || '';
    code.classList.toggle('hidden', !waiting);
    const link = card.querySelector('a');
    link.href = data.verify_url;
    link.classList.toggle('hidden', !waiting);
    card.lastChild.textContent = data.message || '';
  }

  async function loadGithubStatus() {
    window.clearTimeout(githubTimer);
    let delay = 3000;
    try {
      const data = await apiFetch('/api/github/status');
      renderGithub(data);
      if (data.logged_in || !data.required) delay = 30000;
    } catch {
    }
    githubTimer = window.setTimeout(loadGithubStatus, delay);
  }

  function initGithub() {
    byId('btn-github-logout').addEventListener('click', async () => {
      await apiFetch('/api/github/logout', { method: 'POST', body: '{}' });
      closeSettingsModal();
      loadGithubStatus();
    });
    byId('btn-open-logs').addEventListener('click', () => apiFetch('/api/log/open', { method: 'POST', body: '{}' }));
    loadGithubStatus();
  }

  const wizard = { step: 0, data: {}, timer: 0, busy: false };

  const post = (path, body = {}) => apiFetch(path, { method: 'POST', body: JSON.stringify(body) });

  function wizardButton(label, onClick, style = 'btn-secondary', key = label) {
    const button = makeEl('button', `btn ${style} btn-sm`, label);
    button.type = 'button';
    button.dataset.focusKey = key;
    button.addEventListener('click', async () => {
      wizard.focusKey = button.dataset.focusKey;
      button.disabled = true;
      try {
        await onClick();
      } catch (err) {
        showToast(t('wizard.failed', { error: err.message }), 'error');
      }
      button.disabled = false;
      await refreshWizard(true);
    });
    return button;
  }

  function wizardRow(title, detail, done, action) {
    const row = makeEl('div', `wizard-row ${done ? 'is-done' : 'is-pending'}`);
    const text = makeEl('div', 'wizard-row-text');
    const mark = makeEl('b', 'wizard-row-mark', done ? '✓' : '○');
    mark.setAttribute('aria-hidden', 'true');
    const name = makeEl('strong');
    name.append(mark, ` ${title} `, makeEl('em', 'sr-only', t(done ? 'wizard.stateDone' : 'wizard.stateTodo')));
    text.append(name, makeEl('span', '', detail));
    row.appendChild(text);
    if (action) {
      action.dataset.focusKey = `${title}:${action.dataset.focusKey}`;
      row.appendChild(action);
    }
    return row;
  }

  const missingPrograms = () => wizard.data.setup.components.filter((c) => !c.installed);

  async function installAllMissing() {
    for (const component of missingPrograms()) {
      const res = await post('/api/onboarding/install', { component: component.id });
      if (!res.ok) throw new Error(res.error);
      for (;;) {
        await new Promise((resolve) => window.setTimeout(resolve, 2000));
        await refreshWizard();
        const { job } = wizard.data.setup;
        if (job.error) throw new Error(job.error);
        if (!job.running) break;
      }
    }
  }

  const WIZARD_STEPS = [
    {
      titleKey: 'wizard.welcomeTitle',
      textKey: 'wizard.welcomeText',
      body: () => {
        const field = makeEl('label', 'wizard-row');
        const select = makeEl('select', 'wizard-input lang-select');
        select.id = 'wizard-lang';
        select.dataset.focusKey = 'language';
        fillLanguageSelect(select);
        select.addEventListener('change', () => window.I18N.setLanguage(select.value));
        field.append(makeEl('strong', '', t('lang.label')), select);
        return [field];
      },
    },
    {
      titleKey: 'wizard.githubTitle',
      textKey: 'wizard.githubText',
      ready: () => !wizard.data.github.required || wizard.data.github.logged_in,
      body: () => {
        const gh = wizard.data.github;
        if (gh.logged_in) return [wizardRow(t('wizard.signedIn'), gh.login, true)];
        const nodes = [wizardRow(t('wizard.githubAccount'), gh.message || t('wizard.notSignedIn'), false,
          wizardButton(t('wizard.signIn'), () => post('/api/github/login'), 'btn-primary'))];
        if (gh.state === 'waiting') {
          const link = makeEl('a', 'oauth-auth-link', t('wizard.openGithubCode'));
          link.href = gh.verify_url;
          link.dataset.focusKey = 'github-code-link';
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          nodes.push(link, makeEl('code', 'github-code', gh.user_code));
        }
        return nodes;
      },
    },
    {
      titleKey: 'wizard.programsTitle',
      textKey: 'wizard.programsText',
      ready: () => missingPrograms().length === 0,
      body: () => {
        const { components, job } = wizard.data.setup;
        const why = (c) => (window.I18N.has(`setup.why.${c.id}`) ? t(`setup.why.${c.id}`) : c.why);
        const rows = components.map((c) => wizardRow(c.name, job.running === c.id ? t('wizard.installing') : why(c), c.installed));
        if (job.error) rows.push(makeEl('div', 'error-explain', job.error));
        if (missingPrograms().length && !wizard.busy) {
          rows.push(wizardButton(t('wizard.installMissing'), async () => {
            wizard.busy = true;
            try {
              await installAllMissing();
              await post('/api/onboarding/start-services');
            } finally {
              wizard.busy = false;
            }
          }, 'btn-primary', 'install-missing'));
        }
        return rows;
      },
    },
    {
      titleKey: 'wizard.modelTitle',
      textKey: 'wizard.modelText',
      ready: () => wizard.data.accounts + wizard.data.keys > 0,
      body: () => {
        const job = wizard.data.oauthJob || {};
        const rows = [['claude', 'Claude Pro / Max'], ['codex', 'ChatGPT / Codex'], ['antigravity', 'Google Antigravity']]
          .map(([id, label]) => wizardRow(label, t('wizard.subscription'),
            (wizard.data.providers || []).includes(id),
            wizardButton(t('wizard.login'), () => post('/api/settings/oauth/start', { provider: id, mode: 'browser' }))));
        if (job.status === 'waiting') {
          const link = makeEl('a', 'oauth-auth-link', t('wizard.browserDidNotOpen'));
          link.href = job.auth_url || '#';
          link.dataset.focusKey = 'oauth-link';
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          rows.push(link);
        }
        if (job.status === 'error') rows.push(makeEl('div', 'error-explain', job.error || t('wizard.loginFailed')));
        rows.push(wizardRow(t('wizard.apiKeys'), t('wizard.keyCount', { count: wizard.data.keys }), wizard.data.keys > 0,
          wizardButton(t('wizard.enterKey'), async () => {
            byId('onboarding').classList.add('hidden');
            openSettingsModal('apikeys');
          })));
        return rows;
      },
    },
    {
      titleKey: 'wizard.projectTitle',
      textKey: 'wizard.projectText',
      body: () => {
        const input = makeEl('input', 'wizard-input');
        input.id = 'wizard-project';
        input.dataset.focusKey = 'project-input';
        input.setAttribute('aria-label', t('wizard.projectTitle'));
        input.value = wizard.projectDraft ?? wizard.data.projectDir ?? '';
        input.addEventListener('input', () => { wizard.projectDraft = input.value; });
        return [input, wizardButton(t('wizard.setFolder'), async () => {
          const res = await post('/api/project', { path: input.value.trim() });
          showToast(t('wizard.projectSet', { path: res.project_dir }), 'success');
        }, 'btn-secondary', 'project-set')];
      },
    },
    {
      titleKey: 'wizard.doneTitle',
      textKey: 'wizard.doneText',
      body: () => wizard.data.setup.components.map((c) => wizardRow(c.name, t(c.installed ? 'wizard.ok' : 'wizard.missing'), c.installed)),
    },
  ];

  async function loadWizardData() {
    const [setup, github, providers, oauth, state] = await Promise.all([
      apiFetch('/api/onboarding/status'),
      apiFetch('/api/github/status'),
      apiFetch('/api/settings/providers'),
      apiFetch('/api/settings/oauth/status'),
      apiFetch('/api/state'),
    ]);
    const accounts = providers.accounts || [];
    wizard.data = {
      setup,
      github,
      accounts: accounts.length,
      providers: accounts.map((a) => a.provider),
      keys: (providers.configured_apis || []).length,
      oauthJob: oauth.oauth_job,
      projectDir: state.project_dir,
    };
  }

  function renderWizard() {
    const root = byId('onboarding');
    if (!root || !wizard.data.setup) return;
    const step = WIZARD_STEPS[wizard.step];
    const card = makeEl('div', 'modal-card report-card');
    const next = wizardButton(t(wizard.step === WIZARD_STEPS.length - 1 ? 'wizard.finish' : 'wizard.next'), async () => {
      if (wizard.step < WIZARD_STEPS.length - 1) {
        wizard.step += 1;
        return;
      }
      await post('/api/onboarding/start-services');
      await post('/api/onboarding/complete');
      closeWizard();
      refreshPool({ silent: true });
    }, 'btn-primary', 'next');
    next.disabled = step.ready ? !step.ready() : false;
    const actions = makeEl('div', 'update-actions');
    if (wizard.step > 0) actions.appendChild(wizardButton(t('wizard.back'), async () => { wizard.step -= 1; }, 'btn-ghost', 'back'));
    if (step.ready && !step.ready() && wizard.step !== 1) {
      actions.appendChild(wizardButton(t('wizard.skip'), async () => { wizard.step += 1; }, 'btn-secondary', 'skip'));
    }
    actions.appendChild(next);
    const heading = makeEl('h2', '', t(step.titleKey));
    heading.id = 'wizard-heading';
    heading.tabIndex = -1;
    heading.dataset.focusKey = 'heading';
    const active = document.activeElement;
    const range = root.contains(active) && active.tagName === 'INPUT' ? [active.selectionStart, active.selectionEnd] : null;
    const stepChanged = wizard.renderedStep !== wizard.step;
    if (stepChanged) wizard.focusKey = 'heading';
    else if (root.contains(active)) wizard.focusKey = active.dataset.focusKey || wizard.focusKey;
    card.append(
      makeEl('div', 'settings-section-sub', t('wizard.stepOf', { step: wizard.step + 1, total: WIZARD_STEPS.length })),
      heading,
      makeEl('p', '', t(step.textKey)),
      ...step.body(),
      actions,
    );
    root.setAttribute('aria-labelledby', heading.id);
    root.replaceChildren(card);
    wizard.renderedStep = wizard.step;
    if (topDialog()?.el !== root) return;
    const target = dialogFocusables(card).find((el) => el.dataset.focusKey === wizard.focusKey) || heading;
    target.focus({ preventScroll: !stepChanged });
    if (range && target.tagName === 'INPUT') target.setSelectionRange(...range);
  }

  let wizardSignature = '';

  async function refreshWizard(force = false) {
    if (!byId('onboarding')) return;
    await loadWizardData();
    const signature = JSON.stringify([wizard.step, wizard.busy, wizard.data.setup, wizard.data.github,
      wizard.data.accounts, wizard.data.keys, wizard.data.oauthJob && wizard.data.oauthJob.status]);
    if (force || signature !== wizardSignature) renderWizard();
    wizardSignature = signature;
  }

  function closeWizard() {
    window.clearInterval(wizard.timer);
    const root = byId('onboarding');
    if (!root) return;
    root.remove();
    releaseDialog(root);
  }

  async function openWizard() {
    closeWizard();
    wizard.step = 0;
    wizard.renderedStep = -1;
    const root = makeEl('div', 'modal-backdrop github-gate');
    root.addEventListener('focusin', (e) => {
      wizard.focusKey = e.target.dataset.focusKey || wizard.focusKey;
    });
    root.id = 'onboarding';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    document.body.appendChild(root);
    removeGithubGate();
    openDialog(root);
    await refreshWizard(true);
    wizard.timer = window.setInterval(() => refreshWizard().catch(() => {}), 3000);
  }

  async function initOnboarding() {
    byId('btn-run-setup').addEventListener('click', () => {
      closeSettingsModal();
      openWizard();
    });
    try {
      const data = await apiFetch('/api/onboarding/status');
      if (!data.completed) await openWizard();
    } catch (err) {
      showToast(t('wizard.startFailed', { error: err.message }), 'error');
    }
  }

  const updateUi = { loadedVersion: '', timer: 0, notified: '' };

  function byId(id) {
    return document.getElementById(id);
  }

  function renderUpdate(data) {
    updateUi.data = data;
    if (!updateUi.loadedVersion) updateUi.loadedVersion = data.current_version;
    if (data.current_version !== updateUi.loadedVersion) {
      window.location.reload();
      return;
    }
    const badge = byId('app-version');
    badge.textContent = `v${data.current_version}`;
    badge.classList.toggle('has-update', Boolean(data.update_available));
    byId('update-current').textContent = `v${data.current_version}`;
    byId('update-message').textContent = data.message || t('update.never');
    const checked = data.last_checked ? new Date(data.last_checked).toLocaleString(window.I18N.locale) : '—';
    byId('update-meta').textContent = t('update.meta', { time: checked, repo: data.repo, mode: data.mode });
    byId('update-auto').checked = Boolean(data.auto_update);
    const select = byId('update-interval');
    if (!select.options.length || select.dataset.lang !== window.I18N.language) {
      select.dataset.lang = window.I18N.language;
      select.replaceChildren();
      for (const hours of data.interval_choices) {
        const opt = document.createElement('option');
        opt.value = String(hours);
        opt.textContent = t('update.every', { hours });
        select.appendChild(opt);
      }
    }
    select.value = String(data.interval_hours);
    const busy = ['checking', 'installing', 'restarting'].includes(data.state);
    byId('btn-update-check').disabled = busy;
    const install = byId('btn-update-install');
    install.disabled = busy;
    install.classList.toggle('hidden', !data.update_available);
    if (data.update_available && updateUi.notified !== data.latest_version) {
      updateUi.notified = data.latest_version;
      showToast(t('update.available', { version: data.latest_version }), 'info');
    }
    window.clearTimeout(updateUi.timer);
    updateUi.timer = window.setTimeout(loadUpdateStatus, busy ? 2000 : 30000);
  }

  async function loadUpdateStatus() {
    try {
      renderUpdate(await apiFetch('/api/update/status'));
    } catch {
      window.clearTimeout(updateUi.timer);
      updateUi.timer = window.setTimeout(loadUpdateStatus, 3000);
    }
  }

  async function updateAction(path, body = {}) {
    try {
      renderUpdate(await apiFetch(path, { method: 'POST', body: JSON.stringify(body) }));
    } catch (err) {
      showToast(t('update.error', { error: err.message }), 'warning');
    }
  }

  function initUpdates() {
    byId('app-version').addEventListener('click', () => openSettingsModal('updates'));
    byId('btn-update-check').addEventListener('click', () => {
      byId('btn-update-check').disabled = true;
      byId('update-message').textContent = t('update.checking');
      updateAction('/api/update/check');
    });
    byId('btn-update-install').addEventListener('click', () => {
      byId('btn-update-install').disabled = true;
      byId('update-message').textContent = t('update.installing');
      updateAction('/api/update/install');
    });
    byId('update-auto').addEventListener('change', (e) => {
      updateAction('/api/update/settings', { auto_update: e.target.checked });
    });
    byId('update-interval').addEventListener('change', (e) => {
      updateAction('/api/update/settings', { interval_hours: Number(e.target.value) });
    });
    loadUpdateStatus();
  }

  function fillLanguageSelect(select) {
    select.replaceChildren(...window.I18N.languages.map(({ code, label }) => {
      const opt = makeEl('option', '', label);
      opt.value = code;
      opt.lang = code;
      return opt;
    }));
    select.value = window.I18N.language;
  }

  function keepValues(elements, render) {
    const present = elements.filter(Boolean);
    const values = present.map((el) => el.value);
    render();
    present.forEach((el, i) => { el.value = values[i]; });
  }

  function relabelRouteSelects(selects, emptyLabels) {
    const groups = (settingsState.catalog && settingsState.catalog.groups) || [];
    selects.forEach((select, i) => {
      if (select) populateRouteSelect(select, groups, select.value, { allowEmpty: true, emptyLabel: emptyLabels[i] });
    });
  }

  function relabelOpenViews() {
    const none = t('common.none');
    const isOpen = (el) => el && !el.classList.contains('hidden');

    renderSseLabel();
    if (els.stageModeHint) els.stageModeHint.textContent = t(VISUAL_MODE_HINTS[state.visualMode]);
    if (state.claw3dToolbar) updateClaw3dToolbar(...state.claw3dToolbar);
    if (state.claw3dOverlayBuild && isOpen(els.claw3dOverlay)) showClaw3dOverlay(state.claw3dOverlayBuild);
    renderTeamPresetMenu();
    keepValues([els.agentParentSelect], renderAll);

    if (isOpen(els.agentModal)) {
      relabelRouteSelects(
        [els.agentRoutePrimary, els.agentRouteFb1, els.agentRouteFb2, els.agentRouteFb3],
        [t('modal.defaultCcr'), none, none, none],
      );
    }
    const editing = state.agents.get(settingsState.editingAgentId);
    if (editing && isOpen(els.agentModelModal)) {
      els.agentModelModalSub.textContent = `${editing.name || editing.id} · ${editing.role || t('common.agent')}`;
      relabelRouteSelects(
        [els.agentCfgPrimary, els.agentCfgFb1, els.agentCfgFb2, els.agentCfgFb3],
        [t('modal.defaultCcr'), none, none, none],
      );
    }

    if (settingsState.data) {
      const data = settingsState.data;
      const accounts = Array.isArray(data.accounts)
        ? data.accounts
        : (data.oauth_providers || []).flatMap((p) => p.accounts || []);
      renderConnectedAccounts(accounts);
      renderConfiguredApis(data.configured_apis || []);
      renderLiveModelsStrip(settingsState.liveModels);
      renderOAuthJobBanner(settingsState.oauthJob);
      if (isOpen(els.addAccountModal)) {
        keepValues([els.newAccountMode], () => {
          renderAddAccountProviderGrid();
          updateAddAccountModeOptions(settingsState.selectedOAuthProvider);
        });
      }
      if (isOpen(els.addApiModal)) relabelAddApiModal();
    }
    renderClaudeAppMode();
    if (settingsState.catalog) {
      keepValues([
        els.routeGlobalPrimary, els.routeGlobalThink, els.routeGlobalBg,
        els.routeGlobalFb1, els.routeGlobalFb2, els.routeGlobalFb3,
      ], renderRoutingTab);
    }
    if (els.btnSaveRouting?.disabled) els.btnSaveRouting.textContent = t('routing.applying');
    if (settingsState.usageLoading && els.btnRefreshUsage) els.btnRefreshUsage.textContent = t('usage.refreshing');
    if (settingsState.syncing && els.btnSettingsSync) els.btnSettingsSync.textContent = t('sync.busy');

    if (reportDialog) reportDialog.relabel();
    if (byId('onboarding')) {
      renderWizard();
    }
    if (updateUi.data) renderUpdate(updateUi.data);
    removeGithubGate();
    loadGithubStatus();
  }

  function initLanguage() {
    const select = byId('lang-select');
    if (select) {
      fillLanguageSelect(select);
      select.addEventListener('change', () => window.I18N.setLanguage(select.value));
    }
    window.I18N.onChange(() => {
      if (select) select.value = window.I18N.language;
      relabelOpenViews();
    });
  }

  async function init() {
    initLanguage();
    renderSseLabel();
    renderTeamPresetMenu();
    bindEvents();
    initUpdates();
    initGithub();
    initOnboarding();
    mountOffice2DIfReady();
    setVisualMode(state.visualMode, { persist: false, syncLocalStorage: false });
    renderAll();

    try {
      const snapshot = await apiFetch('/api/state');
      applySnapshot(snapshot);
    } catch (err) {
      showToast(t('init.failed', { error: err.message }), 'warning');
    }

    connectSse();
    window.setTimeout(() => refreshPool({ silent: true }), 2500);
    window.setTimeout(() => refreshPool({ silent: true }), 6000);
    window.setInterval(() => refreshPool({ silent: true }), 15000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
