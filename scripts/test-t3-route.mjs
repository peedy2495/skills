import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { configureConsumer } from './configure-consumer.mjs';
import { checkpointHashes, contextHash, load } from '../skills/opencode-executor/scripts/route-plan.mjs';
import { globalCatalogPath } from '../skills/opencode-executor/scripts/catalog-store.mjs';
import { axes, configuration, digest, SELECTION_CONTRACT } from '../skills/opencode-executor/scripts/routing-schema.mjs';
import { prepareT3Handoff, recordT3Host, routeFromDecision, settleT3Handoff, verifyT3Handoff } from './t3-route.mjs';

const source = fileURLToPath(new URL('..', import.meta.url));
const script = fileURLToPath(new URL('./t3-route.mjs', import.meta.url));
const scratch = join(source, 'artifacts/opencode/tmp'); mkdirSync(scratch, { recursive: true });
const base = mkdtempSync(join(scratch, 't3-route-test.'));
after(() => rmSync(base, { recursive: true, force: true }));
const bin = join(base, 'bin'); mkdirSync(bin);
writeFileSync(join(bin, 'opencode'), '#!/bin/sh\nprintf "1.18.31\\n"\n', { mode: 0o755 });
writeFileSync(join(bin, 'codex'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
for (const name of Object.keys(process.env)) if (name.startsWith('OPENCODE_')) delete process.env[name];
process.env.PATH = `${bin}:${process.env.PATH}`;
let serial = 0;
const put = (file, value) => writeFileSync(file, JSON.stringify(value));
const usage = (rolling = 0, weekly = rolling, monthly = rolling) => ({ usage: {
  rolling: { status: 'ok', percent: rolling, resetsAt: new Date(Date.now() + 3600000).toISOString() },
  weekly: { status: 'ok', percent: weekly, resetsAt: new Date(Date.now() + 7200000).toISOString() },
  monthly: { status: 'ok', percent: monthly, resetsAt: new Date(Date.now() + 10800000).toISOString() }
} });
const response = payload => ({ ok: true, text: async () => JSON.stringify(payload) });
const codexSnapshot = () => ({ status: 'ok', source: 'codex-app-server:account/rateLimits/read', observed_at: new Date().toISOString(),
  buckets: [{ id: 'codex', primary: { used_percent: 20, remaining_percent: 80, window_minutes: 300,
    resets_at: new Date(Date.now() + 3600000).toISOString() }, secondary: null, credits: null }] });
const funding = (percent = 0) => ({ funding: { fetch: async () => response(usage(percent)), codex: async () => codexSnapshot() } });
const host = models => ({ inheritedProviderInstanceId: 'codex', providers: [
  { providerInstanceId: 'other', canRunChildTask: true, models: [{ id: 'other/not-eligible' }] },
  { providerInstanceId: 'opencode', canRunChildTask: true, canRunCrossProviderChildTask: true, models }
] });
const available = () => host([
  { id: 'opencode-go/fixture-go', options: [{ id: 'variant', values: ['high'] }] },
  { id: 'opencode/fixture-free', options: null },
  { id: 'opencode-go/fixture-high', options: [{ id: 'variant', values: ['high'] }] }
]);
function entry(model, billing, variant = null) {
  return { model, variant, variant_hash: digest([model, variant]), context: 10000, output: 1000, tool_use: true, billing,
    rates: Object.fromEntries(['input', 'output', 'cache_read', 'cache_write'].map(key => [key, billing === 'free' ? 0 : 1000000])),
    assessment: Object.fromEntries(axes.map(key => [key, { score: 3, basis: 'observed', evidence: 'Isolated T3 fixture evidence' }])),
    evidence: 'Fixture only', requires_xhigh: false, outcomes: [] };
}
async function fixture(entries = [entry('opencode-go/fixture-go', 'go'), entry('opencode/fixture-free', 'free')], supervision = false) {
  const rootBase = join(base, `installation ${serial++}`), installation = join(rootBase, 'shared'), shared = join(installation, 'config');
  mkdirSync(shared, { recursive: true });
  process.env.SKILLS_STATE_DIR = installation; process.env.XDG_CONFIG_HOME = join(rootBase, 'xdg');
  await configureConsumer();
  const file = join(shared, 'credits.json'), pool = JSON.parse(readFileSync(file));
  pool.billing = { enabled: true, period: pool.billing.period, limit_micro_usd: 10000, per_run_limit_micro_usd: 10000,
    reserves_micro_usd: { repair: 0, validation: 0 } };
  pool.volume.max_percent = { rolling: 100, weekly: 100, monthly: 100 };
  pool.volume.reserves_percent = { repair: 0, validation: 0 }; pool.volume.wait_for_reset = false;
  const today = new Date().toISOString().slice(0, 10);
  for (const model of entries.filter(candidate => candidate.billing === 'go').map(candidate => candidate.model)) {
    pool.volume.allowances[model] = { limits_micro_usd: { rolling: 1000000, weekly: 1000000, monthly: 1000000 },
      cost_multiplier: 1, source: 'https://example.invalid/t3-fixture', verified_at: today, valid_until: today };
  }
  put(file, pool); writeFileSync(join(shared, '.env'), 'OPENCODE_GO_API_KEY=fixture-only\n');
  const root = join(rootBase, 'project'); mkdirSync(join(root, '.agents'), { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', root]).status, 0);
  writeFileSync(join(root, 'AGENTS.md'), '# Project-owned constraints\n');
  writeFileSync(join(root, 'user.txt'), 'preserved\n');
  writeFileSync(join(root, '.agents/PLAN.md'), '# Goal\nReady: T3 fixture task.\n# Relevant Instructions\nnone\n');
  put(join(root, '.agents/executor.json'), { instructions: ['AGENTS.md'] });
  put(join(root, '.agents/executor-task.json'), { schema_version: 1, task_id: 't3-fixture-task', supervision,
    operations: ['implementation'], complexity: 1, risk: 1, validation: 3, context_tokens: 100, output_tokens: 100,
    estimated_tokens: { input: 100, output: 100, cache_read: 0, cache_write: 0 }, phase: 'implementation' });
  const config = JSON.parse(readFileSync(join(shared, 'consumer.json'))); config.reserve_multiplier = 1; put(join(shared, 'consumer.json'), config);
  const catalog = { schema_version: 2, revision: 't3-fixture', credit_unit: 'microUSD',
    source: { kind: 'opencode-cli', scope: 'global', cli_version: '1.18.31', captured_at: new Date().toISOString(),
      metadata_hash: 'fixture', context_hash: contextHash(root, 'global') }, entries, unassessed: [], exclusions: [] };
  put(globalCatalogPath(), catalog);
  return { root, rootBase, shared, file, catalog };
}
const state = root => JSON.parse(readFileSync(join(root, 'artifacts/opencode/budget/state.json')));
const hostResult = (handoff, overrides = {}) => ({ taskId: 'host-task-1', childRunId: 'host-run-1', status: 'running',
  providerInstanceId: handoff.target.providerInstanceId, model: handoff.target.model, executedModel: handoff.target.model,
  options: handoff.target.options.variant === undefined ? [] : [{ id: 'variant', value: handoff.target.options.variant }], ...overrides });

test('T3 projection accepts full shared decisions and preserves the complete OpenCode model ID', () => {
  const decision = { run_id: 'run-1', task_id: 'task-1', selection_contract: SELECTION_CONTRACT,
    model: 'opencode-go/fixture-high', variant: 'high', phase: 'implementation', workspace_hash: digest('workspace'),
    extra_full_decision_field: { retained: true } };
  assert.deepEqual(routeFromDecision(decision, available()),
    { providerInstanceId: 'opencode', model: 'opencode-go/fixture-high', options: { variant: 'high' } });
  assert.deepEqual(routeFromDecision({ ...decision, model: 'opencode/fixture-free', variant: null }, available()),
    { providerInstanceId: 'opencode', model: 'opencode/fixture-free', options: {} });
  assert.throws(() => routeFromDecision({ ...decision, variant: 'medium' }, available()), error => error.code === 't3_no_route');
  assert.throws(() => routeFromDecision({ ...decision, model: 'fixture/free' }, available()), error => error.code === 't3_route_invalid');
  assert.throws(() => routeFromDecision({ ...decision, selection_contract: 'old' }, available()), error => error.code === 't3_route_invalid');
});

test('T3 handoff claims one shared Go decision, binds host/project evidence and settles once with unknown host usage', async () => {
  const f = await fixture(), { handoff, handoff_path } = await prepareT3Handoff(f.root, { host: available(), ...funding(0) });
  assert.equal(handoff.target.providerInstanceId, 'opencode');
  assert.deepEqual(handoff.target, { providerInstanceId: 'opencode', model: 'opencode-go/fixture-go', options: {} });
  assert.equal(handoff.client_request_id, `t3-${handoff.run_id}`);
  assert.equal(handoff.phase, 'implementation');
  assert.equal(handoff_path, `artifacts/opencode/runs/${handoff.run_id}/t3-handoff.json`);
  const ledger = state(f.root), run = ledger.runs[handoff.run_id], hashes = checkpointHashes(f.root, { cfg: configuration(f.root) });
  assert.equal(run.state, 'started'); assert.equal(run.t3.status, 'delegation-pending');
  assert.equal(run.decision.combination_hash, handoff.binding.combination_hash);
  assert.deepEqual(verifyT3Handoff(handoff, { decision: run.decision, hashes, host: available() }),
    { ok: true, run_id: handoff.run_id, target: handoff.target, client_request_id: handoff.client_request_id });
  await assert.rejects(prepareT3Handoff(f.root, { host: available(), ...funding(0) }));
  const accepted = hostResult(handoff);
  await recordT3Host(f.root, handoff, accepted);
  const settled = await settleT3Handoff(f.root, handoff, { ...accepted, status: 'completed' });
  assert.equal(settled.state, 'settled'); assert.equal(settled.exit, 0);
  assert.deepEqual(settled.usage, { tokens: null, credits: null });
  const finished = state(f.root).runs[handoff.run_id];
  assert.equal(finished.state, 'finished'); assert.equal(finished.t3.status, 'settled');
  assert.equal(JSON.parse(readFileSync(f.file)).state.runs[handoff.run_id].usage_credits, null);
  await assert.rejects(settleT3Handoff(f.root, handoff, { ...accepted, status: 'completed' }), error => error.safe);
});

test('real-shaped terminal host summaries authorize exactly one worker and review without fabricated telemetry', async () => {
  const f = await fixture(undefined, {}), sourceHash = digest(load(f.root));
  const prepare = stage => prepareT3Handoff(f.root, { host: available(), stage, source: sourceHash, ...funding(0) });
  const terminalResult = (handoff, stage, summary) => hostResult(handoff, {
    taskId: `${stage}-task`, childRunId: `${stage}-run`, status: 'completed', executedModel: null, summary
  });

  const dispatch = (await prepare('dispatch')).handoff, ready = { status: 'READY', summary: 'Assign only the synthetic fixture worker.' };
  await recordT3Host(f.root, dispatch, hostResult(dispatch, { taskId: 'dispatch-task', childRunId: 'dispatch-run' }));
  await settleT3Handoff(f.root, dispatch, terminalResult(dispatch, 'dispatch', JSON.stringify(ready)));
  const dispatchRun = state(f.root).runs[dispatch.run_id];
  assert.equal(dispatchRun.outcome.verdict, 'READY');
  assert.equal(dispatchRun.t3.host.childRunId, 'dispatch-run');
  await assert.rejects(prepare('review'), error => error.safe);

  const worker = (await prepare('worker')).handoff;
  assert.equal(state(f.root).runs[worker.run_id].decision.predecessor, dispatch.run_id);
  await recordT3Host(f.root, worker, hostResult(worker, { taskId: 'worker-task', childRunId: 'worker-run' }));
  writeFileSync(join(f.root, 'worker-output.txt'), 'synthetic worker change\n');
  writeFileSync(join(f.root, '.agents/IMPLEMENTATION_REPORT.md'), '# Status\n\nSUCCESS\n\n# Implemented\n\n- Synthetic worker change.\n\n# Changed Files\n\n- worker-output.txt\n\n# Verification\n\n- Synthetic host evidence only.\n\n# Plan Deviations\n\n- none\n\n# Blockers\n\n- none\n');
  await settleT3Handoff(f.root, worker, terminalResult(worker, 'worker', 'Worker completed; see the implementation report.'));
  assert.equal(state(f.root).runs[worker.run_id].outcome.exit, 0);
  await assert.rejects(prepare('worker'), error => error.safe);

  const review = (await prepare('review')).handoff, accepted = { status: 'ACCEPT', summary: 'Synthetic worker evidence satisfies the plan.' };
  assert.equal(state(f.root).runs[review.run_id].decision.predecessor, worker.run_id);
  await recordT3Host(f.root, review, hostResult(review, { taskId: 'review-task', childRunId: 'review-run' }));
  await settleT3Handoff(f.root, review, terminalResult(review, 'review', JSON.stringify(accepted)));

  const runs = Object.values(state(f.root).runs);
  assert.deepEqual(runs.map(run => run.decision.stage), ['dispatch', 'worker', 'review']);
  assert(runs.every(run => run.state === 'finished' && run.t3.status === 'settled'));
  assert(runs.every(run => run.outcome.usage.tokens === null));
  assert.equal(state(f.root).runs[worker.run_id].outcome.usage.credits, null);
  for (const [run, verdict] of [[dispatchRun, ready], [state(f.root).runs[review.run_id], accepted]]) {
    const directory = join(f.root, 'artifacts/opencode/runs', run.decision.run_id);
    const content = readFileSync(join(directory, 'result.json'));
    assert.deepEqual(JSON.parse(content), verdict);
    assert.equal(run.outcome.result_hash, digest(content));
    assert.equal(readFileSync(join(directory, 'events.jsonl'), 'utf8'), '');
  }
  assert.equal(readFileSync(join(f.root, 'artifacts/opencode/runs', worker.run_id, 'events.jsonl'), 'utf8'), '');
  await assert.rejects(settleT3Handoff(f.root, review, terminalResult(review, 'review', JSON.stringify(accepted))), error => error.code === 't3_replayed');
});

test('T3 honors the project Free preference even with full Go capacity', async () => {
  const f = await fixture();
  put(join(f.root, '.agents/routing-policy.json'), { schema_version: 1, first: 'free' });
  const { handoff } = await prepareT3Handoff(f.root, { host: available(), ...funding(0) });
  assert.equal(handoff.target.model, 'opencode/fixture-free');
});

test('rolling preference and claim-time quota changes automatically select one qualified Free T3 route', async () => {
  const low = await fixture(), first = await prepareT3Handoff(low.root, { host: available(), ...funding(89) });
  assert.equal(first.handoff.target.model, 'opencode/fixture-free');
  assert.equal(Object.keys(state(low.root).runs).length, 1);

  const f = await fixture(); let reads = 0;
  const changing = { funding: { codex: async () => codexSnapshot(), fetch: async () => {
    reads++; return response(usage(reads === 1 ? 0 : 95));
  } } };
  const { handoff } = await prepareT3Handoff(f.root, { host: available(), ...changing });
  assert.equal(reads, 4); // admission, rejected Go claim, Free admission, Free claim
  assert.equal(handoff.target.model, 'opencode/fixture-free');
  const runs = Object.values(state(f.root).runs);
  assert.equal(runs.length, 1); assert.equal(runs[0].decision.billing, 'free');
  assert.equal(runs[0].state, 'started');
  assert.equal(Object.keys(JSON.parse(readFileSync(f.file)).state.runs).length, 1);
});

test('T3 verifier rejects target substitution, stale workspace/host inputs and missing settlement evidence', async () => {
  const f = await fixture(), { handoff } = await prepareT3Handoff(f.root, { host: available(), ...funding(0) });
  const decision = state(f.root).runs[handoff.run_id].decision;
  const hashes = checkpointHashes(f.root, { cfg: configuration(f.root) });
  const substituted = structuredClone(handoff); substituted.target.model = 'opencode/fixture-free';
  assert.throws(() => verifyT3Handoff(substituted, { decision, hashes, host: available() }), error => error.code === 't3_route_substitution');
  const wrongInstance = structuredClone(handoff); wrongInstance.target.providerInstanceId = 'opencode-go';
  assert.throws(() => verifyT3Handoff(wrongInstance, { decision, hashes, host: available() }), error => error.code === 't3_route_substitution');
  const wrongContract = { ...handoff, contract: 't3-exact-route-v1' };
  assert.throws(() => verifyT3Handoff(wrongContract, { decision, hashes, host: available() }), error => error.code === 't3_route_invalid');
  const unavailable = host([{ id: 'opencode/fixture-free', options: null }]);
  assert.throws(() => verifyT3Handoff(handoff, { decision, hashes, host: unavailable }), error => error.code === 't3_route_stale');
  writeFileSync(join(f.root, 'user.txt'), 'changed after handoff\n');
  const stale = checkpointHashes(f.root, { cfg: configuration(f.root) });
  assert.throws(() => verifyT3Handoff(handoff, { decision, hashes: stale, host: available() }), error => error.code === 't3_route_stale');
  await assert.rejects(recordT3Host(f.root, handoff, hostResult(handoff, { model: 'opencode/fixture-free' })), error => error.code === 't3_route_substitution');
  await assert.rejects(recordT3Host(f.root, handoff, hostResult(handoff, { executedModel: { id: handoff.target.model } })), error => error.code === 't3_route_substitution');
  await assert.rejects(settleT3Handoff(f.root, handoff, hostResult(handoff, { status: 'completed' })), error => error.code === 't3_replayed');
  assert.equal(state(f.root).runs[handoff.run_id].state, 'started');
  assert.equal(state(f.root).runs[handoff.run_id].t3.status, 'delegation-pending');
});

test('T3 supervisor ingestion rejects wrong identity and settles malformed or changed evidence closed', async () => {
  const malformed = await fixture(undefined, {}), malformedSource = digest(load(malformed.root));
  const dispatch = (await prepareT3Handoff(malformed.root, { host: available(), stage: 'dispatch', source: malformedSource, ...funding(0) })).handoff;
  const accepted = hostResult(dispatch, { taskId: 'dispatch-task', childRunId: 'dispatch-run' });
  await recordT3Host(malformed.root, dispatch, accepted);
  await assert.rejects(settleT3Handoff(malformed.root, dispatch, hostResult(dispatch, {
    taskId: 'other-task', childRunId: 'dispatch-run', status: 'completed', executedModel: null,
    summary: JSON.stringify({ status: 'READY', summary: 'Must not authorize work.' })
  })), error => error.code === 't3_replayed');
  assert.equal(state(malformed.root).runs[dispatch.run_id].state, 'started');
  const invalid = { ...accepted, status: 'completed', executedModel: null,
    summary: JSON.stringify({ status: 'READY', summary: 'Unexpected field.', extra: true }) };
  await settleT3Handoff(malformed.root, dispatch, invalid);
  const invalidRun = state(malformed.root).runs[dispatch.run_id];
  assert.equal(invalidRun.state, 'finished'); assert.equal(invalidRun.outcome.verdict, 'INVALID');
  assert.equal(existsSync(join(malformed.root, 'artifacts/opencode/runs', dispatch.run_id, 'result.json')), false);
  await assert.rejects(prepareT3Handoff(malformed.root, { host: available(), stage: 'worker', source: malformedSource, ...funding(0) }), error => error.safe);
  await assert.rejects(settleT3Handoff(malformed.root, dispatch, invalid), error => error.code === 't3_replayed');

  const changed = await fixture(undefined, {}), changedSource = digest(load(changed.root));
  const changedDispatch = (await prepareT3Handoff(changed.root, { host: available(), stage: 'dispatch', source: changedSource, ...funding(0) })).handoff;
  const changedAccepted = hostResult(changedDispatch, { taskId: 'dispatch-task', childRunId: 'dispatch-run' });
  await recordT3Host(changed.root, changedDispatch, changedAccepted);
  writeFileSync(join(changed.root, 'user.txt'), 'changed by synthetic terminal evidence\n');
  await settleT3Handoff(changed.root, changedDispatch, { ...changedAccepted, status: 'completed', executedModel: null,
    summary: JSON.stringify({ status: 'READY', summary: 'Must not bypass workspace validation.' }) });
  const changedRun = state(changed.root).runs[changedDispatch.run_id];
  assert.equal(changedRun.outcome.supervisor_violation, true); assert.equal(changedRun.outcome.verdict, undefined);
  await assert.rejects(prepareT3Handoff(changed.root, { host: available(), stage: 'worker', source: changedSource, ...funding(0) }), error => error.safe);
});

test('missing qualified host availability pauses before any reservation', async () => {
  const denied = host([{ id: 'opencode-go/fixture-go', options: null }, { id: 'opencode/fixture-free', options: null }]);
  denied.providers[1].canRunChildTask = false;
  const f = await fixture();
  await assert.rejects(prepareT3Handoff(f.root, { host: denied, ...funding(0) }), error => error.code === 't3_no_route');
  assert.equal(existsSync(join(f.root, 'artifacts/opencode/budget/state.json')), false);

  const high = entry('opencode-go/fixture-high', 'go', 'high'), variantFixture = await fixture([high]);
  const wrongVariant = host([{ id: high.model, options: [{ id: 'variant', values: ['medium'] }] }]);
  await assert.rejects(prepareT3Handoff(variantFixture.root, { host: wrongVariant, ...funding(0) }));
  assert.equal(existsSync(join(variantFixture.root, 'artifacts/opencode/budget/state.json')), false);
});

test('documented T3 CLI prepares, records and settles through isolated fake account/host evidence', async () => {
  const f = await fixture(), capabilities = join(f.rootBase, 'capabilities.json'); put(capabilities, available());
  const preload = join(f.rootBase, 'fake-usage.cjs');
  writeFileSync(preload, `globalThis.fetch=async()=>({ok:true,text:async()=>${JSON.stringify(JSON.stringify(usage(0)))}});\n`);
  const env = { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require ${JSON.stringify(preload)}` };
  const prepared = spawnSync(process.execPath, [script, 'handoff', f.root, capabilities], { env, encoding: 'utf8' });
  assert.equal(prepared.status, 0, prepared.stderr);
  const handoff = JSON.parse(prepared.stdout), handoffFile = join(f.root, `artifacts/opencode/runs/${handoff.run_id}/t3-handoff.json`);
  assert.match(prepared.stderr, /T3 handoff:/); assert.equal(handoff.target.model, 'opencode-go/fixture-go');
  const accepted = hostResult(handoff), resultFile = join(f.rootBase, 'host-result.json'); put(resultFile, accepted);
  const recorded = spawnSync(process.execPath, [script, 'record', f.root, handoffFile, resultFile], { env, encoding: 'utf8' });
  assert.equal(recorded.status, 0, recorded.stderr); assert.equal(JSON.parse(recorded.stdout).status, 'host-bound');
  put(resultFile, { ...accepted, status: 'completed' });
  const settled = spawnSync(process.execPath, [script, 'settle', f.root, handoffFile, resultFile], { env, encoding: 'utf8' });
  assert.equal(settled.status, 0, settled.stderr); assert.equal(JSON.parse(settled.stdout).state, 'settled');
  const replay = spawnSync(process.execPath, [script, 'settle', f.root, handoffFile, resultFile], { env, encoding: 'utf8' });
  assert.equal(replay.status, 75); assert.equal(replay.stdout, '');
});
