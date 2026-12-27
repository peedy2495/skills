#!/usr/bin/env bash
set -euo pipefail

# One shared runner. Optional deterministic routing; legacy selection stays intact.
model=''
project=''
batch=false
task_dir='.agents'
if [[ -n "${SKILLS_PACKAGE_ID:-}" ]]; then
  [[ "$SKILLS_PACKAGE_ID" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$ ]] || exit 65
  task_dir+="/packages/$SKILLS_PACKAGE_ID"
fi
readonly plan="$task_dir/PLAN.md"
readonly report="$task_dir/IMPLEMENTATION_REPORT.md"
effort=''
check_only=false
allow_xhigh=false
explicit_selection=false
stage=single
source_hash=''
supervisor=false
checkpoint=''
route_checkpoint_prompt=''
original_plan="$plan"

fail() { printf 'Executor: %s\n' "$2" >&2; exit "$1"; }
# Only CLI children inherit the marker. The parent still owns stages and retries.
[[ -z "${SKILLS_EXECUTOR_ACTIVE:-}" ]] || fail 65 'Nested executor invocation denied.'
usage() {
  printf '%s\n' 'Usage: execute-plan.sh [--batch] [--check] [--project path] [--model provider/model] [--effort minimal|low|medium|high|xhigh] [--allow-xhigh] [--checkpoint path]' \
    'Runs the detailed .agents/PLAN.md with the consumer profile or explicit model/effort.' \
    '--check validates local prerequisites only; no model call or report write.' \
    '--checkpoint resumes one reviewed partial checkpoint with a qualified Free routed worker or supervised stage.' \
    '--allow-xhigh requires an explicit user request recorded in .agents/PLAN.md.'
}
while (($#)); do
  case "$1" in
    --batch) batch=true; shift ;;
    --check) check_only=true; shift ;;
    --project) (($# >= 2)) || fail 64 '--project requires a path'; project="$2"; shift 2 ;;
    --model) (($# >= 2)) || fail 64 '--model requires provider/model'; model="$2"; explicit_selection=true; shift 2 ;;
    --effort) (($# >= 2)) || fail 64 '--effort requires a value'; effort="$2"; explicit_selection=true; shift 2 ;;
    --allow-xhigh) allow_xhigh=true; shift ;;
    --checkpoint) (($# >= 2)) || fail 64 '--checkpoint requires a path'; checkpoint="$2"; [[ -n "$checkpoint" ]] || fail 64 '--checkpoint requires a non-empty path'; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) fail 64 "Unknown argument: $1" ;;
  esac
done
if [[ -n "$checkpoint" ]]; then
  [[ "$checkpoint" != *$'\n'* && "$checkpoint" != *$'\r'* ]] || fail 64 'Invalid checkpoint path'
  [[ "$batch" == false ]] || fail 64 'Checkpoint resume does not support batch execution'
  [[ "$check_only" == false ]] || fail 64 'Checkpoint resume does not support --check'
  [[ -z "${SKILLS_PACKAGE_ID:-}" ]] || fail 64 'Checkpoint resume does not support package execution'
  [[ "$explicit_selection" == false ]] || fail 64 'Checkpoint resume uses deterministic selection; remove CLI model/effort overrides'
fi
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
readonly supervisor_contract="$script_dir/../references/supervisor-contract.md"
readonly execution_contract="$script_dir/../references/execution-contract.md"
readonly report_template="$script_dir/../references/implementation-report-template.md"
command -v git >/dev/null 2>&1 || fail 69 'git is not available on PATH'
repo_root="$(git -C "${project:-$PWD}" rev-parse --show-toplevel 2>/dev/null)" || fail 66 'Select a consuming Git project with --project or cwd'
cd -- "$repo_root"
if [[ "$batch" == true ]]; then
  [[ "$explicit_selection" == false ]] || fail 64 'Batch uses managed model selection'
  exec node "$script_dir/execute-batch.mjs" "$repo_root" "$check_only" "$allow_xhigh"
fi
for required in "$plan" "$report_template" "$execution_contract"; do
  [[ -f "$required" && -r "$required" && -s "$required" ]] || fail 66 "Missing, empty or unreadable $required"
done
command -v opencode >/dev/null 2>&1 || fail 69 'opencode is not available on PATH; no implementation fallback will run'
command -v awk >/dev/null 2>&1 || fail 69 'awk is required for report validation'
command -v node >/dev/null 2>&1 || fail 69 'node is required for structured report recovery'
profile_output="$(node "$script_dir/load-profile.mjs" "$repo_root")" || fail 65 'Invalid consumer profile'
mapfile -t profile_values <<< "$profile_output"
model="${model:-${profile_values[0]:-}}"
effort="${effort:-${profile_values[1]:-medium}}"
project_instructions=("${profile_values[@]:2}")
mode="$(node "$script_dir/route-plan.mjs" mode "$repo_root")" || fail 65 'Invalid routing activation'
if [[ "$mode" == routed ]]; then
  [[ "$explicit_selection" == false ]] || fail 64 'Routed execution selects model/variant deterministically; remove CLI model/effort overrides'
  preflight="$(node "$script_dir/route-plan.mjs" check "$repo_root" "$allow_xhigh")" || fail 75 'Routing preflight failed'
  if [[ "$preflight" =~ supervision=([a-f0-9]{64})$ ]]; then
    source_hash="${BASH_REMATCH[1]}"
    [[ -s "$supervisor_contract" ]] || fail 66 'Missing supervision contract'
  fi
  if [[ -z "$source_hash" || "$check_only" == true ]]; then printf '%s\n' "$preflight"; fi
else
[[ "$model" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_./:-]+$ ]] || fail 64 'Select a valid provider/model in .agents/executor.json or --model'
case "$effort" in minimal|low|medium|high|xhigh) ;; *) fail 64 "Unsupported effort: $effort" ;; esac
if [[ "$effort" == xhigh && "$allow_xhigh" != true ]]; then
  fail 64 'xhigh requires an explicit user request and --allow-xhigh'
fi
printf 'Repository: %s\nPlan: %s\nModel: %s\nEffort: %s\n' "$repo_root" "$plan" "$model" "$effort"
fi
checkpoint_stage=''
if [[ -n "$checkpoint" ]]; then
  [[ "$mode" == routed ]] || fail 64 'Checkpoint resume requires routed managed selection'
  checkpoint_stage="$(node "$script_dir/route-plan.mjs" checkpoint-stage "$repo_root" "$checkpoint")" || fail 75 'Checkpoint does not match the current routed task or stage'
  if [[ -n "$source_hash" ]]; then
    [[ "$checkpoint_stage" != single ]] || fail 64 'Supervised checkpoint must match a supervised stage'
  else
    [[ "$checkpoint_stage" == single ]] || fail 64 'Checkpoint resume requires the matching supervised task'
  fi
fi
# Build one deterministic handoff prompt. Stable executor rules and stable task skills
# precede the changing plan so providers can reuse the longest possible prompt prefix.
# Project AGENTS discovery is disabled for the delegated run because the planner has already
# routed and distilled the applicable instructions into this handoff.
mapfile -t relevant_instructions < <(
  awk '
    /^# Relevant Instructions[[:space:]]*$/ { active=1; next }
    /^# / && active { exit }
    active {
      line=$0
      if (line ~ /^-[[:space:]]+`[^`]+`[[:space:]]*$/) {
        sub(/^-[[:space:]]+`/, "", line)
        sub(/`[[:space:]]*$/, "", line)
        print line
      }
    }
  ' "$plan" 2>/dev/null | LC_ALL=C sort -u
)
for instruction in "${relevant_instructions[@]}"; do
  [[ "$instruction" == .agents/skills/* ]] || fail 65 "Relevant instruction must be below .agents/skills/: $instruction"
  [[ "$instruction" != *'..'* ]] || fail 65 "Relevant instruction may not contain '..': $instruction"
  [[ -f "$instruction" && -r "$instruction" && -s "$instruction" ]] || fail 66 "Missing, empty or unreadable relevant instruction: $instruction"
done
if [[ "$check_only" == true ]]; then
  printf '%s\n' 'Local prerequisites OK. No model call or report write; credentials and service availability are untested.'
  exit 0
fi
runtime_output="$(node "$script_dir/opencode-runtime.mjs" probe "$mode")" || fail 69 'OpenCode runtime unavailable'
mapfile -t runtime_values <<< "$runtime_output"
runtime_major="${runtime_values[0]}"
cli_version="${runtime_values[1]}"
if [[ "$runtime_major" == 2 ]]; then
  # Validate restrictive native config before any routed reservation or report write.
  route_overlay="$(node "$script_dir/opencode-runtime.mjs" overlay "$cli_version" "$model")" || fail 65 'Invalid V2 execution configuration'
fi
# Pin the approved scope across stages, including ignored files and aliased sources.
scope_hash() {
  node -e '
    const fs = require("node:fs"), hash = require("node:crypto").createHash("sha256");
    for (const file of process.argv.slice(1)) {
      const { dev, ino, size } = fs.statSync(file);
      hash.update(JSON.stringify([file, fs.realpathSync(file), dev, ino, size])).update(fs.readFileSync(file));
    }
    console.log(hash.digest("hex"));
  ' "$original_plan" .agents/executor.json "$execution_contract" "$report_template" "$supervisor_contract" \
    "${project_instructions[@]}" "${relevant_instructions[@]}"
}
check_scope() {
  if [[ "$stage" != single ]]; then
    [[ "$(scope_hash)" == "$approved_scope" ]] || fail 65 'Selected constraints changed. Reassess the package.'
  fi
}
run_once() (
set -e
check_scope
# A subshell reuses the existing report/failure contract for each execution.
# Do not allow a previous run's SUCCESS to survive a failed/aborted invocation.
if [[ "$supervisor" == false ]]; then
  cat > "$report" <<'REPORT'
# Status

BLOCKED

# Implemented

- Executor started; the executor has not written the current report.

# Changed Files

- Not yet reported.

# Verification

- Not yet reported.

# Plan Deviations

- none

# Blockers

- Current invocation has not produced an implementation report.
REPORT
fi
scratch_dir="$repo_root/artifacts/opencode/tmp"
mkdir -p -- "$scratch_dir"
export TMPDIR="$scratch_dir"
prompt_file="$(mktemp "$TMPDIR/executor-handoff.XXXXXXXX")"
events_file="$(mktemp "$TMPDIR/executor-events.XXXXXXXX")"
stderr_file="$(mktemp "$TMPDIR/executor-stderr.XXXXXXXX")"
placeholder_file="$(mktemp "$TMPDIR/executor-placeholder.XXXXXXXX")"
if [[ "$mode" == routed ]]; then
  rm -f -- "$events_file" "$stderr_file" "$placeholder_file"
  events_file="$route_dir/events.jsonl"
  stderr_file="$route_dir/stderr.log"
  placeholder_file="$route_dir/placeholder.md"
fi
if [[ "$supervisor" == false ]]; then cp -- "$report" "$placeholder_file"; fi
status=0
cleanup() {
  rm -f -- "$prompt_file"
  if [[ "$mode" == routed ]]; then return; fi
  rm -f -- "$placeholder_file"
  # Retain failed CLI events locally for targeted diagnosis; never dump transcripts.
  if ((status == 0)); then rm -f -- "$events_file" "$stderr_file"; fi
}
trap cleanup EXIT
if [[ "$supervisor" == true ]]; then
  cat "$supervisor_contract" > "$prompt_file"
else
  if [[ "$task_dir" != .agents ]]; then
    sed "s|\.agents/PLAN.md|$plan|g; s|\.agents/IMPLEMENTATION_REPORT.md|$report|g" "$execution_contract" > "$prompt_file"
  else
    cat "$execution_contract" > "$prompt_file"
  fi
  printf '\n# Implementation report format\n' >> "$prompt_file"
  cat "$report_template" >> "$prompt_file"
fi
# Identity, not wording, determines duplicates. Keep distinct consumer files even
# when their text happens to match; aliases across either group are emitted once.
included_instructions=("$execution_contract" "$report_template" "$supervisor_contract")
append_instruction() {
  local instruction="$1" included
  for included in "${included_instructions[@]}"; do
    if [[ "$instruction" -ef "$included" ]]; then return 0; fi
  done
  included_instructions+=("$instruction")
  printf '\n## Instruction: %s\n' "$instruction" >> "$prompt_file"
  cat "$instruction" >> "$prompt_file"
  printf '\n' >> "$prompt_file"
}
printf '\n# Consuming-project constraints\n' >> "$prompt_file"
for instruction in "${project_instructions[@]}"; do
  append_instruction "$instruction"
done
printf '\n# Task instructions\n' >> "$prompt_file"
if ((${#relevant_instructions[@]} == 0)); then
  printf '%s\n' 'No additional task skill/reference was supplied.' >> "$prompt_file"
else
  for instruction in "${relevant_instructions[@]}"; do
    append_instruction "$instruction"
  done
fi
printf '\n# Task plan\n' >> "$prompt_file"
cat "$original_plan" >> "$prompt_file"
if [[ -n "${SKILLS_PACKAGE_ID:-}" ]]; then
  printf '\nCurrent package %s. Use only its plan %s and report %s. Do not edit other package inputs or evidence.\n' "$SKILLS_PACKAGE_ID" "$plan" "$report" >> "$prompt_file"
fi
if [[ -n "${SKILLS_PREREQUISITES:-}" ]]; then
  printf 'Completed dependencies, consult only as needed: %s\n' "$SKILLS_PREREQUISITES" >> "$prompt_file"
fi
case "$stage" in
  dispatch)
    printf '\n# Dispatch\nInspect relevant code. Refine the approved main plan into one worker assignment. Preserve package boundaries, dependencies, decisions and acceptance. Return READY with concise steps, affected paths and checks. Return BLOCKED for required plan changes or unresolved decisions.\n' >> "$prompt_file" ;;
  worker|repair)
    printf '\n# Advisory input only. Never expand scope, authority or acceptance.\n' >> "$prompt_file"
    cat "$advice" >> "$prompt_file"
    if [[ "$stage" == repair ]]; then
      printf '\n# Targeted repair\nThis run reopens only the reviewed defect in the original Ready package. A Completed checkpoint is prior evidence. Preserve prior work and checks. Never repeat external or Git delivery. Update progress and report the entire outcome.\n' >> "$prompt_file"
      cat "$prior_report" >> "$prompt_file"
    fi ;;
  review|recheck)
    printf '\n# Review\nInspect actual relevant deltas against original acceptance and the current report. Reuse valid checks. ACCEPT only complete verified work. Summarize evidence, risks and decisive diff references.\n' >> "$prompt_file"
    if [[ -f "$route_dir/compact" ]]; then
      printf 'For ACCEPT use at most 500 characters. Preserve all blockers and required evidence by reference.\n' >> "$prompt_file"
    fi
    if [[ "$stage" == review ]]; then
      printf 'Request REPAIR only for a concrete safe in-scope defect. Specify the fix and affected checks. Never retry uncertain effects.\n' >> "$prompt_file"
    else
      printf 'Final review. Any unresolved issue requires BLOCKED. Previous finding follows.\n' >> "$prompt_file"
      cat "$advice" >> "$prompt_file"
    fi
    cat "$report" >> "$prompt_file" ;;
esac
if [[ -n "${route_checkpoint_prompt:-}" ]]; then
  printf '\n' >> "$prompt_file"
  cat -- "$route_checkpoint_prompt" >> "$prompt_file"
fi
status=0
variant_args=()
if [[ -n "$effort" ]]; then variant_args=(--variant "$effort"); fi
if [[ "$runtime_major" == 2 ]]; then
  selection="$model"; if [[ -n "$effort" ]]; then selection+="#$effort"; fi
  # Native V2 CLI leases an authenticated private server, consumes session events,
  # waits/reconciles completion, and accepts the exact handoff on stdin (not argv).
  SKILLS_EXECUTOR_ACTIVE=1 OPENCODE_CONFIG_CONTENT="$route_overlay" OPENCODE_CONFIG_PROJECT_DISABLE=1 OPENCODE_DISABLE_PROJECT_CONFIG=1 OPENCODE_DISABLE_MODELS_FETCH=1 opencode run --standalone --agent build --model "$selection" --title Executor --format json <"$prompt_file" >"$events_file" 2>"$stderr_file" || status=$?
elif [[ "$mode" == routed ]]; then
  prompt="$(cat "$prompt_file")"
  SKILLS_EXECUTOR_ACTIVE=1 OPENCODE_CONFIG_CONTENT="$route_overlay" OPENCODE_DISABLE_PROJECT_CONFIG=1 opencode run --agent build --model "$model" "${variant_args[@]}" --format json "$prompt" </dev/null >"$events_file" 2>"$stderr_file" || status=$?
else
  prompt="$(cat "$prompt_file")"
  SKILLS_EXECUTOR_ACTIVE=1 OPENCODE_DISABLE_PROJECT_CONFIG=1 opencode run --agent build --model "$model" "${variant_args[@]}" --format json "$prompt" </dev/null >"$events_file" 2>"$stderr_file" || status=$?
fi
if [[ "$stage" == single ]]; then printf '\nExecutor CLI exit: %s. Report: %s\n' "$status" "$report"; fi
if ((status != 0)); then
  printf 'state=failed cli_exit=%s events_file=%s stderr_file=%s\n' "$status" "$events_file" "$stderr_file" >&2
  if [[ "$mode" != routed ]]; then printf 'Executor: OpenCode failed; no retry or model fallback. Inspect the error and report, not a second full code review.\n' >&2; fi
  exit "$status"
fi
if [[ "$supervisor" == true ]]; then exit 0; fi
if [[ ! -s "$report" ]] || cmp -s -- "$report" "$placeholder_file"; then
  if node "$script_dir/recover-report.mjs" "$events_file" "$report"; then
    printf '%s\n' 'Executor: recovered report from final assistant output; validating it normally.'
  fi
fi
[[ -f "$report" && -s "$report" ]] || fail 65 'Current implementation report is missing or empty'
section() {
  awk -v heading="# $1" '
    /^# / { active = ($0 == heading); next }
    active && NF { sub(/\r$/, ""); print }
  ' "$report"
}
for heading in Status Implemented 'Changed Files' Verification 'Plan Deviations' Blockers; do
  count="$(awk -v heading="# $heading" '$0 == heading { n++ } END { print n+0 }' "$report")"
  [[ "$count" == 1 && -n "$(section "$heading")" ]] || fail 65 "Malformed report section: $heading"
done
report_status="$(section Status)"
case "$report_status" in
  SUCCESS)
    if [[ "$(section 'Plan Deviations')" != '- none' || "$(section Blockers)" != '- none' ]]; then
      fail 2 'SUCCESS contains deviations or blockers; supervisor must triage the report'
    fi
    if [[ "$mode" == legacy ]]; then printf '%s\n' 'state=completed: supervisor checks compact report, changed paths and relevant diff against the plan; reuse tests, no transcript reread or automatic test rerun.'; fi
    ;;
  PARTIAL)
    if [[ "$stage" == worker && "$(section Blockers)" == '- none' && "$(section 'Plan Deviations')" == '- none' ]]; then
      printf 'partial\n' > "$route_dir/partial"
    fi
    fail 2 'PARTIAL: supervisor must assess attempted repairs and remaining work' ;;
  BLOCKED) fail 3 'BLOCKED: supervisor must identify the required decision and escalate as needed' ;;
  *) fail 65 'Invalid report status; expected SUCCESS, PARTIAL or BLOCKED' ;;
esac
)

if [[ "$mode" != routed ]]; then run_once; exit $?; fi

# Separate workspace ownership prevents concurrent writers to the canonical plan/report.
# Unsettled/interrupted starts retain both the lock and budget reservation for triage.
node "$script_dir/route-plan.mjs" runtime-check "$repo_root" "$cli_version" || fail 75 'Installed CLI differs from catalog; no automatic refresh'
node "$script_dir/route-plan.mjs" workspace-lock "$repo_root" || fail 75 'Workspace unavailable'
managed_settled=true
package_dir=''
managed_cleanup() {
  if [[ -n "$package_dir" ]]; then rm -rf -- "$package_dir"; fi
  if [[ "$managed_settled" == true ]]; then node "$script_dir/route-plan.mjs" workspace-unlock "$repo_root"; fi
}
trap managed_cleanup EXIT
run_stage() {
  previous=''
  for attempt in 0 1; do
    admit_checkpoint=''
    if ((attempt == 0)) && [[ -n "${pending_checkpoint:-}" ]]; then admit_checkpoint="$pending_checkpoint"; fi
    admit_free_only=false
    reselect_done=false
    while true; do
      selection="$(node "$script_dir/route-plan.mjs" admit "$repo_root" "$allow_xhigh" "$previous" "$stage" "$source_hash" "$admit_checkpoint" "$admit_free_only")" || fail 75 'No eligible budgeted start; inspect compact routing records'
      managed_settled=false
      mapfile -t selected <<< "$selection"
      run_id="${selected[0]}"; model="${selected[1]}"; effort="${selected[2]:-}"
      route_dir="$repo_root/artifacts/opencode/runs/$run_id"
      route_checkpoint_prompt=''
      if [[ -n "$admit_checkpoint" ]]; then
        [[ -f "$route_dir/checkpoint-prompt.txt" && -r "$route_dir/checkpoint-prompt.txt" && -s "$route_dir/checkpoint-prompt.txt" ]] || fail 75 'Checkpoint resume prompt missing; start blocked'
        route_checkpoint_prompt="$route_dir/checkpoint-prompt.txt"
      fi
      claim_status=0
      route_overlay="$(node "$script_dir/route-plan.mjs" claim "$repo_root" "$run_id" "" "$stage" "$source_hash")" || claim_status=$?
      if ((claim_status == 76)); then
        [[ "$reselect_done" == false ]] || fail 75 'Start paused after quota re-evaluation; no qualified Free start available'
        reselect_done=true
        admit_free_only=true
        continue
      fi
      ((claim_status == 0)) || fail 75 'Start authorization failed'
      pending_checkpoint=''
      break
    done
    if [[ "$stage" == single ]]; then printf 'Routing: run_id=%s model=%s variant=%s decision=%s/decision.json\n' "$run_id" "$model" "${effort:-<base>}" "$route_dir"; fi
    result=0
    # Keep errexit inside the execution subshell. Calling a function in an `||`
    # list would disable it throughout prompt/report preparation as well.
    set +e
    run_once
    result=$?
    set -e
    outcome="$(node "$script_dir/route-plan.mjs" finish "$repo_root" "$run_id" "$result")" || fail 75 'Usage settlement failed; reservation retained'
    managed_settled=true
    if ((result != 0 && attempt == 0)) && [[ "$outcome" == safe-technical-free-failure || "$outcome" == safe-go-quota-free-reselection ]]; then
      previous="$run_id"
      if [[ "$outcome" == safe-technical-free-failure ]]; then
        printf 'Routing: safe technical Free failure; checking one authorized funded start.\n'
      else
        printf 'Routing: safe Go quota failure; checking one qualified Free start.\n'
      fi
      continue
    fi
    if [[ "$outcome" == INVALID ]]; then fail 65 "Invalid usage or supervisor result. Inspect $route_dir privately."; fi
    if [[ "$outcome" == supervisor-changed-workspace ]]; then fail 65 'Supervisor changed workspace or report. Inspect before continuing.'; fi
    if ((result == 0)); then rm -f -- "$route_dir/events.jsonl" "$route_dir/stderr.log"; fi
    if [[ "$stage" == single ]]; then
      if [[ -f "$route_dir/compact" ]]; then printf 'gpt_mode=compact combine acceptance and final response\n'; fi
      printf 'state=routing_completed attempts=%s exit=%s outcome=%s/outcome.json\n' "$((attempt + 1))" "$result" "$route_dir"
      exit "$result"
    fi
    if ((result != 0)) && [[ ! ( "$stage" == worker && "$result" == 2 && -f "$route_dir/partial" ) ]]; then
      printf 'state=stopped stage=%s exit=%s outcome=%s/outcome.json\n' "$stage" "$result" "$route_dir" >&2
      exit "$result"
    fi
    return 0
  done
}

pending_checkpoint="$checkpoint"
if [[ -z "$source_hash" ]]; then run_stage; exit 0; fi
[[ -n "$checkpoint_stage" ]] || checkpoint_stage=dispatch
package_dir="$(mktemp -d "$repo_root/artifacts/opencode/package.XXXXXXXX")"
original_plan="$package_dir/approved.md"
cp -- "$plan" "$original_plan"
approved_scope="$(scope_hash)"
if [[ -n "$checkpoint" ]]; then
  recovery_output="$(node "$script_dir/route-plan.mjs" checkpoint-recovery "$repo_root" "$checkpoint")" || fail 75 'Checkpoint predecessor/recovery evidence is unavailable'
  mapfile -t recovery <<< "$recovery_output"
  [[ "${recovery[0]}" == "$checkpoint_stage" && "${recovery[1]}" =~ ^[a-f0-9-]+$ ]] || fail 75 'Checkpoint recovery identity changed'
  if [[ "${recovery[2]}" != '-' ]]; then
    advice="$repo_root/artifacts/opencode/runs/${recovery[2]}/result.json"
    [[ -f "$advice" && -r "$advice" && -s "$advice" ]] || fail 75 'Checkpoint advisory result is missing'
  fi
  if [[ "${recovery[3]}" != '-' ]]; then
    prior_report_source="$repo_root/artifacts/opencode/runs/${recovery[3]}/prior-report.md"
    [[ -f "$prior_report_source" && -r "$prior_report_source" && -s "$prior_report_source" ]] || fail 75 'Checkpoint repair report evidence is missing'
    prior_report="$package_dir/previous.md"
    cp -- "$prior_report_source" "$prior_report"
  fi
fi
started=false
for stage in dispatch worker review repair recheck; do
  if [[ "$started" == false && "$stage" != "$checkpoint_stage" ]]; then continue; fi
  started=true
  case "$stage" in
    dispatch|review|recheck) supervisor=true ;;
    *) supervisor=false ;;
  esac
  run_stage
  check_scope
  if [[ "$supervisor" == false ]]; then
    continue
  fi
  advice="$route_dir/result.json"
  case "$stage/$outcome" in
    dispatch/READY) ;;
    review/REPAIR)
      prior_report="$package_dir/previous.md"
      cp -- "$report" "$prior_report"
      # Stable reviewed evidence for an explicitly approved repair checkpoint;
      # the package scratch directory itself is intentionally ephemeral.
      cp -- "$prior_report" "$route_dir/prior-report.md" ;;
    review/ACCEPT|recheck/ACCEPT)
      printf 'state=completed stage=%s summary=%s report=%s\n' "$stage" "$advice" "$report"
      exit 0 ;;
    *) fail 3 "state=blocked stage=$stage summary=$advice" ;;
  esac
done
