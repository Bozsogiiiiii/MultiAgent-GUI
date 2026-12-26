#!/usr/bin/env python3

from __future__ import annotations

import re

# (code, pattern, title, explanation). First match wins, so specific rules come first.
_RULES: tuple[tuple[str, str, str, str], ...] = (
    ("MC-LIMIT", r"usage limit|hit your (?:\w+ )?limit|(?:5.?hour|weekly|daily|monthly) limit|limit reached|insufficient_quota|quota (?:exceeded|exhausted)|exceeded your (?:current )?quota|RESOURCE_EXHAUSTED",
     "Usage limit reached", "You have hit the usage limit for this account or provider. Wait for the limit to reset, or switch to another account or model (Settings → Routing)."),
    ("HTTP 402", r"\b402\b|payment required|insufficient (?:credit|balance|funds)|credit balance is too low",
     "Not enough credit", "You are out of credit at this provider. Top up your balance, or choose another model."),
    ("HTTP 429", r"\b429\b|rate.?limit|too many requests",
     "Too many requests", "Too many requests were sent in a short time. Wait a minute or two, then try again."),
    ("HTTP 401", r"\b401\b|unauthorized|authentication_error|invalid (?:x-)?api.?key|token (?:has )?expired|please run /login",
     "Authentication failed", "The API key is wrong or your sign-in has expired. Check the key, or sign in again (Settings → Accounts / API)."),
    ("HTTP 403", r"\b403\b|forbidden|permission_error",
     "Access denied", "Your account does not have access to this model or service."),
    ("MC-CONTEXT", r"\b413\b|context.?length|prompt is too long|request_too_large|maximum context|too many tokens",
     "Conversation too long", "The request does not fit in the model's context. Start a new conversation, send shorter text, or choose a model with a larger context."),
    ("HTTP 404", r"\b404\b|not_found_error|model.{0,40}(?:not found|does not exist|not supported)",
     "Model not found", "The selected model does not exist or is no longer available from this provider. Choose another one."),
    ("HTTP 529", r"\b529\b|overloaded",
     "Provider overloaded", "The provider's servers are busy right now. Try again in a few minutes."),
    ("HTTP 500", r"\b500\b|internal server error|api_error",
     "Provider error", "The provider had an internal error. The problem is not on your computer; try again."),
    ("HTTP 502/503", r"\b50[23]\b|bad gateway|service unavailable",
     "Service unavailable", "The provider or the router is temporarily not responding. Try again later."),
    ("MC-TIMEOUT", r"\b504\b|timed? ?out|ETIMEDOUT",
     "Request timed out", "The model did not answer in time. Try again, or choose a faster model."),
    ("MC-NETWORK", r"ECONNREFUSED|ECONNRESET|ENOTFOUND|connection (?:error|refused|reset)|fetch failed|unable to connect|getaddrinfo",
     "No connection", "Could not reach the provider or the local router (CCR). Check your internet connection and restart the app."),
    ("MC-CLI", r"Failed to launch Claude CLI|CLI not found",
     "Claude CLI will not start", "The Claude Code command-line program is missing or cannot be started. Reinstall it."),
    ("HTTP 400", r"\b400\b|invalid_request_error|bad request",
     "Bad request", "The provider rejected the request, often because this model does not support a feature. Try another model."),
)

_COMPILED = tuple((code, re.compile(rx, re.IGNORECASE), title, text) for code, rx, title, text in _RULES)


def classify(message: str) -> dict[str, str]:
    for code, pattern, title, text in _COMPILED:
        if pattern.search(message or ""):
            return {"code": code, "title": title, "text": text}
    return {
        "code": "MC-UNKNOWN",
        "title": "Unknown error",
        "text": "This error is not recognized yet. Send it to the developer with the \"Report error\" button.",
    }
