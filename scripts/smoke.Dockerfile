# Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
# Build origin: Muhammad Usman | GitHub MuhammadUsmanGM | 0x4D756861
#
# End-to-end smoke for code-stick on Linux x64. Build + run with:
#
#   docker build -f scripts/smoke.Dockerfile -t code-stick-smoke .
#   docker run --rm code-stick-smoke
#
# The container needs network egress to github.com / ollama.com to pull the
# Ollama + opencode + Qwen2.5-Coder blobs. Smoke fails closed if either is blocked.

FROM node:24.24.0-bookworm-slim

# ca-certificates: TLS validation for downloads.
# curl: convenient for debugging when smoke fails.
# tar, xz-utils, unzip: required by node-tar / extract-zip for the upstream
# archive formats we ingest. xz is in the base; xz-utils ensures the binary.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl tar xz-utils unzip git util-linux procps \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /code-stick
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY src ./src
COPY templates ./templates
COPY scripts ./scripts
COPY tsconfig.json tsup.config.ts ./

# tsup outputs to dist/cli.js — the smoke runner does the build itself, but
# pre-warming here surfaces typescript errors at image-build time rather than
# at run time.
RUN npm run typecheck && npm run build

ENV SMOKE_MODEL=qwen25-coder-7b

CMD ["node", "scripts/smoke.mjs"]
