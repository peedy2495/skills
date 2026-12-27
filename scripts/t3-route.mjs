import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { admit, checkpointHashes, claim, finish, forStage, load, normalizeCombinations } from '../skills/opencode-executor/scripts/route-plan.mjs';
import { transaction } from '../skills/opencode-executor/scripts/budget.mjs';
import { digest, local, phases, SELECTION_CONTRACT } from '../skills/opencode-executor/scripts/routing-schema.mjs';

// T3 receives one already-admitted and claimed shared-router decision. This
// module never selects from caller-supplied candidates and never starts a CLI.
export const T3_ROUTE_CONTRACT = 't3-shared-router-handoff-v2';
const hostContract = 't3-host-availability-v1';
const hashPattern = /^[a-f0-9]{64}$/;
const modelPattern = /^(?:opencode-go|opencode)\/[A-Za-z0-9_./:-]+$/;
const handoffKeys = ['contract', 'run_id', 'task_id', 'stage', 'phase', 'target', 'binding', 'client_request_id', 'selection_hash'];
const bindingKeys = ['input_hash', 'workspace_hash', 'plan_hash', 'task_hash', 'catalog_hash', 'policy_hash', 'budget_hash',
  'host_availability_hash', 'combination_hash', 'decision_hash'];
const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
const hostStatuses = new Set([...terminal, 'queued', 'starting', 'running', 'waiting']);
const fail = (message, code = 't3_route_invalid') => { throw Object.assign(Error(message), { safe: true, code }); };
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 500 && !/[\r\n\0]/.test(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function object(value, required, optional = [], code = 't3_route_invalid') {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    !required.every(key => Object.hasOwn(value, key)) ||
    !Object.keys(value).every(key => [...required, ...optional].includes(key))) fail('Invalid T3 route contract fields', code);
}

function hostAvailability(host) {
  if (!host || typeof host !== 'object' || Array.isArray(host) || !Array.isArray(host.providers)) {
    fail('Current T3 orchestrator capability evidence is required', 't3_evidence_required');
  }
  const inherited = host.inheritedProviderInstanceId ?? null;
  if (inherited !== null && !text(inherited)) fail('Invalid inherited T3 provider evidence');
  const matches = host.providers.filter(provider => provider?.providerInstanceId === 'opencode');
  if (matches.length !== 1) fail('No unique OpenCode provider instance is available to T3', 't3_no_route');
  const provider = matches[0];
  const usable = provider.canRunChildTask === true && (inherited === 'opencode' || provider.canRunCrossProviderChildTask === true);
  if (!Array.isArray(provider.models)) fail('OpenCode host model availability is missing', 't3_evidence_required');
  const seen = new Set(), combinations = [];
  for (const model of provider.models) {
    if (!model || typeof model.id !== 'string' || !modelPattern.test(model.id)) continue;
    if (seen.has(model.id)) fail('Duplicate OpenCode host model evidence'); seen.add(model.id);
    const variants = [];
    if (model.options !== undefined && model.options !== null) {
      if (!Array.isArray(model.options)) fail('Invalid OpenCode host model options');
      const variantOptions = model.options.filter(option => option?.id === 'variant');
      if (variantOptions.length > 1) fail('Duplicate OpenCode host variant option');
      if (variantOptions.length === 1) {
        const values = variantOptions[0].values;
        if (!Array.isArray(values)) fail('OpenCode host variant values are unavailable', 't3_evidence_required');
        for (const value of values) {
          if (typeof value !== 'string' || !text(value) || value.length > 100 || value.includes('#')) continue;
          if (variants.includes(value)) fail('Duplicate OpenCode host variant'); variants.push(value);
        }
      }
    }
    // An exact base request clears inherited options. A custom variant needs
    // affirmative host evidence; a model-name or catalog entry alone is insufficient.
    combinations.push({ model: model.id, variant: null });
    for (const variant of variants) combinations.push({ model: model.id, variant });
  }
  const normalized = normalizeCombinations(usable ? combinations : []);
  return { combinations: normalized, combination_hash: digest(normalized),
    hash: digest({ contract: hostContract, inherited, can_run: usable, combinations: normalized }) };
}

