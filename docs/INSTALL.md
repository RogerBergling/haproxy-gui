# Install, upgrade and operate HAProxy Workbench

HAProxy Workbench is a **browser-only** HAProxy configuration studio. The container or local server only serves static files. Imported configurations, analysis, topology, simulation and version history stay in your browser.

Installing the app does **not** connect it to HAProxy. You import a configuration file in the browser, work on it locally, export the result, then validate and deploy it with your own process.

> **The default static app has no built-in authentication or TLS.** It is designed for localhost or a trusted private network. If you expose it beyond localhost, put it behind an HTTPS reverse proxy with authentication and access control. The optional AI services add OneGate + local AI authentication, but still require HTTPS.

---

## Requirements

| Component | Requirement |
|---|---|
| Docker install | Docker Engine with Compose v2 (`docker compose`) |
| Local install | Python 3.10 or newer, standard library only |
| Browser | A current Chrome, Edge, Firefox or Safari with JavaScript, ES modules, File API and `localStorage` |
| Architecture | `linux/amd64` or `linux/arm64` images |
| Network | Outbound access to `ghcr.io` for the first image pull; the default app makes no third-party network calls. Optional AI assist requires egress to OpenCode. |
| HAProxy | Not required by the app; use `haproxy -c -f` separately for real validation |
| Development | Node.js 22+ for JavaScript checks, tests and the optional AI companion; Docker optional |

The container does not need a database, account, API key, mounted configuration file or Docker socket.

---

## Quick install with Docker Compose

```bash
curl -O https://raw.githubusercontent.com/RogerBergling/haproxy-gui/main/compose.yaml
docker compose pull
docker compose up -d
```

Open **<http://localhost:8004>**.

Stop it:

```bash
docker compose down
```

The included [`compose.yaml`](../compose.yaml):

- publishes `127.0.0.1:8004` only
- runs as a non-root user
- uses a read-only root filesystem with a small `/tmp` tmpfs
- drops all Linux capabilities
- sets `no-new-privileges`
- has a health check
- does not mount the Docker socket
- does not include Watchtower
- defines the AI companion and HAProxy validators as normal services; `AI_ENABLED=false` keeps AI idle

If you already cloned the repository, run `docker compose up -d` from the repository root instead of downloading the file again.

### Change the port

Edit the `ports` entry in `compose.yaml`:

```yaml
ports:
  - "127.0.0.1:9000:8080"
```

Then recreate the container:

```bash
docker compose up -d --force-recreate
```

Open `http://localhost:9000`. The browser origin changes, so existing `localStorage` history will not be visible at the new port.

### First-visit theme

`APP_THEME` sets the default theme for a visitor who has not chosen one yet. The theme toggle saves a per-browser choice that overrides the default.

| Value | Behavior |
|---|---|
| `dark` | Dark theme (default) |
| `light` | Light theme |
| `system` | Follow the browser/OS `prefers-color-scheme` |

For Compose, create a `.env` file next to `compose.yaml` (the repository includes [`.env.example`](../.env.example)):

```bash
APP_THEME=light
```

Then recreate the container:

```bash
docker compose up -d --force-recreate
```

For `docker run`, pass `-e APP_THEME=light`. For a local run:

```bash
APP_THEME=light python3 start.py
```

An invalid value falls back to `dark`. The server serves `/theme.js` so the configured theme is applied before first paint.

### Expose it to other devices

