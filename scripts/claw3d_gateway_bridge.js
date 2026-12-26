"use strict";

/**
 * Mission Control <-> Claw3D Gateway Bridge
 *
 * Speaks Claw3D's WebSocket gateway protocol v3 on ws://127.0.0.1:18789,
 * mirrors live Mission Control agents/chat/permissions over SSE, and routes
 * Claw3D chat.send messages to real OpenAI-compatible providers configured in
 * .env and configs/ccr-config.json (with fallback to Mission Control /api/prompt).
 *
 * Zero extra npm packages required: resolves `ws` from vendor/claw3d/node_modules/ws.
 */

const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const https = require("node:https");
const { randomUUID } = require("node:crypto");
const { WebSocketServer } = require(
  path.join(__dirname, "..", "vendor", "claw3d", "node_modules", "ws")
);

const REPO_ROOT = path.resolve(__dirname, "..");
const ENV_PATH = path.join(REPO_ROOT, ".env");
const CCR_CONFIG_PATH = path.join(REPO_ROOT, "configs", "ccr-config.json");

function loadDotEnv(filePath) {
  try {
    if (!fs.existsSync(filePath)) return;
    const raw = fs.readFileSync(filePath, "utf8");
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const cleaned = line.startsWith("export ") ? line.slice(7).trim() : line;
      const eqIdx = cleaned.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = cleaned.slice(0, eqIdx).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      if (process.env[key] !== undefined && process.env[key] !== "") continue;
      let val = cleaned.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
        (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
      ) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
  } catch (err) {
    console.warn("[mc-bridge] Could not load .env:", err instanceof Error ? err.message : String(err));
  }
}

loadDotEnv(ENV_PATH);

const BRIDGE_PORT = parseInt(process.env.CLAW3D_BRIDGE_PORT || "18789", 10);
const MISSION_CONTROL_URL = (process.env.MISSION_CONTROL_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");
const MAIN_KEY = "main";
const SSE_RECONNECT_MS = 2000;
const LLM_TIMEOUT_MS = 20000;

const DEFAULT_FALLBACK_AGENT = {
  id: "pm",
  name: "Project Manager",
  role: "Lead Orchestrator",
  model: "claude-sonnet-4-5",
  provider: "Mission Control",
  status: "Waiting",
  worktree: "main",
  worktree_path: REPO_ROOT,
  last_tool: null,
  messages: [],
};

const DEFAULT_LLM_CHAIN = [
  {
    provider: "cerebras",
    model: "qwen-3.8-27b",
    url: "https://api.cerebras.ai/v1/chat/completions",
    envKey: "CEREBRAS_API_KEY",
  },
  {
    provider: "groq",
    model: "qwen/qwen3.8-27b",
    url: "https://api.groq.com/openai/v1/chat/completions",
    envKey: "GROQ_API_KEY",
  },
  {
    provider: "gemini",
    model: "gemini-3.5-flash-lite",
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    envKey: "GEMINI_API_KEY",
  },
  {
    provider: "github_models",
    model: "openai/gpt-4.1-mini",
    url: "https://models.github.ai/inference/chat/completions",
    envKey: "GITHUB_MODELS_API_KEY",
  },
  {
    provider: "opencode_go",
    model: "deepseek-v4.1-flash",
    url: "https://opencode.ai/zen/go/v1/chat/completions",
    envKey: "OPENCODE_API_KEY",
  },
  {
    provider: "nvidia",
    model: "minimaxai/minimax-m3.1-flash",
    url: "https://integrate.api.nvidia.com/v1/chat/completions",
    envKey: "NVIDIA_API_KEY",
  },
  {
    provider: "mistral",
    model: "mistral-small-latest",
    url: "https://api.mistral.ai/v1/chat/completions",
    envKey: "MISTRAL_API_KEY",
  },
];

// ---------------------------------------------------------------------------
// CCR provider / model registry
// ---------------------------------------------------------------------------

function resolveApiKey(rawKey) {
  if (typeof rawKey !== "string") return "";
  const trimmed = rawKey.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("$")) {
    const envName = trimmed.slice(1).trim();
    return (process.env[envName] || "").trim();
  }
  return trimmed;
}

function loadProviderCatalog() {
  const providersByName = new Map();
  const models = [];

  try {
    if (fs.existsSync(CCR_CONFIG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(CCR_CONFIG_PATH, "utf8"));
      const providers = Array.isArray(parsed.Providers) ? parsed.Providers : [];
      for (const p of providers) {
        if (!p || typeof p !== "object" || p.enabled === false) continue;
        const name = String(p.name || "").trim();
        const url = String(p.api_base_url || "").trim();
        if (!name || !url) continue;
        const rawKey = typeof p.api_key === "string" ? p.api_key : "";
        const apiKey = resolveApiKey(rawKey);
        const providerModels = Array.isArray(p.models)
          ? p.models.map((m) => String(m || "").trim()).filter(Boolean)
          : [];
        providersByName.set(name, { name, url, apiKey, rawKey, models: providerModels });
        for (const model of providerModels) {
          models.push({
            id: `${name}/${model}`,
            name: `${model} (${name})`,
            provider: name,
          });
        }
      }
    }
  } catch (err) {
    console.warn("[mc-bridge] Failed to read ccr-config.json:", err instanceof Error ? err.message : String(err));
  }

  return { providersByName, models };
}

function getModelsList() {
  const { models } = loadProviderCatalog();
  if (models.length > 0) return models;
  return DEFAULT_LLM_CHAIN.map((c) => ({
    id: `${c.provider}/${c.model}`,
    name: `${c.model} (${c.provider})`,
    provider: c.provider,
  }));
}

