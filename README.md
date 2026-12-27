# Cost-efficient prompts

One reusable [skill](SKILL.md) for economical prompt execution: minimal relevant context, semantic compression, Progressive Disclosure, scoped context reuse, deduplication, model routing, budgets and quota checks. The executor transports the consumer's task and rules. Product behavior, specialist skills, architecture, language/toolchain and check commands stay in that project.

## Connect a project

First configure the installation once from this shared checkout:

```sh
node scripts/configure-consumer.mjs
node scripts/provider-status.mjs --refresh
```

All projects then consume the same provider remainder and shared reservations. The shared model catalog is ignored `./catalog.json` in this checkout, also reached as `skills/catalog.json` from consumers. Ignored `config/consumer.json` supplies common routing defaults; [provider pool](references/provider-pool.md) owns scope, setup and limits. No project receives a separate credit allocation. DeepSeek, Muse and GLM are approved emergency families; missing quality scores or quota conversions alone never prevent their emergency starts. Unknown provider capacity remains unknown.

All library configuration lives in this checkout's `config/`, independently of consumer cwd and Home/XDG settings:

| Active (Git-ignored) | Distributed example |
| --- | --- |
| `config/consumer.json` | [consumer.example.json](config/consumer.example.json) |
| `config/credits.json` | [credits.example.json](config/credits.example.json) |
| `config/.env` | [.env.example](config/.env.example) |

Only these examples are distributed from `config/`; locks, temporary files and other active configuration stay ignored. No library configuration or discovery references belong in Home. Existing root configuration must be moved intact into `config/` with managed processes stopped; do not replace ledgers or clear unresolved reservations. Legacy root files block setup/routing rather than create a new pool. Native Codex/OpenCode account/configuration files remain owned by those applications.

Clone this repository beside the consumer, then run from the consumer Git root:

```sh
node ../skills/scripts/connect-project.mjs
```

Creates only relative consumer links: `./skills -> ../skills` and `.agents/skills/cost-efficient-prompts -> ../../skills`. Existing project files, instructions, profiles and project-owned skills are preserved; conflicts stop setup. Reconnection removes only old discovery aliases with the former library-link format. No Home skill installation, imported catalogue or private source checkout is needed. The library itself contains no symlinks.

Manual loading: create the absent root link with `ln -s ../skills skills` and add `For economical prompt execution, read skills/SKILL.md; project rules remain authoritative.` to consumer AGENTS.md. A root link alone does not guarantee host discovery; the helper supplies that separately. The selected skill can complete first setup with `node skills/scripts/connect-project.mjs`. Elsewhere use `--project /path/to/consumer`.

**Explicit first connection authorizes metadata-only OpenCode catalog capture**, even if another project initialized the global catalog. Success writes consumer-local `.agents/skills-setup.json`; failure leaves retryable links. Later connections skip capture. No inference, quality guesses, model approval or spending authorization; new combinations remain unassessed. This updates routing metadata, not OpenCode itself/cache. [Catalog maintenance](skills/opencode-executor/references/catalog-update.md) owns further explicit updates; missing/stale data never authorizes refresh.

The helper appends ignores for `/skills`, `/artifacts/opencode/`, `/.agents/skills-setup.json` and `/.agents/coding-tools.json`. It initializes portable coding-tool discovery once, without probing executables or services; use `--runtime t3code` when that runtime is actually known. Reconnection reuses the result. See [agent coordination](references/agent-coordination.md) for explicit refresh, supported tool identities and event-based supervision. The profile uses relative project evidence, not machine paths or credentials. An ignored profile can move with the project; Git does not distribute it to another checkout.

Generated links derive from the actual checkout; cloning/moving the sibling layout keeps them portable. CI provisions its own runtime state. Runner dependencies: Bash, Git, Node.js 18+ and supported OpenCode; account adapters document optional tools. No credentials/account state are distributed.

## Coordinate existing jobs

