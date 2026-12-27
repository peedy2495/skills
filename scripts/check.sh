#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
bash -n "$root/skills/opencode-executor/scripts/execute-plan.sh"
bash "$root/skills/opencode-executor/scripts/test-executor.sh"
node "$root/skills/opencode-executor/scripts/test-routing.mjs"
node "$root/skills/opencode-executor/scripts/test-work-contract.mjs"
node "$root/skills/opencode-executor/scripts/test-v2.mjs"
node "$root/scripts/test-connect.mjs"
node "$root/scripts/test-coding-tools.mjs"
node "$root/scripts/test-provider-pool.mjs"
node "$root/scripts/test-t3-route.mjs"
node "$root/skills/llm-usage/scripts/test-usage.mjs"
node "$root/scripts/check-library.mjs"
