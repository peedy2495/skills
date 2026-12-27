# Managed OpenCode delegation through T3

Use [t3-route.mjs](../scripts/t3-route.mjs) only when the host permits this transport and supplies exact target evidence. Reuse current host capabilities under host rules. Pass metadata without credentials or transcripts. The shared router applies project preference, model qualification, quota and budget gates. It restricts selection to host-supported combinations, reserves and claims one start, then binds it to the current inputs. It never invokes the CLI.

```sh
node skills/scripts/t3-route.mjs handoff /path/to/consumer /path/to/capabilities.json
# Optional supervised stage: append its stage and expected source hash.
node skills/scripts/t3-route.mjs record /path/to/consumer \
  /path/to/consumer/artifacts/opencode/runs/RUN_ID/t3-handoff.json /path/to/delegate-result.json
node skills/scripts/t3-route.mjs settle /path/to/consumer \
  /path/to/consumer/artifacts/opencode/runs/RUN_ID/t3-handoff.json /path/to/terminal-result.json
```

1. Prepare the handoff with current capability evidence. Use the returned target and client request ID exactly once with `delegate_task`. Preserve the full model ID and exact variant or empty base options.
2. Record the host result, await native completion and settle the same task/run with terminal evidence. Local reservations alone prove no submission. Missing or conflicting identity, target or terminal evidence requires reconciliation by client request ID. Never retry through either transport. Unreported usage stays unknown and reserved.
3. For [supervision](../skills/opencode-executor/references/supervision.md), repeat this sequence for each authorized stage with the original preflight source hash. Require settled READY before worker, current workspace and report before review, and at most one matching repair and recheck. Supervisor summaries must satisfy the CLI verdict contract. They never establish usage or quota failure. A null executed model is acceptable only with matching provider, model and options.
4. Preserve settled INVALID outcomes. Reconcile effects before explicitly replanning under a new approved package ID. Never rewrite ledgers or reuse a handoff. Normal acceptance and checkpoint review remain required.
