# OpenCode runtime adapters

Read for runtime migration/configuration/troubleshooting only; never inject into executor handoffs. Supervisor/executor contracts, native project checks, deterministic routing and budgets remain authoritative.

## Native V2 execution

Baseline releases are 2.2.2, 2.2.3 and 2.3.0. Other stable V2 patches from 2.2.4 and newer minors require managed routing and an explicit catalog capture. A capture checks standalone help, stdin, variants, JSON, restricted agent permissions and configuration. New minors also require standalone metadata help and unchanged restricted model/provider inventories. Missing evidence, prereleases and unknown majors stop execution. No automatic installs, edits or trial prompts.

Reuse the catalog evidence only for the same version, configuration, executable identity and adapter code. This fingerprint detects stale inputs, not malicious catalogs. Help and configuration sources cannot prove live behavior. Incomplete usage or provider errors on a candidate stop progression and automatic retry. V1 invocation remains compatible; structured usage/fallback support is limited to 1.18.31. `--check` stays offline: local prerequisites only, no version/credentials/service/model validation.

V2 invocation: `opencode run --standalone --agent build --model provider/model#variant --title Executor --format json`, exact handoff on stdin. Base combination omits `#variant`; configured base/agent settings remain fingerprint-bound. Explicit selection avoids root-model variant loss. No session reuse/continue, shared background-service attachment, `--auto` or permission bypass.

Use V2's existing client/server implementation: authenticated private server on an ephemeral port, process-owned stdin lease, event subscription, native session wait and persisted-message reconciliation. Client death closes the lease; native signal handling interrupts the session. No duplicate server lifecycle, SDK dependency, AI polling or auxiliary review service. Private process does not isolate credentials, database, workspace or external effects; interrupted reservations/locks require existing recovery procedures.

Native overlay preserves restrictions, appends build permission/policy denies for `subagent` and `experimental_image_generate`, disables `title`/`summary`/`compaction` agents, automatic compaction and warming keep-alive requests. Reject mixed legacy inline `agent`/`permission`/`small_model`/`tools` fields before admission; migrate user configuration explicitly rather than silently discarding restrictions. Managed policies/configuration and trusted plugins remain host authority; an overlay is no sandbox or proof against arbitrary plugin behavior.

Force both `OPENCODE_CONFIG_PROJECT_DISABLE=1` and legacy `OPENCODE_DISABLE_PROJECT_CONFIG=1`: V2's newer flag takes precedence. Disable automatic model metadata fetching. Selected project constraints already arrive in the handoff. Global/explicit/managed instructions and plugin behavior may remain; never infer full ambient-context isolation.

## Events and compatibility

Usage accepts one V2 `sessionID`, deduplicates completed steps, includes reasoning tokens. V2 normalizes missing provider usage to zero: any all-zero step leaves usage unknown/reserved. CLI `cost` may be a catalog calculation, not an invoice; credits remain estimated from admitted rates. Outcome retains session ID, bounded typed error and supplied retry delay; no error text/response bodies in compact records.

Automatic Free-to-funded restart requires [routing-safety.md](routing-safety.md): complete technical error-only stream, unchanged workspace/report, atomic fallback entitlement and protected budgets. Separately, a complete pre-work V2 `provider.go-limit` stream may trigger one qualified Free quota reselection; free-form error text, authentication/timeout/unknown failures and mixed activity never trigger replay or reclassification. Native CLI may retry the same provider request internally; the router permits at most one technical restart and one quota reselection per task and never changes an active invocation’s selection. Separate [supervised stages](supervision.md) have independent starts. Project budgets are admission estimates, not provider-enforced token/credit caps.

Recovery accepts only the final assistant message, including multiple native text parts; reject mixed sessions/conflicting parts/tool text. Written report and nonzero CLI exit retain authority. Native session reconciliation supplements this existing contract; it grants no automatic session continuation.

Normal routing reads stored JSON, compares catalog configuration/runtime binding and never discovers models. Migration does not refresh catalogs or grant approvals. Old CLI/config fingerprints block routed starts until a separately requested compatible catalog update. V2 metadata commands/retained assessment rules: [catalog-update.md](catalog-update.md).

## Metadata on 2.6.7

On 2.6.7, [models waits for plugin activation](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/cli/src/commands/handlers/models.ts) while a cold API read can return an incomplete list. Capture each configuration on its own [private stdio lease](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/cli/src/services/standalone.ts) with fresh credentials and loopback only. Read models before API metadata. Compare inventories and permissions, preserving trailing plugin denies. This release uses `generate_image` and [reads stdin](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/cli/src/run/run.ts) despite omitting it from help. No execution transport changes.

## Verified interfaces

Public release sources: [native run](https://github.com/anomalyco/opencode/blob/v2.2.2/packages/cli/src/run/run.ts), [event wait/reconciliation](https://github.com/anomalyco/opencode/blob/v2.2.2/packages/cli/src/run/noninteractive.ts), [server lease](https://github.com/anomalyco/opencode/blob/v2.2.2/packages/cli/src/services/standalone.ts), [environment binding](https://github.com/anomalyco/opencode/blob/v2.2.2/packages/cli/src/server-process.ts), [usage normalization](https://github.com/anomalyco/opencode/blob/v2.2.2/packages/core/src/session/usage.ts), [model schema](https://github.com/anomalyco/opencode/blob/v2.2.2/packages/schema/src/model.ts). [V2 CLI documentation](https://opencode.ai/v2/docs/cli/) describes standalone/service modes.

Library verification uses isolated fake CLIs and exact release contracts, never real inference. It establishes runner behavior, not model quality, actual provider accounting or arbitrary plugin safety.

2.2.3 compatibility: installed `opencode v2.2.3` and native `run/models/api --help` inspected on 2026-10-30; the required standalone, `provider/model#variant`, agent, JSON and API-operation interfaces remain advertised. Version-specific fingerprints keep 2.2.2 curation from silently carrying across the upgrade. Isolated fake-CLI tests cover metadata/schema validation and execution contracts for 2.2.2 and 2.2.3. Public 2.2.3 release source was unavailable during this check; CLI help plus fakes do not prove native server internals, real inference behavior or provider-account correctness. Runtime errors still fail through existing gates; never expand support to all 2.x from a major version alone.

The 2.3.0 adapter uses the same standalone transport. Isolated CLI fixtures check exact variant selection, the single safe technical fallback. The catalog must still match the CLI version and configuration fingerprint.
