#!/usr/bin/env python3
"""Claude Mission Control — Stdio MCP Server (Python 3.12 stdlib only).

Exposes live Mission Control GUI agent coordination tools to every Claude Code
agent spawned inside Mission Control, enabling full awareness of sibling agents,
live team/harness creation, model selection, configuration, and delegation.

Reads newline-delimited JSON-RPC 2.0 from sys.stdin.buffer and writes responses
strictly to sys.stdout.buffer in UTF-8. Never print diagnostics to stdout.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

DEFAULT_URL = "http://127.0.0.1:8787"
DEFAULT_TIMEOUT = 15.0


def _base_url() -> str:
    return (os.environ.get("MISSION_CONTROL_URL") or DEFAULT_URL).rstrip("/")


def _caller_agent_id() -> str:
    return (os.environ.get("MISSION_CONTROL_AGENT_ID") or "pm").strip() or "pm"


def _http_json(
    method: str,
    path: str,
    payload: dict[str, Any] | None = None,
    timeout: float = DEFAULT_TIMEOUT,
) -> tuple[bool, dict[str, Any]]:
    url = f"{_base_url()}{path}"
    data = None
    headers: dict[str, str] = {"Accept": "application/json"}
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            parsed = json.loads(raw) if raw.strip() else {}
            if not isinstance(parsed, dict):
                parsed = {"ok": True, "data": parsed}
            return (200 <= resp.status < 300 and parsed.get("ok", True) is not False), parsed
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read().decode("utf-8", errors="replace")
            parsed = json.loads(body) if body.strip() else {}
            if isinstance(parsed, dict):
                return False, parsed
        except Exception:
            pass
        return False, {"ok": False, "error": f"HTTP {exc.code}: {body or exc.reason}"}
    except (urllib.error.URLError, TimeoutError, OSError, ValueError, json.JSONDecodeError) as exc:
        return False, {"ok": False, "error": f"Mission Control request failed: {exc}"}


TOOLS: list[dict[str, Any]] = [
    {
        "name": "list_agents",
        "description": (
            "List every agent currently visible in the Claude Mission Control GUI, "
            "including id, name, role, parent_id, status, model, provider, configured "
            "routes/fallbacks, worktree, and latest agent message snippet."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
    },
    {
        "name": "read_agent_messages",
        "description": (
            "Read recent chat messages (user, agent, tool, system) from another agent "
            "in the Mission Control GUI."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "agent_id": {
                    "type": "string",
                    "description": "Target agent id (from list_agents).",
                },
                "limit": {
                    "type": "integer",
                    "description": "Maximum number of recent messages to return (default 20, max 100).",
                    "default": 20,
                },
            },
            "required": ["agent_id"],
        },
    },
    {
        "name": "spawn_agent",
        "description": (
            "Create a new agent card directly inside the Mission Control GUI (visible "
            "in the agent hierarchy tree). Optionally send it an initial prompt right away."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Display name of the new agent."},
                "role": {"type": "string", "description": "Role / specialization description."},
                "id": {"type": "string", "description": "Optional custom slug id."},
                "parent_id": {
                    "type": "string",
                    "description": "Parent agent id in the hierarchy tree (defaults to caller agent id).",
                },
                "route_primary": {
                    "type": "string",
                    "description": "Optional primary CCR route from list_available_models (e.g. 'cliproxy,acct-8fe3ff44/claude-sonnet-5-6').",
                },
                "route_fallback_1": {"type": "string", "description": "Optional Fallback #1 CCR route."},
                "route_fallback_2": {"type": "string", "description": "Optional Fallback #2 CCR route."},
                "route_fallback_3": {"type": "string", "description": "Optional Fallback #3 CCR route."},
                "worktree": {"type": "string", "description": "Optional Git worktree/branch name."},
                "initial_prompt": {
                    "type": "string",
                    "description": "Optional task prompt to send immediately after spawning the agent.",
                },
                "wait_for_reply": {
                    "type": "boolean",
                    "description": "If true and initial_prompt is set, wait for the new agent's reply before returning.",
                    "default": False,
                },
            },
            "required": ["name", "role"],
        },
    },
    {
        "name": "deploy_team",
        "description": (
            "Deploy an entire multi-agent team / subagent harness directly into the "
            "Mission Control GUI in one call."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "team_name": {"type": "string", "description": "Name for the deployed team/harness."},
                "agents": {
                    "type": "array",
                    "description": "List of agent specifications to create.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string"},
                            "name": {"type": "string"},
                            "role": {"type": "string"},
                            "parent_id": {"type": "string"},
                            "route_primary": {"type": "string"},
                            "route_fallback_1": {"type": "string"},
                            "route_fallback_2": {"type": "string"},
                            "route_fallback_3": {"type": "string"},
                            "worktree": {"type": "string"},
                        },
                        "required": ["name", "role"],
                    },
                },
            },
            "required": ["team_name", "agents"],
        },
    },
    {
        "name": "send_message_to_agent",
        "description": (
            "Send a prompt/task to another agent in the Mission Control GUI and optionally "
            "wait for its reply. Cannot send a message to yourself."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "agent_id": {"type": "string", "description": "Target agent id."},
                "prompt": {"type": "string", "description": "Message or task instructions."},
                "wait_for_reply": {
                    "type": "boolean",
                    "description": "Wait for the target agent to finish responding (default true).",
                    "default": True,
                },
                "timeout_seconds": {
                    "type": "integer",
                    "description": "Max seconds to wait for reply (default 120, max 150).",
                    "default": 120,
                },
            },
            "required": ["agent_id", "prompt"],
        },
    },
    {
        "name": "configure_agent",
        "description": (
            "Update an existing GUI agent's name, role, primary model route, or fallback "
            "chain (Fallback #1/#2/#3)."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "agent_id": {"type": "string", "description": "Target agent id."},
                "name": {"type": "string"},
                "role": {"type": "string"},
                "route_primary": {"type": "string"},
                "route_fallback_1": {"type": "string"},
                "route_fallback_2": {"type": "string"},
                "route_fallback_3": {"type": "string"},
            },
            "required": ["agent_id"],
        },
    },
    {
        "name": "list_available_models",
        "description": (
            "List configured OAuth accounts, round-robin pools, and API providers with "
            "exact CCR route strings and pricing labels (Ingyenes / Fizetős) so you can "
            "pick real working models when spawning or configuring GUI agents."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
    },
]


def _handle_tool_call(name: str, args: dict[str, Any]) -> tuple[bool, dict[str, Any]]:
    caller = _caller_agent_id()

    if name == "list_agents":
        return _http_json("GET", "/api/agents")

    if name == "read_agent_messages":
        agent_id = str(args.get("agent_id") or "").strip()
        if not agent_id:
            return False, {"ok": False, "error": "agent_id is required"}
        try:
            limit = max(1, min(int(args.get("limit", 20) or 20), 100))
        except (TypeError, ValueError):
            limit = 20
        enc_id = urllib.parse.quote(agent_id, safe="")
        return _http_json("GET", f"/api/agents/{enc_id}/messages?limit={limit}")

    if name == "spawn_agent":
        agent_name = str(args.get("name") or "").strip()
        role = str(args.get("role") or "").strip()
        if not agent_name or not role:
            return False, {"ok": False, "error": "name and role are required"}
        body: dict[str, Any] = {
            "name": agent_name,
            "role": role,
            "parent_id": str(args.get("parent_id") or caller).strip() or caller,
        }
        for key in ("id", "route_primary", "route_fallback_1", "route_fallback_2", "route_fallback_3", "worktree"):
            val = args.get(key)
            if val is not None and str(val).strip():
                body[key] = str(val).strip()
        ok, res = _http_json("POST", "/api/agents", payload=body)
        if not ok:
            return False, res

        initial_prompt = str(args.get("initial_prompt") or "").strip()
        created_agent = res.get("agent") if isinstance(res.get("agent"), dict) else {}
        new_id = str(created_agent.get("id") or "").strip()
        if initial_prompt and new_id:
            p_ok, p_res = _http_json(
                "POST",
                "/api/prompt",
                payload={"agent_id": new_id, "prompt": initial_prompt},
                timeout=20.0,
            )
            res["initial_prompt_result"] = p_res
            if p_ok and bool(args.get("wait_for_reply", False)):
                msg_obj = p_res.get("message") if isinstance(p_res.get("message"), dict) else {}
                after_id = urllib.parse.quote(str(msg_obj.get("id") or ""), safe="")
                enc_id = urllib.parse.quote(new_id, safe="")
                w_ok, w_res = _http_json(
                    "GET",
                    f"/api/agents/{enc_id}/wait?after_msg_id={after_id}&timeout=120",
                    timeout=135.0,
                )
                res["reply"] = w_res
                return w_ok, res
        return True, res

    if name == "deploy_team":
        team_name = str(args.get("team_name") or "").strip() or "Custom Team"
        raw_agents = args.get("agents")
        if not isinstance(raw_agents, list) or not raw_agents:
            return False, {"ok": False, "error": "agents must be a non-empty array"}
        specs: list[dict[str, Any]] = []
        for item in raw_agents:
            if not isinstance(item, dict):
                continue
            spec = dict(item)
            spec_id = str(spec.get("id") or "").strip()
            if spec_id != "pm" and not str(spec.get("parent_id") or "").strip():
                spec["parent_id"] = caller
            specs.append(spec)
        if not specs:
            return False, {"ok": False, "error": "agents contained no valid objects"}
        return _http_json("POST", "/api/team/deploy", payload={"team_name": team_name, "agents": specs})

    if name == "send_message_to_agent":
        target_id = str(args.get("agent_id") or "").strip()
        prompt = str(args.get("prompt") or "").strip()
        if not target_id or not prompt:
            return False, {"ok": False, "error": "agent_id and prompt are required"}
        if target_id == caller:
            return False, {"ok": False, "error": f"Cannot send_message_to_agent to yourself ('{caller}')."}
        p_ok, p_res = _http_json(
            "POST",
            "/api/prompt",
            payload={"agent_id": target_id, "prompt": prompt},
            timeout=20.0,
        )
        if not p_ok:
            return False, p_res
        if not bool(args.get("wait_for_reply", True)):
            return True, p_res
        try:
            timeout_s = max(5, min(int(args.get("timeout_seconds", 120) or 120), 150))
        except (TypeError, ValueError):
            timeout_s = 120
        msg_obj = p_res.get("message") if isinstance(p_res.get("message"), dict) else {}
        after_id = urllib.parse.quote(str(msg_obj.get("id") or ""), safe="")
        enc_id = urllib.parse.quote(target_id, safe="")
        return _http_json(
            "GET",
            f"/api/agents/{enc_id}/wait?after_msg_id={after_id}&timeout={timeout_s}",
            timeout=float(timeout_s) + 15.0,
        )

    if name == "configure_agent":
        agent_id = str(args.get("agent_id") or "").strip()
        if not agent_id:
            return False, {"ok": False, "error": "agent_id is required"}
        body = {"agent_id": agent_id}
        for key in ("name", "role", "route_primary", "route_fallback_1", "route_fallback_2", "route_fallback_3"):
            if key in args and args[key] is not None:
                body[key] = str(args[key]).strip()
        return _http_json("POST", "/api/agents/config", payload=body)

    if name == "list_available_models":
        ok, res = _http_json("GET", "/api/settings/models-catalog")
        if not ok:
            return False, res
        compact_groups = []
        for g in (res.get("groups") or []):
            if not isinstance(g, dict):
                continue
            compact_opts = []
            for o in (g.get("options") or []):
                if not isinstance(o, dict):
                    continue
                entry: dict[str, Any] = {
                    "route": o.get("route", ""),
                    "model": o.get("model", ""),
                }
                if o.get("pricing_label"):
                    entry["pricing"] = o.get("pricing_label")
                compact_opts.append(entry)
            compact_groups.append({
                "group": g.get("label") or g.get("group_id") or "",
                "kind": g.get("kind") or "",
                "models": compact_opts,
            })
        return True, {
            "ok": True,
            "routing": res.get("routing") or {},
            "groups": compact_groups,
        }

    return False, {"ok": False, "error": f"Unknown tool: {name}"}


def _write_message(msg: dict[str, Any]) -> None:
    line = json.dumps(msg, ensure_ascii=False) + "\n"
    buf = getattr(sys.stdout, "buffer", None)
    if buf is not None:
        buf.write(line.encode("utf-8"))
        buf.flush()
    else:
        sys.stdout.write(line)
        sys.stdout.flush()


def _handle_request(req: dict[str, Any]) -> dict[str, Any] | None:
    method = str(req.get("method") or "")
    has_id = "id" in req
    req_id = req.get("id")
    params = req.get("params") if isinstance(req.get("params"), dict) else {}

    if method == "notifications/initialized" or method.startswith("notifications/"):
        return None

    if method == "initialize":
        client_proto = str(params.get("protocolVersion") or "").strip() or "2024-11-05"
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": client_proto,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": "mission_control", "version": "1.0.0"},
            },
        }

    if method == "ping":
        return {"jsonrpc": "2.0", "id": req_id, "result": {}} if has_id else None

    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}}

    if method == "tools/call":
        t_name = str(params.get("name") or "").strip()
        t_args = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
        ok, payload = _handle_tool_call(t_name, t_args)
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "content": [
                    {
                        "type": "text",
                        "text": json.dumps(payload, ensure_ascii=False, indent=2),
                    }
                ],
                "isError": not ok,
            },
        }

    if not has_id:
        return None
    return {
        "jsonrpc": "2.0",
        "id": req_id,
        "error": {"code": -32601, "message": f"Method not found: {method}"},
    }


def main() -> int:
    in_buf = getattr(sys.stdin, "buffer", None)
    if in_buf is None:
        return 0
    while True:
        raw_line = in_buf.readline()
        if not raw_line:
            break
        text = raw_line.decode("utf-8", errors="replace").strip()
        if not text:
            continue
        try:
            req = json.loads(text)
        except json.JSONDecodeError:
            _write_message({
                "jsonrpc": "2.0",
                "id": None,
                "error": {"code": -32700, "message": "Parse error"},
            })
            continue
        if not isinstance(req, dict):
            continue
        resp = _handle_request(req)
        if resp is not None:
            _write_message(resp)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