function buildLlmCandidates(overrideModelId) {
  const { providersByName } = loadProviderCatalog();
  const candidates = [];
  const seen = new Set();

  const pushCandidate = (provider, model, url, apiKey) => {
    if (!url || !apiKey) return;
    const key = `${provider}/${model}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ provider, model, url, apiKey });
  };

  if (typeof overrideModelId === "string" && overrideModelId.includes("/")) {
    const slash = overrideModelId.indexOf("/");
    const provName = overrideModelId.slice(0, slash).trim();
    const modelName = overrideModelId.slice(slash + 1).trim();
    const prov = providersByName.get(provName);
    if (prov && modelName && prov.apiKey) {
      pushCandidate(prov.name, modelName, prov.url, prov.apiKey);
    }
  }

  for (const item of DEFAULT_LLM_CHAIN) {
    const prov = providersByName.get(item.provider);
    const url = prov?.url || item.url;
    const apiKey = prov?.apiKey || (process.env[item.envKey] || "").trim();
    pushCandidate(item.provider, item.model, url, apiKey);
  }

  return candidates;
}

// ---------------------------------------------------------------------------
// Live state mirror
// ---------------------------------------------------------------------------

let mcProjectDir = REPO_ROOT;
let mcConnected = false;
let sseReq = null;
let sseReconnectTimer = null;

const mcAgents = new Map(); // exact mirror of Mission Control agents
const localAgents = new Map(); // fallback agents if MC unreachable during create
const deletedAgentIds = new Set();
const agentLastStatus = new Map();
const agentLastTool = new Map();
const agentRunIds = new Map();

const files = new Map();
const sessionSettings = new Map();
const conversationHistory = new Map();
const seenMessageIds = new Set();
const pendingEchoes = new Map(); // `${agentId}|${sender}|${text}` -> expiryMs
const activeRuns = new Map();
const activeSendEventFns = new Set();

function randomId() {
  return randomUUID().replace(/-/g, "");
}

function sessionKeyFor(agentId) {
  return `agent:${agentId}:${MAIN_KEY}`;
}

function agentIdFromSessionKey(sessionKey) {
  if (typeof sessionKey === "string" && sessionKey.startsWith("agent:")) {
    const parts = sessionKey.split(":");
    if (parts[1]) return parts[1];
  }
  return getDefaultAgentId();
}

function getRunIdForAgent(agentId, rotate = false) {
  if (rotate || !agentRunIds.has(agentId)) {
    agentRunIds.set(agentId, `mc-${agentId}-${randomId().slice(0, 8)}`);
  }
  return agentRunIds.get(agentId);
}

function getHistory(sessionKey) {
  if (!conversationHistory.has(sessionKey)) {
    conversationHistory.set(sessionKey, []);
  }
  return conversationHistory.get(sessionKey);
}

function clearHistory(sessionKey) {
  conversationHistory.delete(sessionKey);
}

function roleEmoji(agent) {
  const hay = `${agent.id || ""} ${agent.role || ""} ${agent.name || ""}`.toLowerCase();
  if (agent.id === "pm" || hay.includes("project manager") || hay.includes("orchestrator") || hay.includes("lead")) {
    return "🧭";
  }
  if (hay.includes("arch")) return "🏗️";
  if (hay.includes("back") || hay.includes("api") || hay.includes("server")) return "⚙️";
  if (hay.includes("front") || hay.includes("ui") || hay.includes("design")) return "🎨";
  if (hay.includes("qa") || hay.includes("test") || hay.includes("verif")) return "🧪";
  if (hay.includes("research") || hay.includes("repo") || hay.includes("search")) return "🔎";
  if (hay.includes("devops") || hay.includes("infra") || hay.includes("sec")) return "🛡️";
  return "🤖";
}

function getEffectiveAgents() {
  const merged = new Map();
  for (const [id, agent] of mcAgents.entries()) {
    if (!deletedAgentIds.has(id)) merged.set(id, agent);
  }
  for (const [id, agent] of localAgents.entries()) {
    if (!deletedAgentIds.has(id) && !merged.has(id)) merged.set(id, agent);
  }
  if (merged.size === 0) {
    return [{ ...DEFAULT_FALLBACK_AGENT, worktree_path: mcProjectDir }];
  }
  return [...merged.values()];
}

function getDefaultAgentId() {
  const list = getEffectiveAgents();
  if (list.some((a) => a.id === "pm")) return "pm";
  return list[0].id;
}

function findAgent(agentId) {
  const list = getEffectiveAgents();
  return list.find((a) => a.id === agentId) || list[0];
}

function agentListPayload() {
  return getEffectiveAgents().map((agent) => ({
    id: agent.id,
    name: agent.name || agent.id,
    role: agent.role || "Worker",
    model: agent.model || undefined,
    provider: agent.provider || undefined,
    worktree: agent.worktree || "main",
    workspace: agent.worktree_path || mcProjectDir,
    identity: {
      name: agent.name || agent.id,
      emoji: roleEmoji(agent),
    },
  }));
}

function buildPresencePayload() {
  const agents = getEffectiveAgents();
  const now = Date.now();
  const recent = [];
  const byAgent = [];
  for (const agent of agents) {
    const key = sessionKeyFor(agent.id);
    const history = getHistory(key);
    const active = agent.status === "Running" || history.length > 0;
    const entry = active ? [{ key, updatedAt: now }] : [];
    if (active) recent.push({ key, updatedAt: now });
    byAgent.push({ agentId: agent.id, recent: entry });
  }
  return { sessions: { recent, byAgent } };
}

function broadcastEvent(frame) {
  for (const send of activeSendEventFns) {
    try {
      send(frame);
    } catch {}
  }
}

function broadcastPresence() {
  broadcastEvent({
    type: "event",
    event: "presence",
    payload: buildPresencePayload(),
  });
}

function resOk(id, payload) {
  return { type: "res", id, ok: true, payload: payload ?? {} };
}

function resErr(id, code, message) {
  return { type: "res", id, ok: false, error: { code, message } };
}

function markPendingEcho(agentId, sender, text) {
  const now = Date.now();
  for (const [k, exp] of pendingEchoes.entries()) {
    if (exp < now) pendingEchoes.delete(k);
  }
  const key = `${agentId}|${sender}|${String(text || "").trim()}`;
  pendingEchoes.set(key, now + 15000);
}

function consumePendingEcho(agentId, sender, text) {
  const key = `${agentId}|${sender}|${String(text || "").trim()}`;
  const exp = pendingEchoes.get(key);
  if (exp && exp >= Date.now()) {
    pendingEchoes.delete(key);
    return true;
  }
  return false;
}

function mapMcSenderToRole(sender) {
  const s = String(sender || "").toLowerCase();
  if (s === "user") return "user";
  return "assistant";
}

function hasActiveBridgeRunForAgent(agentId) {
  for (const run of activeRuns.values()) {
    if (run.agentId === agentId) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function httpJsonRequest(urlString, { method = "GET", headers = {}, body = null, timeoutMs = 10000, signal = null } = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlString);
    } catch (err) {
      reject(err);
      return;
    }

    const transport = parsed.protocol === "https:" ? https : http;
    const payload = body !== null && body !== undefined ? JSON.stringify(body) : null;
    const reqHeaders = { ...headers };
    if (payload !== null) {
      reqHeaders["Content-Type"] = reqHeaders["Content-Type"] || "application/json";
      reqHeaders["Content-Length"] = Buffer.byteLength(payload, "utf8");
    }

    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers: reqHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {}
          resolve({ status: res.statusCode || 0, headers: res.headers, text, json });
        });
      }
    );

    const onAbort = () => {
      req.destroy(new Error("aborted"));
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    req.on("timeout", () => {
      req.destroy(new Error(`timeout after ${timeoutMs}ms`));
    });
    req.on("error", (err) => {
      if (signal) signal.removeEventListener("abort", onAbort);
      reject(err);
    });
    req.on("close", () => {
      if (signal) signal.removeEventListener("abort", onAbort);
    });

    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function syncMessageToMissionControl(agentId, sender, text) {
  markPendingEcho(agentId, sender, text);
  try {
    await httpJsonRequest(`${MISSION_CONTROL_URL}/api/claw3d/message`, {
      method: "POST",
      body: { agent_id: agentId, sender, text },
      timeoutMs: 4000,
    });
  } catch {
    // Graceful fallback if endpoint is unavailable or Mission Control is offline.
  }
}

// ---------------------------------------------------------------------------
// Live LLM execution
// ---------------------------------------------------------------------------

function buildSystemPrompt(agent) {
  const worktree = agent.worktree || "main";
  const cwd = agent.worktree_path || mcProjectDir;
  return [
    `You are ${agent.name || agent.id}, the ${agent.role || "AI team member"} inside Claude Mission Control's 3D office (Claw3D).`,
    `Active project directory: ${cwd}`,
    `Assigned git worktree/branch: ${worktree}`,
    `Respond concisely and helpfully in-character as ${agent.name || agent.id} (typically 2-5 sentences unless asked for detail).`,
    `Reply in the same language the user writes in (e.g., Hungarian or English).`,
  ].join("\n");
}