// Project a full immutable executor decision to T3's actual target shape. The
// provider namespace remains in model; opencode-go is NOT a T3 provider instance.
export function routeFromDecision(decision, host) {
  if (!decision || typeof decision !== 'object' || Array.isArray(decision) ||
    decision.selection_contract !== SELECTION_CONTRACT || !text(decision.run_id) || !text(decision.task_id) ||
    typeof decision.model !== 'string' || !modelPattern.test(decision.model) ||
    !(decision.variant === null || (text(decision.variant) && decision.variant.length <= 100 && !decision.variant.includes('#')))) {
    fail('Invalid or stale shared-router decision for T3');
  }
  const availability = hostAvailability(host);
  if (!availability.combinations.some(combination => combination.model === decision.model && combination.variant === decision.variant)) {
    fail('The admitted exact model/variant is unavailable on the current T3 host', 't3_no_route');
  }
  return { providerInstanceId: 'opencode', model: decision.model,
    options: decision.variant === null ? {} : { variant: decision.variant } };
}

function expectedHandoff(decision, hashes, host) {
  if (!decision || typeof decision !== 'object' || Array.isArray(decision)) fail('Shared-router decision is required', 't3_evidence_required');
  const availability = hostAvailability(host);
  if (!hashes || typeof hashes !== 'object' || Array.isArray(hashes)) fail('Current router hashes are required', 't3_evidence_required');
  const expectedHashes = { workspace: decision.workspace_hash, plan: decision.plan_hash,
    task: decision.task_hash, catalog: decision.catalog_hash, policy: decision.policy_hash, budget: decision.budget_config_hash };
  for (const key of ['workspace', 'plan', 'task', 'catalog', 'policy', 'budget']) {
    if (hashes[key] !== expectedHashes[key]) fail(`Shared-router ${key} evidence is stale`, 't3_route_stale');
  }
  if (decision.combination_hash !== availability.combination_hash) fail('T3 host availability changed after admission', 't3_route_stale');
  const target = routeFromDecision(decision, host);
  const binding = { input_hash: hashes.input, workspace_hash: hashes.workspace, plan_hash: hashes.plan,
    task_hash: hashes.task, catalog_hash: hashes.catalog, policy_hash: hashes.policy, budget_hash: hashes.budget,
    host_availability_hash: availability.hash, combination_hash: availability.combination_hash, decision_hash: digest(decision) };
  if (!bindingKeys.every(key => typeof binding[key] === 'string' && hashPattern.test(binding[key]))) {
    fail('Shared-router handoff evidence is incomplete', 't3_evidence_required');
  }
  const stage = decision.stage ?? 'single';
  if (!['single', 'dispatch', 'worker', 'review', 'repair', 'recheck'].includes(stage) || !phases.includes(decision.phase)) {
    fail('Invalid shared-router stage or phase');
  }
  const base = { contract: T3_ROUTE_CONTRACT, run_id: decision.run_id, task_id: decision.task_id,
    stage, phase: decision.phase, target, binding, client_request_id: `t3-${decision.run_id}` };
  return { ...base, selection_hash: digest(base) };
}

export function createT3Handoff({ decision, hashes, host } = {}) {
  return expectedHandoff(decision, hashes, host);
}

// Pure final comparison used by preparation and negative integration tests.
// Preparation calls this against freshly reread ledger/project/host evidence
// immediately before exposing the one consumed handoff to the host.
export function verifyT3Handoff(handoff, { decision, hashes, host } = {}) {
  object(handoff, handoffKeys);
  if (handoff.contract !== T3_ROUTE_CONTRACT) fail('Unsupported T3 handoff contract');
  const expected = expectedHandoff(decision, hashes, host);
  for (const key of ['run_id', 'task_id', 'stage', 'phase', 'client_request_id']) {
    if (handoff[key] !== expected[key]) fail('T3 handoff identity is stale', 't3_route_stale');
  }
  if (!same(handoff.target, expected.target)) fail('Delegated T3 target differs from the admitted exact route', 't3_route_substitution');
  if (!same(handoff.binding, expected.binding)) fail('T3 handoff bindings are stale or substituted', 't3_route_stale');
  if (handoff.selection_hash !== expected.selection_hash) fail('T3 handoff digest does not match its bound target');
  return { ok: true, run_id: handoff.run_id, target: handoff.target, client_request_id: handoff.client_request_id };
}

function runDirectory(root, id) {
  return local(root, `artifacts/opencode/runs/${id}`);
}

function writeAudit(decision, handoff, root) {
  const directory = runDirectory(root, decision.run_id);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(local(root, `artifacts/opencode/runs/${decision.run_id}/decision.json`), JSON.stringify(decision) + '\n', { flag: 'wx', mode: 0o400 });
  // Host summaries are not OpenCode usage events. Empty telemetry deliberately
  // settles funded usage as unknown instead of inventing tokens or quota errors.
  writeFileSync(local(root, `artifacts/opencode/runs/${decision.run_id}/events.jsonl`), '', { flag: 'wx', mode: 0o600 });
  const relative = `artifacts/opencode/runs/${decision.run_id}/t3-handoff.json`;
  writeFileSync(local(root, relative), JSON.stringify(handoff) + '\n', { flag: 'wx', mode: 0o600 });
  return relative;
}