The [agent coordination contract](references/agent-coordination.md) owns native-event
preference, authorized webhook alternatives, one return transport per event and the
distinction between delivery and supervisor processing. Project discovery supplies
cached planning evidence, not a live capability or delivery check. Concrete bridges,
acknowledgement storage and product integrations remain owned by the host or consumer;
this library supplies no notification service or application-specific workflow.

## Run supervised work

Direct work needs no executor profile. For delegation create secret-free consumer `.agents/executor.json` containing only its applicable instruction paths:

```json
{"instructions":["AGENTS.md"]}
```

List exact existing consumer Markdown constraints; resolve applicable ancestor/nested rules explicitly through project-owned files. Empty instructions only when the plan supplies all constraints. Domain skills live under consumer `.agents/skills/`; this library never creates them. Invalid fields/traversal/external profile links fail closed. Shared routing defaults to Go when capacity permits. New shared configurations allow provisional evidence. Existing stricter permissions persist. Paid Console emergency starts require a shared monetary cap; Go uses the existing subscription. Local restrictions cannot enlarge provider capacity. Existing manual profiles remain compatible without shared setup.

### Project model preference

With shared routing, set `first` in the consumer’s `.agents/routing-policy.json`. Merge it into any existing policy, preserving restrictions.

```json
{"schema_version":1,"first":"free"}
```

Use `"free"` to prefer qualified Free models or `"go"` to prefer eligible Go subscription models. Omit the field for the existing default. The [selection rules](skills/opencode-executor/references/model-routing.md) apply to supervisors and workers. A preference grants no spending permission.

Managed tasks default to **C** including existing task files. Each supervisor and worker invocation has independent budget checks. See [task fields and workflow selection](skills/opencode-executor/references/routing-task.md) for estimates, single-worker mode B and serial batches. [Host guidance](SKILL.md) defines the narrow direct-work exception, GPT main planning in the current thread at the manually selected effort, and final acceptance. The runner cannot change host models or effort or read host token totals. [Attributed usage](skills/opencode-executor/references/workflow-usage.md) supports local comparisons without inferring savings from account windows.

Create Ready `.agents/PLAN.md` from the [task template](skills/opencode-executor/references/plan-template.md) and supply the task JSON for managed routing, then run

```sh
bash skills/skills/opencode-executor/scripts/execute-plan.sh --check
bash skills/skills/opencode-executor/scripts/execute-plan.sh
```

`--check` is read-only without inference. xhigh requires explicit authorization and `--allow-xhigh`. Stable selected constraints are injected once before changing task data. Current report: `.agents/IMPLEMENTATION_REPORT.md`; scratch/logs: consumer `artifacts/opencode/`. Preserve accounting/audit state. Enabled routing alone owns one verified safe technical fallback; never retry work with unknown effects.

Administration only: [model routing/budgets](skills/opencode-executor/references/model-routing.md), [V1/V2 runtime](skills/opencode-executor/references/opencode-v2.md), [usage](skills/llm-usage/SKILL.md), [shared funding](skills/opencode-executor/references/credits.md). All consumers must link the same checkout to coordinate reservations; separate checkouts do not share a ledger. Codex observations refresh automatically but this runner cannot reserve host-owned Codex turns. Account observations never replace fresh Go admission.

## Validate changes

Extending/maintaining this workflow uses the repository-only [maintenance skill](skills/skill-maintenance/SKILL.md). It requires a final whole-context pass for intelligent routing, lossless semantic compression, Progressive Disclosure, context-sensitive caching and consistent deduplication. It is not added to consumer discovery.

```sh
bash scripts/check.sh
```

Isolated fake CLIs/adapters cover a fresh Git clone elsewhere, relative consumer links, common defaults, concurrent cross-project reservations, fresh provider observations, instruction deduplication/cache invalidation, exact variants, budgets and recovery. No real inference/network/credentials. Word/byte reductions prove neither token savings nor quality equivalence; measurements and representative acceptance tasks are required for such claims. No paid evaluation implied.
