#!/usr/bin/env bash
# Generate the HAProxy Workbench AI credentials using Docker only.
#
#   ./scripts/ai-setup-docker.sh
#
# No Node or npm is required on the host. The script prefers the running
# haproxy-workbench-ai container, then a built haproxy-workbench-ai:local image,
# then the published ghcr.io/rogerbergling/haproxy-gui-ai:latest image, then a
# disposable node:24-trixie-slim container. It writes .env with mode 0600.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

ENV_FILE="${AI_ENV_FILE:-.env}"
EXAMPLE_FILE=".env.example"
CONTAINER="${AI_SETUP_CONTAINER:-haproxy-workbench-ai}"
IMAGE="${AI_SETUP_IMAGE:-haproxy-workbench-ai:local}"
PUBLISHED_IMAGE="${AI_SETUP_PUBLISHED_IMAGE:-ghcr.io/rogerbergling/haproxy-gui-ai:latest}"
NODE_IMAGE="${AI_SETUP_NODE_IMAGE:-node:24-trixie-slim}"

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required." >&2
  exit 1
fi
if [[ ! -t 0 ]]; then
  echo "Run this script interactively in a terminal." >&2
  exit 1
fi

if [[ ! -f "$ENV_FILE" ]]; then
  if [[ -f "$EXAMPLE_FILE" ]]; then
    cp "$EXAMPLE_FILE" "$ENV_FILE"
  else
    : > "$ENV_FILE"
  fi
fi
chmod 600 "$ENV_FILE" 2>/dev/null || true

set_env() {
  local key="$1"
  local value="$2"
  local file="$3"
  local tmp
  tmp="$(mktemp "${file}.XXXXXX")"
  awk -v key="$key" -v value="$value" '
    BEGIN { found = 0; FS = "=" }
    $1 == key {
      if (!found) {
        print key "=" value
        found = 1
      }
      next
    }
    { print }
    END {
      if (!found) print key "=" value
    }
  ' "$file" > "$tmp"
  mv "$tmp" "$file"
  chmod 600 "$file" 2>/dev/null || true
}

NODE_MODE=""
if docker inspect "$CONTAINER" >/dev/null 2>&1; then
  running="$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || true)"
  if [[ "$running" == "true" ]]; then
    if docker exec "$CONTAINER" sh -c 'command -v node >/dev/null 2>&1' >/dev/null 2>&1; then
      NODE_MODE="container"
    else
      echo "Container $CONTAINER is running but does not contain Node (likely the static Workbench); ignoring it."
    fi
  fi
fi
if [[ -z "$NODE_MODE" ]] && docker image inspect "$IMAGE" >/dev/null 2>&1; then
  NODE_MODE="image"
fi
if [[ -z "$NODE_MODE" ]] && docker image inspect "$PUBLISHED_IMAGE" >/dev/null 2>&1; then
  IMAGE="$PUBLISHED_IMAGE"
  NODE_MODE="image"
fi
if [[ -z "$NODE_MODE" ]]; then
  NODE_MODE="node"
fi

case "$NODE_MODE" in
  container) echo "Using running AI container: $CONTAINER" ;;
  image) echo "Using AI image: $IMAGE" ;;
  node) echo "Using disposable Node image: $NODE_IMAGE" ;;
esac

hash_password() {
  local password="$1"
  case "$NODE_MODE" in
    container)
      printf '%s' "$password" | docker exec -i "$CONTAINER" node ai/server/hash-password.mjs
      ;;
    image)
      printf '%s' "$password" | docker run --rm -i --entrypoint node "$IMAGE" ai/server/hash-password.mjs
      ;;
    node)
      printf '%s' "$password" | docker run --rm -i "$NODE_IMAGE" node -e '
const { scryptSync, randomBytes } = require("node:crypto");
const password = require("node:fs").readFileSync(0, "utf8").replace(/\r?\n$/, "");
if (password.length < 8) {
  console.error("Password must be at least 8 characters.");
  process.exit(1);
}
const salt = randomBytes(16);
const hash = scryptSync(password, salt, 64, {
  N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024
});
console.log(`scrypt$16384$8$1$${salt.toString("base64url")}$${hash.toString("base64url")}`);
'
      ;;
  esac
}

