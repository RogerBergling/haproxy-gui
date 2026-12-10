#!/usr/bin/env python3
"""HAProxy Workbench — hardened, zero-dependency static file server.

The application is a browser-only single-page app. This process never handles
configuration data and has no write path: it only serves files from ./public.

    python3 start.py                  # pick a free port (8080-8099) and open a browser
    python3 start.py --no-browser     # serve only
    python3 start.py --port 8080      # preferred port
    python3 start.py --host 0.0.0.0   # expose on the LAN (review the security page first)
"""

from __future__ import annotations

import argparse
import contextlib
import functools
import http.client
import http.server
import json
import os
import socket
import sys
import threading
import urllib.parse
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
WEB_ROOT = ROOT / "public"
WEB_ROOT_REAL = WEB_ROOT.resolve()
PORT_RANGE = range(8080, 8100)

APP_THEME_VALUES = {"dark", "light", "system"}
APP_THEME_ALIASES = {"auto": "system", "white": "light"}


def _theme_default() -> str:
    value = os.environ.get("APP_THEME", "dark").strip().lower()
    value = APP_THEME_ALIASES.get(value, value)
    return value if value in APP_THEME_VALUES else "dark"


APP_THEME = _theme_default()
THEME_JS = f'window.__APP_THEME__ = "{APP_THEME}";\n'

NO_CACHE = "no-store, no-cache, must-revalidate, max-age=0"

PROXY_BODY_LIMIT = 1_000_000
PROXY_TIMEOUT_SECONDS = 300
HOP_BY_HOP_HEADERS = frozenset({
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "trailers",
    "transfer-encoding",
    "upgrade",
})


def _ai_upstream() -> urllib.parse.SplitResult | None:
    """Parse the private AI companion URL used by the same-origin /api proxy."""
    raw = os.environ.get("AI_UPSTREAM_URL", "").strip()
    if not raw:
        return None
    try:
        parsed = urllib.parse.urlsplit(raw)
    except ValueError:
        return None
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return None
    return parsed


AI_UPSTREAM = _ai_upstream()

# Keep these in sync with the headers documented on the in-app security page.
SECURITY_HEADERS = {
    "Content-Security-Policy": (
        "default-src 'self'; "
        "script-src 'self'; "
        "style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data:; "
        "font-src 'self'; "
        "connect-src 'self'; "
        "object-src 'none'; "
        "base-uri 'none'; "
        "frame-ancestors 'none'; "
        "form-action 'none'"
    ),
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
}


class BoundedThreadingHTTPServer(http.server.ThreadingHTTPServer):
    """Threaded server with a hard worker cap and per-connection timeout."""

    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, *args, max_workers: int = 32, **kwargs):
        self._worker_slots = threading.BoundedSemaphore(max_workers)
        super().__init__(*args, **kwargs)

    def process_request(self, request, client_address):
        if not self._worker_slots.acquire(blocking=False):
            try:
                request.sendall(
                    b"HTTP/1.1 503 Service Unavailable\r\n"
                    b"Connection: close\r\nContent-Length: 0\r\n\r\n"
                )
            finally:
                self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self._worker_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._worker_slots.release()