export async function prepareT3Handoff(rootArg, { host, stage, source, ...timing } = {}) {
  const root = realpathSync(rootArg);
  const combinations = hostAvailability(host).combinations;
  if (combinations.length === 0) fail('No admitted-capable OpenCode model is available on T3', 't3_no_route');
  let freeOnly = false, reselected = false, decision;
  for (;;) {
    const admitted = await admit(root, false, null, { ...timing, stage, source, combinations, freeOnly });
    try {
      await claim(root, admitted.run_id, { ...timing, stage, source, combinations });
      decision = admitted;
      break;
    } catch (error) {
      if (error.code !== 'credits_reselect' || reselected) throw error;
      reselected = true; freeOnly = true;
    }
  }
  const cfg = forStage(load(root), stage, source), hashes = checkpointHashes(root, { cfg });
  const handoff = createT3Handoff({ decision, hashes, host });
  const handoffPath = writeAudit(decision, handoff, root);
  await transaction(root, cfg.b, async state => {
    const run = state.runs[decision.run_id];
    if (!run || run.state !== 'started' || run.decision_hash !== digest(decision) ||
      state.tasks[decision.task_id]?.active !== decision.run_id || run.t3 !== undefined) {
      fail('T3 handoff replay or ledger substitution detected', 't3_replayed');
    }
    // Reread all local evidence after audit-file creation and immediately before
    // marking the sole host handoff consumed. No second CLI start is possible.
    const current = checkpointHashes(root, { cfg });
    verifyT3Handoff(handoff, { decision: run.decision, hashes: current, host });
    run.t3 = { contract: T3_ROUTE_CONTRACT, handoff_hash: digest(handoff),
      host_availability_hash: handoff.binding.host_availability_hash,
      client_request_id: handoff.client_request_id, status: 'delegation-pending', host: null };
  });
  return { handoff, handoff_path: handoffPath };
}

function marker(run, handoff) {
  const value = run?.t3;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    value.contract !== T3_ROUTE_CONTRACT || value.handoff_hash !== digest(handoff) ||
    value.host_availability_hash !== handoff.binding.host_availability_hash ||
    value.client_request_id !== handoff.client_request_id ||
    !['delegation-pending', 'host-bound', 'settled'].includes(value.status)) {
    fail('T3 handoff is missing, stale or already replayed', 't3_replayed');
  }
  return value;
}

function hostResult(result, handoff) {
  if (!result || typeof result !== 'object' || Array.isArray(result) || !text(result.taskId) ||
    !(result.childRunId === null || text(result.childRunId)) || !hostStatuses.has(result.status)) {
    fail('Exact T3 host task/run/status evidence is required', 't3_evidence_required');
  }
  if (result.providerInstanceId !== handoff.target.providerInstanceId || result.model !== handoff.target.model ||
    !(result.executedModel === undefined || result.executedModel === null || result.executedModel === handoff.target.model)) {
    fail('T3 host executed a substituted provider or model', 't3_route_substitution');
  }
  const options = result.options ?? [];
  if (!Array.isArray(options)) fail('T3 host option evidence is invalid', 't3_evidence_required');
  const variants = options.filter(option => option?.id === 'variant');
  const expected = handoff.target.options.variant;
  if (variants.length !== (expected === undefined ? 0 : 1) ||
    (expected !== undefined && variants[0]?.value !== expected)) {
    fail('T3 host executed a substituted or unverified variant', 't3_route_substitution');
  }
  return { taskId: result.taskId, childRunId: result.childRunId, status: result.status, summary: result.summary ?? null };
}

function handoffContext(root, handoff) {
  const run = Object.values(readStateFor(root)).find(candidate => candidate.decision.run_id === handoff.run_id);
  if (!run) fail('T3 handoff ledger entry is missing', 't3_replayed');
  return { run, budget: run.decision.budget };
}

// Locate only the admitted budget needed to open the router's locked
// transaction; that transaction performs full ledger validation afterward.
function readStateFor(root) {
  const file = local(root, 'artifacts/opencode/budget/state.json');
  let state;
  try { state = JSON.parse(readFileSync(file, 'utf8')); }
  catch { fail('T3 local ledger is unavailable', 't3_evidence_required'); }
  return state.runs ?? {};
}

