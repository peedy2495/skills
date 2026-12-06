# Local contract: event-driven supervision

Governs the supervisor, not executor. The canonical [agent coordination contract](../../../references/agent-coordination.md) owns project discovery, independent packages, wake-up conditions, compact reports and event deduplication. Existing authorization persists. This reference adds only executor-specific transport and recovery.

V2 runner uses native standalone event subscription/session wait/reconciliation; supervisor waits for the existing process, not a second API/AI loop. Session ID is diagnostic correlation, never permission to resume/replay. Runtime troubleshooting only: [opencode-v2.md](opencode-v2.md).

Example: `phase=verification state=completed checks=3 failed=0`. Reuse unchanged files/valid results per [context policy](../../../references/context.md).

Configured router owns safe technical Free-to-funded fallback, returning one final outcome/bounded audit. Codex neither selects models nor refreshes catalog. Unsafe/unknown/terminal failures need domain evaluation, never unchanged retry.

`state=waiting_for_credits` is a pending start. With reset waiting enabled, keep authorized task active; await existing runner via host tools, resuming on completion/new concrete blocker without asking user to resubmit. No repeated AI checks/API polling during timer. At predicted reset router refreshes all windows, rechecks eligibility/budgets/unchanged inputs/execution state; later resets may require further waiting. Monetary caps/missing evidence/unknown side effects need triage. In-flight quota failure: inspect delta/report/side effects, plan safe remaining work with new task ID; never blind restart. Host/session lifetime bounds continuation. Configure in [credits.md](credits.md); inspect [credit-wait.md](credit-wait.md) for wait/recovery details only when needed.

Apply the skill's Definition of Done once at completion.
