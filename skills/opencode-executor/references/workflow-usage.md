# Local GPT evidence

Use only when the host exposes attributable usage. Set the optional task field `host` to the actual GPT model and effort, for example `{"model":"gpt-6.3-astra","effort":"high"}`. This labels evidence. It never switches a model. No host evidence is required to run C.

After final GPT acceptance or rejection, pass one trusted host aggregate on stdin to `node skills/skills/opencode-executor/scripts/workflow-usage.mjs` from the consumer root. Supply the final managed run UUID from the summary or outcome path, a unique host evidence ID, exact total GPT tokens across all turns of this package (count reasoning and cached subsets once), and the actual acceptance decision.

```json
{"run_id":"final-run-uuid","usage_id":"unique-host-evidence-id","tokens":1234,"accepted":true}
```

Do not estimate, divide shared batch totals, reuse a turn across packages, inspect private sessions or substitute changes in account windows. Skip recording when attribution is missing. The helper validates the ledger binding and rejects duplicate IDs and packages. It cannot authenticate host testimony. Local `artifacts/opencode/host-usage.json` contains hashed identifiers, workflow, token total and acceptance only.

Compare total GPT tokens including rejected work per accepted package for B and C. A positive B minus C difference favors C. Require accepted examples of both under the same consumer, task class, phase, context/output requirements, selected rules, main planning and handoff contracts, host model/effort, catalog and policy. Small samples and different tasks remain uncertain. These are descriptive differences, never guaranteed savings. No automatic trials.

For an unpinned individual task the runner selects B only when complexity and risk are at most 1, validation at least 2, B uses fewer GPT tokens per acceptance and its observed acceptance rate is no worse. Otherwise keep C. Never use history to bypass live budget, permission or model gates. Explicit C, explicit B and batches keep their requested path.

Fresh Codex primary or secondary headroom below 10% triggers compact final evidence. Combine GPT acceptance and the final reply. Missing or expired Codex windows remain unknown. Preserve necessary decisions and checks at every level.