random_secret() {
  local bytes="$1"
  local code="console.log(require('node:crypto').randomBytes(${bytes}).toString('base64url'))"
  case "$NODE_MODE" in
    container) docker exec "$CONTAINER" node -e "$code" ;;
    image) docker run --rm --entrypoint node "$IMAGE" -e "$code" ;;
    node) docker run --rm "$NODE_IMAGE" node -e "$code" ;;
  esac
}

current_env() {
  local key="$1"
  grep -m1 "^${key}=" "$ENV_FILE" 2>/dev/null | cut -d= -f2- || true
}

echo
echo "HAProxy Workbench AI setup (Docker only)"
echo "----------------------------------------"
echo "The local AI password is separate from OneGate and is not stored."
echo

read -r -p "Local AI username [admin]: " local_user
local_user="${local_user:-admin}"

read -r -s -p "Local AI password (hidden): " password
echo
read -r -s -p "Repeat password (hidden): " password_confirm
echo
if [[ "$password" != "$password_confirm" ]]; then
  echo "The passwords do not match." >&2
  exit 1
fi
if [[ ${#password} -lt 8 ]]; then
  echo "The AI password must be at least 8 characters." >&2
  exit 1
fi

read -r -s -p "OpenCode GO service-account key (hidden; blank keeps current): " opencode_key
echo
read -r -s -p "OneGate shared secret (hidden; blank keeps current or generates one): " onegate_secret
echo

existing_onegate="$(current_env ONEGATE_AI_SECRET)"
generated_onegate=0
if [[ -z "$onegate_secret" ]]; then
  if [[ -n "$existing_onegate" && "$existing_onegate" != replace-with-* && "$existing_onegate" != change-me-* ]]; then
    onegate_secret="$existing_onegate"
  else
    onegate_secret="$(random_secret 32)"
    generated_onegate=1
  fi
fi

echo
echo "Generating scrypt hash and session secret with Docker..."
password_hash="$(hash_password "$password")"
session_secret="$(random_secret 48)"

set_env AI_ENABLED true "$ENV_FILE"
set_env AI_LOCAL_USER "$local_user" "$ENV_FILE"
set_env AI_LOCAL_PASSWORD_HASH "'$password_hash'" "$ENV_FILE"
set_env AI_SESSION_SECRET "$session_secret" "$ENV_FILE"
set_env ONEGATE_AI_SECRET "$onegate_secret" "$ENV_FILE"
if [[ -n "$opencode_key" ]]; then
  set_env OPENCODE_API_KEY "$opencode_key" "$ENV_FILE"
fi

echo
echo "Wrote $ENV_FILE with mode 0600."
echo "- Local AI username: $local_user"
echo "- Password: stored only as a scrypt hash."
echo "- Session secret: generated."
echo "- OpenCode key: $([[ -n "$opencode_key" ]] && echo updated || echo 'kept existing')"
echo "- OneGate shared secret: $([[ $generated_onegate -eq 1 ]] && echo generated || echo 'kept existing/entered')"
current_opencode="$(current_env OPENCODE_API_KEY)"
if [[ -z "$opencode_key" && -z "$current_opencode" ]]; then
  echo
  echo "WARNING: OPENCODE_API_KEY is empty. Set it in $ENV_FILE or the AI service will stay disabled."
fi
if [[ $generated_onegate -eq 1 ]]; then
  echo
  echo "Copy this OneGate shared secret into OneGate as x-onegate-secret:"
  echo
  echo "  $onegate_secret"
  echo
fi
echo "Set AI_PUBLIC_ORIGIN to the exact browser-facing URL, for example:"
echo "  https://workbench.example.com"
echo
echo "Next:"
echo "  docker compose pull"
echo "  docker compose up -d --force-recreate"
echo
echo "Point OneGate at the Workbench only: http://127.0.0.1:8004"
echo "The Workbench proxies /api/* to haproxy-workbench-ai:8787 internally."