Changing the bind to `0.0.0.0:8004:8080` exposes the unauthenticated app to the network. Prefer a reverse proxy with HTTPS and authentication. See [Reverse proxy and HTTPS](#reverse-proxy-and-https).

---

## Install with `docker run`

```bash
docker run -d \
  --name haproxy-workbench \
  --restart unless-stopped \
  -p 127.0.0.1:8004:8080 \
  --read-only \
  --tmpfs /tmp:size=8m \
  --cap-drop=ALL \
  --security-opt=no-new-privileges:true \
  ghcr.io/rogerbergling/haproxy-gui:latest
```

Open **<http://localhost:8004>**.

Useful commands:

```bash
docker logs -f haproxy-workbench
docker inspect --format '{{.State.Health.Status}}' haproxy-workbench
docker stop haproxy-workbench
docker rm haproxy-workbench
```

For a temporary foreground session, replace `-d --name haproxy-workbench` with `--rm`.

---

## Optional AI assist

AI is separate from the static Workbench container and is disabled by default.

```bash
cp .env.example .env
docker compose pull
docker compose up -d
```

Create the local AI password hash with the running `haproxy-workbench-ai` container:

```bash
read -s AI_PASSWORD
printf '%s' "$AI_PASSWORD" | docker exec -i haproxy-workbench-ai node ai/server/hash-password.mjs
unset AI_PASSWORD
```

Generate `AI_SESSION_SECRET` and `ONEGATE_AI_SECRET`:

```bash
docker exec haproxy-workbench-ai node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
docker exec haproxy-workbench-ai node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Put the results in `.env`, keep the scrypt hash in single quotes, set `AI_ENABLED=true`, and recreate:

```bash
docker compose up -d --force-recreate
```

The [README AI section](../README.md#optional-ai-assist) shows the complete `.env` block. The optional `./scripts/ai-setup-docker.sh` performs the same steps interactively and writes `.env` with mode `0600`.

`docker compose pull` fetches the static, AI and validator images. `docker compose up -d` starts all services; the AI companion stays idle until `AI_ENABLED=true`. For static-only, use `docker compose up -d haproxy-workbench`. To build the AI/validator images locally instead of pulling, use `docker compose up -d --build`.

The static `haproxy-workbench`/`haproxy-gui` container has no Node, so do not run `docker exec ... node` against it. No npm or host Node is needed.

The AI services add:

- a Node AI companion on the private Docker network, proxied by the Workbench at `/api/*`
- private HAProxy validators for 2.8, 3.0, 3.2, 3.4 and 3.5
- local AI login plus OneGate `x-onegate-secret`
- OpenCode GO model discovery and server-side inference
- consent-gated full-config review, secret redaction and a hard block on private keys
- AI Q&A, analyzer-assisted verification and real `haproxy -c` validation

The AI companion and validator images are published to GHCR and fetched by plain `docker compose pull`.

OneGate must point at the Workbench only, enforce 2FA and inject the shared secret after stripping client-supplied copies. The Workbench proxies `/api/*` to the AI companion internally; OneGate does not need a second route.

AI mode sends the selected configuration to OpenCode Cloud after explicit consent. It is a deliberate change to the default browser-only privacy model. Read [AI assist / OpenCode](AI_ASSIST.md) before enabling it.

---

## Image tags and reproducible updates

Published images:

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

`latest` moves when `main` is published. For production, pin a commit tag or an image digest.

Get the digest:

```bash
docker pull ghcr.io/rogerbergling/haproxy-gui:latest
docker inspect --format '{{index .RepoDigests 0}}' ghcr.io/rogerbergling/haproxy-gui:latest
```

Use the result in Compose:

```yaml
services:
  haproxy-workbench:
    image: ghcr.io/rogerbergling/haproxy-gui@sha256:REPLACE_WITH_DIGEST
```

Check the running build:

```bash
curl -s http://localhost:8004/version.json | python3 -m json.tool
```

The home page and footer also show version, build number, image tag, commit and UTC build time.

### Update deliberately

```bash
docker compose pull
docker compose up -d --force-recreate
curl -s http://localhost:8004/version.json | python3 -m json.tool
```

The same `docker compose pull` also fetches the AI and validator images. To update them, recreate the services:

```bash
docker compose up -d --force-recreate
```

Keep Watchtower and other Docker-socket auto-updaters out of this deployment. The app is stateless and updates are a reviewed pull/recreate.

### Roll back

Pin the previous `sha-<commit>` tag or digest in `compose.yaml`, then:

```bash
docker compose up -d --force-recreate
```

Browser data is versioned with `v1` storage keys. Back up anything important before changing versions.

If the first pull fails with an authentication error, the GHCR package may still be private. Make each package public under **GitHub → Packages → Package settings** (`haproxy-gui`, `haproxy-gui-ai`, `haproxy-gui-validator`), or authenticate the host with `docker login ghcr.io`.

---

## Run locally without Docker

Requires Python 3.10+ and no third-party packages.

```bash
python3 start.py
```

The launcher picks the first free port in `8080–8099`, prints the URL and opens a browser.

```bash
python3 start.py --port 8004 --host 127.0.0.1
python3 start.py --no-browser
```

Use the HTTP URL printed by the server. Opening `public/index.html` as a `file://` URL will not work because ES modules and `/version.json` require an HTTP origin.

`--host 0.0.0.0` exposes the unauthenticated app to the network. Review the security policy before doing that and prefer a reverse proxy.

Local runs show `dev`/`local` build metadata because `/version.json` is normally baked by the Docker build.

---

## Build from source

```bash
git clone https://github.com/RogerBergling/haproxy-gui.git
cd haproxy-gui
docker build -t haproxy-workbench:local .
```

Run it with the same hardening flags:

```bash
docker run --rm -p 127.0.0.1:8004:8080 \
  --read-only --tmpfs /tmp:size=8m \
  --cap-drop=ALL --security-opt=no-new-privileges:true \
  haproxy-workbench:local
```

Development verification:

```bash
python3 scripts/verify.py
python3 -m py_compile start.py scripts/verify.py scripts/smoke.py validator/validator.py
python3 scripts/smoke.py
node scripts/check-js.mjs
node --test
```

---

## Reverse proxy and HTTPS

The app does not terminate TLS and does not authenticate users. The static server sends a strict Content-Security-Policy, `frame-ancestors 'none'`, `no-referrer`, `nosniff`, COOP/CORP and `no-store` caching.

If you expose it beyond localhost:

1. Terminate HTTPS at a reverse proxy you control.
2. Require authentication and restrict access.
3. Keep the app container bound to loopback or a private Docker network.
4. Do not remove the application security headers.
5. Keep the image and proxy updated.
6. Review the [security policy](../SECURITY.md).

### Nginx example

```nginx
server {
    listen 443 ssl;
    server_name workbench.example.com;

    ssl_certificate     /etc/ssl/certs/workbench.example.com.pem;
    ssl_certificate_key /etc/ssl/private/workbench.example.com.key;

    auth_basic           "HAProxy Workbench";
    auth_basic_user_file /etc/nginx/.htpasswd;

    location / {
        proxy_pass http://127.0.0.1:8004;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 300s;
        proxy_buffering off;
    }
}
```

### Caddy example

```caddyfile
workbench.example.com {
    reverse_proxy 127.0.0.1:8004
}
```

Add Caddy authentication or another access-control layer before exposing it. Caddy provisions TLS automatically when the hostname is public and DNS is correct.

No WebSocket upgrade is required. The app uses hash routing, so `/` and the static assets are sufficient. Do not add caching for `version.json` or application assets.

If the AI services are enabled, the proxy still points only at the Workbench. The Workbench forwards `/api/*` to the AI companion internally. Allow a long read timeout and disable buffering for AI requests, and have OneGate inject `x-onegate-secret` after 2FA. Do not cache AI responses. See [AI assist / OpenCode](AI_ASSIST.md).

### Reverse proxy in Docker

If the proxy runs in another container, publish the app only on a private Docker network instead of a host port:

```yaml
services:
  haproxy-workbench:
    image: ghcr.io/rogerbergling/haproxy-gui:latest
    expose:
      - "8080"
    networks:
      - workbench

  proxy:
    image: your-reverse-proxy
    ports:
      - "443:443"
    networks:
      - workbench

networks:
  workbench:
```

Use `http://haproxy-workbench:8080` as the proxy upstream. Do not publish the app port publicly.

---

## First run

1. Open the app.
2. Click **Import configuration**, paste a config, or open an anonymised example.
3. Inspect the source and structure in **Workbench**.
4. Open **Analyze** for findings and safe fixes.
5. Open **Topology** to inspect routing and simulate requests.
6. Use **Add service** to preview a new HTTPS, HTTP or SNI-passthrough service, including an optional backend source allowlist.
7. Use **Compare** and **History** to compare files or saved versions.
8. Export or download the result before relying on it.

Generated changes are local proposals. The app does not deploy, reload HAProxy, call the Runtime API or push configurations.

---

## Where your data lives

| Data | Location |
|---|---|
| Current configuration | Browser memory + `localStorage` |
| Up to 100 snapshots | `localStorage` |
| Theme/settings | `localStorage` |
| Analysis, topology, simulation | Browser memory only |
| AI request (opt-in) | AI companion + OpenCode Cloud; prompts/answers not stored by default |
| Server-side configuration data | None by default; AI sends the selected config only on request |
| Analytics or telemetry | None |

Important consequences:

- `localStorage` is scoped to the **exact origin**: scheme, hostname and port. Moving from `http://localhost:8004` to `https://workbench.example.com` or another port creates a different storage area. The old data is not deleted, but it will not appear at the new origin.
- Use one stable URL for a given browser profile.
- Incognito/private windows and browser profiles have separate storage.
- Clearing site data, browser history or application storage deletes the workbench data.
- The app budgets about 4 MB for history and 512 KB per configuration, but the browser quota is authoritative.
- If `localStorage` is unavailable or full, the app falls back to memory for the current tab and shows a warning. Export before closing.
- Optional AI mode sends the selected configuration to OpenCode Cloud after explicit consent. Private key blocks are rejected and obvious secrets are redacted, but internal hostnames, addresses and policy remain visible to the provider.

**Do not paste private keys, passwords or API tokens into a configuration.** Use file references with restricted permissions. Exported configs and history JSON are plaintext infrastructure documents.

---

## Backup and restore

### Back up the current configuration

Use **Workbench → Export** to download the `.cfg`, or copy the source. This is the authoritative artifact to deploy.

### Back up history

Open **History → Export history**. The JSON file contains the snapshots, timestamps, labels, notes and configuration text. It is an archive, **not an importable history backup**; the app has no history-import button.

Store the export securely: it can contain internal hostnames, IP addresses, certificate paths and routing policy.

### Restore

- To restore a configuration, import the saved `.cfg` or paste it into the editor.
- If the in-browser history still exists, use **History → Restore** on a snapshot. Restoring creates a new snapshot, so the rollback itself can be inspected or undone.
- There is no server-side copy. If browser data is gone and you have no export, it cannot be recovered.

Export before upgrades, browser cleanup, device changes or clearing site data.

---

## Uninstall

Docker Compose:

```bash
docker compose down
```

Docker run:

```bash
docker stop haproxy-workbench
docker rm haproxy-workbench
```

Optionally remove the image:

```bash
docker image rm ghcr.io/rogerbergling/haproxy-gui:latest
```

Then clear browser-local data in the app via **History → Clear all local data**, or remove site data for the workbench origin in your browser.

If the AI services are running, bring everything down with:

```bash
docker compose down
```

Remove `.env`, the local AI password hash, the OneGate secret and the OpenCode key if the deployment is retired or the host is compromised. There are no server-side volumes or configuration databases to delete.

---

## Troubleshooting

| Symptom | Likely cause | Resolution |
|---|---|---|
| `unauthorized` or `denied` pulling from GHCR | Package is private or the host is not logged in | Make the package public or run `docker login ghcr.io` |
| `docker compose` is not found | Compose v2 is missing | Install the Docker Compose plugin |
| Port 8004 is already in use | Another process or old container | Change the host port or stop the conflicting process |
| Blank page | Opened through `file://` or assets were not served | Use the HTTP URL from `start.py` or the container |
| Page loads but history is missing | Different scheme, hostname or port; private window; site data cleared | Use the original origin; restore from an export |
| Version shows `dev`/`local` | Running from source without a Docker build | Expected for local runs; Docker bakes metadata |
| Storage warning or changes disappear | Browser storage blocked or full | Export, clear old history, or use a browser profile with storage |
| Container is unhealthy | Server failed to start or port/network problem | Run `docker logs`, inspect the health check, verify the port |
| Reverse proxy returns 502 | Wrong upstream or container network | Use `127.0.0.1:8004` for a host proxy or the service name and port `8080` in Docker |
| AI nav is hidden | `/api/ai/status` failed, AI is disabled, or the Workbench proxy is missing | Open `#/ai`; check `docker logs haproxy-workbench-ai` and `AI_ENABLED` |
| `502 AI companion is unavailable` | AI container is not running or `AI_UPSTREAM_URL` is wrong | Run `docker compose ps`, check `AI_UPSTREAM_URL`, recreate the Workbench |
| `AI companion is not configured` | Workbench container has no `AI_UPSTREAM_URL` | Use the current `compose.yaml`, or set `AI_UPSTREAM_URL=http://haproxy-workbench-ai:8787`, then recreate |
| OneGate returns 403 on `/api/*` | `x-onegate-secret` is missing or wrong | Inject the header at OneGate; point OneGate only at the Workbench |
| `exec format error` | Image architecture does not match the host | Use the multi-arch image and check the platform |
| HAProxy reports `Missing LF on last line` | Config lacks a final newline; HAProxy 3.4+ treats it as truncated | Update the validator image; the current validator appends the final LF |
| HAProxy reports missing certificate/errorfile/map files | Production files are not in the validator sandbox | Update the validator image; it stubs missing files for syntax checks and lists them in `stubbedFiles` |
| Validators unhealthy or stopped after reboot | Validator services were missing `restart: unless-stopped`, or a slow boot exceeds the healthcheck | Update `compose.yaml`; every service now restarts unless stopped and healthchecks tolerate a slow boot |
| Validator healthcheck fails behind proxy env | Python `urlopen` used proxy environment variables | Update `compose.yaml`; healthchecks bypass proxies |
| HAProxy rejects generated config | This tool is not `haproxy -c` | Validate with the exact HAProxy binary and branch |
| Source allowlist is blocked in the wizard | Loopback/bridge placement or `/0` catch-all | Use an entry-frontend ACL instead; never use `/0` for default-deny |
| Browser warns about TLS/certificate placeholders | The config references certificate paths that do not exist yet | Replace placeholders and validate on the target host |

For application errors, include the app version from **Home**, browser name/version, deployment method (Compose, `docker run`, local Python) and reproduction steps. Redact internal hostnames, IPs, certificate paths and configuration secrets.

---

## Security notes

- The default static app has no built-in authentication, accounts or authorization. Optional AI assist requires OneGate 2FA, `x-onegate-secret`, and a local AI-only account.
- No TLS listener; use an HTTPS reverse proxy.
- By default there is no server-side configuration storage; browser data is readable by anyone with access to that browser profile.
- Optional AI mode sends the selected full config to OpenCode Cloud after explicit consent. Private key blocks are rejected and obvious secrets are redacted.
- Do not store secrets in configurations.
- A backend source allowlist matches HAProxy's immediate peer `src`, not `X-Forwarded-For`; loopback/bridge placements and `/0` catch-alls are rejected by the wizard.
- The app and AI are not compilers, deployment tools or WAFs. Review changes and run `haproxy -c -f` against the target binary.

Read [SECURITY.md](../SECURITY.md) for the threat model and private vulnerability-reporting process.

---

## Support and license

- Bugs and feature requests: <https://github.com/RogerBergling/haproxy-gui/issues>
- Security reports: [SECURITY.md](../SECURITY.md) — do not open a public issue
- License: MIT, see [LICENSE](../LICENSE)

HAProxy is a registered trademark of HAProxy Technologies. This project is unofficial and is not affiliated with or endorsed by HAProxy Technologies.
