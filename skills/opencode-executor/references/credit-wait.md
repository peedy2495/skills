# Waiting for Go quota

Read for enabled reset waiting, wait diagnostics or recovery. Setup/account safety: [credits.md](credits.md); supervisor behavior: [supervision.md](supervision.md).

With `wait_for_reset=true`, evaluate future provider resets/known completed-reservation expiries. For each qualified, project-budgeted combination find earliest fit across **all three windows**, then earliest across combinations; multiple blocked windows may require last relevant reset. Add one-second boundary margin. Wake-up estimate guarantees no capacity: other clients may spend; fresh usage may require later reset.

The rolling-preference threshold uses a stricter condition: when no qualified Free combination exists and rolling headroom is ≤10%, wait only if `wait_for_reset=true` and the projected rolling headroom at that reset is **>10%**. Otherwise stop with a safe paused outcome and no `credit-wait.json`/timer. Weekly/monthly and funding/budget caps remain hard constraints; they do not become preference resets.

Only otherwise admissible resettable volume shortages wait. Monetary/project/per-run/token caps imply no reset. Unknown API/auth failure, unreconciled runs or protected reserves unable to fit after known resets block supervision. Strict conversion mode requires evidence valid through the predicted reset; enabled [token-price fallback](credits.md) supports missing/expired conversions with fresh quota checks. Never auto-update evidence, add emergency Go balance or reset budget period/task/fallback counter.

Emit one compact `state=waiting_for_credits` JSON event per new deadline; persist `artifacts/opencode/credit-wait.json`: `retry_at`, blocking windows, input/workspace/shared-config hashes, optional admitted `run_id`. Timer slices ≤60 seconds, interruptible; no provider polls before deadline. Release shared-credit/project-budget locks while waiting; retain runner workspace ownership lock. The host waits for the existing runner, never finishes solely for quota waiting; native wait/interaction limits prevail.

On wake, task/plan/catalog/policy/budget/config fingerprints and workspace must match. Admission reroutes/rechecks all budgets. Waiting claim retains original reservation/single-use entitlement/exact model/variant; never reroutes admitted run. Safe Free-to-funded fallback retains task/one-fallback limit while waiting. `released` means gate passed, not completed executor/report validation. Changed inputs → `blocked`, reassess the changed scope.

For in-flight exhaustion escalate the compact report, delta, checks and possible side effects for a safe remaining-work plan with a new task ID. Next start uses same gates; never replay unknown effects. Unknown usage/reservations stay protected.

Wait lives in existing runner process: host/session must keep it alive. No persistent OS/cloud scheduler or waking closed app. Interruption leaves wait record/existing reservations/locks for explicit recovery. Never promise automatic wake-up without host support. [credits.md](credits.md) governs conservative held charges across resets.
