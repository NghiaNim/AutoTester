# The job worker: node 22, Chromium and fonts for the PDF renders, the repo's code run with tsx.
# Build from the repo root: docker build -f worker/Dockerfile -t mts-worker .
# Mount a persistent volume at /data (the paid-answer cache lives in CALL_CACHE_DIR=/data/llm-cache).
# Pinned to Debian bookworm, whose util-linux provides setpriv (the entrypoint drops root with it).
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends util-linux chromium ca-certificates fonts-liberation fonts-dejavu-core fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji \
  && rm -rf /var/lib/apt/lists/* \
  && command -v setpriv

ENV CHROME_PATH=/usr/bin/chromium \
  CHROME_NO_SANDBOX=1 \
  CALL_CACHE_DIR=/data/llm-cache \
  NEXT_TELEMETRY_DISABLED=1

WORKDIR /app
COPY package.json package-lock.json ./
# tsx is a dev dependency and runs the worker, so dev dependencies are installed too.
RUN npm ci --include=dev --no-audit --no-fund

COPY . .
RUN chmod 755 worker/entrypoint.sh && mkdir -p /data/llm-cache && chown -R node:node /data

# The entrypoint starts as root, gives node the mounted volume, then drops to node (setpriv, from util-linux).
ENTRYPOINT ["/app/worker/entrypoint.sh"]
CMD ["npx", "tsx", "worker/index.ts"]
