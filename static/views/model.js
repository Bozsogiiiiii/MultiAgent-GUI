// Pure mapping from the server snapshot to what the views draw.
// A value that was not measured stays null; the views show a dash for it.

const FAMILIES = ['opus', 'sonnet', 'haiku'];

function time(value) {
  const ms = Date.parse(value || '');
  return Number.isFinite(ms) ? ms : null;
}

function failed(agent) {
  const last = (agent.messages || []).filter((m) => m.sender !== 'user').at(-1);
  return Boolean(last && last.error);
}

function statusOf(agent, waiting) {
  if (waiting.has(agent.id) || agent.status === 'Blocked') return 'wait';
  if (agent.status === 'Running') return 'run';
  if (failed(agent)) return 'err';
  return agent.status === 'Completed' ? 'done' : 'idle';
}

function familyOf(model) {
  const name = String(model || '').toLowerCase();
  return FAMILIES.find((family) => name.includes(family)) || 'other';
}

function toAgent(agent, waiting, now) {
  const metrics = agent.metrics || {};
  const tokens = metrics.tokens ? Object.values(metrics.tokens).reduce((sum, n) => sum + n, 0) : null;
  const contextTokens = metrics.context_tokens ?? null;
  const todos = metrics.todos?.total ? metrics.todos : null;
  const started = time(metrics.started_at);
  const status = statusOf(agent, waiting);
  const ended = status === 'run' || status === 'wait' ? null : time(metrics.ended_at);
  return {
    id: agent.id,
    name: agent.name || agent.id,
    role: agent.role || '',
    parent: agent.parent_id || null,
    status,
    model: agent.model || '',
    family: familyOf(agent.model),
    route: agent.route_primary || '',
    tool: agent.last_tool || '',
    branch: agent.worktree || '',
    worktreePath: agent.worktree_path || '',
    group: agent.worktree || '',
    task: todos?.current || metrics.prompt || agent.role || '',
    ctxTokens: contextTokens,
    ctx: contextTokens !== null && metrics.context_window
      ? Math.min(100, Math.round((contextTokens / metrics.context_window) * 100)) : null,
    progress: todos ? Math.round((todos.done / todos.total) * 100) : null,
    todos,
    tokens,
    cost: metrics.cost_usd ?? null,
    elapsed: started === null || (ended === null && status !== 'run' && status !== 'wait')
      ? null : Math.max(0, (ended ?? now) - started),
    files: metrics.files || [],
    messages: agent.messages || [],
    running: Boolean(agent.run_active),
    simulated: Boolean(agent.simulated),
  };
}

function toFile(file, agentId) {
  const name = String(file.path).split(/[\\/]/).pop();
  const dot = name.lastIndexOf('.');
  return {
    path: file.path,
    name,
    type: dot > 0 ? name.slice(dot + 1).toUpperCase().slice(0, 4) : '',
    agent: agentId,
    tool: file.tool,
    at: file.at,
  };
}

// The views draw one tree: the lead comes first, and an agent without a known
// parent hangs from it.
function toTree(agents) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const lead = byId.get('pm') || agents.find((a) => !byId.has(a.parent)) || agents[0];
  if (!lead) return { lead: null, agents: [] };
  lead.parent = null;
  lead.attached = false;
  for (const agent of agents) {
    if (agent === lead) continue;
    const seen = new Set([agent.id]);
    let next = byId.get(agent.parent);
    while (next && !seen.has(next.id) && next !== lead) {
      seen.add(next.id);
      next = byId.get(next.parent);
    }
    // Hung under the lead only to draw one tree; nobody reported that relation.
    agent.attached = next !== lead;
    if (agent.attached) agent.parent = lead.id;
  }
  return { lead: lead.id, agents: [lead, ...agents.filter((a) => a !== lead)] };
}

export function toView(snapshot, now = Date.now()) {
  const perms = (snapshot.permissions || []).filter((p) => p.status === 'pending');
  const waiting = new Set(perms.map((p) => p.agent_id));
  const { lead, agents } = toTree((snapshot.agents || []).map((a) => toAgent(a, waiting, now)));
  const files = agents.flatMap((a) => a.files.map((f) => toFile(f, a.id)))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return {
    lead,
    agents,
    files,
    perms: perms.map((p) => ({
      id: p.request_id,
      agent: p.agent_id,
      tool: p.tool_name || p.tool || '',
      detail: p.summary || '',
    })),
    // The server lists the newest activity first; the views append at the end.
    feed: (snapshot.activities || []).slice(0, 60).reverse()
      .map((a) => ({ time: a.ts, agent: a.agent_id, type: a.type, text: a.message })),
    selected: snapshot.selectedAgentId,
    projectDir: snapshot.projectDir || '',
  };
}