function extractAssistantText(json) {
  if (!json || typeof json !== "object") return "";
  const choice = Array.isArray(json.choices) ? json.choices[0] : null;
  const content = choice?.message?.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : part?.text || ""))
      .join("")
      .trim();
  }
  return "";
}

async function callLiveLlm(agent, userMessage, history, overrideModelId, signal) {
  const candidates = buildLlmCandidates(overrideModelId);
  const recentMessages = history
    .slice(-10)
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && String(m.content || "").trim())
    .map((m) => ({
      role: m.role,
      content: String(m.content).slice(0, 4000),
    }));

  const messages = [
    { role: "system", content: buildSystemPrompt(agent) },
    ...recentMessages,
    { role: "user", content: userMessage },
  ];

  for (const candidate of candidates) {
    if (signal?.aborted) throw new Error("aborted");
    try {
      const res = await httpJsonRequest(candidate.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${candidate.apiKey}`,
        },
        body: {
          model: candidate.model,
          messages,
          temperature: 0.5,
          max_tokens: 700,
          stream: false,
        },
        timeoutMs: LLM_TIMEOUT_MS,
        signal,
      });

      if (res.status >= 200 && res.status < 300) {
        const text = extractAssistantText(res.json);
        if (text) {
          return { text, provider: candidate.provider, model: candidate.model };
        }
      } else {
        console.warn(`[mc-bridge] LLM ${candidate.provider}/${candidate.model} returned HTTP ${res.status}`);
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[mc-bridge] LLM ${candidate.provider}/${candidate.model} failed: ${msg}`);
    }
  }

  return null;
}

async function fallbackMissionControlPrompt(agentId, message) {
  try {
    const res = await httpJsonRequest(`${MISSION_CONTROL_URL}/api/prompt`, {
      method: "POST",
      body: { agent_id: agentId, prompt: message },
      timeoutMs: 8000,
    });
    if (res.status >= 200 && res.status < 300 && res.json) {
      if (typeof res.json.reply === "string" && res.json.reply.trim()) return res.json.reply.trim();
      if (typeof res.json.response === "string" && res.json.response.trim()) return res.json.response.trim();
      if (typeof res.json.message?.text === "string" && res.json.message.text.trim()) {
        return res.json.message.text.trim();
      }
      return "Your message was routed to Mission Control.";
    }
  } catch {}
  return null;
}

// ---------------------------------------------------------------------------
// Mission Control SSE sync
// ---------------------------------------------------------------------------

