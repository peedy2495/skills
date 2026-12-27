import { readFileSync, writeFileSync, existsSync, mkdirSync, rmdirSync, statSync, lstatSync, readlinkSync, realpathSync, readdirSync, writeSync } from 'node:fs';
import { resolve, join, dirname, basename } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireStandardQuality, assert, configuration, digest, key, local, taskClass, taskDirectory, json } from './routing-schema.mjs';
import { checkBudget, readState, transaction, atomicJSON } from './budget.mjs';
import { compare, hostMode } from './workflow-usage.mjs';
import { supervisorResult } from './supervisor-result.mjs';
import { collectUsage } from './collect-usage.mjs';
import { globalCatalogDirectory } from './catalog-store.mjs';
import { withCredits, readCredits } from './credits.mjs';
import { runtimeVersion, identifyRuntime, executionOverlay } from './opencode-runtime.mjs';
import { consumerConfiguration, emergencyApproved, supervisorApproved } from './consumer-config.mjs';

// Selection semantics are part of the admission contract, independently of
// catalog metadata. Old pending starts require re-evaluation after this change.
const contractHash = digest(readFileSync(new URL('./work-contract.mjs', import.meta.url)));
const policyHash = p => digest(['supervised-value-v2', contractHash, p]);

export function contextHash(root, scope = 'project', version = '1.18.31') {
  const sources = [], visited = new Set(), runtime = identifyRuntime(version), v2 = runtime.major === 2;
  function scan(path) {
    // The catalog shares a directory with other project/configuration files.
    // Exclude only its owned metadata, never the whole containing directory.
    const name = basename(path);
    if (dirname(resolve(path)) === resolve(globalCatalogDirectory()) &&
      (/^catalog\.json(?:\.lock|\.[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})?$/.test(name) ||
        ['catalog-revisions', 'catalog-update'].includes(name) || name.startsWith('catalog-update-'))) return;
    if (!existsSync(path)) return;
    const s = lstatSync(path);
    if (s.isSymbolicLink()) {
      sources.push([path, readlinkSync(path)]);
      if (v2) scan(realpathSync(path));
      return;
    }
    if (v2) { if (visited.has(path)) return; visited.add(path); }
    if (s.isDirectory()) {
      for (const n of readdirSync(path).sort()) if (!['node_modules', '.git', 'cache'].includes(n)) scan(join(path, n));
    } else if (s.isFile()) sources.push([path, digest(readFileSync(path))]);
  }
  scan(join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode'));
  scan('/etc/opencode');
  if (process.env.OPENCODE_CONFIG) scan(resolve(root, process.env.OPENCODE_CONFIG));
  if (process.env.OPENCODE_CONFIG_DIR) scan(resolve(root, process.env.OPENCODE_CONFIG_DIR));
  if (scope === 'project') scan(local(root, '.agents/executor.json'));
  else {
    // Conservatively detect project-local overrides, even when project config
    // discovery is disabled. Arbitrary cwd-sensitive plugins are not inferred.
    for (const name of ['opencode.json', 'opencode.jsonc', '.opencode']) scan(join(root, name));
  }
  const executable = process.env.PATH.split(':').map(p => join(p, 'opencode')).find(p => existsSync(p));
  assert(executable, 'OpenCode CLI missing');
  const bin = realpathSync(executable), s = statSync(bin);
  const inputs = { sources, binary: [bin, s.size, s.mtimeMs], inline: process.env.OPENCODE_CONFIG_CONTENT || '',
    mode: 'OPENCODE_DISABLE_PROJECT_CONFIG=1', pure: process.env.OPENCODE_PURE || '', plugins: process.env.OPENCODE_DISABLE_DEFAULT_PLUGINS || '' };
  if (scope === 'global') {
    inputs.scope = 'global-v2';
    inputs.environment = Object.entries(process.env).filter(([k]) =>
      (k.startsWith('OPENCODE_') && !['OPENCODE_DISABLE_MODELS_FETCH', 'OPENCODE_DISABLE_PROJECT_CONFIG'].includes(k)) || /(?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN|SECRET_ACCESS_KEY)$/.test(k)).sort(([a], [b]) => a.localeCompare(b));
  }
  if (v2) {
    // V2 can discover agent definitions from .agents/.claude and configuration
    // from ancestors. Ignore project plans, budgets, skill text and usage state.
    for (const homeRoot of [join(homedir(), '.agents'), join(homedir(), '.claude')]) {
      for (const name of ['agent', 'agents', 'mode', 'modes']) scan(join(homeRoot, name));
    }
    for (let current = resolve(root); ; current = dirname(current)) {
      for (const name of ['opencode.json', 'opencode.jsonc', '.opencode']) scan(join(current, name));
      for (const directory of ['.agents', '.claude']) for (const name of ['agent', 'agents', 'mode', 'modes']) scan(join(current, directory, name));
      if (dirname(current) === current) break;
    }
    inputs.sources = [...new Map(sources.map(item => [item[0], item])).values()].sort((a, b) => a[0].localeCompare(b[0]));
    inputs.execution_adapter = `v${runtime.version}-native-standalone-stdin-1`;
    if (runtime.candidate) inputs.executable = [s.dev, s.ino, s.ctimeMs];
  }
  return digest(inputs);
}
export function workspaceHash(root) {
  const git = args => execFileSync('git', ['-C', root, ...args], { maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  const files = [...new Set(git(['ls-files', '-co', '--exclude-standard', '-z']).toString().split('\0').filter(Boolean))].sort();
  const parts = [];
  for (const file of files) {
    if (file.startsWith('artifacts/opencode/') || file === taskDirectory() + '/IMPLEMENTATION_REPORT.md') continue;
    const path = resolve(root, file);
    if (!existsSync(path)) { parts.push([file, 'missing']); continue; }
    const s = lstatSync(path);
    parts.push([file, s.mode, s.isSymbolicLink() ? readlinkSync(path) : s.isFile() ? digest(readFileSync(path)) : 'directory']);
  }
  let head = '';
  try { head = git(['rev-parse', '--verify', 'HEAD']).toString(); } catch { /* unborn Git fixture/project */ }
  return digest([head, digest(git(['ls-files', '--stage', '-z'])), parts]);
}
function reportHash(root) {
  const path = local(root, taskDirectory() + '/IMPLEMENTATION_REPORT.md');
  return existsSync(path) ? digest(readFileSync(path)) : null;
}

// The parent task stays immutable. Only the runner derives stage identity and phase.
export function forStage(cfg, stage = 'single', expected) {
  const { t } = cfg;
  if (!t.supervision) {
    assert(stage === 'single', 'Unexpected supervision stage');
    return cfg;
  }
  assert(['dispatch', 'worker', 'review', 'repair', 'recheck'].includes(stage), 'Supervised task requires the package runner');
  const source = digest(cfg);
  assert(!expected || expected === source, 'Package configuration changed during supervision');
  const supervisor = stage === 'dispatch' ? 'dispatch' : ['review', 'recheck'].includes(stage) ? 'review' : null;
  const phase = supervisor === 'review' ? 'validation' : supervisor ? 'implementation' : stage === 'repair' ? 'repair' : t.phase;
  const task_id = stage === 'worker' ? t.task_id : stage + '-' + digest(t.task_id);
  return { ...cfg, stage, source, t: { ...t, ...t.supervision[supervisor ?? stage], phase, task_id,
    parent: t.task_id, stage, supervisor, source } };
}

export function select(cfg, state, allowXhigh, fallback = false, shared = null, preview = false) {
  const { c, p, b, t } = cfg;
  const required = [...new Set(['plan_following', 'tool_use', 'complexity_fit', ...t.operations])];
  const threshold = Math.max(p.minimum_score, t.complexity, t.risk, 3 - t.validation);
  const candidates = [], waiting = [];
  const headroom = shared?.goHeadroom?.(fallback ? 'fallback' : t.phase) ?? null;
  const scarce = headroom !== null && headroom < 10;
  const preferGo = !scarce && (headroom !== null || !!t.supervisor);
  const emergency = [...c.entries, ...(c.unassessed ?? [])].filter(e =>
    t.supervisor ? supervisorApproved(e) : emergencyApproved(e, p.emergency_families));
  for (const [e, isEmergency] of [...c.entries.map(e => [e, false]), ...emergency.map(e => [e, true])]) {
    if (t.supervisor && !supervisorApproved(e) && !(e.billing === 'free' && !isEmergency && (scarce || preview && p.credits))) continue;
    if (p.allowed_combinations && !p.allowed_combinations.some(x => key(x) === key(e))) continue;
    if ((e.requires_xhigh || e.variant === 'xhigh') && !allowXhigh) continue;
    if (e.context < t.context_tokens + t.output_tokens || e.output < t.output_tokens || e.rates === null || e.billing === 'unknown') continue;
    if (e.input != null && e.input < t.context_tokens) continue;
    const qualifies = k => e.assessment[k].score !== null && e.assessment[k].score >= threshold &&
      (p.allow_provisional || e.assessment[k].basis === 'observed');
    if (!isEmergency && !required.every(qualifies)) continue;
    if (isEmergency && required.some(k => t.supervisor
      ? e.assessment[k].score !== null && !qualifies(k) : e.assessment[k].score === 0)) continue;
    const isGo = p.default_go.some(x => key(x) === key(e));
    const specialist = p.specialists.some(x => key(x) === key(e));
    const emergencyPaid = isEmergency && e.billing === 'paid';
    const free = e.billing === 'free';
    const tier = free ? (preferGo ? 1 : 0) : isGo ? (preferGo ? 0 : 1)
      : emergencyPaid || specialist && t.phase === 'specialist' ? 2 : 99;
    if (tier === 99 || (fallback && !isGo && !emergencyPaid)) continue;
    if (cfg.shared_pool && !preview && e.billing === 'go' && !shared?.data.volume.enabled) continue;
    if (emergencyPaid && !preview && !shared?.data.billing.enabled) continue;
    const tokens = Math.ceil(Object.values(t.estimated_tokens).reduce((a, n) => a + n, 0) * p.reserve_multiplier);
    const credits = Math.ceil(Object.entries(t.estimated_tokens).reduce((sum, [k, n]) => sum + n * e.rates[k] / 1_000_000, 0) * p.reserve_multiplier);
    if (![tokens, credits].every(Number.isSafeInteger)) continue;
    const phase = fallback ? 'fallback' : t.phase;
    let budget, shared_credits;
    try {
      budget = checkBudget(state, b, { tokens, credits }, phase, e);
      if (shared) shared_credits = shared.check(e, { tokens, credits }, phase, null, preview);
    } catch (e) { if (e.code === 'credits_wait') waiting.push(e); continue; }
    const observed = e.billing === 'free' ? null : e.outcomes.find(o => o.task_class === taskClass(t) && o.successes > 0);
    // A worker emergency approval never displaces a qualified subscription or Free candidate.
    const rank = tier === 2 ? 4 : tier + (isEmergency && !t.supervisor ? 2 : 0);
    candidates.push({ entry: e, tier: rank, go_headroom: headroom, qualification: !isEmergency ? 'assessed' : t.supervisor ? 'user-approved-supervisor' : 'user-approved-emergency', reservation: { tokens, credits }, phase, budget, shared_credits, required, threshold,
      expected: observed ? observed.credits / observed.successes : null });
  }
  if (!candidates.length && waiting.length) {
    waiting.sort((a, b) => Date.parse(a.retry_at) - Date.parse(b.retry_at));
    throw waiting[0];
  }
  assert(candidates.length, 'No sufficiently qualified, authorized and affordable catalog combination');
  // Prefer assessed supervisors to role-only approvals inside the same billing class.
  if (t.supervisor) for (const x of candidates) x.tier = x.tier * 2 + Number(x.qualification !== 'assessed');
  const tier = Math.min(...candidates.map(x => x.tier));
  const pool = candidates.filter(x => x.tier === tier);
  const free = pool[0].entry.billing === 'free';
  const observed = pool.every(x => x.expected !== null);
  const allowance = !observed && pool.every(x => x.entry.billing === 'go' && x.shared_credits?.volume_basis === 'verified-allowance');
  const price = x => allowance ? x.shared_credits.reservation.volume.monthly : observed ? x.expected : x.shared_credits?.reservation.credits ?? x.reservation.credits;
  const stableOrder = (a, z) => key(a.entry) < key(z.entry) ? -1 : key(a.entry) > key(z.entry) ? 1 : 0;
  if (free) {
    // Unknown stays unknown in the catalog/audit. The sentinel only puts missing
    // evidence after recorded positive scope evidence when otherwise tied.
    const fit = x => x.required.map(k => x.entry.assessment[k].score ?? -1);
    const sum = scores => scores.reduce((n, score) => n + score, 0);
    pool.sort((a, z) => Math.min(...fit(z)) - Math.min(...fit(a)) || sum(fit(z)) - sum(fit(a)) || stableOrder(a, z));
  } else {
    // Compare the weakest required capability per unit of comparable Go cost.
    // Unknown grades never get a synthetic value. Empirical cost/success already
    // incorporates failures, so don't apply a second quality discount there.
    const useFit = !observed && pool.every(x => x.entry.billing === 'go' && x.qualification === 'assessed' && required.every(k => x.entry.assessment[k].score > 0));
    const cost = x => useFit ? price(x) / Math.min(...required.map(k => x.entry.assessment[k].score)) : price(x);
    if (useFit) for (const candidate of pool) candidate.fit_adjusted_cost = cost(candidate);
    pool.sort((a, z) => cost(a) - cost(z)
      || (z.entry.assessment.cost_efficiency.score ?? -1) - (a.entry.assessment.cost_efficiency.score ?? -1)
      || stableOrder(a, z));
  }
  return { ...pool[0], cost_basis: free ? 'free; required-task-suitability; no-monetary-ranking' : allowance ? 'documented-go-allowance-estimate' : observed ? 'observed-total-credits-per-success' : 'estimated-usage; success-cost-unknown' };
}
function load(root) {
  const cfg = configuration(root);
  runtimeVersion(cfg.c.source.cli_version, cfg.c.source);
  assert(contextHash(root, cfg.catalog_scope, cfg.c.source.cli_version) === cfg.c.source.context_hash, 'OpenCode configuration incompatible with catalog fingerprint; no automatic refresh');
  const { t } = cfg;
  if (t.host && !process.env.SKILLS_PACKAGE_ID) {
    const profile = json(root,'.agents/executor.json');
    const rules = profile.instructions.map(f => [f,digest(readFileSync(local(root,f)))]);
    const plan = readFileSync(local(root,'.agents/PLAN.md'),'utf8');
    const section = plan.split(/^# Relevant Instructions[ \t]*$/m)[1]?.split(/^# /m)[0] ?? '';
    for (const [,f] of section.matchAll(/^-\s+`(\.agents\/skills\/[^\n`]+)`[ \t]*$/gm)) {
      rules.push([f,digest(readFileSync(resolve(root,f)))]);
    }
    // Compare B and C under the same planning and handoff rules, including
    // both roles. Evidence from a different division of work is not comparable.
    const workflow = ['../../../SKILL.md', '../SKILL.md', '../references/plan-template.md',
      '../references/supervisor-contract.md', '../references/execution-contract.md',
      '../references/implementation-report-template.md', './execute-plan.sh']
      .map(path => digest(readFileSync(new URL(path, import.meta.url))));
    cfg.workflow_scope = digest([root, t.host, taskClass(t), t.phase, t.context_tokens, t.output_tokens,
      workflow, rules, policyHash(cfg.p), cfg.c.revision, cfg.c.source.context_hash]);
    if (cfg.automatic && t.complexity <= 1 && t.risk <= 1 && t.validation >= 2 &&
        compare(root, cfg.workflow_scope).preferred === 'B') t.supervision = false;
  }
  return cfg;
}
async function withFundingWait(root, cfg, runId, operation, timing = {}) {
  const initialInputs = digest(cfg), baseline = workspaceHash(root);
  const now = timing.now ?? (() => Date.now()), sleep = timing.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
  let record = null, creditsHash = null;
  const path = local(root, 'artifacts/opencode/credit-wait.json');
  const persist = () => {
    mkdirSync(local(root, 'artifacts/opencode'), { recursive: true, mode: 0o700 });
    atomicJSON(path, record, 2);
  };
  for (;;) {
    try {
      assert(digest(forStage(load(root), cfg.stage)) === initialInputs && workspaceHash(root) === baseline, 'Inputs or workspace changed while waiting; supervisor must reassess');
      const result = await operation(creditsHash);
      if (record) { record.status = 'released'; record.run_id = result.run_id; record.updated_at = new Date(now()).toISOString(); persist(); }
      return result;
    } catch (e) {
      if (e.code !== 'credits_wait' || !e.wait_for_reset) {
        if (record) { record.status = 'blocked'; record.reason = e.safe ? e.message : 'invalid_configuration_or_state'; record.updated_at = new Date(now()).toISOString(); persist(); }
        throw e;
      }
      creditsHash ??= e.credits_config_hash;
      assert(creditsHash === e.credits_config_hash, 'Shared credits configuration changed while waiting');
      record = { schema_version: 1, status: 'waiting_for_credits', task_id: cfg.t.task_id, run_id: runId,
        stage: runId === null ? 'admission' : 'claim', retry_at: e.retry_at, blocking_windows: e.blocking_windows,
        inputs_hash: initialInputs, workspace_hash: baseline, credits_config_hash: creditsHash, updated_at: new Date(now()).toISOString() };
      persist();
      if (timing.onWait) timing.onWait(record);
      else writeSync(2, JSON.stringify({ state: record.status, retry_at: record.retry_at, blocking_windows: record.blocking_windows,
        wait_record: path }) + '\n');
      // No shared-credit/budget lock, model call, polling or executor restart.
      // The surrounding runner retains its separate workspace ownership lock.
      // Short timer slices keep the process interruptible across distant resets.
      while (Date.parse(record.retry_at) > now()) await sleep(Math.min(60000, Date.parse(record.retry_at) - now()));
    }
  }
}
// A task estimate cannot itself authorize a repair or skip a package stage.
function previousStage(root, cfg, state, baseline, fallback, claiming) {
  if (!cfg.stage) return;
  const runs = Object.values(state.runs).filter(r => r.decision.package_id === cfg.t.parent && r.decision.run_id !== claiming);
  if (cfg.stage === 'dispatch') {
    assert(!state.tasks[cfg.t.parent] && !runs.length, 'Package task ID already used');
    return;
  }
  const expected = { worker: 'dispatch', review: 'worker', repair: 'review', recheck: 'repair' }[cfg.stage];
  const prior = runs.filter(r => r.decision.stage === expected).at(-1);
  assert(prior?.state === 'finished' && prior.decision.source_hash === cfg.source &&
    prior.outcome.workspace_after === baseline && (fallback || prior.outcome.report_after === reportHash(root)),
    'Missing or stale package evidence');
  const required = { worker: 'READY', repair: 'REPAIR' }[cfg.stage];
  if (required) {
    const file = local(root, `artifacts/opencode/runs/${prior.decision.run_id}/result.json`);
    assert(prior.outcome.exit === 0 && prior.outcome.verdict === required &&
      prior.outcome.result_hash === digest(readFileSync(file)), 'Missing current supervisor authorization');
  } else assert(prior.outcome.exit === 0 || prior.outcome.reviewable_partial, 'Worker did not produce reviewable evidence');
  if (fallback) assert(!runs.some(r => r.decision.fallback_from), 'Package fallback already used');
  return prior.decision.run_id;
}

export async function admit(root, allowXhigh = false, previous = null, timing = {}) {
  const cfg = forStage(load(root), timing.stage, timing.source), baseline = workspaceHash(root);
  return withFundingWait(root, cfg, null, creditsHash => withCredits(root, cfg.p.credits, shared => transaction(root, cfg.b, async state => {
    assert(creditsHash === null || shared?.hash === creditsHash, 'Shared credits configuration changed while waiting');
    const predecessor = previousStage(root, cfg, state, baseline, previous);
    const task = state.tasks[cfg.t.task_id] ?? { fallbacks: 0, active: null };
    assert(task.active === null, 'Task already has an active/reserved execution');
    if (previous) {
      const prior = state.runs[previous];
      assert(prior?.decision.task_id === cfg.t.task_id && prior.outcome?.fallback_safe && prior.state === 'finished', 'No safe technical Free failure');
      assert(prior.decision.billing === 'free' && cfg.p.auto_fallback && task.fallbacks === 0, 'Automatic fallback unavailable or already consumed');
      assert(prior.decision.workspace_hash === baseline, 'Workspace changed before fallback');
      assert(prior.decision.plan_hash === digest(readFileSync(local(root, taskDirectory() + '/PLAN.md'))), 'Plan changed before fallback');
    } else assert(!Object.values(state.runs).some(r => r.decision.task_id === cfg.t.task_id), 'Task ID already used; supervisor must explicitly replan with a new task ID');
    let choice = select(cfg, state, allowXhigh, !!previous, shared, true);
    if (cfg.shared_pool) {
      assert(shared, 'Missing shared provider pool');
      await Promise.all([shared.refreshCodex(), ...(shared.data.volume.enabled ? [shared.refresh()] : [])]);
    } else if (shared?.data.volume.enabled) {
      await shared.refresh();
      if (choice.entry.billing === 'go') assert(shared.live && !shared.unavailable, `Go usage unavailable (${shared.data.state.last_error?.code}); no start authorized`);
    }
    choice = select(cfg, state, allowXhigh, !!previous, shared);
    const e = choice.entry;
    const run_id = randomUUID();
    const decision = { run_id, task_id: cfg.t.task_id,
      ...(cfg.workflow_scope ? { workflow_scope: cfg.workflow_scope } : {}),
      ...(cfg.stage ? { stage: cfg.stage, package_id: cfg.t.parent, source_hash: cfg.source, predecessor: predecessor ?? null } : {}),
      ...(cfg.t.supervisor ? { report_hash: reportHash(root) } : {}),
      model: e.model, variant: e.variant, variant_hash: e.variant_hash,
      catalog_revision: cfg.c.revision, catalog_hash: digest(cfg.c), policy_hash: policyHash(cfg.p), task_hash: digest(cfg.t),
      budget_config_hash: digest(cfg.b), plan_hash: digest(readFileSync(local(root, taskDirectory() + '/PLAN.md'))), workspace_hash: baseline,
      phase: choice.phase, billing: e.billing, reservation: choice.reservation, budget: choice.budget,
      auto_fallback: cfg.p.auto_fallback,
      eligibility: { fit_adjusted_cost: choice.fit_adjusted_cost ?? null, go_headroom_percent: choice.go_headroom, qualification: choice.qualification, required: choice.required, threshold: choice.threshold, assessments: Object.fromEntries(choice.required.map(k => [k, e.assessment[k]])),
        task_features: { operations: cfg.t.operations, complexity: cfg.t.complexity, risk: cfg.t.risk, validation: cfg.t.validation,
          context_tokens: cfg.t.context_tokens, output_tokens: cfg.t.output_tokens, estimated_tokens: cfg.t.estimated_tokens },
        context: e.context, cost_basis: choice.cost_basis, expected_credits_per_success: choice.expected },
      fallback_from: previous, admitted_at: new Date().toISOString() };
    if (shared) { decision.shared_credits = choice.shared_credits; shared.reserve(decision); }
    state.runs[run_id] = { decision, decision_hash: digest(decision), entry: e, cli_version: cfg.c.source.cli_version, state: 'admitted' };
    task.active = run_id; if (previous) task.fallbacks++; state.tasks[cfg.t.task_id] = task;
    return decision;
  }), timing.funding), timing);
}
export async function claim(root, id, timing = {}) {
  const cfg = forStage(load(root), timing.stage, timing.source);
  return withFundingWait(root, cfg, id, creditsHash => withCredits(root, cfg.p.credits, shared => transaction(root, cfg.b, async s => {
    assert(creditsHash === null || shared?.hash === creditsHash, 'Shared credits configuration changed while waiting');
    const r = s.runs[id]; assert(r?.state === 'admitted' && s.tasks[r.decision.task_id]?.active === id, 'Start permission already used or unavailable');
    assert(r.decision.task_hash === digest(cfg.t) && r.decision.catalog_hash === digest(cfg.c) && r.decision.policy_hash === policyHash(cfg.p) && r.decision.budget_config_hash === digest(cfg.b), 'Start inputs changed');
    if (cfg.stage) previousStage(root, cfg, s, r.decision.workspace_hash, r.decision.fallback_from, id);
    if (cfg.t.supervisor) assert(r.decision.report_hash === reportHash(root), 'Report changed after admission');
    assert(r.decision.workspace_hash === workspaceHash(root), 'Workspace changed after admission');
    assert(r.decision.plan_hash === digest(readFileSync(local(root, taskDirectory() + '/PLAN.md'))), 'Plan changed after admission');
    const withoutThisReservation = { ...s, runs: { ...s.runs } }; delete withoutThisReservation.runs[id];
    r.start_budget = checkBudget(withoutThisReservation, cfg.b, r.decision.reservation, r.decision.phase, r.decision);
    assert(!!shared === !!r.decision.shared_credits, 'Shared credit binding changed after admission');
    if (shared) {
      // Refresh account windows before every real start, including Free runs.
      // A failed refresh gates Go funding; Free work still needs no Go capacity.
      await Promise.all([...(shared.data.volume.enabled ? [shared.refresh()] : []), ...(cfg.shared_pool ? [shared.refreshCodex()] : [])]);
      r.start_shared_credits = shared.check({ model: r.decision.model, billing: r.decision.billing }, r.decision.reservation, r.decision.phase, id);
      shared.claim(r.decision, r.start_shared_credits);
      if (cfg.shared_pool) r.host_mode = hostMode(shared.data.state.codex);
    }
    r.started_at = new Date().toISOString();
    r.state = 'started'; return r.host_mode ? { ...r.decision, host_mode: r.host_mode } : r.decision;
  }), timing.funding), timing);
}
export async function finish(root, id, exit) {
  // Do not reload catalog/policy: settle against the immutable admitted snapshot.
  let budget;
  if (existsSync(local(root, '.agents/budget.json'))) budget = json(root, '.agents/budget.json');
  else {
    budget = json(root, 'artifacts/opencode/budget/state.json').runs[id]?.decision.budget;
    assert(budget?.enforcement === 'provider-only', 'Missing admitted budget; reconcile execution explicitly');
  }
  const reference = readState(root, budget).runs[id]?.decision.shared_credits?.path;
  return withCredits(root, reference, shared => transaction(root, budget, s => {
    const r = s.runs[id]; assert(r?.state === 'started' && !r.outcome, 'Execution already settled or not started');
    const directory = local(root, `artifacts/opencode/runs/${id}`);
    const usage = collectUsage(join(directory, 'events.jsonl'), r.entry, r.cli_version);
    const supervisor = Object.hasOwn(r.decision, 'report_hash');
    const workspace = workspaceHash(root);
    const unchanged = r.decision.workspace_hash === workspace && existsSync(local(root, taskDirectory() + '/PLAN.md')) &&
      r.decision.plan_hash === digest(readFileSync(local(root, taskDirectory() + '/PLAN.md'))) && (!supervisor || r.decision.report_hash === reportHash(root));
    const report = local(root, taskDirectory() + '/IMPLEMENTATION_REPORT.md');
    const placeholder = join(directory, 'placeholder.md');
    const reportUnchanged = existsSync(report) && existsSync(placeholder) && readFileSync(report).equals(readFileSync(placeholder));
    const outcome = { ...usage, exit, workspace_unchanged: unchanged,
      ...(r.host_mode ? { host_mode: r.host_mode } : {}),
      ...(supervisor && !unchanged ? { supervisor_violation: true } : {}),
      ...(r.start_shared_credits ? { shared_credits_start: r.start_shared_credits } : {}),
      fallback_safe: exit !== 0 && usage.before_work && unchanged && reportUnchanged && r.decision.billing === 'free' && r.decision.auto_fallback, finished_at: new Date().toISOString() };
    if (identifyRuntime(r.cli_version).candidate && (!usage.complete || usage.usage.tokens === null || usage.error)) {
      outcome.verdict = 'INVALID';
      outcome.fallback_safe = false;
    } else if (r.decision.stage) {
      outcome.workspace_after = workspace;
      outcome.report_after = reportHash(root);
      if (supervisor && unchanged && exit === 0) {
        let result = supervisorResult(r.decision.stage, join(directory, 'events.jsonl'));
        if (result?.status === 'ACCEPT' && s.runs[r.decision.predecessor]?.outcome.reviewable_partial) result = null;
        outcome.verdict = result?.status ?? 'INVALID';
        if (result) {
          const content = JSON.stringify(result) + '\n';
          writeFileSync(join(directory, 'result.json'), content, { flag: 'wx', mode: 0o600 });
          outcome.result_hash = digest(content);
        }
      }
      if (r.decision.stage === 'worker' && exit === 2 && existsSync(join(directory, 'partial'))) outcome.reviewable_partial = true;
    }
    if (shared) shared.settle(r.decision, usage.usage);
    r.outcome = outcome; r.state = 'finished'; s.tasks[r.decision.task_id].active = null;
    writeFileSync(join(directory, 'outcome.json'), JSON.stringify(outcome) + '\n', { flag: 'wx', mode: 0o400 });
    return outcome;
  }));
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) {
  try {
    const [command, rootArg, value, previous, stage, source] = process.argv.slice(2), root = realpathSync(rootArg);
    if (command === 'mode') {
      let routed = !!consumerConfiguration();
      if (!routed && process.env.SKILLS_PACKAGE_ID) assert(existsSync(local(root, '.agents/routing-policy.json')), 'Batch requires routing');
      if (!routed && existsSync(local(root, '.agents/routing-policy.json'))) {
        const p = json(root, '.agents/routing-policy.json');
        assert(p.schema_version === 1 && typeof p.enabled === 'boolean', 'Invalid routing activation');
        routed = p.enabled;
      }
      if (!routed && existsSync(local(root, taskDirectory() + '/executor-task.json'))) {
        const task = json(root, taskDirectory() + '/executor-task.json');
        requireStandardQuality(task);
        assert(task.supervision === false, 'Supervision requires managed routing');
      }
      console.log(routed ? 'routed' : 'legacy');
    } else if (['workspace-lock', 'workspace-unlock'].includes(command)) {
      const directory = local(root, 'artifacts/opencode'); mkdirSync(directory, { recursive: true, mode: 0o700 });
      const lease = process.env.SKILLS_BATCH_LEASE;
      if (lease) assert(process.env.SKILLS_PACKAGE_ID && /^[a-f0-9-]{36}$/.test(lease), 'Invalid batch lease');
      const lock = local(root, 'artifacts/opencode/workspace.lock' + (lease ? '/' + lease + '/current' : ''));
      if (command === 'workspace-lock') {
        assert(!existsSync(lock), 'Another managed execution or interrupted run owns this workspace'); mkdirSync(lock);
      } else rmdirSync(lock);
    }
    else if (command === 'check') {
      const cfg = load(root), state = readState(root, cfg.b);
      const stages = cfg.t.supervision ? ['dispatch', 'worker', 'review'] : ['single'];
      for (const role of stages) {
        const choice = select(forStage(cfg, role), state, value === 'true', false, null, true);
        console.log(`Router local preflight OK: ${choice.entry.model}; variant=${JSON.stringify(choice.entry.variant)}; stage=${role}; estimated budget only.`);
      }
      if (cfg.p.credits) readCredits(root, cfg.p.credits);
      if (cfg.p.credits) console.log('Shared funding is checked before admission/start; no usage API call in preflight.');
      if (cfg.t.supervision) console.log('supervision=' + digest(cfg));
    } else if (command === 'admit') {
      const d = await admit(root, value === 'true', previous || null, { stage, source });
      const directory = local(root, `artifacts/opencode/runs/${d.run_id}`);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      writeFileSync(join(directory, 'decision.json'), JSON.stringify(d) + '\n', { flag: 'wx', mode: 0o400 });
      console.log([d.run_id, d.model, d.variant ?? ''].join('\n'));
    } else if (command === 'runtime-check') { assert(identifyRuntime(load(root).c.source.cli_version).version === identifyRuntime(value).version, 'Installed CLI differs from catalog version; no automatic refresh'); }
    else if (command === 'claim') { const cfg = load(root); const prepared = executionOverlay(cfg.c.source.cli_version, '', JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}')); const d = await claim(root, value, { stage, source }); if (identifyRuntime(cfg.c.source.cli_version).major === 1) prepared.small_model = d.model;
      if (d.host_mode === 'compact') writeFileSync(local(root, 'artifacts/opencode/runs/' + value + '/compact'), '1', { flag: 'wx', mode: 0o600 });
      process.stdout.write(JSON.stringify(prepared));
    }
    else if (command === 'finish') {
      const outcome = await finish(root, value, Number(previous));
      console.log(outcome.supervisor_violation ? 'supervisor-changed-workspace' :
        outcome.verdict ?? (outcome.fallback_safe ? 'safe-technical-free-failure' : 'no-fallback'));
    }
    else throw Error('Unknown router operation');
  } catch (e) { console.error(`Router: ${e.safe ? e.message : 'invalid configuration or local state; inspect privately'}`); process.exitCode = 75; }
}
