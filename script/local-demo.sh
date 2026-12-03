#!/usr/bin/env bash
# Runs the whole testnet flow against a local anvil chain, fast-forwarding time where the real
# network would make you wait. Used by CI, and a quick way to try everything before Base Sepolia.
#
#   anvil &               # in another terminal (or let this script start one)
#   ./script/local-demo.sh
set -euo pipefail
cd "$(dirname "$0")/.."

RPC=http://127.0.0.1:8545
PYTHON=${PYTHON:-python3}
[ -x sim/.venv/bin/python ] && PYTHON="$PWD/sim/.venv/bin/python"

if ! cast chain-id --rpc-url "$RPC" >/dev/null 2>&1; then
  echo "Starting anvil..."
  anvil --silent &
  ANVIL_PID=$!
  trap 'kill $ANVIL_PID' EXIT
  for _ in $(seq 50); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 0.2; done
fi

run() { forge script "script/$1" --rpc-url "$RPC" --broadcast --slow -q; }

echo "== 1. Deploy";               run Deploy.s.sol
echo "== 2. Seed members";         run Seed.s.sol
echo "== 3. File a claim";         run FileClaim.s.sol
cast rpc anvil_mine 2 --rpc-url "$RPC" >/dev/null           # the jury seed block must exist
echo "== 4. Jury votes";           run Vote.s.sol
cast rpc evm_increaseTime 604800 --rpc-url "$RPC" >/dev/null  # skip to the end of the week
cast rpc anvil_mine 1 --rpc-url "$RPC" >/dev/null
echo "== 5. Settle payout batch";  run Settle.s.sol
echo "== 6. Driving oracle"
(cd sim && "$PYTHON" -m mutua_sim.oracle --chain 31337 --seed 1)
run ReportDriving.s.sol

# Check the claim really went through: status 6 = Paid.
CLAIMS=$(jq -r .claims deployments/31337.json)
STATUS=$(cast call "$CLAIMS" "getClaim(uint256)((address,bytes32,uint64,uint64,uint256,string,uint8,bool,uint256,uint256,uint256))" 1 --rpc-url "$RPC" \
  | tr -d '()' | awk -F', ' '{print $7}')
echo "Claim 1 status: $STATUS (6 = Paid)"
[ "$STATUS" = "6" ] || { echo "Demo failed: claim not paid"; exit 1; }
echo "Local demo passed."
