# HAProxy Workbench

> **Live demos and hosted apps:** <https://blog.bergling.net/apps/>

**Project facts (2026-12-10):** version **1.10.0** · browser SPA + Python 3 static server + optional Node AI companion · 97 JavaScript tests, 562 checks, smoke test · MIT licensed.

[![CI](https://github.com/RogerBergling/haproxy-gui/actions/workflows/ci.yml/badge.svg)](https://github.com/RogerBergling/haproxy-gui/actions/workflows/ci.yml)

**A local-first HAProxy configuration studio: import, explain, analyze, visualize, simulate and safely change HAProxy configs — configuration data stays in your browser by default.**

[![Publish Docker image](https://github.com/RogerBergling/haproxy-gui/actions/workflows/docker-publish.yml/badge.svg)](https://github.com/RogerBergling/haproxy-gui/actions/workflows/docker-publish.yml)

```text
Import → parse → explain → analyze → visualize → simulate → add a service → export
                         ↕
                100-version local history
```

The default published container is a static file server. All parsing, analysis, topology rendering, request simulation, service planning and version history happen in your browser. There is no account system, database, upload endpoint, analytics script or third-party request unless the optional AI companion is explicitly enabled.

The optional **AI assist** service adds server-side OpenCode GO inference, deterministic analyzer review and real `haproxy -c` validation for 2.8, 3.0, 3.2, 3.4 and 3.5. It is disabled by default and requires OneGate 2FA plus a local AI-only account.

> **MIT licensed. Use at your own risk.** This is an independent tool, not official HAProxy software. Generated changes are annotated with the tool name, UTC date/time and action. Always review the old/new configuration and validate with `haproxy -c -f` against the exact production binary before deployment. No warranty is provided.

<img src="docs/haproxy-gui.svg" alt="HAProxy Workbench icon" width="96" height="96">

[![blog.bergling.net](https://img.shields.io/badge/blog-blog.bergling.net-21759b?logo=wordpress&logoColor=white)](https://blog.bergling.net)

---

## Screenshots

| Fix dialog (dark) | Home (light) |
|---|---|
| ![Health-check fix dialog in dark theme](docs/screenshots/fix-dialog.png) | ![Home in light theme](docs/screenshots/home-light.png) |

The `home.png` capture in this repository shows the health-check fix dialog
rather than the home screen, so it is labelled accordingly. `home-light.png`
shows the 1.4.2 home page. Regenerate the dark home capture when a browser is
available.

| Workbench | Analysis |
|---|---|
| ![Workbench](docs/screenshots/workbench.png) | ![Analysis](docs/screenshots/analyze.png) |

| Topology | Service wizard |
|---|---|
| ![Topology](docs/screenshots/topology.png) | ![Service wizard](docs/screenshots/services.png) |

| Learning mode | Compare files |
|---|---|
| ![Learning mode](docs/screenshots/learning.png) | ![Compare files](docs/screenshots/compare.png) |

| Warning fix with old/new config review |
|---|
| ![Warning fix](docs/screenshots/fix-dialog.png) |

![Security model](docs/screenshots/security.png)

All screenshots use the included anonymised example configurations.

---

## Documentation

| Guide | Contents |
|---|---|
| [Install, upgrade and operate](docs/INSTALL.md) | Docker Compose, `docker run`, local Python, reverse proxy/TLS, image pinning, backup/restore, uninstall and troubleshooting |
| [AI assist / OpenCode](docs/AI_ASSIST.md) | Optional AI companion, OneGate secret, local AI login, OpenCode GO, consent, redaction and HAProxy validators |
| [Security policy](SECURITY.md) | Threat model, source-ACL and AI data boundaries, supported versions and private vulnerability reporting |
| [Privacy and security model](#privacy-and-security-model) | What stays in the browser, what the container does and what it does not protect against |
| [Development](#development) | Test commands, build metadata and repository layout |

---

## The easy way to get it running

**You only need Docker with Compose. No account, database, build step or host-side Python/Node installation.**

```bash
curl -O https://raw.githubusercontent.com/RogerBergling/haproxy-gui/main/compose.yaml
docker compose pull
docker compose up -d
```

Open **<http://localhost:8004>**.

That is the whole installation for local use.

### Theme modes

`APP_THEME` sets the first-visit theme. The theme toggle saves the visitor's
explicit choice, which overrides this default.

| Value | Behavior |
|---|---|
| `dark` | Dark “control room” theme (default) |
| `light` | Light/white theme |
| `system` | Follow the browser/OS `prefers-color-scheme` |

Set it in `.env` when using Compose. A direct `python3 start.py` reads the
process environment only; export `APP_THEME` in the shell for that case.

```yaml
environment:
  APP_THEME: ${APP_THEME:-dark}
```

Invalid values fall back to `dark`. The default is served by `/theme.js` and
applied before first paint, so there is no theme flash.

### First five minutes

1. Click **Import configuration**, or open one of the two anonymised examples.
2. Open **Analyze** to see warnings and safe fixes.
3. Open **Topology** to see the routing graph and simulate a request.
4. Use **Add service** to preview a new HTTPS, HTTP/www or TLS-passthrough service, with an optional backend source-IP allowlist that denies every other request.
5. Use **Compare** for two files and **History** to compare or restore saved versions.

Everything — parsing, analysis, topology, simulation, history and generated changes — runs in your browser. Nothing is uploaded to the server unless you explicitly enable AI assist and consent to sending the selected config to OpenCode.

```bash
# Stop it
docker compose down

# Update later
docker compose pull
docker compose up -d --force-recreate
```

> **First pull/auth issue?** If GHCR says the package is private, make it public under **GitHub → Packages → Package settings**, or run `docker login ghcr.io` first. The optional AI services use separate `haproxy-gui-ai` and `haproxy-gui-validator` packages with the same visibility setting.
>
> **Exposing it beyond localhost?** The app has no built-in authentication or TLS. Keep it on localhost or put it behind an authenticated HTTPS reverse proxy you trust. Read the [installation guide](docs/INSTALL.md#reverse-proxy-and-https) and the [security model](#privacy-and-security-model) before making it public.

Want the full feature tour first? [See what it does](#what-it-does) or jump to the [installation reference](#installation-reference), [development setup](#development) and [HAProxy versions](#haproxy-versions).

---

## What it does

### Home page deployment stamp

The first page shows the application **version, build number, image tag, commit, build time and a live browser clock**, both in the hero build line and in the build card. The footer repeats the same build stamp. Values are baked into `/version.json` by the Docker build; local runs gracefully show `dev`/`local`. The build number is derived from the UTC build timestamp as `YYYYMMDD.HHMM`, build time is always shown in UTC, and the live clock is forced to a 24-hour cycle in every locale.

### Import, edit and export

- Import by file picker, drag-and-drop or paste. Files are read with the browser File API.
- A line-numbered source editor with live parse metrics.
- Export the current editor content as a `.cfg` file; copy it in one click.
- Structural parsing of `global`, `defaults`, `frontend`, `backend`, `listen`, `resolvers`, `peers`, `cache`, `ring`, `http-errors`, `mailers`, `program`, `fcgi-app`, `userlist`, `log-forward`, `crt-store`, `acme`, `traces` and other HAProxy sections.
- Unknown directives are preserved, never silently deleted. The tool does not pretend to be `haproxy -c`.

### Compare files

The dedicated **Compare** page loads two independent HAProxy files by picker, drag-and-drop or paste. It shows both complete configurations, the exact line diff, line counts, analyzer scores/error/warning counts and a clear changed/identical summary. Neither file is uploaded or saved to the server.

### Learn every row in your own config

- A **Learn this config** tab walks through every directive in the imported file, section by section. Each row shows its line number, the exact directive, what it does, its effective context, why it matters, syntax and links into the deeper guides.
- The Workbench **Structure** view remains available for quick technical inspection: section guides, effective modes, bind details and server/check state.
- An 11-article learning library covers the config mental model, TLS architectures, ACL/routing order, health checks and balancing, health-check safety, timeouts/logging, security, performance, operations, version upgrades and troubleshooting.
- A searchable **glossary** of 58 HAProxy terms with aliases and operator context.
- An **HAProxy versions** guide covering 2.6, 2.8, 3.0, 3.2, 3.3 and 3.4, including what changed, support/EOL context, breaking changes and a practical 2.x → 3.x upgrade checklist.
- The Learning page links directly to the row-by-row walkthrough for the currently loaded config.

### Analyze, warn and harden

The analyzer reports errors, warnings and recommendations across:

- Structure, references, duplicate names and duplicate binds
- Missing/unbounded timeouts and zero-timeout mistakes
- TLS minimum versions, ticket policy, weak ciphers and missing certificate sources
- Client-certificate trust, header injection and forwarded-scheme trust
- Upstream TLS without `verify required`, including `default-server` inheritance
- Missing browser security response headers, including HSTS coverage on TLS frontends
- Health checks without an explicit `timeout check`
- Health-check options that are inert because `check` is missing
- Logging, runtime socket permissions, `maxconn`, connection reuse and stick-table expiry
- HAProxy 3.x blockers: removed syntax, `program`/`mailers`, duplicate names, `enabled` dynamic servers, renamed OCSP tuning, deprecated directives

Each finding has a line number, explanation, why it matters and a concrete recommendation. The **Best practices** tab adds a pass/review/fail checklist plus opt-in, diff-previewed fixes for TLS baseline, missing timeouts, server health checks, browser security response headers, Runtime API hardening and client-IP forwarding. It also includes advisory checks for an explicit check timeout, upstream TLS verification, reload drain bounds and retry/redispatch semantics.

Findings that have a safe deterministic remediation expose a **Fix this** button directly. Clicking it shows:

- the full old configuration and the full new fixed configuration side by side
- the resolved fix summary
- score and error/warning deltas
- the exact line diff
- **Do you want this?** — what the change does and when it is appropriate
- **What you need to know** — prerequisites, risks and validation steps
- an explicit acknowledgment checkbox for changes that can affect production traffic
- an apply step that creates a new local history version

The health-check warning in the examples — “Health-check options are set but no server has `check`” — is fixed by enabling `check inter 5s fall 3 rise 3` only where the configured check is safe. Backends with a bare `option httpchk` are deliberately skipped: HAProxy sends `OPTIONS / HTTP/1.0` by default, and a 401/404/405 response would mark a working server DOWN. Those backends keep the warning and open the **guided HTTP health-check editor**, which asks for an explicit method, path, expected status, Host header, interval, fall/rise and timeout, shows a preview and the exact risks, and requires acknowledgment before saving. Single-server backends show a full-outage warning because a false positive removes the only server. The old version remains available in History. Warnings that require an environment-specific decision (certificate paths, client CA bundles, logging destinations) still show manual guidance rather than making an unsafe change.

The browser-header fix adds only missing `http-response set-header` directives: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, a conservative `Permissions-Policy`, and `Strict-Transport-Security: max-age=31536000` on TLS frontends. HSTS is conditioned on `ssl_fc` when the listener also accepts plaintext. It does not generate a Content-Security-Policy, and it warns that `DENY` can break iframes, HSTS is a long-lived browser commitment, and proxy `set-header` directives can override application headers.

### See and simulate the routing graph

- An SVG topology of clients → entry frontends → loopback TLS hand-offs → backends → servers.
- Clickable nodes with bind, rule and server details.
- Exact routing conditions in a separate table.
- Download the graph as **SVG** or as an editable **draw.io / diagrams.net** file with named nodes, route labels, dashed TLS hand-offs and a generated timestamp/risk note.
- A request simulator for HTTPS, HTTP and TLS/TCP passthrough. It traces:
  - the selected entry frontend and bind
  - request-level `http-request` returns/denies
  - `use_backend` rules in order (pass/no-match)
  - default backend selection
  - server selection and backup behaviour
  - loopback TLS hand-off into an internal terminating frontend
  - 503, reset, refusal and tunnel outcomes
- Mark servers down and see the failure path. Unsupported ACL expressions are reported and treated as no-match rather than faked.

### Add a service with context

The guided wizard asks for the full network shape rather than hiding it:

1. **Service type** — HTTPS website with TLS termination, HTTP/www website, or TLS passthrough by SNI
2. **Service identity** — service name, **DNS domain**, and hostnames. Short names are combined with the domain (`app` → `app.example.com`); `@` means the apex and `*.apps` wildcards are supported.
3. **Where it listens** — auto-detected target, an explicit existing frontend/bridge, or **create a new frontend** with explicit listen IP/interface, listen port and certificate path. Drag the new-service card onto a target or click the target.
4. **Where traffic goes** — separate upstream IP/hostname and upstream port, upstream TLS, health check and balancing.
5. **Backend source allowlist (optional)** — one or more IPv4/IPv6 source IPs or CIDRs. Empty means no restriction; otherwise the new backend allows only those sources and denies every other request (HTTP `403`, TCP at the content stage).
6. **Review** — diff, resolved listen/upstream values, style/placement explanation, current-vs-proposed routing and an interactive simulator that runs requests against the complete proposed file

When an allowlist is supplied, the generated backend follows the same shape as this example:

```haproxy
backend bk_verify
    mode http
    balance roundrobin

    # Allowed source subnets
    acl allowed_subnets src 192.168.4.0/24 10.10.0.0/16

    # Deny all other source IPs
    http-request deny deny_status 403 unless allowed_subnets

    server verify 192.168.4.40:8010
```

TCP-mode services cannot use `http-request`. They get `acl allowed_subnets src ...` plus `tcp-request content reject unless allowed_subnets` instead.

The allowlist is a **backend request control, not an edge firewall**. Disallowed clients can still reach the listener and other services on it. For HTTP, the `403` happens after host/SNI routing; for TCP, rejection happens when content is available, so it does not prevent connection floods or idle connections. Use an entry-frontend ACL when the restriction must happen before routing or at connection accept.

The wizard **refuses to add a backend source allowlist** when the service is placed behind a loopback TLS hand-off (including the included SNI bridge) or targets a frontend with a loopback bind. In that architecture HAProxy itself is the immediate peer, so `src` would evaluate `127.0.0.1`/`::1` instead of the client. Use an entry-frontend ACL; if you add PROXY protocol manually end-to-end, verify the resulting `src` value before relying on it. A `/0` entry is rejected; leave the field empty to disable the restriction.

Source ACLs are a network control, not authentication. HAProxy's `src` is the **immediate peer address**: behind another proxy, NAT or container network it is that device's address, and `option forwardfor` does not change it. Use PROXY protocol or an edge/frontend ACL when the proxy is not the client. The wizard displays these consequences before applying.

Generated edits follow the detected config design: indentation style, boxed or simple comments, new frontend after the last frontend, new backend after the last backend, and routes inserted before the first matching wildcard/rule or default backend. Each generated change is appended as a dated changelog entry at the top of the config, newest first, containing **HAProxy Workbench, UTC date/time, action and a use-at-your-own-risk notice**. Previous entries are preserved, so the config keeps its full modification history.

It inspects the running configuration and can place a new HTTPS host behind an existing TCP/SNI edge and loopback TLS terminator, add a direct route to an existing TLS frontend, reuse an existing HTTP/HTTPS listener, or generate a completely new frontend and backend. It generates the backend and routing rule, then shows:

- a line-by-line diff
- score/error/warning impact
- current vs proposed request simulation
- certificate, DNS, port and health-check caveats
- an explicit apply step that creates a new local version

### Optional AI assist

The AI companion is a separate, opt-in service. It is hidden and inactive unless OneGate authorizes the request and a local AI-only account is unlocked.

- **Ask** questions about the current configuration, with the deterministic analyzer context.
- **Verify** the config through the shared parser/analyzer, the selected HAProxy binary and an AI review.
- **Validate** with a real `haproxy -c -f` in a private sandbox.
- The AI page shows the saved configuration with line numbers. Validator `haproxy.cfg:NN` and AI `line NN` references jump to the matching line without leaving the page.
- Missing production certs, error pages, maps and Lua files are replaced with sandbox stubs for the syntax check and listed separately; their contents are not verified.
- Choose the OpenCode model and the HAProxy version: 2.8, 3.0, 3.2, 3.4 or 3.5.
- Full config is allowed, but private key blocks are rejected and obvious passwords/tokens are redacted before any provider request.
- Every Ask/Verify request requires explicit consent. Nothing runs on page load or import.
- AI output is advisory. It never applies changes; use the existing diff, acknowledgement, local history and validation workflow.

OneGate stays the app-wide 2FA boundary and injects `x-onegate-secret`. It points only at the Workbench; the Workbench proxies `/api/*` to the AI companion. A second local AI account protects inference only. The OpenCode key never reaches the browser.

Setup and threat model: **[docs/AI_ASSIST.md](docs/AI_ASSIST.md)**. The optional AI companion and all five HAProxy validators are published to GHCR and fetched by plain `docker compose pull`.

### 100-version local history

- Every import, manual save, service generation, best-practice apply and restore creates a local snapshot.
- Up to 100 versions, bounded by localStorage size.
- Compare **any two versions** — current vs snapshot or snapshot vs snapshot — with both complete configs and the exact line diff.
- Compare a version with the current config, download a snapshot, export all history as JSON, or restore in one click.
- Restores create a new snapshot, so a rollback can itself be inspected or undone.
- Clear history or all local data at any time.

---

## Privacy and security model

This is the important part. The default design is intentionally serverless for configuration data.

```text
Browser tab
  File API ──► parser ──► analyzer ──► SVG ──► simulator ──► localStorage
                                                               │
                                                        100 snapshots
Server / container
  static files + GET /version.json
  /api/* proxy only when AI is enabled
```

Optional AI services:

```text
Browser ── OneGate 2FA + x-onegate-secret ── Workbench (only OneGate upstream)
                                              ├── /       → static files
                                              └── /api/*  → AI companion
                                                              (internal only)
                                                              ├── OpenCode GO
                                                              └── private haproxy -c validators
```

- The default container runs a Python stdlib static file server. It has no database, no write path and no configuration storage. When AI is enabled, the same container proxies `/api/*` to the private AI companion.
- Imported configs are read by the browser and serialized into `localStorage` only.
- Without AI, the only same-origin fetch is `/version.json`, used for version, image tag, commit and build date. If it fails, the app shows `dev`. With AI enabled, the browser also calls `/api/*` on the same origin.
- No external fonts, CDNs, analytics, crash reporting or network calls by default.
- Strict CSP, `frame-ancestors 'none'`, `no-referrer`, `nosniff`, COOP/CORP and no-store caching.
- The Docker image runs as a non-root user, read-only, with all capabilities dropped and `no-new-privileges` in the included Compose file.
- User-controlled configuration text is escaped before rendering and is never evaluated as code.

### Optional AI mode changes the boundary

The AI companion is disabled by default. When enabled:

- The browser sends the current full configuration to the AI companion only after the local AI account login and an explicit per-request consent.
- Private key blocks are rejected. Obvious passwords, bearer tokens, cookies and configured secrets are redacted before the provider request.
- The AI companion calls OpenCode GO with a server-side key. That key never reaches the browser.
- OneGate 2FA and the `x-onegate-secret` header are required, and a second local AI-only password gate protects inference.
- The deterministic analyzer and the selected real HAProxy binary remain authoritative. AI output is advisory and is never auto-applied.
- AI prompts and answers are not stored by default. AI mode is still a data transfer to OpenCode Cloud; review the provider's data policy.
- The private validators run one HAProxy version each (2.8, 3.0, 3.2, 3.4, 3.5) with no network, a read-only filesystem and a bounded timeout.

See **[docs/AI_ASSIST.md](docs/AI_ASSIST.md)**.

### What it does **not** protect against

- **The static app has no built-in authentication or authorization.** Anyone who can reach the static listener can load it. Keep it bound to localhost or put an authenticated HTTPS reverse proxy in front of it. AI additionally requires OneGate and the local AI account.
- Anyone with access to this browser profile/device can read `localStorage`, including configs, internal hostnames, IPs and history.
- A malicious browser extension or compromised device can read page data.
- Private keys, passwords or API tokens pasted into a config are exposed to the browser profile, any exported file, and the AI provider if AI consent is given. **Do not put secrets in a config.** Private key blocks are rejected by the AI companion, but they are still exposed in the browser.
- The server operator can serve modified JavaScript. Use a trusted deployment or self-host from source.
- Exported configs and history JSON are plaintext infrastructure documents. Store them securely.
- AI answers can be wrong or hallucinate HAProxy directives. Real validation and human review remain mandatory.

Read the full model in the app at **Security & privacy** (`#/security`) or in [the security page source](public/assets/js/pages/security.js).

For vulnerability reporting and the supported-version policy, see [SECURITY.md](SECURITY.md). Do not open a public issue for a security problem.

**If you expose the container beyond localhost**, place it behind an HTTPS reverse proxy you trust and keep the image updated. The static host does not encrypt traffic between the browser and the server; the privacy property is about where the configuration is stored and processed, not about transport encryption. The default local launcher binds to `127.0.0.1`.

---

## Installation reference

The complete guide covers `docker run`, image digest pinning, reverse proxies, backup/restore, upgrades, uninstall and troubleshooting: **[docs/INSTALL.md](docs/INSTALL.md)**.

### Docker Compose

The repository includes a ready-to-use [`compose.yaml`](compose.yaml) that pulls the published image, publishes port **8004**, uses a read-only root filesystem and drops capabilities. It also defines the AI companion and HAProxy validators as normal services; `AI_ENABLED=false` keeps AI idle. It intentionally does **not** include Watchtower and does not mount the Docker socket.

```bash
curl -O https://raw.githubusercontent.com/RogerBergling/haproxy-gui/main/compose.yaml
docker compose pull
docker compose up -d
```

Open **<http://localhost:8004>**.

Update deliberately:

```bash
docker compose pull
docker compose up -d --force-recreate
```

If you are replacing an older Compose deployment that already started Watchtower, remove that orphaned container once:

```bash
docker compose up -d --remove-orphans
docker compose pull
docker compose up -d --force-recreate
```

Keep Watchtower out of this app’s deployment. A Docker-socket updater is a host-level privilege and an unattended supply-chain path; the app is stateless, so a reviewed pull/recreate is simple and safer.

Pull updates:

```bash
docker compose pull
docker compose up -d --force-recreate
curl -s http://localhost:8004/version.json | python3 -m json.tool
```

With the AI services enabled, the same `docker compose pull` also fetches their images.

If the first pull fails with an authentication error, the GHCR package is still private. Make each package public once under **GitHub → Packages → Package settings → Change visibility → Public** (`haproxy-gui`, `haproxy-gui-ai`, `haproxy-gui-validator`), or authenticate the host with `docker login ghcr.io`.

### Optional AI assist

Start the services first. The AI companion container includes Node, so you can create the AI-only credentials with `docker exec`; no host Node, npm, or setup script is required.

```bash
cp .env.example .env
docker compose pull
docker compose up -d
```

Generate the scrypt password hash:

```bash
read -s AI_PASSWORD
printf '%s' "$AI_PASSWORD" | docker exec -i haproxy-workbench-ai node ai/server/hash-password.mjs
unset AI_PASSWORD
```

Generate the session secret and the OneGate shared secret:

```bash
docker exec haproxy-workbench-ai node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
docker exec haproxy-workbench-ai node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

The first output is `AI_SESSION_SECRET`; the second is `ONEGATE_AI_SECRET`.

Put the results in `.env`. Keep the scrypt hash in single quotes so Compose does not treat `$` as a variable:

```dotenv
AI_ENABLED=true
AI_LOCAL_USER=admin
AI_LOCAL_PASSWORD_HASH='scrypt$...'
AI_SESSION_SECRET=...
ONEGATE_AI_SECRET=...
OPENCODE_API_KEY=oc_sk_...
AI_PUBLIC_ORIGIN=https://haproxy-workbench.og.bergling.net
```

Then recreate the AI container:

```bash
docker compose up -d --force-recreate
```

If `haproxy-workbench-ai` is not running, use the published image instead:

```bash
read -s AI_PASSWORD
printf '%s' "$AI_PASSWORD" | docker run --rm -i --entrypoint node \
  ghcr.io/rogerbergling/haproxy-gui-ai:latest ai/server/hash-password.mjs
unset AI_PASSWORD
```

`docker compose pull` fetches the static, AI and validator images. `docker compose up -d` starts all services; the AI companion stays idle until `AI_ENABLED=true`. For static-only, use `docker compose up -d haproxy-workbench`. To build the AI/validator images locally instead of pulling, use `docker compose up -d --build`.

If the AI page says **“AI companion is not configured”**, the Workbench container is missing `AI_UPSTREAM_URL`. Update `compose.yaml` and recreate the Workbench; the expected value is `http://haproxy-workbench-ai:8787`.

The optional `./scripts/ai-setup-docker.sh` performs the same steps interactively and writes `.env` with mode `0600`. It reuses the running **`haproxy-workbench-ai`** container, the built AI image, or the published AI image when available, then falls back to a disposable Node container. It does not use the static `haproxy-workbench`/`haproxy-gui` container, which has no Node.

OneGate points at the Workbench only and injects `x-onegate-secret` after 2FA. The Workbench proxies `/api/*` to the AI companion internally, so OneGate needs a single upstream. The AI UI stays hidden until the companion is enabled and reachable. The OpenCode key and local AI password remain server-side.

See **[docs/AI_ASSIST.md](docs/AI_ASSIST.md)** for the full setup, data boundary and validator model.

### Image tags and pinning

```text
ghcr.io/rogerbergling/haproxy-gui:latest
ghcr.io/rogerbergling/haproxy-gui:main
ghcr.io/rogerbergling/haproxy-gui:sha-<commit>
ghcr.io/rogerbergling/haproxy-gui:v<tag>     # when a version tag is pushed

ghcr.io/rogerbergling/haproxy-gui-ai:latest
ghcr.io/rogerbergling/haproxy-gui-ai:main
ghcr.io/rogerbergling/haproxy-gui-ai:sha-<commit>
ghcr.io/rogerbergling/haproxy-gui-ai:v<tag>  # when a version tag is pushed

ghcr.io/rogerbergling/haproxy-gui-validator:2.8
ghcr.io/rogerbergling/haproxy-gui-validator:3.0
ghcr.io/rogerbergling/haproxy-gui-validator:3.2
ghcr.io/rogerbergling/haproxy-gui-validator:3.4
ghcr.io/rogerbergling/haproxy-gui-validator:3.5
ghcr.io/rogerbergling/haproxy-gui-validator:<version>-sha-<commit>
```

`latest` moves when `main` is published. Pin a commit tag or digest for production:

```bash
docker pull ghcr.io/rogerbergling/haproxy-gui:latest
docker inspect --format '{{index .RepoDigests 0}}' ghcr.io/rogerbergling/haproxy-gui:latest
```

Use the resulting `ghcr.io/...@sha256:...` reference in Compose. See [image tags and reproducible updates](docs/INSTALL.md#image-tags-and-reproducible-updates).

Build the image yourself:

```bash
docker build -t haproxy-workbench:local .
docker run --rm -p 8004:8080 --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges:true haproxy-workbench:local
```

### Local, without Docker

Requires Python 3.10+ (stdlib only). No Node, build step or dependency install is needed at runtime.

```bash
python3 start.py
```

This picks the first free port in `8080–8099` and opens a browser. Use:

```bash
python3 start.py --port 8004 --host 127.0.0.1
python3 start.py --no-browser
```

Open the site through the server, not as a `file://` URL, because ES modules and same-origin fetches require HTTP.

### First run

1. Open **Home**.
2. Import a config, paste it, or open one of the two anonymised examples.
3. Inspect the **Workbench** source and structure.
4. Open **Analyze** for findings and best-practice fixes.
5. Open **Topology** to see the graph and simulate a request. Download it as SVG or draw.io.
6. Use **Add service**, including the domain, listen IP/port, optional source CIDRs and drag-and-drop placement, to preview a new HTTPS/HTTP/SNI route and simulate the complete proposed file.
7. Use **Compare** to compare two independent files, or **History** to compare any two saved versions.
8. Export or download from **History** whenever you need a backup.

### Backup, upgrades and removal

- Configurations and up to 100 snapshots live in **browser `localStorage`**, not in the container. Export the current `.cfg` and **History → Export history** before upgrades or browser cleanup.
- `localStorage` is scoped to the exact scheme, hostname and port. Changing the URL creates a different storage area; old data is not deleted but will not appear.
- Update with `docker compose pull && docker compose up -d --force-recreate`, then check `/version.json`. The pull includes the AI and validator images.
- Remove with `docker compose down`; there are no server-side volumes or databases to delete. Clear browser data separately.

See [install, backup and restore](docs/INSTALL.md#backup-and-restore) and [uninstall](docs/INSTALL.md#uninstall) for the full procedure.

---

## Included examples

Both examples are fully anonymised: documentation TLDs (`example.com`, `example.net`) and TEST-NET IP ranges only.

- **Example A — SNI passthrough + loopback termination**: a TCP edge inspects SNI, routes SSH/wildcard/partner/example.com traffic, hands selected hosts to a loopback TLS frontend, and returns explicit 421/404 fallbacks. It deliberately includes health-check options without server `check` lines, so the analyzer has something useful to explain and the guided HTTP check editor can turn a bare `option httpchk` into a safe explicit request.
- **Example B — Edge TLS + client metadata + stick tables**: one HTTP/HTTPS frontend, conditional TLS metadata headers, client-certificate header handling without verification, cookie stickiness and `http-reuse never`. It deliberately includes a frontend without a bind and an unverified client-certificate path.

The parser, analyzer, simulator and service wizard are tested against both architectures.

---

## HAProxy versions

The app targets HAProxy 3.x guidance and includes branch notes for:

| Branch | Type | Status in this guide |
|---|---|---|
| 3.4 | LTS | Current LTS |
| 3.3 | Stable | Short support; removals landed here |
| 3.2 | LTS | Supported |
| 3.0 | LTS | Supported |
| 2.8 | LTS | Mature; migration baseline |
| 2.6 | LTS | Older; plan an upgrade |

The version guide covers `crt-store`, dynamic backends, OpenTelemetry, duplicate-name enforcement, the 3.3 default balance change (roundrobin → random), removed `program`/mailers sections, Runtime API behaviour, `enabled` dynamic servers, the `tune.ssl.ocsp-update` rename and more. It links to the authoritative HAProxy release notes and configuration manual.

Version data was reviewed **2026-11-01**. Always check the latest patch level and exact EOL statement at <https://www.haproxy.org/>.

---

## Important limits

- **Not a compiler.** The parser is structural and version-agnostic by design. Run `haproxy -c -f <file>` with the exact binary and branch that will serve traffic.
- **Not a deployment tool.** It does not SSH, reload, call the Runtime API or push to a server.
- **Simulation is a model.** It supports a documented ACL subset (Host/SNI/path/method/source/SSL state), assumes HTTP/1.1 semantics, does not resolve DNS or inspect certificates, and does not simulate health-check timers. Unsupported expressions are reported.
- **Source ACLs are backend network policy, not authentication or an edge firewall.** The generated `src` ACL matches the immediate peer address and runs after routing. Do not treat it as user identity, and do not expect `X-Forwarded-For` to influence it. Loopback and bridge placements are rejected for source ACLs.
- **AI is not a compiler or authority.** AI assist combines the deterministic analyzer, a selected real `haproxy -c` run and an external model. The model can hallucinate directives or misread version behavior. Never apply its output without review and real validation.
- **AI mode is a data transfer.** The selected config, with detected secrets redacted and private key blocks rejected, is sent to OpenCode Cloud only after explicit consent. The default browser-only guarantee does not apply while AI is in use.
- **Certificate/DNS/network truth is external.** The wizard can validate structure, not whether a cert covers a hostname, DNS points to the proxy or a firewall allows a port.
- **History is local.** Clearing browser data deletes it. Export if it matters.
- **No secrets.** Do not paste private keys, passwords or tokens.

---

## Development

### Requirements

- Python 3.10+ for the static server and smoke tests
- Node.js 22+ for JavaScript syntax checks, unit tests and the optional AI companion
- Docker (optional) for image builds and AI/validator services

### Commands

```bash
python3 scripts/verify.py       # repository, imports, docs, headers, packaging
python3 -m py_compile start.py scripts/verify.py scripts/smoke.py validator/validator.py
python3 scripts/smoke.py        # starts the real server and checks HTTP behaviour
node scripts/check-js.mjs       # node --check every module, including ai/
node --test                     # parser/analyzer/simulator/wizard/AI/validator tests
```

The test suite covers:

- tokenisation, line continuations, CRLF/BOM, section ranges, binds, references and duplicate detection
- analyzer findings for TLS, timeouts, health checks, headers, duplicates and 3.x upgrade blockers
- SNI passthrough → loopback TLS termination → backend routing
- Host/SNI suffix safety, named/inline ACL conditions, failure and 503 paths
- service placement against both examples, including wildcard hosts, occupied ports and generated-config validation
- source-ACL generation, IPv4/IPv6 CIDR validation, `/0` rejection, loopback source rewriting and allow/deny simulation
- best-practice fixes, browser security headers, upstream TLS verification, health-check timeout and reload/retry advisories, idempotency and checklist state
- AI prompt redaction, OneGate/local-AI config, server-side analyzer integration and private validator execution
- line diff and edit-anchor behaviour

### Project layout

```text
public/
  index.html
  version.json                 # local placeholder; Docker build writes real metadata
  assets/css/app.css
  assets/js/
    app.js                     # hash router, theme, shell
    ai.js                      # optional AI API client and nav availability
    storage.js                 # localStorage current config + 100 snapshots
    version.js                 # /version.json loader and live clock
    ui.js                      # escaping, dialogs, diff renderer, toast, import
    config/
      parser.js                # structural HAProxy parser
      analyzer.js              # explainable findings and scoring
      simulate.js              # request/ACL/simulation engine
      wizard.js                # service placement, source ACLs, domain resolution and config proposal
      bestpractices.js         # opt-in fixes, security headers, guided HTTP checks, per-warning fixes and checklist
      style.js                 # indentation/comment/section-order detection
      change.js                # append-only dated changelog in generated configs
      diagram.js               # SVG topology
      drawio.js                # editable draw.io topology export
      diff.js                  # line diff
      edit.js                  # anchored text edits
    data/
      samples.js               # anonymised examples
      directives.js            # directive encyclopedia
      learn.js                 # long-form articles
      glossary.js              # 58 terms
      versions.js              # branch and upgrade guidance
    pages/                     # home, workbench, analyze, topology, compare,
                               # services, ai, history, learn, versions, glossary, security
ai/                            # optional Node AI companion (OpenCode GO, local login, analyzer, prompts)
validator/                     # private HAProxy 2.8/3.0/3.2/3.4/3.5 validator service
docs/                          # installation, AI and operations guides plus screenshots
scripts/                       # AI setup, verification and smoke tests
tests/                         # Node test runner suites
.env.example                   # theme + AI service environment
compose.yaml                   # static app + AI companion and validators
SECURITY.md                    # threat model and private vulnerability reporting
.github/workflows/             # CI + multi-arch GHCR publishing
```

### Build metadata

`Dockerfile` accepts `APP_VERSION`, `IMAGE_TAG`, `GIT_SHA` and `BUILD_DATE`, writes them to `public/version.json`, and labels the image. The home page shows version, build number, image tag, commit, UTC build time and a live 24-hour browser clock; the footer repeats the build stamp and clock. The build number is derived from `BUILD_DATE` as `YYYYMMDD.HHMM`, so no extra build argument is required.

### Publishing to GHCR

`.github/workflows/docker-publish.yml` publishes multi-arch (`linux/amd64`, `linux/arm64`) images to:

```text
ghcr.io/rogerbergling/haproxy-gui:latest
ghcr.io/rogerbergling/haproxy-gui:sha-<commit>
ghcr.io/rogerbergling/haproxy-gui:v<tag>        # when a tag is pushed

ghcr.io/rogerbergling/haproxy-gui-ai:latest
ghcr.io/rogerbergling/haproxy-gui-ai:sha-<commit>
ghcr.io/rogerbergling/haproxy-gui-ai:v<tag>     # when a tag is pushed

ghcr.io/rogerbergling/haproxy-gui-validator:2.8
ghcr.io/rogerbergling/haproxy-gui-validator:3.0
ghcr.io/rogerbergling/haproxy-gui-validator:3.2
ghcr.io/rogerbergling/haproxy-gui-validator:3.4
ghcr.io/rogerbergling/haproxy-gui-validator:3.5
ghcr.io/rogerbergling/haproxy-gui-validator:<version>-sha-<commit>
```

`main` pushes update `latest`; tags add version tags. Provenance and SBOM attestations are enabled. The first published package may need its visibility changed to Public in GitHub package settings.

---

## Security headers

The local Python server and the container send:

```text
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
  img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none';
  base-uri 'none'; frame-ancestors 'none'; form-action 'none'
Referrer-Policy: no-referrer
Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
X-Frame-Options: DENY
X-Content-Type-Options: nosniff
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
Cache-Control: no-store, no-cache, must-revalidate, max-age=0
```

The static handler supports `GET`/`HEAD`, blocks directory indexes and keeps resolved paths inside `public/`.

---

## Support

- Installation, reverse proxy, backup and troubleshooting: [docs/INSTALL.md](docs/INSTALL.md)
- Bugs and feature requests: <https://github.com/RogerBergling/haproxy-gui/issues>
- Security reports: [SECURITY.md](SECURITY.md) — use GitHub private vulnerability reporting, not a public issue

---

## License and risk

MIT licensed — see [LICENSE](LICENSE). **Use at your own risk.** Generated configurations and automated fixes are provided without warranty. Configurations are annotated with the tool name, UTC date/time and action when the app creates or modifies them. You remain responsible for review, validation with the target HAProxy binary, staging tests and production rollback.

HAProxy is a registered trademark of HAProxy Technologies. This project is unofficial and is not affiliated with or endorsed by HAProxy Technologies. The analyzer and guide complement, but never replace, the official configuration manual and `haproxy -c`.

---

## Development note

This project was developed with AI assistance and human review. The maintainer
defines the requirements, threat model, edge cases and acceptance criteria; AI
helps write and refactor code; the maintainer tests, breaks and verifies it.
The software is provided as-is, without warranty. See
[How this was built](https://apps.bergling.net/how-this-was-built/) for the
longer explanation.