function seedHistoryFromAgent(agent) {
  if (!agent || !agent.id || !Array.isArray(agent.messages)) return;
  const sessionKey = sessionKeyFor(agent.id);
  const history = getHistory(sessionKey);
  for (const m of agent.messages) {
    if (!m || typeof m !== "object") continue;
    const msgId = m.id ? String(m.id) : null;
    if (msgId && seenMessageIds.has(msgId)) continue;
    if (msgId) seenMessageIds.add(msgId);
    const text = String(m.text || "").trim();
    if (!text) continue;
    history.push({ role: mapMcSenderToRole(m.sender), content: text });
  }
}

function isWorkingStatus(status) {
  return status === "Running" || status === "Blocked";
}

function replayWorkingAgents(sendFn) {
  for (const [id, agent] of mcAgents.entries()) {
    if (deletedAgentIds.has(id)) continue;
    const status = agent?.status || agentLastStatus.get(id) || "Waiting";
    if (!isWorkingStatus(status)) continue;
    const sessionKey = sessionKeyFor(id);
    const runId = getRunIdForAgent(id, false);
    sendFn({
      type: "event",
      event: "agent",
      payload: {
        runId,
        sessionKey,
        stream: "lifecycle",
        data: { phase: "start" },
      },
    });
    const lastTool = agent?.last_tool || agentLastTool.get(id);
    if (lastTool) {
      sendFn({
        type: "event",
        event: "agent",
        payload: {
          runId,
          sessionKey,
          stream: "tool",
          data: { phase: "start", name: String(lastTool) },
        },
      });
    }
  }
}

function handleAgentSnapshot(agent) {
  if (!agent || !agent.id) return;
  const id = String(agent.id);
  const prevStatus = agentLastStatus.get(id);
  const prevTool = agentLastTool.get(id);
  const nextStatus = agent.status || "Waiting";
  const nextTool = agent.last_tool || null;
  const sessionKey = sessionKeyFor(id);

  mcAgents.set(id, agent);
  deletedAgentIds.delete(id);
  localAgents.delete(id);
  seedHistoryFromAgent(agent);

  agentLastStatus.set(id, nextStatus);
  agentLastTool.set(id, nextTool);

  if (isWorkingStatus(nextStatus) && !isWorkingStatus(prevStatus)) {
    const runId = getRunIdForAgent(id, true);
    broadcastEvent({
      type: "event",
      event: "agent",
      payload: {
        runId,
        sessionKey,
        stream: "lifecycle",
        data: { phase: "start" },
      },
    });
  }

  if (nextTool && nextTool !== prevTool) {
    const runId = getRunIdForAgent(id, false);
    broadcastEvent({
      type: "event",
      event: "agent",
      payload: {
        runId,
        sessionKey,
        stream: "tool",
        data: { phase: "start", name: String(nextTool) },
      },
    });
  }

  if (
    isWorkingStatus(prevStatus) &&
    !isWorkingStatus(nextStatus) &&
    !hasActiveBridgeRunForAgent(id)
  ) {
    const runId = getRunIdForAgent(id, false);
    broadcastEvent({
      type: "event",
      event: "agent",
      payload: {
        runId,
        sessionKey,
        stream: "lifecycle",
        data: { phase: "end" },
      },
    });
  }
}

function applyStateSnapshot(snap) {
  if (!snap || typeof snap !== "object") return;
  if (typeof snap.project_dir === "string" && snap.project_dir.trim()) {
    mcProjectDir = snap.project_dir.trim();
  }
  const agents = Array.isArray(snap.agents) ? snap.agents : [];
  mcAgents.clear();
  for (const agent of agents) {
    if (!agent || !agent.id) continue;
    const id = String(agent.id);
    const prevStatus = agentLastStatus.get(id);
    const prevTool = agentLastTool.get(id);
    const nextStatus = agent.status || "Waiting";
    const nextTool = agent.last_tool || null;
    const sessionKey = sessionKeyFor(id);

    mcAgents.set(id, agent);
    seedHistoryFromAgent(agent);
    agentLastStatus.set(id, nextStatus);
    agentLastTool.set(id, nextTool);

    if (isWorkingStatus(nextStatus) && !isWorkingStatus(prevStatus)) {
      const runId = getRunIdForAgent(id, true);
      broadcastEvent({
        type: "event",
        event: "agent",
        payload: {
          runId,
          sessionKey,
          stream: "lifecycle",
          data: { phase: "start" },
        },
      });
    }
    if (nextTool && nextTool !== prevTool) {
      const runId = getRunIdForAgent(id, false);
      broadcastEvent({
        type: "event",
        event: "agent",
        payload: {
          runId,
          sessionKey,
          stream: "tool",
          data: { phase: "start", name: String(nextTool) },
        },
      });
    }
    if (
      isWorkingStatus(prevStatus) &&
      !isWorkingStatus(nextStatus) &&
      !hasActiveBridgeRunForAgent(id)
    ) {
      const runId = getRunIdForAgent(id, false);
      broadcastEvent({
        type: "event",
        event: "agent",
        payload: {
          runId,
          sessionKey,
          stream: "lifecycle",
          data: { phase: "end" },
        },
      });
    }
  }
  broadcastPresence();
}

