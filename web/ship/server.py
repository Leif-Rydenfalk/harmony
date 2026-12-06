#!/usr/bin/env python3
"""Aetherplant Distributed DAW — Local Studio + Native ce-net `.cell/` Runtime Server (port 4190).

Serves:
  - All DAW web apps (`orchestra.html`, `melody.html`, `composer.html`, `studio.html`, `forest.html`, `ship.html`)
  - Real `ce-dot` `.cell/` manifests & schemas (`/.cell/*`, `/daw-cell/.cell/*`)
  - Native typed `.cell/` capability RPC (`POST /ops/<op_name>`) backed directly by `daw-cell/cell.py`
    with SHA-256 per-tenant isolated `TenantStateStore` (100% compatible with `ce-dot serve`!)
  - `/health` health probe + browser telemetry collector
"""
import hashlib
import importlib.util
import json
import mimetypes
import os
import threading
import time
from dataclasses import dataclass
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent
TELEMETRY_FILE = ROOT / "telemetry.jsonl"
STATE_ROOT = ROOT / "ce-net-profile" / "dotcell-tenants"
STATE_ROOT.mkdir(parents=True, exist_ok=True)

mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/json", ".cell")


# Load our native ce-dot `daw-cell/cell.py` capability module!
def _load_daw_cell_module():
    mod_path = ROOT / "daw-cell" / "cell.py"
    spec = importlib.util.spec_from_file_location("aetherplant_daw_cell", str(mod_path))
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)
    return mod


DAW_CELL = _load_daw_cell_module()
_STATE_LOCK = threading.Lock()


