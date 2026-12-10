#!/usr/bin/env python3
"""Private HAProxy config validator.

Each container carries exactly one HAProxy version. The AI companion calls the
selected version over a private Docker network. This process never has outbound
network access in the supplied Compose profile and never writes outside /tmp.
"""

from __future__ import annotations

import json
import os
import re
import shutil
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
MAX_STUB_FILES = int(os.environ.get("VALIDATOR_MAX_STUB_FILES", "64"))
MAX_STUB_PASSES = int(os.environ.get("VALIDATOR_MAX_STUB_PASSES", "8"))
STUB_CERT = os.environ.get(
    "VALIDATOR_STUB_CERT",
    "/usr/local/share/haproxy-workbench/stub.pem",
)
SLOTS = threading.BoundedSemaphore(MAX_CONCURRENCY)

MISSING_FILE_HINT = re.compile(
    r"no such file|error opening file|unable to stat|cannot open|unable to load|not found",
    re.IGNORECASE,
)
QUOTED_PATH = re.compile(r"['\"<]([^'\"<>]+)['\">]")
ERRORFILE_CODE = re.compile(r"errorfile\s+(\d{3})\b")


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


def missing_paths(stderr: str) -> list[str]:
    """Extract absolute paths that HAProxy reported as missing or unreadable."""
    found: list[str] = []
    for line in stderr.splitlines():
        if not MISSING_FILE_HINT.search(line):
            continue
        for match in QUOTED_PATH.finditer(line):
            candidate = match.group(1).strip()
            if candidate.startswith("/") and candidate not in found:
                found.append(candidate)
    return found


def directive_for_path(config: str, path: str) -> str:
    """Classify a missing file from the directive that references it."""
    for line in config.splitlines():
        if path not in line:
            continue
        stripped = line.strip()
        if re.match(r"errorfile\b", stripped):
            return "errorfile"
        if re.search(r"\bcrt-list\b", stripped):
            return "cert-list"
        if re.search(r"\bcrt\b", stripped):
            return "cert"
        if re.search(r"\bca-file\b", stripped):
            return "cert"
        if re.search(r"\bcrl-file\b", stripped):
            return "crl"
        if re.search(r"\bmap(?:_[a-z]+)?\b", stripped):
            return "map"
        if re.search(r"\blua-load(?:-per-thread)?\b", stripped):
            return "lua"
    lower = path.lower()
    if lower.endswith(".http") or "/errors/" in lower:
        return "errorfile"
    if lower.endswith((".pem", ".crt", ".cer", ".key")):
        return "cert"
    if lower.endswith(".map"):
        return "map"
    if lower.endswith(".lua"):
        return "lua"
    if lower.endswith(".list"):
        return "cert-list"
    if lower.endswith(".crl"):
        return "crl"
    return "empty"


def write_stub(temp_dir: str, original: str, kind: str, config: str) -> str:
    """Create a safe sandbox stand-in for a missing external file."""
    if kind == "cert":
        if original.endswith("/"):
            cert_dir = os.path.join(temp_dir, "stub-certs")
            os.makedirs(cert_dir, exist_ok=True)
            dest = os.path.join(cert_dir, "stub.pem")
            if not os.path.exists(dest) and os.path.isfile(STUB_CERT):
                shutil.copyfile(STUB_CERT, dest)
            return f"{cert_dir}/"
        dest = os.path.join(temp_dir, "stub.pem")
        if not os.path.exists(dest):
            if os.path.isfile(STUB_CERT):
                shutil.copyfile(STUB_CERT, dest)
            else:
                open(dest, "w", encoding="utf-8").close()
        return dest

    if kind == "cert-list":
        cert = write_stub(temp_dir, original, "cert", config)
        dest = os.path.join(temp_dir, "stub.list")
        if not os.path.exists(dest):
            with open(dest, "w", encoding="utf-8") as handle:
                handle.write(f"{cert.rstrip('/')}/stub.pem\n" if cert.endswith("/") else f"{cert}\n")
        return dest

    if kind == "errorfile":
        code = 503
        for line in config.splitlines():
            if original in line:
                match = ERRORFILE_CODE.search(line)
                if match:
                    code = int(match.group(1))
                    break
        reason = {
            400: "Bad Request",
            401: "Unauthorized",
            403: "Forbidden",
            404: "Not Found",
            408: "Request Timeout",
            429: "Too Many Requests",
            500: "Internal Server Error",
            502: "Bad Gateway",
            503: "Service Unavailable",
            504: "Gateway Timeout",
        }.get(code, "Error")
        dest = os.path.join(temp_dir, f"stub-{code}.http")
        if not os.path.exists(dest):
            body = (
                f"HTTP/1.0 {code} {reason}\r\n"
                "Content-type: text/html\r\n"
                "Content-length: 0\r\n"
                "Cache-Control: no-cache\r\n"
                "Connection: close\r\n"
                "\r\n"
            ).encode("ascii")
            with open(dest, "wb") as handle:
                handle.write(body)
        return dest

    names = {
        "map": "stub.map",
        "lua": "stub.lua",
        "crl": "stub.crl",
        "empty": "stub.file",
    }
    dest = os.path.join(temp_dir, names.get(kind, "stub.file"))
    if not os.path.exists(dest):
        open(dest, "w", encoding="utf-8").close()
    return dest


def replace_path(config: str, original: str, replacement: str) -> str:
    """Replace a path token without touching longer paths that contain it."""
    pattern = re.compile(rf"(?<![\w./-]){re.escape(original)}(?![\w./-])")
    return pattern.sub(replacement, config)


def run_validation(config: str) -> dict:
    if not config.strip():
        raise ValueError("The configuration is empty.")
    # HAProxy 3.4+ treats a missing final LF as a truncated configuration.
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
        current = config
        stubbed: list[str] = []
        result: dict = {}

        for _ in range(MAX_STUB_PASSES + 1):
            with open(path, "w", encoding="utf-8", newline="\n") as handle:
                handle.write(current)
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
            except subprocess.TimeoutExpired as exc:
                duration_ms = round((time.monotonic() - started) * 1000)
                return {
                    "version": VERSION,
                    "exitCode": 124,
                    "timedOut": True,
                    "durationMs": duration_ms,
                    "stdout": (exc.stdout or "")[-20_000:] if isinstance(exc.stdout, str) else "",
                    "stderr": f"HAProxy validation exceeded {TIMEOUT_SECONDS:g}s.",
                    "stubbedFiles": stubbed,
                }

            duration_ms = round((time.monotonic() - started) * 1000)
            result = {
                "version": VERSION,
                "exitCode": completed.returncode,
                "timedOut": False,
                "durationMs": duration_ms,
                "stdout": completed.stdout[-20_000:],
                "stderr": completed.stderr[-20_000:],
            }
            if completed.returncode == 0:
                break

            missing = [item for item in missing_paths(completed.stderr) if item not in stubbed]
            if not missing or len(stubbed) >= MAX_STUB_FILES:
                break
            for original in missing:
                if len(stubbed) >= MAX_STUB_FILES:
                    break
                kind = directive_for_path(current, original)
                stub = write_stub(temp_dir, original, kind, current)
                current = replace_path(current, original, stub)
                stubbed.append(original)

        if stubbed:
            result["stubbedFiles"] = stubbed
            result["syntaxOnly"] = result.get("exitCode") == 0
            result["warning"] = (
                "Syntax was checked with sandbox stubs for missing external files. "
                "Those files and their contents were not validated: "
                + ", ".join(stubbed)
            )
        return result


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
