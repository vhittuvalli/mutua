#!/usr/bin/env bash
# Runs the sandbox-mode end-to-end UI test: builds the site, starts it, and clicks through it in
# headless Chromium. The contracts run in the page's own in-browser chain, so this needs no
# anvil and no network.
#
#   cd web && ./e2e/run-sandbox.sh
# Needs, once: npx playwright install chromium
set -euo pipefail
cd "$(dirname "$0")/.."

mkdir -p e2e/screenshots
NEXT_DIST_DIR=.next-e2e npx next build >/dev/null
NEXT_DIST_DIR=.next-e2e npx next start -p 3124 >/dev/null 2>&1 &
APP=$!
trap 'kill $APP 2>/dev/null || true' EXIT
for _ in $(seq 60); do curl -s -o /dev/null http://localhost:3124/ && break; sleep 0.5; done

node e2e/sandbox.e2e.mjs "${1:-e2e/screenshots}"
