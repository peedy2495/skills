# Routed task contract

Use the approved main plan. Keep this reference and the catalog out of the executor prompt. Dispatch refines only the assigned package. Return unresolved decisions to the main thread. The router selects eligible models/variants and admits each start against budgets. No routine price/provider ranking, refresh or model overrides.

Omit optional `quality` for standard work. Marking a package `"quality":"high"` blocks OpenCode admission, including unsupervised execution. Keep that work in GPT. Classify before dispatch under the main skill.

Beside the Ready plan, create `.agents/executor-task.json`. Base fields follow.

```json
{"schema_version":1,"task_id":"unique-work-package-id","operations":["implementation"],"complexity":1,"risk":1,"validation":3,"context_tokens":8000,"output_tokens":2000,"estimated_tokens":{"input":20000,"output":4000,"cache_read":0,"cache_write":0},"phase":"implementation"}
```

Numbers illustrate schema, not recommended budgets/measured tokens. Derive needs from actual scope/evidence, never word-to-token equivalence or assumed cache hits. `context_tokens`: required input/context capacity; `output_tokens`: one-response capacity. `estimated_tokens`: whole autonomous execution, repeated requests/native checks/ordinary repairs included. Four disjoint categories; output includes reasoning. Record uncertainty; estimate conservatively.

- `operations`: one or more `implementation`, `debugging`, `refactoring`; no language/framework routing.
- `complexity`, `risk`: 0–3 (lowest–highest), grounded in dependencies/uncertainty and consequences/reversibility.
- `validation`: 0 (weak/unavailable evidence)–3 (strong native acceptance checks).
- `phase`: `implementation`, `repair`, `validation`, `specialist`; authorized work, never model preference/reserve bypass.
- `task_id`: unique approved work package; fallback retains ID. Terminal failure requires deliberate supervisor replan/new ID, never automatic ID/retry loops.

## Managed supervision

C is the default even for existing tasks. Each missing stage estimate inherits the worker’s entire estimate independently. Supply individual estimates when better known. Use `"supervision":{}` to require C, or `"supervision":false` for an explicitly selected single worker (B). Omission also permits [evidence-based selection](workflow-usage.md). Optional estimates look like this.

```json
{
  "supervision": {
    "dispatch": {"context_tokens":6000,"output_tokens":500,"estimated_tokens":{"input":7000,"output":800,"cache_read":0,"cache_write":0}},
    "review": {"context_tokens":12000,"output_tokens":800,"estimated_tokens":{"input":16000,"output":1500,"cache_read":0,"cache_write":0}},
    "repair": {"context_tokens":12000,"output_tokens":2000,"estimated_tokens":{"input":18000,"output":4000,"cache_read":0,"cache_write":0}}
  }
}
```

Estimate each run independently. Dispatch uses the implementation budget. The main worker retains the base phase and estimate. Each review uses the validation budget and the review estimate. Only a first review explicitly requesting a safe correction enables one repair from the repair budget followed by one final review. Budget for both reviews. Preview checks initial stages individually. Capacity is rechecked at every actual start. The runner derives stage IDs, inherits restrictions and keeps delegation disabled. See [supervision](supervision.md) for stop conditions.

## Multiple approved packages

Run the same command with `--batch`. Use `--batch --check` for offline validation. Supply `.agents/executor-batch.json` with unique IDs and prerequisites.

```json
{"schema_version":1,"packages":[{"id":"base","after":[]},{"id":"followup","after":["base"]}]}
```

Each `.agents/packages/<id>/` contains its own Ready `PLAN.md` and `executor-task.json` with matching `task_id`. Use fresh IDs, letters/digits and internal underscores/hyphens. Keep shared rules in the consumer profile. The runner checks the dependency graph and inputs before work, holds the workspace lock across serial C packages and supplies only prerequisite report paths. Each worker writes its own `IMPLEMENTATION_REPORT.md`. A failed stage or changed remaining input stops further starts. Reconcile completed packages before replanning. Send the resulting list of summary references to GPT for one final acceptance.

## Start and recovery

Use existing runner without `--model`/`--effort`. `--check`: eligibility/budget preview, no model discovery/ledger writes/inference. xhigh still requires user request in plan and `--allow-xhigh`.

Runner alone owns the legacy no-fallback exception: one budgeted Free-to-funded restart after verified technical rejection before any model step, unchanged workspace/report. Separately, a structured V2 Go quota failure may trigger at most one qualified Free reselection per task; free-form error text, tool work or changed inputs never qualify. Any step/tool/text, ambiguous error, unsafe state or insufficient budget returns to supervision for evaluation. No executor retry. A reviewed correction is a separate scoped run.

Enabled `waiting_for_credits` keeps existing command/task pending until earliest relevant reset and successful fresh admission. Await per [supervision.md](supervision.md); never finish solely for waiting, invent IDs to bypass reservations or choose models. With `--checkpoint <path>`, one routed qualified Free worker may resume an explicitly approved/revalidated partial checkpoint for either the matching single task or matching supervised stage. The runner restores only verified predecessor/advisory evidence, preserves the original package and continues subsequent stages normally; it never skips their gates. Checkpoint resume rejects batch/`SKILLS_PACKAGE_ID`, model/effort override and check-only modes and pauses on changed, uncertain, unmatched or replayed state. Never derive a checkpoint from unapproved text, replay completed work or repeat external/Git delivery.

Administration only: [model-routing.md](model-routing.md) for catalog/strategy/budget setup or explicit updates. Missing/stale catalog blocks; never implies update authorization.
