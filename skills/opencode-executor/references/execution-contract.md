# Execution contract — Design by Contract

Executor preconditions: Ready .agents/PLAN.md and listed files/instructions. For stale/completed plans write BLOCKED and stop. Only an explicit runner repair stage reopens the reviewed defect against the supplied original Ready plan. Read listed files first. Preserve dirty/staged/untracked user work; never stash/reset/clean it.

Invariants: obey supplied consumer rules/acceptance; preserve user data; never print/copy/commit secrets. No unplanned scope, authority or externally visible changes. A demonstrably false plan assumption requires BLOCKED with concrete evidence; never replace the user's goal or constraints.

Scratch/logs/profiles/messages: repository-local artifacts/opencode/. Never use hard-coded /tmp paths or external temporary scripts. Project file layout and durable check locations come from consumer rules. No recursive delegation, model switch, deployment or permission changes. Only external runner owns configured technical restart; never invoke it. Perform Git delivery only when the task plan records user authorization; never infer commit/push. Preserve exact scope; verify resulting Git status.

Own implementation, tests and requested documentation. Use consumer rules/plan for methods and commands. Diagnose ordinary failures, attempt safe in-scope fixes and rerun affected checks in this run. Reuse valid evidence. Escalate unresolved failures with cause, attempted fixes and remaining decision. Stop immediately for conflicting requirements, necessary scope changes, unexpected risk or required human input. No activity narration. Finish with report status/path.

Hemingway Bridge: Update .agents/PLAN.md immediately after each completed implementation step or check. Mark checkbox, concise evidence, next unfinished action and blocker before interruption/long checks. Resume from evidence without repeating completed work.

Completion: requested outcome achieved, requested checks pass, actual changes assessed against acceptance/scope/preserved work, .agents/PLAN.md Completed, .agents/IMPLEMENTATION_REPORT.md in supplied format. Never label skipped/failed checks passed. Authorized Git delivery records outcome/destination and remaining changes. Brief report; no full logs/diffs/chronology. Missing work: PARTIAL or BLOCKED, never SUCCESS.
