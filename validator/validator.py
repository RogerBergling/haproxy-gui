#!/usr/bin/env python3
"""Private HAProxy config validator.

Each container carries exactly one HAProxy version. The AI companion calls the
selected version over a private Docker network. This process never has outbound
network access in the supplied Compose profile and never writes outside /tmp.
"""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = os.environ.get("VALIDATOR_VERSION", "unknown")
PORT = int(os.environ.get("VALIDATOR_PORT", "8090"))
HAPROXY_BIN = os.environ.get("HAPROXY_BIN", "/usr/local/sbin/haproxy")
TIMEOUT_SECONDS = float(os.environ.get("VALIDATOR_TIMEOUT_SECONDS", "15"))
MAX_BODY_BYTES = int(os.environ.get("VALIDATOR_MAX_BODY_BYTES", "1000000"))
MAX_CONFIG_BYTES = int(os.environ.get("VALIDATOR_MAX_CONFIG_BYTES", "700000"))
MAX_CONCURRENCY = int(os.environ.get("VALIDATOR_CONCURRENCY", "2"))
SLOTS = threading.BoundedSemaphore(MAX_CONCURRENCY)


def json_response(handler: BaseHTTPRequestHandler, status: int, payload: dict) -> None:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("X-Content-Type-Options", "nosniff")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


def read_json(handler: BaseHTTPRequestHandler) -> dict:
    content_type = (handler.headers.get("Content-Type") or "").lower()
    if "application/json" not in content_type:
        raise ValueError("Content-Type must be application/json.")
    length = int(handler.headers.get("Content-Length") or "0")
    if length <= 0:
        raise ValueError("A JSON body is required.")
    if length > MAX_BODY_BYTES:
        raise ValueError("The request body is too large.")
    raw = handler.rfile.read(length)
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("The request body is not valid JSON.") from exc
    if not isinstance(data, dict):
        raise ValueError("The request body must be a JSON object.")
    return data


def run_validation(config: str) -> dict:
    if not config.strip():
        raise ValueError("The configuration is empty.")
    # HAProxy 3.4+ treats a missing final LF as a truncated configuration.
    # Normalize at the validation boundary so browser text without a trailing
    # newline does not produce a false fatal error.
    if not config.endswith("\n"):
        config += "\n"
    if len(config.encode("utf-8")) > MAX_CONFIG_BYTES:
        raise ValueError("The configuration is too large.")
    if not os.path.isfile(HAPROXY_BIN):
        return {
            "version": VERSION,
            "exitCode": 127,
            "timedOut": False,
            "durationMs": 0,
            "stdout": "",
            "stderr": f"HAProxy binary not found at {HAPROXY_BIN}.",
        }

    started = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="haproxy-validate-", dir="/tmp") as temp_dir:
        path = os.path.join(temp_dir, "haproxy.cfg")
        with open(path, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(config)
        env = {
            "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            "HOME": temp_dir,
            "LANG": "C",
            "LC_ALL": "C",
        }
        try:
            completed = subprocess.run(
                [HAPROXY_BIN, "-c", "-f", path],
                capture_output=True,
                text=True,
                timeout=TIMEOUT_SECONDS,
                cwd=temp_dir,
                env=env,
                check=False,
            )
            duration_ms = round((time.monotonic() - started) * 1000)
            return {
                "version": VERSION,
                "exitCode": completed.returncode,
                "timedOut": False,
                "durationMs": duration_ms,
                "stdout": completed.stdout[-20_000:],
                "stderr": completed.stderr[-20_000:],
            }
        except subprocess.TimeoutExpired as exc:
            duration_ms = round((time.monotonic() - started) * 1000)
            return {
                "version": VERSION,
                "exitCode": 124,
                "timedOut": True,
                "durationMs": duration_ms,
                "stdout": (exc.stdout or "")[-20_000:] if isinstance(exc.stdout, str) else "",
                "stderr": f"HAProxy validation exceeded {TIMEOUT_SECONDS:g}s.",
            }


class Handler(BaseHTTPRequestHandler):
    server_version = "HAProxyWorkbenchValidator"
    sys_version = ""

    def do_GET(self) -> None:  # noqa: N802
        if self.path.split("?", 1)[0] == "/health":
            json_response(self, 200, {"ok": True, "version": VERSION})
            return
        json_response(self, 404, {"error": "Not found."})

    def do_POST(self) -> None:  # noqa: N802
        if self.path.split("?", 1)[0] != "/validate":
            json_response(self, 404, {"error": "Not found."})
            return
        if not SLOTS.acquire(blocking=False):
            json_response(self, 429, {"error": "Validator is busy."})
            return
        try:
            data = read_json(self)
            config = data.get("config")
            if not isinstance(config, str):
                raise ValueError("The config field must be a string.")
            result = run_validation(config)
            json_response(self, 200, result)
        except ValueError as exc:
            json_response(self, 400, {"error": str(exc), "version": VERSION})
        except Exception as exc:  # pragma: no cover - defensive boundary
            json_response(self, 500, {"error": f"Validation failed: {exc}", "version": VERSION})
        finally:
            SLOTS.release()

    def log_message(self, fmt: str, *args) -> None:
        message = (fmt % args).replace("\n", " ").replace("\r", " ")
        print(f"{self.client_address[0]} {message}"[:1000], flush=True)


def main() -> None:
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    print(f"HAProxy {VERSION} validator listening on :{PORT}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
