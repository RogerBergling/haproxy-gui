# syntax=docker/dockerfile:1

# The application is a static SPA. The image contains no API, database or
# write path and runs as an unprivileged user.
FROM python:3.12-slim@sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76

ARG APP_VERSION=dev
ARG IMAGE_TAG=local
ARG GIT_SHA=local
ARG BUILD_DATE=

LABEL org.opencontainers.image.title="HAProxy Workbench" \
      org.opencontainers.image.description="Browser-only HAProxy config editor, analyzer, visualizer and simulator" \
      org.opencontainers.image.version="$APP_VERSION" \
      org.opencontainers.image.revision="$GIT_SHA" \
      org.opencontainers.image.source="https://github.com/RogerBergling/haproxy-gui" \
      org.opencontainers.image.licenses="MIT" \
      io.haproxy-workbench.build.version="$APP_VERSION" \
      io.haproxy-workbench.build.image-tag="$IMAGE_TAG" \
      io.haproxy-workbench.build.revision="$GIT_SHA" \
      io.haproxy-workbench.build.date="$BUILD_DATE"

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y \
    && rm -rf /var/lib/apt/lists/*

RUN groupadd --system --gid 10001 app \
    && useradd --system --uid 10001 --gid app --home-dir /app --no-create-home --shell /usr/sbin/nologin app

COPY --chown=app:app start.py ./start.py
COPY --chown=app:app public ./public

# Bake build metadata into the file read by the home page and footer.
RUN APP_VERSION="$APP_VERSION" IMAGE_TAG="$IMAGE_TAG" GIT_SHA="$GIT_SHA" BUILD_DATE="$BUILD_DATE" \
    python3 -c "import json, os; data = {'version': os.environ['APP_VERSION'], 'imageTag': os.environ['IMAGE_TAG'], 'commit': os.environ['GIT_SHA'], 'buildDate': os.environ.get('BUILD_DATE') or None}; open('public/version.json', 'w', encoding='utf-8').write(json.dumps(data, indent=2) + '\n')" \
    && chown app:app public/version.json

USER 10001:10001

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["python3", "-c", "import urllib.request; urllib.request.build_opener(urllib.request.ProxyHandler({})).open('http://127.0.0.1:8080/', timeout=2).read()"]

CMD ["python3", "start.py", "--host", "0.0.0.0", "--port", "8080", "--no-browser"]