class Handler(http.server.SimpleHTTPRequestHandler):
    timeout = 15
    """Static handler with strict routing, containment and no directory listing."""

    server_version = "HAProxyWorkbench"
    sys_version = ""

    def version_string(self) -> str:
        """Do not advertise the Python runtime or stdlib server version."""
        return self.server_version

    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".md": "text/markdown; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml",
        ".xml": "application/xml; charset=utf-8",
        ".txt": "text/plain; charset=utf-8",
        ".webmanifest": "application/manifest+json",
    }

    def end_headers(self) -> None:
        self.send_header("Cache-Control", NO_CACHE)
        for name, value in SECURITY_HEADERS.items():
            self.send_header(name, value)
        with contextlib.suppress(Exception):
            super().end_headers()

    def list_directory(self, path):  # noqa: N802 (stdlib naming)
        """Never expose directory indexes."""
        self.send_error(404, "Not found")
        return None

    @staticmethod
    def _safe_request_path(path: str) -> bool:
        """Reject control characters, including percent-encoded nulls."""
        try:
            decoded = urllib.parse.unquote(path, errors="replace")
        except (UnicodeError, ValueError):
            return False
        return not any(ord(char) < 0x20 or ord(char) == 0x7F for char in decoded)

    def _inside_web_root(self, path) -> bool:
        """True only when *path* resolves to the web root or a child of it."""
        try:
            resolved = Path(path).resolve()
        except (OSError, ValueError, UnicodeError):
            return False
        return resolved == WEB_ROOT_REAL or WEB_ROOT_REAL in resolved.parents

    def translate_path(self, path: str) -> str:  # noqa: N802 (stdlib naming)
        """Keep symlinks inside public/ instead of following them elsewhere."""
        if not self._safe_request_path(path):
            return str(WEB_ROOT_REAL / "__not_found__")
        try:
            translated = super().translate_path(path)
        except (OSError, ValueError, UnicodeError):
            return str(WEB_ROOT_REAL / "__not_found__")
        if not self._inside_web_root(translated):
            return str(WEB_ROOT_REAL / "__not_found__")
        return translated

    def send_head(self):
        """Re-check directory index files after symlink resolution."""
        path = self.translate_path(self.path)
        try:
            is_directory = Path(path).is_dir()
        except (OSError, ValueError, UnicodeError):
            is_directory = False
        if is_directory:
            for name in ("index.html", "index.htm"):
                index = Path(path) / name
                try:
                    exists = index.exists()
                except (OSError, ValueError, UnicodeError):
                    exists = False
                if exists and not self._inside_web_root(index):
                    self.send_error(404, "Not found")
                    return None
        return super().send_head()

    def _resolve_route(self) -> None:
        # Hash routing normally means every route is "/". Send extension-less
        # paths to the app shell so direct deep links still work.
        path = self.path.split("?", 1)[0].split("#", 1)[0]
        if not self._safe_request_path(path):
            return
        if path not in ("/", ""):
            try:
                candidate = (WEB_ROOT / path.lstrip("/")).resolve()
            except (OSError, ValueError, UnicodeError):
                return
            inside = candidate == WEB_ROOT_REAL or WEB_ROOT_REAL in candidate.parents
            if inside and not candidate.exists() and not Path(path).suffix:
                self.path = "/"

    def _serve_theme(self) -> None:
        """Serve the first-visit theme without a static file or auth gate."""
        body = THEME_JS.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/javascript; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            with contextlib.suppress(BrokenPipeError, ConnectionResetError):
                self.wfile.write(body)

    def _is_api_request(self) -> bool:
        path = self.path.split("?", 1)[0].split("#", 1)[0]
        return path == "/api" or path.startswith("/api/")

    def _send_json_error(self, status: int, message: str, code: str) -> None:
        body = json.dumps({"error": message, "code": code}).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            with contextlib.suppress(BrokenPipeError, ConnectionResetError):
                self.wfile.write(body)

    def _proxy_api(self) -> None:
        """Forward /api/* to the private AI companion from the same origin.

        OneGate only needs one upstream: this static Workbench. It injects
        x-onegate-secret into the request; this proxy preserves it so the AI
        companion can verify the OneGate boundary.
        """
        if AI_UPSTREAM is None:
            self._send_json_error(503, "AI companion is not configured.", "ai_unconfigured")
            return

        length_header = self.headers.get("Content-Length")
        if length_header is None and self.command in ("POST", "PUT", "PATCH"):
            self._send_json_error(411, "Content-Length is required.", "length_required")
            return
        try:
            length = int(length_header) if length_header is not None else 0
        except (TypeError, ValueError):
            self._send_json_error(400, "Invalid Content-Length.", "invalid_length")
            return
        if length < 0 or length > PROXY_BODY_LIMIT:
            self._send_json_error(413, "Request body is too large.", "too_large")
            return

        body = self.rfile.read(length) if length else None
        headers: dict[str, str] = {}
        for name, value in self.headers.items():
            lower = name.lower()
            if lower in HOP_BY_HOP_HEADERS or lower in {"content-length", "host"}:
                continue
            headers[name] = value
        headers["Host"] = self.headers.get("Host", AI_UPSTREAM.netloc)
        if not any(name.lower() == "x-real-ip" for name in headers):
            headers["X-Real-IP"] = self.client_address[0]
        forwarded_for = self.headers.get("X-Forwarded-For")
        headers["X-Forwarded-For"] = (
            f"{forwarded_for}, {self.client_address[0]}"
            if forwarded_for
            else self.client_address[0]
        )
        if body is not None:
            headers["Content-Length"] = str(len(body))
        elif self.command in ("POST", "PUT", "PATCH"):
            headers["Content-Length"] = "0"
        headers["Connection"] = "close"

        path = self.path if self.path.startswith("/") else f"/{self.path}"
        connection_class = (
            http.client.HTTPSConnection
            if AI_UPSTREAM.scheme == "https"
            else http.client.HTTPConnection
        )
        connection = connection_class(
            AI_UPSTREAM.hostname,
            AI_UPSTREAM.port,
            timeout=PROXY_TIMEOUT_SECONDS,
        )
        try:
            connection.request(self.command, path, body=body, headers=headers)
            response = connection.getresponse()
            response_body = response.read()
        except (TimeoutError, socket.timeout):
            self._send_json_error(504, "AI companion timed out.", "ai_timeout")
            return
        except (OSError, http.client.HTTPException):
            self._send_json_error(502, "AI companion is unavailable.", "ai_unreachable")
            return
        finally:
            connection.close()

        self.send_response(response.status, response.reason)
        for name, value in response.getheaders():
            lower = name.lower()
            if lower in HOP_BY_HOP_HEADERS or lower in {"content-length", "transfer-encoding"}:
                continue
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(response_body)))
        self.end_headers()
        if self.command != "HEAD":
            with contextlib.suppress(BrokenPipeError, ConnectionResetError):
                self.wfile.write(response_body)

    def do_GET(self) -> None:  # noqa: N802 (stdlib naming)
        if self._is_api_request():
            self._proxy_api()
            return
        if self.path.split("?", 1)[0].split("#", 1)[0] == "/theme.js":
            self._serve_theme()
            return
        self._resolve_route()
        super().do_GET()

    def do_HEAD(self) -> None:  # noqa: N802 (stdlib naming)
        if self._is_api_request():
            self._proxy_api()
            return
        if self.path.split("?", 1)[0].split("#", 1)[0] == "/theme.js":
            self._serve_theme()
            return
        self._resolve_route()
        super().do_HEAD()

    def do_POST(self) -> None:  # noqa: N802 (stdlib naming)
        if self._is_api_request():
            self._proxy_api()
            return
        self.send_error(405, "Method not allowed")

    def do_PUT(self) -> None:  # noqa: N802 (stdlib naming)
        if self._is_api_request():
            self._proxy_api()
            return
        self.send_error(405, "Method not allowed")

    def do_PATCH(self) -> None:  # noqa: N802 (stdlib naming)
        if self._is_api_request():
            self._proxy_api()
            return
        self.send_error(405, "Method not allowed")

    def do_DELETE(self) -> None:  # noqa: N802 (stdlib naming)
        if self._is_api_request():
            self._proxy_api()
            return
        self.send_error(405, "Method not allowed")

    def do_OPTIONS(self) -> None:  # noqa: N802 (stdlib naming)
        if self._is_api_request():
            self._proxy_api()
            return
        self.send_response(204)
        self.send_header("Allow", "GET, HEAD")
        self.end_headers()

    def log_message(self, fmt: str, *args) -> None:
        message = fmt % args
        message = "".join(char if char.isprintable() else " " for char in message)
        if len(message) > 512:
            message = f"{message[:509]}..."
        sys.stderr.write("  %s\n" % message)


