#!/usr/bin/env bash
# Runs the end-to-end UI test: forks Base Sepolia with anvil (so the real deployed contracts are
# there, and any address can send transactions), builds the site pointed at the fork, starts it,
# and clicks through every flow in headless Chromium. Nothing touches the real network.
#
#   cd web && ./e2e/run.sh
# Needs Foundry (anvil) and, once: npx playwright install chromium
set -euo pipefail
cd "$(dirname "$0")/.."

FORK_URL=${FORK_URL:-https://sepolia.base.org}
mkdir -p e2e/screenshots

anvil --fork-url "$FORK_URL" --chain-id 84532 --auto-impersonate --silent &
ANVIL=$!
trap 'kill $ANVIL ${APP:-} 2>/dev/null || true' EXIT
for _ in $(seq 60); do cast chain-id --rpc-url http://127.0.0.1:8545 >/dev/null 2>&1 && break; sleep 0.5; done

NEXT_PUBLIC_RPC_URL=http://127.0.0.1:8545 NEXT_DIST_DIR=.next-e2e npx next build >/dev/null
NEXT_DIST_DIR=.next-e2e npx next start -p 3123 >/dev/null 2>&1 &
APP=$!
for _ in $(seq 60); do curl -s -o /dev/null http://localhost:3123/ && break; sleep 0.5; done

node e2e/fork.e2e.mjs e2e/screenshots
