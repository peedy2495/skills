---
name: cost-efficient-prompts
description: Route project work from GPT planning in the main thread to supervised OpenCode Go execution by default. Minimize context and check budgets. Project rules and specialist skills stay local.
---

# Cost-efficient prompts

Preserve the user's goal, acceptance, project rules and authorization. Inside a runner stage, follow the supplied role and constraints and skip the host workflow below. Never delegate recursively or repeat host setup or quota checks.

## Decide before implementation

- Answer a straightforward question directly. Use authorized tools directly for simple mechanical operations (including Git and test runs). GPT may edit directly when cheaper overall, obvious, isolated and low risk, with no dependency analysis, debugging or substantial verification. Judge the whole request before splitting it. Skip setup and refresh [usage](skills/llm-usage/SKILL.md) once per direct package or on explicit request.
- Keep high-quality technical planning, architecture, complex dependency decisions and critical implementation or debugging with GPT. Delegate separable routine work only within the agreed boundaries.
- Otherwise default to [supervised execution C](skills/opencode-executor/SKILL.md), including investigation, multi-step edits and work requiring tests. Honor the project’s `first` preference for supervision and work under existing eligibility, quota and fallback rules. The runner checks each start. Price alone cannot establish suitability.
- Honor explicit routing and host restrictions. Reuse applicable authorization. If delegation is unauthorized or blocked, report the specific obstacle and required decision. Never silently take over execution in GPT. [Connect or repair](README.md#connect-a-project) only within authorized scope.

## Plan and accept

GPT owns the main plan in the current thread at the user's manually selected reasoning effort, even for simple delegated work. Reuse an agreed plan. Set the goal, package boundaries, dependencies, required decisions and observable acceptance before dispatch. Keep trivial answers and edits inline. Use a qualified OpenCode supervisor for ordinary technical detail planning and a worker for routine implementation, checks and repairs. Stop on missing qualifications. Never duplicate the main plan.

Wait for the compact outcome or a decision. GPT owns final acceptance at the selected effort. Recommend a different effort only when material. Use xhigh only on explicit selection. OpenCode variants are independent. Never infer strength from a name, silently change model, effort or session, or spend a turn on selection. Check only material gaps against the plan, evidence and relevant diffs. Combine acceptance and response under low GPT capacity. Report results, checks and blockers briefly.

## Keep context scoped

Take implementation methods and checks only from the consumer. Select applicable instructions. Reuse unchanged context and evidence. Reload changed or lost inputs. Preserve goals, priorities, conditions, exceptions and constraints during compression. Keep uncertain wording intact and avoid duplicate sources. Keep administration and raw logs outside handoffs. Never assume cache hits, savings or spending permission.

Load [coordination](references/agent-coordination.md) only for external jobs, [catalog maintenance](skills/opencode-executor/references/catalog-update.md) for explicit updates (inventory and missing assessments unless limited to metadata) and [context policy](references/context.md) for selection or handoff maintenance. Reuse project discovery and native completion events. Avoid repeated queries and status polling.