function handleMcSseEvent(eventName, data) {
  if (!data || typeof data !== "object") return;

  switch (eventName) {
    case "state_snapshot":
      applyStateSnapshot(data);
      break;

    case "agent_update":
      handleAgentSnapshot(data);
      broadcastPresence();
      break;

    case "chat_message": {
      const agentId = String(data.agent_id || "").trim();
      const msg = data.message;
      if (!agentId || !msg || typeof msg !== "object") break;
      const msgId = msg.id ? String(msg.id) : null;
      if (msgId && seenMessageIds.has(msgId)) break;
      if (msgId) seenMessageIds.add(msgId);

      const sender = String(msg.sender || "agent");
      const text = String(msg.text || "");
      const role = mapMcSenderToRole(sender);
      const sessionKey = sessionKeyFor(agentId);

      if (hasActiveBridgeRunForAgent(agentId) || consumePendingEcho(agentId, sender, text)) {
        break;
      }

      const history = getHistory(sessionKey);
      if (text.trim()) {
        history.push({ role, content: text });
      }
      const curStatus = agentLastStatus.get(agentId) || "Waiting";
      if (isWorkingStatus(curStatus)) {
        const bubbleText = text.length > 80 ? `${text.slice(0, 79).trimEnd()}…` : text;
        broadcastEvent({
          type: "event",
          event: "chat",
          payload: {
            runId: getRunIdForAgent(agentId, false),
            sessionKey,
            state: "delta",
            message: { role, content: bubbleText },
          },
        });
      } else {
        broadcastEvent({
          type: "event",
          event: "chat",
          payload: {
            runId: `mc-${msgId || randomId().slice(0, 8)}`,
            sessionKey,
            state: "final",
            stopReason: "end_turn",
            message: { role, content: text },
          },
        });
      }
      broadcastPresence();
      break;
    }

    case "permission_request": {
      const perm = data;
      const reqId = String(perm.request_id || randomId()).trim();
      const agentId = String(perm.agent_id || getDefaultAgentId()).trim();
      const command = String(perm.summary || perm.tool_name || "Tool approval").trim();
      const now = Date.now();
      broadcastEvent({
        type: "event",
        event: "exec.approval.requested",
        payload: {
          id: reqId,
          request: {
            command,
            cwd: mcProjectDir,
            host: "localhost",
            security: "ask",
            ask: "always",
            agentId,
            resolvedPath: null,
            sessionKey: sessionKeyFor(agentId),
          },
          createdAtMs: now,
          expiresAtMs: now + 120000,
        },
      });
      break;
    }

    case "permission_resolved": {
      const perm = data;
      const reqId = String(perm.request_id || "").trim();
      if (!reqId) break;
      const decision = perm.decision === "allow" ? "allow-once" : "deny";
      broadcastEvent({
        type: "event",
        event: "exec.approval.resolved",
        payload: {
          id: reqId,
          decision,
          resolvedBy: "mission-control",
          ts: Date.now(),
        },
      });
      break;
    }

    case "project_changed": {
      if (typeof data.project_dir === "string" && data.project_dir.trim()) {
        mcProjectDir = data.project_dir.trim();
      }
      break;
    }

    default:
      break;
  }
}

async function fetchInitialMissionControlState() {
  try {
    const res = await httpJsonRequest(`${MISSION_CONTROL_URL}/api/state`, { timeoutMs: 4000 });
    if (res.status >= 200 && res.status < 300 && res.json) {
      applyStateSnapshot(res.json);
    }
  } catch {
    // Will retry via SSE reconnect loop.
  }
}

function scheduleSseReconnect() {
  if (sseReconnectTimer) return;
  sseReconnectTimer = setTimeout(() => {
    sseReconnectTimer = null;
    connectMissionControlSse();
  }, SSE_RECONNECT_MS);
  if (typeof sseReconnectTimer.unref === "function") sseReconnectTimer.unref();
}

function connectMissionControlSse() {
  if (sseReq) {
    try {
      sseReq.destroy();
    } catch {}
    sseReq = null;
  }

  let parsed;
  try {
    parsed = new URL(`${MISSION_CONTROL_URL}/api/events`);
  } catch {
    scheduleSseReconnect();
    return;
  }

  const transport = parsed.protocol === "https:" ? https : http;
  const req = transport.request(
    {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: "GET",
      headers: {
        Accept: "text/event-stream",
        "Cache-Control": "no-cache",
      },
    },
    (res) => {
      if (res.statusCode !== 200) {
        mcConnected = false;
        res.resume();
        scheduleSseReconnect();
        return;
      }

      mcConnected = true;
      let buffer = "";
      let eventName = "message";
      let dataLines = [];

      const flushFrame = () => {
        if (dataLines.length > 0) {
          const raw = dataLines.join("\n");
          try {
            const parsedData = JSON.parse(raw);
            handleMcSseEvent(eventName, parsedData);
          } catch {}
        }
        eventName = "message";
        dataLines = [];
      };

      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        buffer += chunk;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (line === "") {
            flushFrame();
          } else if (line.startsWith(":")) {
            // heartbeat comment
          } else if (line.startsWith("event:")) {
            eventName = line.slice(6).trim() || "message";
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
      });

      res.on("end", () => {
        mcConnected = false;
        sseReq = null;
        scheduleSseReconnect();
      });

      res.on("error", () => {
        mcConnected = false;
        sseReq = null;
        scheduleSseReconnect();
      });
    }
  );

  req.on("error", () => {
    mcConnected = false;
    sseReq = null;
    scheduleSseReconnect();
  });

  sseReq = req;
  req.end();
}

// ---------------------------------------------------------------------------
// Gateway RPC handler
// ---------------------------------------------------------------------------

