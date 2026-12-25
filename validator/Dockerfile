# syntax=docker/dockerfile:1

# One validator container per HAProxy version. The AI companion selects the
# requested version over a private Docker network.
ARG HAPROXY_VERSION=3.2

# Generate a throwaway self-signed certificate used only to stub missing
# production certificate paths during syntax validation.
FROM haproxy:${HAPROXY_VERSION}-alpine AS stub-cert
USER root
RUN apk upgrade --no-cache \
    && apk add --no-cache openssl \
    && mkdir -p /out \
    && openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
         -keyout /out/stub.key -out /out/stub.crt \
         -subj "/CN=haproxy-workbench-validator" \
    && cat /out/stub.crt /out/stub.key > /out/stub.pem

FROM haproxy:${HAPROXY_VERSION}-alpine

ARG HAPROXY_VERSION=3.2

LABEL org.opencontainers.image.title="HAProxy Workbench validator" \
      org.opencontainers.image.description="Private haproxy -c validator for HAProxy Workbench AI assist" \
      org.opencontainers.image.source="https://github.com/RogerBergling/haproxy-gui" \
      org.opencontainers.image.version="${HAPROXY_VERSION}" \
      org.opencontainers.image.licenses="MIT" \
      io.haproxy-workbench.validator.version="${HAPROXY_VERSION}"

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    VALIDATOR_VERSION=${HAPROXY_VERSION} \
    VALIDATOR_PORT=8090 \
    VALIDATOR_STUB_CERT=/usr/local/share/haproxy-workbench/stub.pem \
    HAPROXY_BIN=/usr/local/sbin/haproxy

# The official image ends as USER haproxy. Install the small stdlib validator
# runtime as root, then drop privileges again.
USER root
RUN apk upgrade --no-cache \
    && apk add --no-cache python3

COPY --from=stub-cert /out/stub.pem /usr/local/share/haproxy-workbench/stub.pem
RUN chmod 0644 /usr/local/share/haproxy-workbench/stub.pem

WORKDIR /app
COPY validator.py /app/validator.py

USER 65534:65534

EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=3s --start-period=3s --retries=3 \
  CMD ["python3", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8090/health', timeout=2).read()"]

ENTRYPOINT ["python3", "/app/validator.py"]
