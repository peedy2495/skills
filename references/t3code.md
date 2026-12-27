# T3 Code

## Coordination policy

For T3 jobs, follow the host’s delegation, isolation and continuation rules. Use native completion events instead of polling. Keep each job on its authorized route. Never launch or retry the same work through both T3 and OpenCode, or bypass a host restriction.

Only for managed OpenCode delegation through T3, use the [shared router handoff](t3-handoff.md). Ordinary CLI execution and unrelated host tasks skip this adapter.

Only for explicitly requested T3 workflows, load the workflow skill pinned to the installed T3 version. A scheduled prompt alone needs no workflow.
