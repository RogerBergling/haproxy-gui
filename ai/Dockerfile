# syntax=docker/dockerfile:1.7

# Optional server-side AI companion. The static Workbench remains usable
# without this container. OneGate 2FA and the x-onegate-secret header are both
# required before the local AI account can be used.
FROM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6

ARG APP_VERSION=dev
ARG GIT_SHA=local
ARG BUILD_DATE=

LABEL org.opencontainers.image.title="HAProxy Workbench AI companion" \
      org.opencontainers.image.description="Server-side OpenCode companion and HAProxy analyzer for HAProxy Workbench" \
      org.opencontainers.image.source="https://github.com/RogerBergling/haproxy-gui" \
      org.opencontainers.image.version="$APP_VERSION" \
      org.opencontainers.image.revision="$GIT_SHA" \
      org.opencontainers.image.created="$BUILD_DATE" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.vendor="Roger Bergling" \
      io.haproxy-workbench.build.version="$APP_VERSION" \
      io.haproxy-workbench.build.revision="$GIT_SHA" \
      io.haproxy-workbench.build.date="$BUILD_DATE"

WORKDIR /app
ENV NODE_ENV=production \
    AI_HOST=0.0.0.0 \
    AI_PORT=8787

USER root
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y \
    && rm -rf /var/lib/apt/lists/* \
    && rm -rf /usr/local/lib/node_modules/npm \
              /usr/local/lib/node_modules/corepack \
              /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

COPY package.json /app/package.json
COPY ai/package.json /app/ai/package.json
COPY ai/server /app/ai/server
COPY public/assets/js/config /app/public/assets/js/config

USER node

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "/app/ai/server/app.mjs"]