async function handleMethod(method, params, id) {
  const p = params && typeof params === "object" ? params : {};

  switch (method) {
    case "agents.list":
      return resOk(id, {
        defaultId: getDefaultAgentId(),
        mainKey: MAIN_KEY,
        agents: agentListPayload(),
      });

    case "agents.create": {
      const name = typeof p.name === "string" && p.name.trim() ? p.name.trim() : "New Agent";
      const role = typeof p.role === "string" && p.role.trim() ? p.role.trim() : "Worker";
      const rawModel = typeof p.model === "string" ? p.model.trim() : "";
      let provider = typeof p.provider === "string" && p.provider.trim() ? p.provider.trim() : "Mission Control";
      let model = rawModel || "claude-sonnet-4-5";
      if (rawModel.includes("/")) {
        const idx = rawModel.indexOf("/");
        provider = rawModel.slice(0, idx).trim() || provider;
        model = rawModel.slice(idx + 1).trim() || model;
      }

      try {
        const res = await httpJsonRequest(`${MISSION_CONTROL_URL}/api/agents`, {
          method: "POST",
          body: { name, role, model, provider, parent_id: "pm", worktree: "main" },
          timeoutMs: 5000,
        });
        if (res.status >= 200 && res.status < 300 && res.json?.agent) {
          const created = res.json.agent;
          mcAgents.set(String(created.id), created);
          deletedAgentIds.delete(String(created.id));
          broadcastPresence();
          return resOk(id, {
            agentId: created.id,
            name: created.name,
            workspace: created.worktree_path || mcProjectDir,
          });
        }
      } catch {}

      // Offline fallback: keep locally in bridge state.
      const slug =
        name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "") || "agent";
      const agentId = `${slug}-${randomId().slice(0, 4)}`;
      const fallback = {
        id: agentId,
        name,
        role,
        model,
        provider,
        status: "Waiting",
        worktree: "main",
        worktree_path: mcProjectDir,
        messages: [],
      };
      localAgents.set(agentId, fallback);
      deletedAgentIds.delete(agentId);
      broadcastPresence();
      return resOk(id, { agentId, name, workspace: mcProjectDir });
    }

    case "agents.update": {
      const agentId = typeof p.agentId === "string" ? p.agentId.trim() : "";
      const target = mcAgents.get(agentId) || localAgents.get(agentId);
      if (target) {
        if (typeof p.name === "string" && p.name.trim()) target.name = p.name.trim();
        if (typeof p.role === "string") target.role = p.role.trim();
        if (typeof p.model === "string" && p.model.trim()) target.model = p.model.trim();
        broadcastPresence();
      }
      return resOk(id, { ok: true, removedBindings: 0 });
    }

    case "agents.delete": {
      const agentId = typeof p.agentId === "string" ? p.agentId.trim() : "";
      if (agentId && agentId !== "pm") {
        deletedAgentIds.add(agentId);
        localAgents.delete(agentId);
        clearHistory(sessionKeyFor(agentId));
        broadcastPresence();
      }
      return resOk(id, { ok: true, removedBindings: 0 });
    }

    case "agents.files.get": {
      const key = `${p.agentId || getDefaultAgentId()}/${p.name || ""}`;
      const content = files.get(key);
      return resOk(id, { file: content !== undefined ? { content } : { missing: true } });
    }

    case "agents.files.set": {
      const key = `${p.agentId || getDefaultAgentId()}/${p.name || ""}`;
      files.set(key, typeof p.content === "string" ? p.content : "");
      return resOk(id, {});
    }

    case "config.get":
      return resOk(id, {
        config: { gateway: { reload: { mode: "hot" } } },
        hash: "mc-bridge",
        exists: true,
        path: CCR_CONFIG_PATH,
      });

    case "config.patch":
    case "config.set":
      return resOk(id, { hash: "mc-bridge" });

    case "exec.approvals.get":
      return resOk(id, {
        path: "",
        exists: true,
        hash: "mc-approvals",
        file: {
          version: 1,
          defaults: { security: "ask", ask: "on-miss", autoAllowSkills: true },
          agents: {},
        },
      });

    case "exec.approvals.set":
      return resOk(id, { hash: "mc-approvals" });

    case "exec.approval.resolve": {
      const approvalId = String(p.id || p.requestId || "").trim();
      const rawDecision = String(p.decision || "").trim().toLowerCase();
      const mcDecision =
        rawDecision === "allow-once" || rawDecision === "allow-always" || rawDecision === "allow"
          ? "allow"
          : "deny";

      if (approvalId) {
        try {
          await httpJsonRequest(
            `${MISSION_CONTROL_URL}/api/permission/${encodeURIComponent(approvalId)}/resolve`,
            {
              method: "POST",
              body: { decision: mcDecision, reason: "Resolved in Claw3D 3D Office" },
              timeoutMs: 5000,
            }
          );
        } catch (err) {
          console.warn(
            `[mc-bridge] Failed to resolve permission ${approvalId}:`,
            err instanceof Error ? err.message : String(err)
          );
        }
      }
      return resOk(id, { ok: true, id: approvalId, decision: mcDecision === "allow" ? "allow-once" : "deny" });
    }

    case "models.list":
      return resOk(id, { models: getModelsList() });

    case "skills.status":
      return resOk(id, { skills: [] });

    case "cron.list":
      return resOk(id, { jobs: [] });

    case "cron.add":
    case "cron.run":
    case "cron.remove":
      return resErr(id, "unsupported_method", `Mission Control bridge does not support ${method}.`);

    case "sessions.list": {
      const models = getModelsList();
      const defaultModelId = models[0]?.id || "cerebras/qwen-3.8-27b";
      const sessions = getEffectiveAgents().map((agent) => {
        const key = sessionKeyFor(agent.id);
        const history = getHistory(key);
        const settings = sessionSettings.get(key) || {};
        const model = settings.model || (agent.provider && agent.model ? `${agent.provider}/${agent.model}` : defaultModelId);
        const modelProvider = model.includes("/") ? model.split("/")[0] : agent.provider || "mission-control";
        return {
          key,
          agentId: agent.id,
          updatedAt: history.length > 0 || agent.status === "Running" ? Date.now() : null,
          displayName: "Main",
          origin: { label: agent.name || agent.id, provider: modelProvider },
          model,
          modelProvider,
        };
      });
      return resOk(id, { sessions });
    }

    case "sessions.preview": {
      const keys = Array.isArray(p.keys) ? p.keys : [];
      const limit = typeof p.limit === "number" ? p.limit : 8;
      const maxChars = typeof p.maxChars === "number" ? p.maxChars : 240;
      const previews = keys.map((key) => {
        const history = getHistory(key);
        if (history.length === 0) return { key, status: "empty", items: [] };
        const items = history.slice(-limit).map((msg) => ({
          role: msg.role === "assistant" ? "assistant" : "user",
          text: String(msg.content || "").slice(0, maxChars),
          timestamp: Date.now(),
        }));
        return { key, status: "ok", items };
      });
      return resOk(id, { ts: Date.now(), previews });
    }

    case "sessions.patch": {
      const key = typeof p.key === "string" && p.key.trim() ? p.key.trim() : sessionKeyFor(getDefaultAgentId());
      const current = sessionSettings.get(key) || {};
      const next = { ...current };
      if (p.model !== undefined) next.model = p.model;
      if (p.thinkingLevel !== undefined) next.thinkingLevel = p.thinkingLevel;
      sessionSettings.set(key, next);
      const resolvedModel = next.model || getModelsList()[0]?.id || "cerebras/qwen-3.8-27b";
      const resolvedProvider = resolvedModel.includes("/") ? resolvedModel.split("/")[0] : "mission-control";
      return resOk(id, {
        ok: true,
        key,
        entry: { thinkingLevel: next.thinkingLevel },
        resolved: { model: resolvedModel, modelProvider: resolvedProvider },
      });
    }

    case "sessions.reset": {
      const key = typeof p.key === "string" && p.key.trim() ? p.key.trim() : sessionKeyFor(getDefaultAgentId());
      clearHistory(key);
      return resOk(id, { ok: true });
    }

    case "chat.send": {
      const sessionKey =
        typeof p.sessionKey === "string" && p.sessionKey.trim()
          ? p.sessionKey.trim()
          : sessionKeyFor(getDefaultAgentId());
      const agentId = agentIdFromSessionKey(sessionKey);
      const agent = findAgent(agentId);
      const message = typeof p.message === "string" ? p.message.trim() : String(p.message || "").trim();
      const runId =
        typeof p.idempotencyKey === "string" && p.idempotencyKey.trim()
          ? p.idempotencyKey.trim()
          : randomId();

      if (!message) return resOk(id, { status: "no-op", runId });

      const settings = sessionSettings.get(sessionKey) || {};
      const overrideModelId = typeof settings.model === "string" ? settings.model : "";
      const controller = new AbortController();
      let aborted = false;

      activeRuns.set(runId, {
        runId,
        sessionKey,
        agentId: agent.id,
        abort() {
          aborted = true;
          controller.abort();
        },
      });

      setImmediate(async () => {
        const emitChat = (state, extra) => {
          broadcastEvent({
            type: "event",
            event: "chat",
            payload: { runId, sessionKey, state, ...extra },
          });
        };

        const emitLifecycle = (phase) => {
          broadcastEvent({
            type: "event",
            event: "agent",
            payload: {
              runId,
              sessionKey,
              stream: "lifecycle",
              data: { phase },
            },
          });
        };

        try {
          const history = getHistory(sessionKey);
          const priorHistory = [...history];
          history.push({ role: "user", content: message });

          emitLifecycle("start");
          void syncMessageToMissionControl(agent.id, "user", message);

          let reply = "";
          const llmResult = await callLiveLlm(agent, message, priorHistory, overrideModelId, controller.signal);
          if (llmResult && llmResult.text) {
            reply = llmResult.text;
          } else if (!aborted) {
            const mcFallback = await fallbackMissionControlPrompt(agent.id, message);
            reply =
              mcFallback ||
              `${agent.name || agent.id}: No external LLM provider responded right now. Check .env API keys or network connectivity.`;
          }

          if (aborted) {
            emitChat("aborted", {});
            emitLifecycle("end");
            return;
          }

          const words = reply.split(/\s+/).filter(Boolean);
          let partial = "";
          const chunkSize = Math.max(1, Math.ceil(words.length / 24));
          for (let i = 0; i < words.length; i += chunkSize) {
            if (aborted) {
              emitChat("aborted", {});
              emitLifecycle("end");
              return;
            }
            const slice = words.slice(i, i + chunkSize).join(" ");
            partial = partial ? `${partial} ${slice}` : slice;
            emitChat("delta", { message: { role: "assistant", content: partial } });
            await new Promise((resolve) => setTimeout(resolve, 18));
          }

          history.push({ role: "assistant", content: reply });
          emitChat("final", {
            stopReason: "end_turn",
            message: { role: "assistant", content: reply },
          });
          emitLifecycle("end");
          broadcastPresence();
          void syncMessageToMissionControl(agent.id, "agent", reply);
        } catch (err) {
          if (aborted) {
            emitChat("aborted", {});
          } else {
            emitChat("error", {
              errorMessage: err instanceof Error ? err.message : "Failed to generate reply",
            });
          }
          emitLifecycle("end");
        } finally {
          activeRuns.delete(runId);
        }
      });

      return resOk(id, { status: "started", runId });
    }

    case "chat.abort": {
      const runId = typeof p.runId === "string" ? p.runId.trim() : "";
      const sessionKey = typeof p.sessionKey === "string" ? p.sessionKey.trim() : "";
      let aborted = 0;
      if (runId) {
        const handle = activeRuns.get(runId);
        if (handle) {
          handle.abort();
          activeRuns.delete(runId);
          aborted += 1;
        }
      } else if (sessionKey) {
        for (const [activeRunId, handle] of activeRuns.entries()) {
          if (handle.sessionKey !== sessionKey) continue;
          handle.abort();
          activeRuns.delete(activeRunId);
          aborted += 1;
        }
      }
      return resOk(id, { ok: true, aborted });
    }

    case "chat.history": {
      const sessionKey =
        typeof p.sessionKey === "string" && p.sessionKey.trim()
          ? p.sessionKey.trim()
          : sessionKeyFor(getDefaultAgentId());
      return resOk(id, { sessionKey, messages: getHistory(sessionKey) });
    }

    case "agent.wait": {
      const runId = typeof p.runId === "string" ? p.runId : "";
      const timeoutMs = typeof p.timeoutMs === "number" ? p.timeoutMs : 30000;
      const start = Date.now();
      while (activeRuns.has(runId) && Date.now() - start < timeoutMs) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return resOk(id, { status: activeRuns.has(runId) ? "running" : "done" });
    }

    case "status":
      return resOk(id, buildPresencePayload());

    case "wake":
      return resOk(id, { ok: true });

    default:
      return resOk(id, {});
  }
}

