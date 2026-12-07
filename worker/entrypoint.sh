#!/bin/sh
# Runs as root only long enough to give the node user the cache volume (a fresh host volume is owned by root),
# then drops to node for the worker itself.
set -eu
dir="${CALL_CACHE_DIR:-/data/llm-cache}"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$dir"
  chown node:node "$dir"
  find "$dir" ! -user node -exec chown node:node {} +
  # setpriv keeps root's environment: point HOME at node's own home so npm and Chromium write their caches there.
  mkdir -p /home/node
  chown node:node /home/node
  export HOME=/home/node USER=node
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