export async function recordT3Host(rootArg, handoff, result) {
  const root = realpathSync(rootArg), identity = hostResult(result, handoff);
  const { budget } = handoffContext(root, handoff);
  return transaction(root, budget, async state => {
    const run = state.runs[handoff.run_id], record = marker(run, handoff);
    if (record.status === 'settled' || !['delegation-pending', 'host-bound'].includes(record.status)) {
      fail('T3 host binding is already settled', 't3_replayed');
    }
    if (run.state !== 'started') fail('T3 host binding requires an active claimed run', 't3_replayed');
    if (record.host && (record.host.taskId !== identity.taskId ||
      (record.host.childRunId !== null && record.host.childRunId !== identity.childRunId))) {
      fail('T3 host task/run does not match the consumed handoff', 't3_replayed');
    }
    record.host = { taskId: identity.taskId, childRunId: record.host?.childRunId ?? identity.childRunId };
    record.status = 'host-bound';
    return { ok: true, run_id: handoff.run_id, taskId: identity.taskId, status: record.status };
  });
}

export async function settleT3Handoff(rootArg, handoff, result) {
  const root = realpathSync(rootArg), identity = hostResult(result, handoff);
  if (!terminal.has(identity.status) || !text(identity.childRunId)) {
    fail('Terminal T3 host evidence with a child run ID is required; leave the reservation pending', 't3_evidence_required');
  }
  const { budget } = handoffContext(root, handoff);
  await transaction(root, budget, async state => {
    const run = state.runs[handoff.run_id], record = marker(run, handoff);
    if (record.status !== 'host-bound' || run.state !== 'started' || !record.host ||
      record.host.taskId !== identity.taskId || (record.host.childRunId !== null && record.host.childRunId !== identity.childRunId)) {
      fail('T3 settlement does not match the recorded host execution', 't3_replayed');
    }
    record.host.childRunId = identity.childRunId;
  });
  const events = local(root, `artifacts/opencode/runs/${handoff.run_id}/events.jsonl`);
  if (!lstatSync(events).isFile() || lstatSync(events).size !== 0) {
    fail('Foreign T3 telemetry cannot be settled as OpenCode evidence', 't3_evidence_required');
  }
  const outcome = await finish(root, handoff.run_id, identity.status === 'completed' ? 0 : 1,
    { taskId: identity.taskId, childRunId: identity.childRunId, summary: identity.summary });
  await transaction(root, budget, async state => {
    const run = state.runs[handoff.run_id], record = marker(run, handoff);
    if (run.state !== 'finished' || record.status !== 'host-bound') fail('T3 settlement ledger changed', 't3_replayed');
    record.status = 'settled';
  });
  return { run_id: handoff.run_id, state: 'settled', exit: outcome.exit, usage: outcome.usage, accounting: outcome.accounting };
}

function readJSON(path, handoff = false) {
  let raw;
  try {
    const resolved = resolve(path), info = lstatSync(resolved);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size <= 0 || info.size > 1024 * 1024) throw Error('unsafe');
    raw = readFileSync(resolved, 'utf8');
    const value = JSON.parse(raw);
    if (handoff) object(value, handoffKeys);
    return value;
  } catch (error) {
    if (error.safe) throw error;
    fail(handoff ? 'T3 handoff file is unavailable or unsafe' : 'T3 host evidence file is unavailable or unsafe', 't3_evidence_required');
  }
}

async function main() {
  const [command, root, reference, evidence, stage, source] = process.argv.slice(2);
  if (command === 'handoff' && root && reference && source === undefined) {
    const result = await prepareT3Handoff(root, { host: readJSON(reference), stage: evidence, source: stage });
    process.stdout.write(JSON.stringify(result.handoff) + '\n');
    process.stderr.write(`T3 handoff: ${result.handoff_path}\n`);
    return;
  }
  if (['record', 'settle'].includes(command) && root && reference && evidence && stage === undefined) {
    const handoff = readJSON(reference, true), result = readJSON(evidence);
    const output = command === 'record' ? await recordT3Host(root, handoff, result) : await settleT3Handoff(root, handoff, result);
    process.stdout.write(JSON.stringify(output) + '\n');
    return;
  }
  fail('Usage: t3-route.mjs handoff <project> <capabilities.json> [stage [source-hash]] | record|settle <project> <handoff.json> <host-result.json>');
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) {
  try { await main(); }
  catch (error) {
    process.stderr.write(`T3 route: ${error.safe ? error.message : 'invalid local router state; inspect privately'}\n`);
    process.exitCode = 75;
  }
}