def port_available(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind((host, port))
        except OSError:
            return False
    return True


def choose_port(host: str, requested: int | None) -> int:
    if requested:
        if port_available(host, requested):
            return requested
        print(f"Port {requested} is busy; looking for a free port instead…")
    for port in PORT_RANGE:
        if port_available(host, port):
            return port
    raise SystemExit("No free port in 8080–8099. Pass --port with another number.")


def main() -> int:
    parser = argparse.ArgumentParser(description="Serve the HAProxy Workbench.")
    parser.add_argument("--port", type=int, default=None, help="preferred port (default: first free 8080–8099)")
    parser.add_argument("--host", default="127.0.0.1", help="bind address (default: 127.0.0.1)")
    parser.add_argument("--no-browser", action="store_true", help="do not open a browser")
    args = parser.parse_args()

    if not (WEB_ROOT / "index.html").exists():
        print(f"Could not find {WEB_ROOT / 'index.html'}.", file=sys.stderr)
        return 1

    port = choose_port(args.host, args.port)
    handler = functools.partial(Handler, directory=str(WEB_ROOT))
    try:
        server = BoundedThreadingHTTPServer((args.host, port), handler)
    except OSError as exc:
        print(f"Could not start the server: {exc}", file=sys.stderr)
        return 1

    shown_host = "localhost" if args.host in ("127.0.0.1", "0.0.0.0") else args.host
    url = f"http://{shown_host}:{port}/"

    print()
    print("  HAProxy Workbench")
    print("  -----------------")
    print(f"  Serving : {WEB_ROOT}")
    print(f"  Open    : {url}")
    if AI_UPSTREAM:
        print(f"  AI proxy: {AI_UPSTREAM.scheme}://{AI_UPSTREAM.netloc}/api/*")
    else:
        print("  AI proxy: disabled")
    print("  Privacy : all configuration data stays in your browser")
    print("  Stop    : Ctrl+C")
    print()

    if not args.no_browser:
        timer = threading.Timer(0.7, lambda: webbrowser.open(url))
        timer.daemon = True
        timer.start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n  Stopped.")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