// ---------------------------------------------------------------------------
// Server startup
// ---------------------------------------------------------------------------

function startBridge() {
  const httpServer = http.createServer((req, res) => {
    const reqUrl = String(req.url || "/").split("?")[0];
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      });
      res.end();
      return;
    }

    if (reqUrl === "/health") {
      const effective = getEffectiveAgents();
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      });
      res.end(
        JSON.stringify({
          ok: true,
          service: "mission-control-claw3d-bridge",
          protocol: 3,
          agents: effective.length,
          missionControlUrl: MISSION_CONTROL_URL,
          missionControlConnected: mcConnected,
        })
      );
      return;
    }

    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Mission Control Claw3D Gateway Bridge\n");
  });

  const wss = new WebSocketServer({ server: httpServer });
  wss.on("connection", (ws) => {
    let connected = false;
    let globalSeq = 0;

    const send = (frame) => {
      if (ws.readyState !== ws.OPEN) return;
      ws.send(JSON.stringify(frame));
    };

    const sendEventFn = (frame) => {
      if (frame.type === "event" && typeof frame.seq !== "number") {
        frame.seq = globalSeq++;
      }
      send(frame);
    };

    activeSendEventFns.add(sendEventFn);
    send({ type: "event", event: "connect.challenge", payload: { nonce: randomId() } });

    ws.on("message", async (raw) => {
      let frame;
      try {
        frame = JSON.parse(raw.toString("utf8"));
      } catch {
        return;
      }
      if (!frame || typeof frame !== "object" || frame.type !== "req") return;
      const { id, method, params } = frame;
      if (typeof id !== "string" || typeof method !== "string") return;

      if (method === "connect") {
        connected = true;
        const effective = getEffectiveAgents();
        const defaultAgentId = getDefaultAgentId();
        send({
          type: "res",
          id,
          ok: true,
          payload: {
            type: "hello-ok",
            protocol: 3,
            adapterType: "openclaw",
            features: {
              methods: [
                "agents.list",
                "agents.create",
                "agents.delete",
                "agents.update",
                "sessions.list",
                "sessions.preview",
                "sessions.patch",
                "sessions.reset",
                "chat.send",
                "chat.abort",
                "chat.history",
                "agent.wait",
                "status",
                "config.get",
                "config.set",
                "config.patch",
                "agents.files.get",
                "agents.files.set",
                "exec.approvals.get",
                "exec.approvals.set",
                "exec.approval.resolve",
                "wake",
                "skills.status",
                "models.list",
                "cron.list",
              ],
              events: [
                "chat",
                "agent",
                "presence",
                "heartbeat",
                "exec.approval.requested",
                "exec.approval.resolved",
              ],
            },
            snapshot: {
              health: {
                agents: effective.map((agent) => ({
                  agentId: agent.id,
                  name: agent.name || agent.id,
                  isDefault: agent.id === defaultAgentId,
                })),
                defaultAgentId,
              },
              sessionDefaults: { mainKey: MAIN_KEY },
            },
            auth: { role: "operator", scopes: ["operator.admin"] },
            policy: { tickIntervalMs: 30000 },
          },
        });
        const t1 = setTimeout(() => {
          if (ws.readyState === ws.OPEN) replayWorkingAgents(sendEventFn);
        }, 700);
        const t2 = setTimeout(() => {
          if (ws.readyState === ws.OPEN) replayWorkingAgents(sendEventFn);
        }, 1800);
        ws.once("close", () => {
          clearTimeout(t1);
          clearTimeout(t2);
        });
        return;
      }

      if (!connected) {
        send(resErr(id, "not_connected", "Send connect first."));
        return;
      }

      try {
        send(await handleMethod(method, params, id));
      } catch (error) {
        send(resErr(id, "internal_error", error instanceof Error ? error.message : "Internal error"));
      }
    });

    ws.on("close", () => activeSendEventFns.delete(sendEventFn));
    ws.on("error", () => activeSendEventFns.delete(sendEventFn));
  });

  httpServer.listen(BRIDGE_PORT, "127.0.0.1", () => {
    console.log(`[mc-bridge] Listening on ws://127.0.0.1:${BRIDGE_PORT} (health: /health)`);
    console.log(`[mc-bridge] Syncing with Mission Control at ${MISSION_CONTROL_URL}`);
    void fetchInitialMissionControlState();
    connectMissionControlSse();
  });

  const shutdown = () => {
    if (sseReconnectTimer) clearTimeout(sseReconnectTimer);
    if (sseReq) {
      try {
        sseReq.destroy();
      } catch {}
    }
    for (const run of activeRuns.values()) {
      try {
        run.abort();
      } catch {}
    }
    wss.close(() => {
      httpServer.close(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 1000).unref();
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (require.main === module) {
  startBridge();
}

module.exports = {
  handleMethod,
  startBridge,
};