class TenantStateStore:
    """Drop-in compatible with `ce_dotcell.auth.TenantStateStore` (SHA-256 per-tenant namespace)."""

    def __init__(self, tenant_id: str):
        self.tenant_id = tenant_id
        ns = hashlib.sha256(tenant_id.encode("utf-8")).hexdigest()[:24]
        self.dir = STATE_ROOT / ns
        self.dir.mkdir(parents=True, exist_ok=True)
        self.file = self.dir / "state.json"

    def _read(self) -> dict:
        if not self.file.exists():
            return {}
        try:
            data = json.loads(self.file.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    def _write(self, data: dict) -> None:
        tmp = self.dir / f"state.{os.getpid()}.{threading.get_ident()}.tmp"
        tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
        tmp.replace(self.file)

    def get(self, key: str):
        with _STATE_LOCK:
            return self._read().get(key)

    def put(self, key: str, value) -> None:
        with _STATE_LOCK:
            d = self._read()
            if value is None:
                d.pop(key, None)
            else:
                d[key] = value
            self._write(d)

    def delete(self, key: str) -> None:
        self.put(key, None)

    def list_keys(self) -> list[str]:
        with _STATE_LOCK:
            return sorted(self._read().keys())


@dataclass
class ExecutionContext:
    tenant_id: str
    user_id: str
    cell_name: str
    op_name: str
    state: TenantStateStore


def invoke_dotcell_op(op_name: str, payload: dict, tenant_id: str = "leif@ce-net", user_id: str = "leif") -> tuple[int, dict]:
    if op_name.startswith("_"):
        return 403, {"ok": False, "error": f"private op forbidden: {op_name}"}
    fn = getattr(DAW_CELL, op_name, None)
    if not callable(fn):
        return 404, {"ok": False, "error": f"unknown .cell op: {op_name}"}
    ctx = ExecutionContext(
        tenant_id=tenant_id,
        user_id=user_id,
        cell_name="aetherplant.daw",
        op_name=op_name,
        state=TenantStateStore(tenant_id),
    )
    try:
        res = fn(payload if isinstance(payload, dict) else {}, ctx)
        return 200, res if isinstance(res, dict) else {"ok": True, "result": res}
    except Exception as exc:
        return 500, {"ok": False, "error": str(exc)}


class AetherHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        p = getattr(self, "path", "")
        if p.startswith("/samples/") or p.endswith(".wasm"):
            self.send_header("Cache-Control", "public, max-age=3600")
        elif p.endswith(".html") or p in ("", "/"):
            # Allow browser Back/Forward bfcache while always revalidating fresh loads!
            self.send_header("Cache-Control", "no-cache, must-revalidate")
        else:
            self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def _send_json(self, obj, code=200):
        body = json.dumps(obj, separators=(",", ":")).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _caller_identity(self) -> tuple[str, str]:
        tenant = (self.headers.get("X-CE-Tenant") or "leif@ce-net").strip()[:80]
        user = (self.headers.get("X-CE-User") or "leif").strip()[:80]
        return tenant or "leif@ce-net", user or "leif"

    def log_message(self, fmt, *args):
        if args and str(args[0]).startswith("POST /api/telemetry"):
            return
        super().log_message(fmt, *args)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, Mcp-Session-Id, X-CE-Tenant, X-CE-User")
        self.end_headers()

    def _public_origin(self) -> str:
        host = (self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or "music.ce-net.com").strip()
        proto = (self.headers.get("X-Forwarded-Proto") or ("http" if host.startswith(("127.0.0.1", "localhost")) else "https")).strip()
        return f"{proto}://{host}"

    def _maybe_redirect_alias_host(self) -> bool:
        host = (self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or "").split(":")[0].strip().lower()
        if host in ("harmony.ce-net.com", "sound.ce-net.com"):
            loc = f"https://music.ce-net.com{self.path or '/'}"
            self.send_response(301)
            self.send_header("Location", loc)
            self.send_header("Cache-Control", "public, max-age=3600")
            self.end_headers()
            return True
        return False

    def do_GET(self):
        if self._maybe_redirect_alias_host():
            return
        parsed = urlparse(self.path)
        if parsed.path in ("", "/"):
            self.send_response(302)
            self.send_header("Location", "/marketplace.html")
            self.end_headers()
            return
        if parsed.path in ("/.well-known/harmony.json", "/.well-known/aetherplant.json"):
            tenant, user = self._caller_identity()
            code, res = invoke_dotcell_op("node_manifest", {"origin": self._public_origin()}, tenant, user)
            self._send_json(res, code)
            return
        if parsed.path == "/mcp":
            origin = self._public_origin()
            tools = getattr(DAW_CELL, "MCP_TOOLS", [])
            self._send_json({
                "ok": True,
                "name": "Harmony Music MCP Server",
                "protocol": "Model Context Protocol (Streamable HTTP JSON-RPC 2.0)",
                "endpoint": f"{origin}/mcp",
                "manifest": f"{origin}/.well-known/harmony.json",
                "github": "https://github.com/Leif-Rydenfalk/harmony",
                "tool_count": len(tools),
                "tools": [t["name"] for t in tools],
                "connect_snippet": {
                    "mcpServers": {
                        "harmony-music": {
                            "url": f"{origin}/mcp",
                            "transport": "streamable-http",
                        }
                    }
                },
            })
            return
        if parsed.path == "/health":
            tenant, user = self._caller_identity()
            _, info = invoke_dotcell_op("describe_daw_capabilities", {}, tenant, user)
            self._send_json({"ok": True, "runtime": "ce-dot/local", "cell": "harmony.daw", **info})
            return

        if parsed.path == "/api/telemetry":
            qs = parse_qs(parsed.query)
            limit = min(500, max(1, int(qs.get("limit", ["80"])[0])))
            events = []
            if TELEMETRY_FILE.exists():
                for ln in TELEMETRY_FILE.read_text(errors="replace").splitlines()[-limit:]:
                    try:
                        events.append(json.loads(ln))
                    except Exception:
                        pass
            self._send_json({"count": len(events), "events": events})
            return

        super().do_GET()

    def do_POST(self):
        if self._maybe_redirect_alias_host():
            return
        parsed = urlparse(self.path)
        tenant, user = self._caller_identity()

        # Live Open Streamable HTTP MCP Server (JSON-RPC 2.0): POST /mcp
        if parsed.path in ("/mcp", "/mcp/"):
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(min(length, 16 * 1024 * 1024)) if length > 0 else b"{}"
            try:
                req_obj = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception as exc:
                self._send_json({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": f"Parse error: {exc}"}}, 400)
                return
            mcp_handler = getattr(DAW_CELL, "handle_mcp_jsonrpc", None)
            if not callable(mcp_handler):
                self._send_json({"jsonrpc": "2.0", "id": None, "error": {"code": -32603, "message": "MCP handler unavailable"}}, 500)
                return
            def _inv(op_n, op_p):
                if op_n == "node_manifest" and "origin" not in op_p:
                    op_p = {**op_p, "origin": self._public_origin()}
                return invoke_dotcell_op(op_n, op_p, tenant, user)
            if isinstance(req_obj, list):
                outs = []
                for item in req_obj[:20]:
                    _c, r_out = mcp_handler(item, _inv)
                    if r_out is not None:
                        outs.append(r_out)
                self._send_json(outs, 200)
                return
            code, res_obj = mcp_handler(req_obj, _inv)
            if res_obj is None:
                self.send_response(code)
                self.end_headers()
                return
            self._send_json(res_obj, code)
            return

        # Native ce-dot `.cell/` Typed Capability RPC: POST /ops/<op_name>
        if parsed.path.startswith("/ops/"):
            op_name = parsed.path[len("/ops/"):].strip("/")
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(min(length, 16 * 1024 * 1024)) if length > 0 else b"{}"
            try:
                payload = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception as exc:
                self._send_json({"ok": False, "error": f"Invalid JSON: {exc}"}, 400)
                return
            code, res = invoke_dotcell_op(op_name, payload, tenant, user)
            self._send_json(res, code)
            return

        if parsed.path == "/api/telemetry":
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(min(length, 262144))
            try:
                payload = json.loads(raw.decode("utf-8"))
            except Exception as exc:
                payload = {"kind": "parse_error", "err": str(exc)}
            items = payload if isinstance(payload, list) else [payload]
            now = time.strftime("%Y-%m-%dT%H:%M:%S%z")
            with TELEMETRY_FILE.open("a", encoding="utf-8") as fh:
                for it in items:
                    if not isinstance(it, dict):
                        it = {"value": it}
                    it.setdefault("ts", now)
                    fh.write(json.dumps(it, separators=(",", ":")) + "\n")
            self._send_json({"ok": True})
            return

        if parsed.path == "/api/telemetry/clear":
            TELEMETRY_FILE.write_text("", encoding="utf-8")
            self._send_json({"ok": True})
            return

        self.send_error(404, "Not found")


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "4190"))
    srv = ThreadingHTTPServer(("127.0.0.1", port), AetherHandler)
    print(f"Harmony (music.ce-net.com) .cell/ DAW & MCP server listening on http://127.0.0.1:{port} (state: {STATE_ROOT})", flush=True)
    srv.serve_forever()
