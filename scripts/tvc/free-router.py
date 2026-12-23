#!/usr/bin/env python3
"""TVC free-model router: one OpenAI-compatible endpoint (127.0.0.1:4010/v1) that tries free providers in order.

Virtual models: "free" (big: code/plans) and "free-fast" (light chores). A provider that answers 429/5xx, times out
or errors is skipped for COOLDOWN seconds and the next one is tried; failover happens before the first byte, so
streaming works. Keys are read from ~/.tvc/*-key files at request time and never logged.
Free tiers may train on prompts: callers must not send secrets. GET /health shows the chain; GET /stats the counts.
"""
import json, os, sys, time, threading, urllib.request, urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

H = os.path.expanduser("~/.tvc")
COOLDOWN = 300
TIMEOUT = 90
PROVIDERS = {
    # Vercel Token Pass (GLM 5.3 allowance, no training). Use a Token Pass-scoped key so the limit is 429/403, never paid credits.
    "vercel": ("https://ai-gateway.vercel.sh/v1", "ai-gateway-key"),
    "groq": ("https://api.groq.com/openai/v1", "groq-key"),
    "openrouter": ("https://openrouter.ai/api/v1", "openrouter-key"),
    "gemini": ("https://generativelanguage.googleapis.com/v1beta/openai", "gemini-api-key"),
}
CHAINS = {
    "free": [("vercel", "zai/glm-5.3"), ("groq", "openai/gpt-oss-120b"), ("openrouter", "nvidia/nemotron-3-ultra-550b-a55b:free"),
             ("gemini", "gemini-3-flash-preview"), ("openrouter", "z-ai/glm-5.3:free"), ("groq", "qwen/qwen3.8-27b")],
    "free-fast": [("vercel", "deepseek/deepseek-v4.1-flash"), ("groq", "openai/gpt-oss-20b"), ("gemini", "gemini-3.5-flash-lite"),
                  ("openrouter", "google/gemma-4-31b-it:free"), ("groq", "openai/gpt-oss-120b")],
}
_down: dict = {}
_stats: dict = {}
_lock = threading.Lock()


def key(p):
    try:
        return open(os.path.join(H, PROVIDERS[p][1])).read().strip()
    except OSError:
        return None


def usable(p, m):
    return key(p) and _down.get((p, m), 0) <= time.time()


def mark(p, m, ok):
    with _lock:
        s = _stats.setdefault(f"{p}/{m}", {"ok": 0, "fail": 0})
        s["ok" if ok else "fail"] += 1
        if not ok:
            _down[(p, m)] = time.time() + COOLDOWN


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _json(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code); self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(b))); self.end_headers(); self.wfile.write(b)

    def do_GET(self):
        if self.path.startswith("/v1/models"):
            return self._json(200, {"object": "list", "data": [{"id": m, "object": "model"} for m in CHAINS]})
        if self.path == "/stats":
            return self._json(200, _stats)
        self._json(200, {"ok": True, "chains": {c: [f"{p}/{m}" for p, m in v if key(p)] for c, v in CHAINS.items()}})

    def do_POST(self):
        if not self.path.endswith("/chat/completions"):
            return self._json(404, {"error": "only /v1/chat/completions"})
        body = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))) or b"{}")
        chain = CHAINS.get(body.get("model"), CHAINS["free"])
        tried = [c for c in chain if usable(*c)] or chain  # all cooling down: try everything once
        last = "no provider has a key"
        for p, m in tried:
            if not key(p):
                continue
            req = urllib.request.Request(PROVIDERS[p][0] + "/chat/completions", method="POST",
                data=json.dumps({**body, "model": m}).encode(),
                headers={"user-agent": "tvc-free-router/1", "content-type": "application/json", "authorization": "Bearer " + key(p)})
            try:
                r = urllib.request.urlopen(req, timeout=TIMEOUT)
            except urllib.error.HTTPError as e:
                last = f"{p}/{m} HTTP {e.code}"
                if e.code in (400, 413, 422):  # request problem, not the provider's: still try next (limits differ)
                    mark(p, m, True); continue
                mark(p, m, False); continue
            except Exception as e:
                last = f"{p}/{m} {type(e).__name__}"; mark(p, m, False); continue
            mark(p, m, True)
            self.send_response(200)
            self.send_header("content-type", r.headers.get("content-type", "application/json"))
            self.send_header("x-free-router-model", f"{p}/{m}")
            self.send_header("connection", "close"); self.end_headers()
            try:
                while chunk := r.read(4096):
                    self.wfile.write(chunk); self.wfile.flush()
            except Exception:
                pass
            return
        self._json(503, {"error": {"message": "all free providers failed: " + last}})


if __name__ == "__main__":
    port = int(os.environ.get("TVC_FREE_ROUTER_PORT", "4010"))
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
