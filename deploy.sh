#!/usr/bin/env bash
# Deploys to Aevum testnet (44005) with legacy txs. Key is read from ~/.secrets (never printed).
set -euo pipefail
set -a; source ~/.secrets/confirmpay-testnet.env; set +a
forge script script/Deploy.s.sol --rpc-url https://rpc-test.qday.info --broadcast --legacy --slow
