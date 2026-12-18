# Goal

Ready: exact observable end state in a few sentences.

# Relevant Instructions

Only necessary consumer-owned skills/references, exact paths. Stable/minimal list; executor sorts paths for a reusable prompt prefix. Use `none` if plan supplies all constraints. No domain skills supplied by the shared efficiency workflow.

- `.agents/skills/.../SKILL.md`

Project-wide Markdown rules come from profile; do not repeat them here. Record applicable nested instructions explicitly.

# Context

- Relevant files/symbols/current behavior, package ownership, dependencies and agreed interfaces.
- Preserve dirty/staged/untracked user work, if any.
- Material constraints, risks, baseline failures.
- Authorized external/Git actions and scope, or `none`; never infer commit/push/deployment.

Task-local only; no unrelated product requirements.

# Implementation

- [ ] Bounded package, intended behavior and any required design decision. For simple work supply the goal and constraints only. The supervisor plans the steps.
- [ ] Dependent package and prerequisite, if applicable.

Actions and methods come from this project's goal/rules, never shared implementation defaults.

# Milestones

Decision-relevant completion events warranting supervisor attention, or `none`. Running/testing are not milestones; executor owns routine repairs.

# Verification

Meaningful checks only, in order. Executor owns ordinary repair/reruns in the same execution; reuse valid results during focused review.

- [ ] Smallest check/test proving changed behavior.
- [ ] Broader build/test only for scope/risk, never "just in case".
- [ ] `git diff --check` when applicable.
- [ ] Self-review actual changes against plan; preserve unrelated user work.

# Acceptance Criteria — Given–When–Then where useful

- [ ] Concrete observable requirement.
- [ ] Relevant checks pass or documented baseline exceptions remain unchanged.
- [ ] `.agents/IMPLEMENTATION_REPORT.md`: actual status, verification, deviations, blockers.

# Progress — Hemingway Bridge

Check completed steps immediately. Record concise verification/next unfinished action before long checks/interruption; preserve evidence on continuation.

# Out of Scope

Only important boundaries otherwise mistaken for task scope.
