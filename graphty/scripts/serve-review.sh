#!/usr/bin/env bash
# Serves the graphty app built, the way graphty.app serves it, rebuilt whenever its source changes:
# the page the owner opens to review a branch, from a phone or away from home.
#
# The Vite dev server is the wrong thing to hand him. It sends the app as about 1,400 separate
# modules (17 to 39 s for the entry script over a remote link or 5G), and its client reloads the
# whole page whenever its WebSocket drops, which Safari and a backgrounded or sleeping tab do on
# every switch away: each return to the tab was a 15 s reload. The built app is a few compressed
# files and has no reload client.
#
# Usage, through servherd (tools/README.md, "Starting Servers"):
#   PORT=<port> [HTTPS_CERT_PATH=.. HTTPS_KEY_PATH=..] [VITE_REMOTE_LOG_URL=..] scripts/serve-review.sh
set -euo pipefail
: "${PORT:?start it through servherd, which sets PORT}"
cd "$(dirname "$0")/.."
OUT=dist-review
export NODE_OPTIONS=--max-old-space-size=8192
# The samples from this machine, as the dev server serves them.
export VITE_LOCAL_SAMPLE_DATA=true
# The first build ends before the page is served, so the first visit never meets a half-written app.
nice -n 10 npx vite build --outDir "$OUT" --emptyOutDir
nice -n 10 npx vite build --watch --outDir "$OUT" --emptyOutDir=false &
BUILD=$!
trap 'kill "$BUILD" 2>/dev/null || true' EXIT
# vite preview compresses what it sends (gzip) and takes the dev server's HTTPS and host settings.
npx vite preview --outDir "$OUT" --port "$PORT" --strictPort ${HOST:+--host "$HOST"}
