#!/usr/bin/env python3
"""Static verification for the HAProxy Workbench repository.

Checks required files, local module references, security headers, packaging,
documentation slugs and the anonymisation of example data. This complements the
unit tests; it does not run a browser.
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
PRIVATE_MARKERS_FILE = ROOT / "scripts" / "private-markers.txt"
ERRORS: list[str] = []
CHECKS = 0

# These are deliberately fake examples. Real private markers belong in the
# gitignored scripts/private-markers.txt or in the
# HAPROXY_WORKBENCH_PRIVATE_MARKERS environment variable, never in this file.
DEFAULT_PRIVATE_MARKERS = [
    "private.invalid",
    "192.0.2.254",
    "example-agency",
    "service-a.private.invalid",
    "service-b.private.invalid",
]


def check(condition: bool, message: str) -> None:
    global CHECKS
    CHECKS += 1
    if not condition:
        ERRORS.append(message)


def read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except FileNotFoundError:
        ERRORS.append(f"Missing required file: {path.relative_to(ROOT)}")
        return ""


def load_private_markers() -> list[str]:
    """Load fake defaults plus optional local/CI markers that are not published."""
    markers = list(DEFAULT_PRIVATE_MARKERS)
    if PRIVATE_MARKERS_FILE.is_file():
        try:
            markers.extend(
                line.strip()
                for line in PRIVATE_MARKERS_FILE.read_text(encoding="utf-8").splitlines()
                if line.strip() and not line.lstrip().startswith("#")
            )
        except OSError:
            pass
    markers.extend(
        line.strip()
        for line in os.environ.get("HAPROXY_WORKBENCH_PRIVATE_MARKERS", "").splitlines()
        if line.strip()
    )
    return sorted(set(markers))


def require(path: str) -> None:
    check((ROOT / path).is_file(), f"Missing required file: {path}")


def main() -> int:
    for path in [
        "README.md",
        "SECURITY.md",
        "LICENSE",
        "package.json",
        "Dockerfile",
        "compose.yaml",
        ".dockerignore",
        "start.py",
        "docs/INSTALL.md",
        "docs/AI_ASSIST.md",
        ".env.example",
        "ai/Dockerfile",
        "ai/package.json",
        "ai/server/app.mjs",
        "ai/server/analysis.mjs",
        "ai/server/auth.mjs",
        "ai/server/config.mjs",
        "ai/server/opencode.mjs",
        "ai/server/prompt.mjs",
        "ai/server/setup-ai.mjs",
        "ai/server/hash-password.mjs",
        "ai/server/validator.mjs",
        "validator/Dockerfile",
        "validator/validator.py",
        "public/index.html",
        "public/LICENSE.txt",
        "public/version.json",
        "public/assets/css/app.css",
        "public/assets/js/app.js",
        "public/assets/js/config/parser.js",
        "public/assets/js/config/analyzer.js",
        "public/assets/js/config/simulate.js",
        "public/assets/js/config/wizard.js",
        "public/assets/js/config/bestpractices.js",
        "public/assets/js/config/style.js",
        "public/assets/js/config/change.js",
        "public/assets/js/config/drawio.js",
        "public/assets/js/pages/compare.js",
        "public/assets/js/data/samples.js",
        "public/assets/js/data/learn.js",
        "public/assets/js/data/glossary.js",
        "public/assets/js/data/versions.js",
        "scripts/smoke.py",
        "scripts/ai-setup-docker.sh",
        "scripts/check-js.mjs",
        ".github/workflows/ci.yml",
        ".github/workflows/docker-publish.yml",
        "docs/screenshots/home.png",
        "docs/screenshots/workbench.png",
        "docs/screenshots/analyze.png",
        "docs/screenshots/topology.png",
        "docs/screenshots/services.png",
        "docs/screenshots/security.png",
        "docs/screenshots/fix-dialog.png",
        "docs/screenshots/learning.png",
        "docs/screenshots/compare.png",
    ]:
        require(path)

    index = read(PUBLIC / "index.html")
    readme = read(ROOT / "README.md")
    check("docs/INSTALL.md" in readme, "README must link to the installation guide")
    check("docs/AI_ASSIST.md" in readme, "README must link to the AI assist guide")
    check("SECURITY.md" in readme, "README must link to the security policy")
    install_guide = read(ROOT / "docs" / "INSTALL.md")
    for heading in ("## Requirements", "## Quick install", "## Backup and restore", "## Troubleshooting"):
        check(heading in install_guide, f"docs/INSTALL.md is missing section: {heading}")
    ai_guide = read(ROOT / "docs" / "AI_ASSIST.md")
    for heading in ("## OneGate contract", "## OpenCode GO", "## Consent and redaction", "## HAProxy validator", "## Environment"):
        check(heading in ai_guide, f"docs/AI_ASSIST.md is missing section: {heading}")
    check("docker compose pull" in ai_guide, "AI guide must document plain docker compose pull")
    check("one upstream and one port" in ai_guide, "AI guide must document the single OneGate upstream")
    check("Workbench proxies `/api/*`" in ai_guide, "AI guide must document the Workbench /api proxy")
    env_example = read(ROOT / ".env.example")
    check("docker compose pull" in env_example, ".env.example must document plain docker compose pull")
    check("AI_UPSTREAM_URL" in env_example, ".env.example must document the Workbench /api proxy")
    check("AI_HOST_PORT" not in env_example, ".env.example must not expose the AI host port")
    security_policy = read(ROOT / "SECURITY.md")
    check("security/advisories/new" in security_policy, "SECURITY.md must explain private vulnerability reporting")
    check("Source allowlist limitations" in security_policy, "SECURITY.md must document source-ACL limits")
    check("AI assist" in security_policy, "SECURITY.md must document the optional AI data boundary")
    start_source = read(ROOT / "start.py")
    check("AI_UPSTREAM_URL" in start_source, "start.py must read the AI upstream URL")
    check("_proxy_api" in start_source, "start.py must implement the /api/* proxy")
    check("OneGate points at the Workbench only" in readme, "README must document the single OneGate upstream")

    # Local documentation links must resolve. External URLs and anchors are
    # left to the host and the Markdown renderer.
    for document in (ROOT / "README.md", ROOT / "docs" / "INSTALL.md", ROOT / "docs" / "AI_ASSIST.md", ROOT / "SECURITY.md"):
        content = read(document)
        for target in re.findall(r"\[[^\]]*\]\(([^)]+)\)", content):
            if target.startswith(("http://", "https://", "mailto:", "#")):
                continue
            path = target.split("#", 1)[0]
            if not path:
                continue
            resolved = (document.parent / path).resolve()
            check(resolved.is_file(), f"{document.relative_to(ROOT)} has broken local link: {target}")

    check("/assets/css/app.css" in index, "index.html must reference the local stylesheet")
    check("/assets/js/app.js" in index, "index.html must reference the local app module")
    check("/assets/js/theme-init.js" in index, "index.html must load the pre-paint theme init")
    check("/theme.js" in index, "index.html must load the runtime theme default")
    check(
        not re.search(r"<script(?![^>]*\bsrc=)[^>]*>", index),
        "index.html must not contain inline scripts (CSP script-src 'self')",
    )
    check(
        not re.search(r"<(?:link|script)[^>]+(?:href|src)=[\"']https?://", index),
        "index.html must not load external CSS or JavaScript",
    )
    check(
        not re.search(r"<link[^>]+rel=[\"']stylesheet[\"'][^>]+href=[\"'](?![/])", index),
        "stylesheet references must be local absolute paths",
    )
    for marker in ("data-build-number", "data-live-clock", "data-build-date"):
        check(marker in index, f"index.html lacks the build stamp slot: {marker}")
    version_js = read(PUBLIC / "assets/js/version.js")
    for marker in ("hourCycle: 'h23'", "data-build-number", "buildNumber", "formatBuildDate"):
        check(marker in version_js, f"version.js missing build/clock marker: {marker}")

    # Local ES module imports must resolve.
    js_files = sorted((PUBLIC / "assets" / "js").rglob("*.js"))
    check(len(js_files) >= 10, "expected a multi-module JavaScript application")
    import_pattern = re.compile(r"(?:from\s+|import\s*\()\s*[\"'](\.[^\"']+)[\"']")
    for file in js_files:
        content = read(file)
        for target in import_pattern.findall(content):
            resolved = (file.parent / target).resolve()
            check(resolved.is_file(), f"{file.relative_to(ROOT)} imports missing module {target}")

    # Documentation slugs used by findings and directive guides must exist.
    learn = read(PUBLIC / "assets/js/data/learn.js")
    article_slugs = set(re.findall(r"slug:\s*'([^']+)'", learn))
    check(len(article_slugs) >= 8, "expected at least eight learning articles")
    docs_slugs = set(re.findall(r"docs:\s*'([^']+)'", read(PUBLIC / "assets/js/config/analyzer.js")))
    for slug in sorted(docs_slugs):
        check(slug in article_slugs, f"analyzer links to missing learn article: {slug}")

    # Version-specific guidance must include the key upgrade facts.
    versions = read(PUBLIC / "assets/js/data/versions.js")
    for fact in ["3.3", "3.4", "program", "mailers", "ocsp-update", "duplicate"]:
        check(fact.lower() in versions.lower(), f"version guide is missing expected topic: {fact}")

    # Security headers in the Python server.
    start = read(ROOT / "start.py")
    for header in [
        "Content-Security-Policy",
        "script-src 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "Referrer-Policy",
        "X-Content-Type-Options",
        "Cross-Origin-Opener-Policy",
    ]:
        check(header in start, f"start.py is missing security header directive: {header}")
    check("list_directory" in start and "send_error(404" in start, "directory listing must be disabled")
    check("server_version" in start, "start.py must override the default server banner")
    check("version_string" in start, "start.py must not advertise the Python runtime")
    check("isprintable" in start, "start.py must sanitize request-log output")

    # Packaging.
    dockerfile = read(ROOT / "Dockerfile")
    check(
        bool(re.search(r"^USER\s+(?!root\b)\S+", dockerfile, re.MULTILINE)),
        "Dockerfile must run as a non-root user",
    )
    check("HEALTHCHECK" in dockerfile, "Dockerfile must define a healthcheck")
    check("public/version.json" in dockerfile, "Dockerfile must bake build metadata")
    compose = read(ROOT / "compose.yaml")
    check("ghcr.io/rogerbergling/haproxy-gui:latest" in compose, "compose must use the GHCR image")
    check("profiles:" not in compose, "compose must not hide AI services behind a profile")
    check("AI_UPSTREAM_URL" in compose, "compose must configure the Workbench /api proxy")
    check("8787:8787" not in compose, "compose must not publish the AI companion")
    check("AI_HOST_PORT" not in compose, "compose must not expose the AI host port")
    check("ghcr.io/rogerbergling/haproxy-gui-ai:latest" in compose, "compose must use the published AI image")
    for version in ("2.8", "3.0", "3.2", "3.4", "3.5"):
        check(
            f"ghcr.io/rogerbergling/haproxy-gui-validator:{version}" in compose,
            f"compose must use the published HAProxy {version} validator image",
        )
    check("read_only: true" in compose, "compose must use a read-only filesystem")
    check(
        compose.count("restart: unless-stopped") == 7,
        "every Compose service must restart unless stopped",
    )
    check(
        compose.count("ProxyHandler({})") == 6,
        "all container healthchecks must bypass proxies",
    )
    check("no-new-privileges:true" in compose, "compose must set no-new-privileges")
    check("cap_drop:" in compose, "compose must drop Linux capabilities")
    check("8004:8080" in compose, "compose must publish the documented port")
    check("watchtower:" not in compose.lower(), "compose must not include Watchtower")
    check("/var/run/docker.sock" not in compose, "compose must not mount the Docker socket")
    check("DOCKER_API_VERSION" not in compose, "compose must not pin a Watchtower Docker API version")

    validator_source = read(ROOT / "validator" / "validator.py")
    check("stubbedFiles" in validator_source, "validator must report stubbed external files")
    check("missing_paths" in validator_source, "validator must detect missing external files")
    check("VALIDATOR_STUB_CERT" in validator_source, "validator must support a stub certificate")
    validator_dockerfile = read(ROOT / "validator" / "Dockerfile")
    check("stub.pem" in validator_dockerfile, "validator image must include a stub certificate")
    ai_validator = read(ROOT / "ai" / "server" / "validator.mjs")
    check("stubbedFiles" in ai_validator, "AI validator client must forward stubbed files")
    ai_prompt = read(ROOT / "ai" / "server" / "prompt.mjs")
    check("validator.stubbedFiles" in ai_prompt, "AI prompt must explain stubbed external files")
    ai_page = read(PUBLIC / "assets" / "js" / "pages" / "ai.js")
    check("stubbedFiles" in ai_page, "AI page must show stubbed external files")
    check("ai-config-panel" in ai_page, "AI page must show the current configuration")
    check("data-ai-code" in ai_page, "AI page must render a line-numbered config panel")
    check("data-ai-line" in ai_page, "AI page must link line references to the config panel")
    ai_css = read(PUBLIC / "assets" / "css" / "app.css")
    check("ai-code-line" in ai_css, "AI config panel must have line styles")

    publish = read(ROOT / ".github/workflows/docker-publish.yml")
    check("ghcr.io" in publish, "publish workflow must target GHCR")
    check("linux/amd64,linux/arm64" in publish, "publish workflow must build multi-arch")
    check("packages: write" in publish, "publish workflow needs packages: write")
    check("publish-ai:" in publish, "publish workflow must publish the AI companion")
    check("publish-validator:" in publish, "publish workflow must publish the validators")
    check("ghcr.io/rogerbergling/haproxy-gui-ai" in publish, "publish workflow must target the AI image")
    check("ghcr.io/rogerbergling/haproxy-gui-validator" in publish, "publish workflow must target validator images")

    # Version metadata.
    try:
        version = json.loads(read(PUBLIC / "version.json"))
        for key in ("version", "imageTag", "commit", "buildDate"):
            check(key in version, f"version.json is missing key: {key}")
    except json.JSONDecodeError:
        ERRORS.append("public/version.json is not valid JSON")

    package = json.loads(read(ROOT / "package.json"))
    check(package.get("type") == "module", "package.json must be an ES module package")
    check("node --test" in package.get("scripts", {}).get("test", ""), "npm test must run node --test")

    # Personal data from the source configs must not leak into examples or docs.
    # The public defaults are fake; real markers are loaded from the optional
    # local file or environment variable so they are never committed.
    forbidden = load_private_markers()
    text_files = [
        file for file in ROOT.rglob("*")
        if file.is_file()
        and ".git" not in file.parts
        and file.suffix in {".js", ".json", ".md", ".py", ".yml", ".yaml", ".html", ".css", ".cfg"}
    ]
    for file in text_files:
        if file.resolve() in (Path(__file__).resolve(), PRIVATE_MARKERS_FILE.resolve()):
            continue
        content = read(file)
        for marker in forbidden:
            check(marker not in content, f"private data marker '{marker}' found in {file.relative_to(ROOT)}")

    if ERRORS:
        print(f"verification failed: {len(ERRORS)} issue(s) across {CHECKS} checks\n")
        for error in ERRORS:
            print(f"  - {error}")
        print()
        return 1

    print(f"verification passed: {CHECKS} checks")
    return 0


if __name__ == "__main__":
    sys.exit(main())
