---
name: llm-usage
description: Refresh shared Codex and OpenCode account observations before a work package or on quota requests. Provider balances are global across projects; never maintain per-project allowances or request manual quota values.
---

# Available LLM quotas

From a linked project root run `node skills/scripts/provider-status.mjs --refresh`. Otherwise use the absolute [script path](../../scripts/provider-status.mjs) without setup or catalog discovery. Reuse across tool calls in the same direct package unless asked to refresh. Missing telemetry does not block direct host work.

The runner refreshes both providers at delegated admission/start. Never duplicate or bypass these checks. Cached status omits `--refresh` and cannot authorize starts. No model calls, credential inspection/copying, login, purchases or account changes. Missing APIs/authentication/schema mean unavailable. Never ask for balances or invent zero.

Keep accounts and units separate. Report only dated sources, returned windows and reported balances. Usage includes other projects and clients. The [shared pool](../../references/provider-pool.md) reserves pending work without extra project balances. Unknown or stale stays unknown. Never infer remaining allowance from statistics or prices.

Load adapters only for setup/failure: [Codex](references/codex.md), [OpenCode](references/opencode.md). [OpenAI API organization](references/api-organization.md) is a separate account, only when explicitly requested. These observations grant no extra spending and never replace atomic admission/claim checks. Codex host requests are outside this runner's reservation control; provider-reported account limits remain authoritative.
