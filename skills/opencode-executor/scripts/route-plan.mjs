import { readFileSync, writeFileSync, existsSync, mkdirSync, rmdirSync, statSync, lstatSync, readlinkSync, realpathSync, readdirSync, writeSync } from 'node:fs';
import { resolve, join, dirname, basename } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireStandardQuality, assert, configuration, digest, key, local, object, SELECTION_CONTRACT, taskClass, taskDirectory, json } from './routing-schema.mjs';
import { readCheckpoint, verifyCheckpoint } from './checkpoint.mjs';
import { checkBudget, readState, transaction, atomicJSON } from './budget.mjs';
import { compare, hostMode } from './workflow-usage.mjs';
import { supervisorResult, supervisorResultText } from './supervisor-result.mjs';
import { collectUsage } from './collect-usage.mjs';
import { globalCatalogDirectory } from './catalog-store.mjs';
import { GO_PREFERENCE_THRESHOLD, withCredits, readCredits } from './credits.mjs';
import { runtimeVersion, identifyRuntime, executionOverlay } from './opencode-runtime.mjs';
import { consumerConfiguration, emergencyApproved, supervisorApproved } from './consumer-config.mjs';

// Selection semantics are part of the admission contract, independently of
// catalog metadata. Old pending starts require re-evaluation after this change.
const contractHash = digest(readFileSync(new URL('./work-contract.mjs', import.meta.url)));
export const policyHash = p => digest(['supervised-value-v2', contractHash, p]);

export function contextHash(root, scope = 'project', version = '1.18.31') {
  const sources = [], visited = new Set(), runtime = identifyRuntime(version), v2 = runtime.major === 2;
  function scan(path) {
    // The catalog shares a directory with other project/configuration files.
    // Exclude only its owned metadata, never the whole containing directory.
    const name = basename(path), normalized = resolve(path);
    // Official CLI installs keep the large executable under ~/.opencode/bin.
    // The selected CLI is bound separately as inputs.binary; hashing the same
    // binary as ancestor configuration makes every V2 admission hundreds of
    // megabytes of I/O without adding configuration binding.
    if (name === 'opencode' && basename(dirname(normalized)) === 'bin' &&
      basename(dirname(dirname(normalized))) === '.opencode') return;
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
export function repositoryHash(root) {
  return digest(realpathSync(root));
}
export function checkpointHashes(root, options = {}) {
  const cfg = options.c && options.p && options.b && options.t ? options
    : options.cfg ?? forStage(load(root), options.stage, options.source);
  return {
    input: contextHash(root, cfg.catalog_scope, cfg.c.source.cli_version),
    workspace: workspaceHash(root),
    plan: digest(readFileSync(local(root, taskDirectory() + '/PLAN.md'))),
    task: digest(cfg.t),
    catalog: digest(cfg.c),
    policy: policyHash(cfg.p),
    budget: digest(cfg.b)
  };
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

export function select(cfg, state, allowXhigh, fallback = false, shared = null, preview = false, options = {}) {
  const { c, p, b, t } = cfg;
  const phase = options.phase ?? (fallback ? 'fallback' : t.phase);
  const onlyFree = options.onlyFree === true;
  const combinations = options.combinations ?? null;
  const quota = shared?.rollingQuota?.(phase) ?? null;
  const headroom = shared?.goHeadroom?.(phase) ?? null;
  // The preference threshold uses the rolling short window only. Other windows
  // remain hard constraints through checkVolume(). Mocked/legacy credit contexts
  // without rollingQuota fall back to their single headroom observation.
  const rollingHeadroom = quota !== null ? quota.headroom
    : shared && typeof shared.rollingQuota !== 'function' ? headroom : null;
  const thresholdBlocked = !onlyFree && rollingHeadroom !== null && rollingHeadroom <= GO_PREFERENCE_THRESHOLD;
  // A project preference ranks eligible combinations only. Preserve legacy
  // worker ordering without a live window when the project has no preference.
  const preferGo = p.first === undefined ? rollingHeadroom !== null || !!t.supervisor : p.first === 'go';
  const required = [...new Set(['plan_following', 'tool_use', 'complexity_fit', ...t.operations])];
  const threshold = Math.max(p.minimum_score, t.complexity, t.risk, 3 - t.validation);
  const candidates = [], waiting = [];
  let thresholdHit = false;
  const emergency = [...c.entries, ...(c.unassessed ?? [])].filter(e =>
    t.supervisor ? supervisorApproved(e) : emergencyApproved(e, p.emergency_families));
  for (const [e, isEmergency] of [...c.entries.map(e => [e, false]), ...emergency.map(e => [e, true])]) {
    if (onlyFree && isEmergency) continue;
    if (t.supervisor && !supervisorApproved(e) && !(e.billing === 'free' && !isEmergency)) continue;
    if (onlyFree && e.billing !== 'free') continue;
    if (combinations && !combinations.some(x => key(x) === key(e))) continue;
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
    let budget, shared_credits;
    try {
      budget = checkBudget(state, b, { tokens, credits }, phase, e);
      if (shared) shared_credits = shared.check(e, { tokens, credits }, phase, null, preview);
    } catch (err) {
      if (err.code === 'credits_wait') waiting.push(err);
      continue;
    }
    // At or below the rolling threshold only a qualified assessed Free
    // combination is suitable; non-free and unassessed emergency routes pause
    // rather than spending capacity or substituting. Hard checks run first so
    // cash/reserve failures never turn into a preference-threshold wait.
    if (thresholdBlocked && (e.billing !== 'free' || isEmergency)) { thresholdHit = true; continue; }
    const observed = e.billing === 'free' ? null : e.outcomes.find(o => o.task_class === taskClass(t) && o.successes > 0);
    // A worker emergency approval never displaces a qualified subscription or Free candidate.
    const rank = tier === 2 ? 4 : tier + (isEmergency && !t.supervisor ? 2 : 0);
    candidates.push({ entry: e, tier: rank, go_headroom: headroom, go_rolling_headroom: rollingHeadroom,
      go_rolling_quota: quota,
      qualification: !isEmergency ? 'assessed' : t.supervisor ? 'user-approved-supervisor' : 'user-approved-emergency', reservation: { tokens, credits }, phase, budget, shared_credits, required, threshold,
      expected: observed ? observed.credits / observed.successes : null });
  }
  if (!candidates.length) {
    if (waiting.length) {
      waiting.sort((a, b) => Date.parse(a.retry_at) - Date.parse(b.retry_at));
      throw waiting[0];
    }
    if (thresholdHit) {
      if (typeof shared?.rollingThresholdError === 'function') throw shared.rollingThresholdError(phase);
      throw Object.assign(Error('Go rolling headroom at or below 10% with no qualified Free route; start paused'), { safe: true, code: 'credits_paused' });
    }
    if (onlyFree) throw Object.assign(Error('A qualified Free combination is required; start paused'), { safe: true, code: 'credits_paused' });
    assert(false, 'No sufficiently qualified, authorized and affordable catalog combination');
  }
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
export function load(root) {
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
export function normalizeCombinations(value) {
  if (value === undefined) return undefined;
  assert(Array.isArray(value) && value.length <= 10000, 'Invalid host combination restrictions');
  const seen = new Set(), normalized = value.map(combination => {
    assert(combination && typeof combination === 'object' && !Array.isArray(combination) &&
      Object.keys(combination).length === 2 && Object.hasOwn(combination, 'model') && Object.hasOwn(combination, 'variant') &&
      typeof combination.model === 'string' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./:-]+$/.test(combination.model) &&
      (combination.variant === null || (typeof combination.variant === 'string' && combination.variant.length > 0 &&
        combination.variant.length <= 100 && !/[\r\n\0#]/.test(combination.variant))), 'Invalid host combination restriction');
    const result = { model: combination.model, variant: combination.variant }, identity = key(result);
    assert(!seen.has(identity), 'Duplicate host combination restriction'); seen.add(identity);
    return result;
  });
  return normalized.sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
}
async function withFundingWait(root, cfg, runId, operation, timing = {}) {
  const inputDigest = value => timing.combinations === undefined ? digest(value) : digest([value, timing.combinations]);
  const initialInputs = inputDigest(cfg), baseline = workspaceHash(root);
  const now = timing.now ?? (() => Date.now()), sleep = timing.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
  let record = null, creditsHash = null;
  const path = local(root, 'artifacts/opencode/credit-wait.json');
  const persist = () => {
    mkdirSync(local(root, 'artifacts/opencode'), { recursive: true, mode: 0o700 });
    atomicJSON(path, record, 2);
  };
  for (;;) {
    try {
      assert(inputDigest(forStage(load(root), cfg.stage)) === initialInputs && workspaceHash(root) === baseline, 'Inputs or workspace changed while waiting; supervisor must reassess');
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
function taskState(state, id) {
  const task = state.tasks[id] ?? { fallbacks: 0, active: null };
  task.fallbacks ??= 0;
  task.go_reselects ??= 0;
  assert(Number.isSafeInteger(task.fallbacks) && task.fallbacks >= 0 &&
    Number.isSafeInteger(task.go_reselects) && task.go_reselects >= 0, 'Invalid task continuation counters');
  assert(task.active === null, 'Task already has an active/reserved execution');
  return task;
}

function checkpointConsumed(state, excludeHash = null) {
  const consumed = [];
  for (const [hash, entry] of Object.entries(state.checkpoints ?? {})) {
    if (hash === excludeHash) continue;
    consumed.push(hash, entry.checkpoint_id);
  }
  return [...new Set(consumed)];
}

function verifyCheckpointFor(root, cfg, state, reference, baseline, excludeHash = null) {
  const cp = readCheckpoint(root, reference), prior = state.runs[cp.source_run_id] ?? null;
  const hashes = checkpointHashes(root, { cfg });
  const verified = verifyCheckpoint(cp, {
    repository_hash: repositoryHash(root), task_id: cfg.t.task_id, hashes,
    consumed: checkpointConsumed(state, excludeHash), prior
  });
  assert(hashes.workspace === baseline, 'Workspace changed before checkpoint verification');
  if (prior) {
    assert(prior.decision.workspace_hash === cp.hashes.workspace && prior.outcome.workspace_after === cp.hashes.workspace,
      'Checkpoint source workspace evidence mismatch');
    if (cfg.stage) {
      assert(prior.decision.package_id === cfg.t.parent && prior.decision.stage === cfg.stage &&
        prior.decision.source_hash === cfg.source, 'Checkpoint source stage/package mismatch');
    }
  }
  return { cp, hashes, verified };
}

function buildCheckpointPrompt(cp, verified) {
  const r = verified.resume;
  const paths = r.ownership.paths.length > 0 ? r.ownership.paths.join(', ') : 'none recorded';
  const checks = r.known_checks.length > 0
    ? r.known_checks.map(c => `- ${c.name}: ${c.status} - ${c.evidence}`) : ['- none recorded'];
  const prompt = [
    '# Reviewed partial checkpoint resume',
    '',
    `Checkpoint: ${verified.checkpoint_id} (${verified.checkpoint_hash})`,
    `Task: ${r.task_id}`,
    `Source execution: ${r.source_run_id} using ${r.source_model}`,
    `Recorded outcome: PARTIAL${cp.outcome.error_type ? ` (${cp.outcome.error_type})` : ''}`,
    `Approved by: ${r.approval.reviewer} at ${r.approval.approved_at}`,
    `Revalidated at: ${r.revalidation.verified_at}`,
    `Ownership: ${r.ownership.owner}; repository ${cp.ownership.repository_hash}; paths: ${paths}`,
    '',
    'Completed tasks - preserve as done; never repeat or replay them:',
    ...r.completed_tasks.map(t => `- ${t}`),
    '',
    'Remaining tasks - continue only these approved remaining tasks:',
    ...r.remaining_tasks.map(t => `- ${t}`),
    '',
    'Known checks:',
    ...checks,
    '',
    'Uncertain effects: none recorded.',
    'Revalidate current state before acting, preserve completed work and evidence, and pause on changed inputs, new uncertainty or blockers. Do not repeat completed work or external side effects.'
  ].join('\n') + '\n';
  if (Buffer.byteLength(prompt, 'utf8') > 32 * 1024) {
    throw Object.assign(Error('Checkpoint resume prompt exceeds supported size'), { safe: true, code: 'checkpoint_invalid' });
  }
  return prompt;
}

function writeCheckpointPrompt(root, runId, prompt) {
  const relative = `artifacts/opencode/runs/${runId}/checkpoint-prompt.txt`;
  const directory = local(root, `artifacts/opencode/runs/${runId}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(join(directory, 'checkpoint-prompt.txt'), prompt, { flag: 'wx', mode: 0o600 });
  return relative;
}

export function verifyCheckpointBinding(root, cfg, state, run) {
  const binding = run.decision.checkpoint;
  assert(binding && typeof binding === 'object' && !Array.isArray(binding), 'Checkpoint decision binding missing');
  const expectedPrompt = `artifacts/opencode/runs/${run.decision.run_id}/checkpoint-prompt.txt`;
  assert(binding.prompt_path === expectedPrompt && typeof binding.prompt_hash === 'string' &&
    /^[a-f0-9]{64}$/.test(binding.prompt_hash), 'Checkpoint prompt binding changed');
  assert(typeof binding.reference === 'string' && binding.reference.length > 0 && binding.reference.length <= 500 &&
    !/[\r\n\0]/.test(binding.reference), 'Checkpoint reference missing');
  const promptFile = local(root, expectedPrompt);
  let info, prompt;
  try {
    info = lstatSync(promptFile);
    assert(info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.size > 0 && info.size <= 32 * 1024,
      'Checkpoint prompt file missing or unsafe');
    prompt = readFileSync(promptFile, 'utf8');
  } catch (e) {
    assert(false, e.safe ? e.message : 'Checkpoint prompt file missing or unsafe');
  }
  assert(digest(prompt) === binding.prompt_hash, 'Checkpoint prompt digest changed');
  const { cp, hashes, verified } = verifyCheckpointFor(root, cfg, state, binding.reference,
    run.decision.workspace_hash, binding.checkpoint_hash);
  assert(cp.checkpoint_hash === binding.checkpoint_hash && cp.checkpoint_id === binding.checkpoint_id &&
    cp.source_run_id === binding.source_run_id && cp.source_model === binding.source_model,
    'Checkpoint decision binding changed');
  for (const k of Object.keys(cp.hashes)) {
    assert(binding.hashes?.[k] === cp.hashes[k] && hashes[k] === cp.hashes[k], `Checkpoint ${k} binding changed`);
  }
  assert(JSON.stringify(binding.summary) === JSON.stringify(verified.resume), 'Checkpoint summary binding changed');
  assert(buildCheckpointPrompt(cp, verified) === prompt, 'Checkpoint prompt differs from reviewed checkpoint');
  const entry = state.checkpoints?.[cp.checkpoint_hash];
  assert(entry && entry.checkpoint_id === cp.checkpoint_id && entry.task_id === cfg.t.task_id &&
    entry.source_run_id === cp.source_run_id && entry.run_id === run.decision.run_id &&
    entry.decision_hash === run.decision_hash && entry.admitted_at === run.decision.admitted_at,
    'Checkpoint ledger binding missing or changed');
  return { cp, verified };
}

function continuationOf(decision) {
  const fields = [decision.fallback_from, decision.quota_reselect_from];
  for (const value of fields) {
    assert(value === undefined || value === null ||
      (typeof value === 'string' && value.length > 0 && value.length <= 500 && !/[\r\n\0]/.test(value)),
      'Malformed continuation reference');
  }
  const technical = decision.fallback_from ?? null, quota = decision.quota_reselect_from ?? null;
  assert(!(technical && quota), 'Ambiguous continuation references');
  return technical ? { run_id: technical, mode: 'technical' }
    : quota ? { run_id: quota, mode: 'quota' } : null;
}

// A recovery already consumes the automatic attempt for this stage. In
// particular, never route a resumed worker back without its checkpoint.
function canContinue(decision) {
  return !decision.checkpoint && continuationOf(decision) === null;
}

function continuationFor(root, cfg, state, previous, baseline, task) {
  const prior = state.runs[previous], d = prior?.decision, o = prior?.outcome;
  assert(prior?.state === 'finished' && o, 'No safe continuation');
  assert(d?.task_id === cfg.t.task_id && d.stage === cfg.stage &&
    (!cfg.stage || (d.package_id === cfg.t.parent && d.source_hash === cfg.source)), 'Continuation stage mismatch');
  assert(d.task_hash === digest(cfg.t) && d.catalog_hash === digest(cfg.c) &&
    d.policy_hash === policyHash(cfg.p) && d.budget_config_hash === digest(cfg.b) &&
    d.plan_hash === digest(readFileSync(local(root, taskDirectory() + '/PLAN.md'))) &&
    d.workspace_hash === baseline, 'Continuation inputs changed');
  assert(d.selection_contract === SELECTION_CONTRACT, 'Continuation predates the current selection contract');
  assert(canContinue(d) && d.auto_fallback === true && cfg.p.auto_fallback === true, 'Automatic continuation unavailable');
  assert(Number.isSafeInteger(o.exit) && o.exit !== 0, 'Continuation requires a failed execution');
  assert(o.workspace_unchanged === true && o.workspace_after === baseline && o.report_after === reportHash(root),
    'Workspace or report changed before continuation');
  const technical = o.fallback_safe === true, quota = o.quota_reselect_safe === true;
  assert(technical !== quota, 'Continuation requires exactly one safe failure outcome');
  if (technical) {
    assert(d.billing === 'free' && task.fallbacks === 0, 'Automatic fallback unavailable or already consumed');
    return { run_id: previous, mode: 'technical' };
  }
  assert(d.billing === 'go' && o.quota_failure === 'go' && o.quota_before_work === true &&
    o.complete === true && task.go_reselects === 0, 'Quota reselection unavailable or already consumed');
  return { run_id: previous, mode: 'quota' };
}

// A task estimate cannot itself authorize a repair or skip a package stage.
function previousStage(root, cfg, state, baseline, fallback, claiming, continuation = null, checkpointSource = null) {
  if (!cfg.stage) return;
  const runs = Object.values(state.runs).filter(r => r.decision.package_id === cfg.t.parent && r.decision.run_id !== claiming);
  if (continuation) {
    const failed = state.runs[continuation.run_id];
    assert(failed?.state === 'finished' && failed.decision?.package_id === cfg.t.parent &&
      failed.decision?.stage === cfg.stage && failed.decision?.source_hash === cfg.source &&
      failed.outcome?.workspace_after === baseline && failed.outcome?.report_after === reportHash(root),
      'Missing or stale continuation evidence');
  }
  let source = null;
  if (checkpointSource) {
    source = state.runs[checkpointSource];
    assert(source?.state === 'finished' && source.decision?.package_id === cfg.t.parent &&
      source.decision?.stage === cfg.stage && source.decision?.source_hash === cfg.source &&
      source.outcome?.workspace_after === baseline && source.outcome?.report_after === reportHash(root),
      'Missing or stale checkpoint stage evidence');
    const order = ['dispatch', 'worker', 'review', 'repair', 'recheck'];
    const mine = order.indexOf(cfg.stage);
    for (const r of runs) {
      const other = order.indexOf(r.decision.stage);
      assert(other <= mine, 'Checkpoint cannot resume after later package stages');
      if (other === mine && r.decision.run_id !== checkpointSource) {
        assert(r.decision.admitted_at <= source.decision.admitted_at, 'Checkpoint is not the latest run for its stage');
      }
    }
  }
  if (cfg.stage === 'dispatch') {
    if (continuation) {
      assert(!state.tasks[cfg.t.parent] && runs.length === 1 &&
        runs[0].decision.run_id === continuation.run_id && runs[0].decision.stage === 'dispatch' &&
        runs[0].decision.source_hash === cfg.source, 'Package task ID already used');
    } else if (checkpointSource) {
      assert(!state.tasks[cfg.t.parent] && runs.length === 1 &&
        runs[0].decision.run_id === checkpointSource && runs[0].decision.stage === 'dispatch' &&
        runs[0].decision.source_hash === cfg.source, 'Package task ID already used');
      assert(source.decision.predecessor === null || source.decision.predecessor === undefined,
        'Dispatch checkpoint has unexpected predecessor');
    } else assert(!state.tasks[cfg.t.parent] && !runs.length, 'Package task ID already used');
    return;
  }
  const expected = { worker: 'dispatch', review: 'worker', repair: 'review', recheck: 'repair' }[cfg.stage];
  const prior = runs.filter(r => r.decision.stage === expected).at(-1);
  assert(prior?.state === 'finished' && prior.decision.source_hash === cfg.source &&
    prior.outcome.workspace_after === baseline &&
    (fallback || continuation || checkpointSource || prior.outcome.report_after === reportHash(root)),
    'Missing or stale package evidence');
  if (checkpointSource) {
    assert(source.decision.predecessor === prior.decision.run_id,
      'Checkpoint predecessor does not match current stage evidence');
  }
  const required = { worker: 'READY', repair: 'REPAIR' }[cfg.stage];
  if (required) {
    const file = local(root, `artifacts/opencode/runs/${prior.decision.run_id}/result.json`);
    assert(prior.outcome.exit === 0 && prior.outcome.verdict === required &&
      prior.outcome.result_hash === digest(readFileSync(file)), 'Missing current supervisor authorization');
  } else assert(prior.outcome.exit === 0 || prior.outcome.reviewable_partial, 'Worker did not produce reviewable evidence');
  if (fallback) assert(!runs.some(r => r.decision.fallback_from), 'Package fallback already used');
  return prior.decision.run_id;
}

export function checkpointStage(root, reference) {
  const base = load(root), cp = readCheckpoint(root, reference);
  if (!base.t.supervision) {
    assert(cp.task_id === base.t.task_id, 'Checkpoint does not match the current routed task');
    return 'single';
  }
  const matched = ['dispatch', 'worker', 'review', 'repair', 'recheck']
    .filter(stage => forStage(base, stage).t.task_id === cp.task_id);
  assert(matched.length === 1, 'Checkpoint does not match a current supervised stage');
  return matched[0];
}
export function checkpointRecovery(root, reference) {
  const stage = checkpointStage(root, reference);
  if (stage === 'single') return { stage, source_run_id: readCheckpoint(root, reference).source_run_id,
    advice_run_id: null, prior_report_run_id: null };
  const cfg = forStage(load(root), stage), state = readState(root, cfg.b), baseline = workspaceHash(root);
  const { cp } = verifyCheckpointFor(root, cfg, state, reference, baseline);
  const source = state.runs[cp.source_run_id];
  previousStage(root, cfg, state, baseline, false, null, null, cp.source_run_id);
  let advice = null, priorReport = null;
  if (stage === 'worker' || stage === 'repair') {
    advice = source.decision.predecessor;
    assert(state.runs[advice]?.state === 'finished', 'Checkpoint advisory predecessor is unavailable');
    if (stage === 'repair') priorReport = advice;
  } else if (stage === 'recheck') {
    const repair = state.runs[source.decision.predecessor];
    advice = repair?.decision.predecessor;
    assert(repair?.decision.stage === 'repair' && state.runs[advice]?.decision.stage === 'review',
      'Checkpoint recheck review evidence is unavailable');
  }
  return { stage, source_run_id: cp.source_run_id, advice_run_id: advice, prior_report_run_id: priorReport };
}
export async function admit(root, allowXhigh = false, previous = null, timing = {}) {
  const combinations = normalizeCombinations(timing.combinations);
  timing = { ...timing, combinations };
  const checkpointReference = timing.checkpoint === undefined || timing.checkpoint === '' ? null : timing.checkpoint;
  assert(checkpointReference === null || typeof checkpointReference === 'string' && !previous,
    'Checkpoint resume cannot be combined with fallback continuation');
  const base = load(root);
  let timingStage = timing.stage;
  if (checkpointReference !== null && timingStage === undefined) timingStage = checkpointStage(root, checkpointReference);
  assert(checkpointReference === null || timingStage === undefined || timingStage === 'single' || base.t.supervision,
    'Checkpoint resume does not support unsupervised stage execution');
  const cfg = forStage(base, timingStage, timing.source);
  assert(checkpointReference === null || !process.env.SKILLS_PACKAGE_ID,
    'Checkpoint resume does not support batch package execution');
  const baseline = workspaceHash(root);
  return withFundingWait(root, cfg, null, creditsHash => withCredits(root, cfg.p.credits, shared => transaction(root, cfg.b, async state => {
    assert(creditsHash === null || shared?.hash === creditsHash, 'Shared credits configuration changed while waiting');
    const task = taskState(state, cfg.t.task_id);
    let continuation = null, checkpoint = null;
    if (previous) continuation = continuationFor(root, cfg, state, previous, baseline, task);
    else if (checkpointReference !== null) {
      const verified = verifyCheckpointFor(root, cfg, state, checkpointReference, baseline);
      assert(verified.cp.task_id === cfg.t.task_id, 'Checkpoint does not match the admitted stage');
      assert(Object.values(state.runs).every(r => r.decision.task_id !== cfg.t.task_id || r.state === 'finished'),
        'Task has an unresolved execution');
      checkpoint = { ...verified, prompt: buildCheckpointPrompt(verified.cp, verified.verified) };
    }
    const predecessor = previousStage(root, cfg, state, baseline, continuation?.mode === 'technical', null, continuation,
      checkpoint ? checkpoint.cp.source_run_id : null);
    if (!previous && checkpointReference === null) {
      assert(!Object.values(state.runs).some(r => r.decision.task_id === cfg.t.task_id),
        'Task ID already used; supervisor must explicitly replan with a new task ID');
    }
    if (cfg.shared_pool) {
      assert(shared, 'Missing shared provider pool');
      await Promise.all([shared.refreshCodex(), ...(shared.data.volume.enabled ? [shared.refresh()] : [])]);
    } else if (shared?.data.volume.enabled) await shared.refresh();
    const onlyFree = continuation?.mode === 'quota' || checkpointReference !== null || timing.freeOnly === true;
    const selectionOptions = { ...(continuation?.mode === 'quota' ? { phase: 'fallback' } : {}),
      ...(onlyFree ? { onlyFree: true } : {}), ...(combinations ? { combinations } : {}) };
    const choice = select(cfg, state, allowXhigh, continuation?.mode === 'technical', shared, false, selectionOptions);
    if (!cfg.shared_pool && shared?.data.volume.enabled && choice.entry.billing === 'go') {
      assert(shared.live && !shared.unavailable, `Go usage unavailable (${shared.data.state.last_error?.code}); no start authorized`);
    }
    const e = choice.entry, run_id = randomUUID(), admitted_at = new Date().toISOString();
    const checkpointBinding = checkpoint ? {
      checkpoint_id: checkpoint.cp.checkpoint_id, checkpoint_hash: checkpoint.cp.checkpoint_hash,
      source_run_id: checkpoint.cp.source_run_id, source_model: checkpoint.cp.source_model,
      reference: checkpointReference, hashes: { ...checkpoint.cp.hashes },
      prompt_path: `artifacts/opencode/runs/${run_id}/checkpoint-prompt.txt`,
      prompt_hash: digest(checkpoint.prompt), summary: checkpoint.verified.resume
    } : null;
    if (checkpointBinding) {
      const written = writeCheckpointPrompt(root, run_id, checkpoint.prompt);
      assert(written === checkpointBinding.prompt_path, 'Checkpoint prompt path mismatch');
    }
    const decision = { run_id, task_id: cfg.t.task_id, selection_contract: SELECTION_CONTRACT,
      ...(combinations ? { combination_hash: digest(combinations) } : {}),
      ...(cfg.workflow_scope ? { workflow_scope: cfg.workflow_scope } : {}),
      ...(cfg.stage ? { stage: cfg.stage, package_id: cfg.t.parent, source_hash: cfg.source, predecessor: predecessor ?? null } : {}),
      ...(cfg.t.supervisor ? { report_hash: reportHash(root) } : {}),
      model: e.model, variant: e.variant, variant_hash: e.variant_hash,
      catalog_revision: cfg.c.revision, catalog_hash: digest(cfg.c), policy_hash: policyHash(cfg.p), task_hash: digest(cfg.t),
      budget_config_hash: digest(cfg.b), plan_hash: digest(readFileSync(local(root, taskDirectory() + '/PLAN.md'))), workspace_hash: baseline,
      phase: choice.phase, billing: e.billing, reservation: choice.reservation, budget: choice.budget,
      auto_fallback: cfg.p.auto_fallback,
      eligibility: { ...(cfg.p.first ? { first: cfg.p.first } : {}), fit_adjusted_cost: choice.fit_adjusted_cost ?? null, go_headroom_percent: choice.go_headroom,
        go_rolling_headroom_percent: choice.go_rolling_headroom,
        ...(choice.go_rolling_quota ? { go_rolling_quota: choice.go_rolling_quota } : {}),
        qualification: choice.qualification, required: choice.required, threshold: choice.threshold, assessments: Object.fromEntries(choice.required.map(k => [k, e.assessment[k]])),
        task_features: { operations: cfg.t.operations, complexity: cfg.t.complexity, risk: cfg.t.risk, validation: cfg.t.validation,
          context_tokens: cfg.t.context_tokens, output_tokens: cfg.t.output_tokens, estimated_tokens: cfg.t.estimated_tokens },
        context: e.context, cost_basis: choice.cost_basis, expected_credits_per_success: choice.expected },
      fallback_from: continuation?.mode === 'technical' ? previous : null,
      quota_reselect_from: continuation?.mode === 'quota' ? previous : null,
      ...(checkpointBinding ? { checkpoint: checkpointBinding } : {}),
      admitted_at };
    if (shared) { decision.shared_credits = choice.shared_credits; shared.reserve(decision); }
    const decisionHash = digest(decision);
    state.runs[run_id] = { decision, decision_hash: decisionHash, entry: e, cli_version: cfg.c.source.cli_version, state: 'admitted' };
    task.active = run_id;
    if (continuation) {
      if (continuation.mode === 'technical') task.fallbacks++;
      else task.go_reselects++;
    }
    if (checkpointBinding) {
      state.checkpoints[checkpoint.cp.checkpoint_hash] = { checkpoint_id: checkpoint.cp.checkpoint_id,
        task_id: cfg.t.task_id, source_run_id: checkpoint.cp.source_run_id, run_id, decision_hash: decisionHash, admitted_at };
    }
    state.tasks[cfg.t.task_id] = task;
    return decision;
  }), timing.funding), timing);
}
export async function claim(root, id, timing = {}) {
  const combinations = normalizeCombinations(timing.combinations);
  timing = { ...timing, combinations };
  const cfg = forStage(load(root), timing.stage, timing.source);
  let blocked = null;
  const result = await withFundingWait(root, cfg, id, creditsHash => withCredits(root, cfg.p.credits, shared => transaction(root, cfg.b, async s => {
    assert(creditsHash === null || shared?.hash === creditsHash, 'Shared credits configuration changed while waiting');
    const r = s.runs[id]; assert(r?.state === 'admitted' && s.tasks[r.decision.task_id]?.active === id, 'Start permission already used or unavailable');
    assert(r.decision.selection_contract === SELECTION_CONTRACT, 'Start predates the current selection contract; reassess admission');
    assert(r.decision.combination_hash === (combinations ? digest(combinations) : undefined),
      'Host availability changed or missing; reassess admission');
    assert(r.decision.task_hash === digest(cfg.t) && r.decision.catalog_hash === digest(cfg.c) && r.decision.policy_hash === policyHash(cfg.p) && r.decision.budget_config_hash === digest(cfg.b), 'Start inputs changed');
    const continuation = continuationOf(r.decision);
    const hasCheckpoint = Object.hasOwn(r.decision, 'checkpoint');
    if (hasCheckpoint) {
      assert(!continuation && r.decision.billing === 'free',
        'Checkpoint resume requires an uncontinued qualified Free route');
      verifyCheckpointBinding(root, cfg, s, r);
    }
    if (cfg.stage) previousStage(root, cfg, s, r.decision.workspace_hash, continuation?.mode === 'technical', id, continuation,
      hasCheckpoint && r.decision.checkpoint ? r.decision.checkpoint.source_run_id : null);
    if (cfg.t.supervisor) assert(r.decision.report_hash === reportHash(root), 'Report changed after admission');
    assert(r.decision.workspace_hash === workspaceHash(root), 'Workspace changed after admission');
    assert(r.decision.plan_hash === digest(readFileSync(local(root, taskDirectory() + '/PLAN.md'))), 'Plan changed after admission');
    const withoutThisReservation = { ...s, runs: { ...s.runs } }; delete withoutThisReservation.runs[id];
    let gateError = null;
    try {
      r.start_budget = checkBudget(withoutThisReservation, cfg.b, r.decision.reservation, r.decision.phase, r.decision);
    } catch (e) { gateError = e; }
    assert(!!shared === !!r.decision.shared_credits, 'Shared credit binding changed after admission');
    if (shared) {
      assert(r.decision.shared_credits.config_hash === shared.hash, 'Shared credit configuration changed after admission');
      // Refresh account windows before every real start, including Free runs.
      // A failed refresh gates Go funding; Free work still needs no Go capacity.
      await Promise.all([...(shared.data.volume.enabled ? [shared.refresh()] : []), ...(cfg.shared_pool ? [shared.refreshCodex()] : [])]);
      if (!gateError) {
        try {
          r.start_shared_credits = shared.check({ model: r.decision.model, billing: r.decision.billing },
            r.decision.reservation, r.decision.phase, id);
        } catch (e) { gateError = e; }
      }
      if (!gateError && r.decision.billing !== 'free') {
        const quota = typeof shared.rollingQuota === 'function' ? shared.rollingQuota(r.decision.phase, id) : null;
        const legacy = quota === null && typeof shared.rollingQuota !== 'function'
          ? shared.goHeadroom?.(r.decision.phase) ?? null : null;
        const rollingHeadroom = quota !== null ? quota.headroom : legacy;
        if (rollingHeadroom !== null && rollingHeadroom <= GO_PREFERENCE_THRESHOLD) {
          gateError = Object.assign(Error('Go rolling headroom at or below 10%; qualified Free reselection or pause required'),
            { safe: true, code: 'credits_paused', blocking_windows: ['rolling'] });
        }
      }
    }
    if (gateError) {
      // The route was admitted under earlier observations, but no start may
      // consume stale Go/paid quota. Release only this still-admitted
      // reservation atomically so the caller can reselect a qualified Free
      // route or pause without consuming the task/fallback/checkpoint slots.
      delete s.runs[id];
      s.tasks[r.decision.task_id].active = null;
      if (r.decision.fallback_from && s.tasks[r.decision.task_id].fallbacks > 0) s.tasks[r.decision.task_id].fallbacks--;
      if (r.decision.quota_reselect_from && s.tasks[r.decision.task_id].go_reselects > 0) s.tasks[r.decision.task_id].go_reselects--;
      if (hasCheckpoint && r.decision.checkpoint?.checkpoint_hash) {
        const entry = s.checkpoints?.[r.decision.checkpoint.checkpoint_hash];
        if (entry?.run_id === id) delete s.checkpoints[r.decision.checkpoint.checkpoint_hash];
      }
      if (shared) shared.release(r.decision);
      blocked = { error: gateError, billing: r.decision.billing, phase: r.decision.phase };
      return null;
    }
    if (shared) {
      shared.claim(r.decision, r.start_shared_credits);
      if (cfg.shared_pool) r.host_mode = hostMode(shared.data.state.codex);
    }
    r.started_at = new Date().toISOString();
    r.state = 'started'; return r.host_mode ? { ...r.decision, host_mode: r.host_mode } : r.decision;
  }), timing.funding), timing);
  if (blocked) {
    const e = blocked.error;
    const reason = e.safe === true ? e.message : 'Quota re-evaluation failed';
    throw Object.assign(Error(`Start paused; admission released for qualified Free reselection (${reason})`), {
      safe: true, code: 'credits_reselect', released: true, free_only: true,
      billing: blocked.billing, phase: blocked.phase,
      blocking_windows: e.blocking_windows ?? null, wait_for_reset: e.wait_for_reset === true,
      retry_at: e.retry_at ?? null
    });
  }
  return result;
}
export async function finish(root, id, exit, t3 = null) {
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
    if (t3 !== null) {
      object(t3, ['taskId', 'childRunId', 'summary']);
      assert(r.t3?.status === 'host-bound' && r.t3.host?.taskId === t3.taskId &&
        r.t3.host?.childRunId === t3.childRunId, 'T3 host result does not match the bound execution');
    }
    const directory = local(root, `artifacts/opencode/runs/${id}`);
    const usage = collectUsage(join(directory, 'events.jsonl'), r.entry, r.cli_version);
    const supervisor = Object.hasOwn(r.decision, 'report_hash');
    const workspace = workspaceHash(root), report_after = reportHash(root);
    const unchanged = r.decision.workspace_hash === workspace && existsSync(local(root, taskDirectory() + '/PLAN.md')) &&
      r.decision.plan_hash === digest(readFileSync(local(root, taskDirectory() + '/PLAN.md'))) && (!supervisor || r.decision.report_hash === report_after);
    const report = local(root, taskDirectory() + '/IMPLEMENTATION_REPORT.md');
    const placeholder = join(directory, 'placeholder.md');
    const reportUnchanged = existsSync(report) && existsSync(placeholder) && readFileSync(report).equals(readFileSync(placeholder));
    const reportSafe = supervisor ? unchanged : reportUnchanged;
    const task = s.tasks[r.decision.task_id];
    const retry = exit !== 0 && canContinue(r.decision) && r.decision.auto_fallback === true;
    const outcome = { ...usage, exit, workspace_unchanged: unchanged,
      workspace_after: workspace, report_after,
      ...(r.host_mode ? { host_mode: r.host_mode } : {}),
      ...(supervisor && !unchanged ? { supervisor_violation: true } : {}),
      ...(r.start_shared_credits ? { shared_credits_start: r.start_shared_credits } : {}),
      fallback_safe: retry && usage.before_work === true && unchanged === true && reportSafe === true &&
        r.decision.billing === 'free',
      quota_reselect_safe: retry && r.decision.selection_contract === SELECTION_CONTRACT &&
        r.decision.billing === 'go' &&
        usage.quota_failure === 'go' && usage.quota_before_work === true && usage.complete === true &&
        unchanged === true && reportSafe === true && task?.go_reselects === 0,
      finished_at: new Date().toISOString() };
    if (t3 === null && identifyRuntime(r.cli_version).candidate && (!usage.complete || usage.usage.tokens === null || usage.error)) {
      outcome.verdict = 'INVALID';
      outcome.fallback_safe = false;
      outcome.quota_reselect_safe = false;
    } else if (r.decision.stage) {
      if (supervisor && unchanged && exit === 0) {
        let result = t3 === null ? supervisorResult(r.decision.stage, join(directory, 'events.jsonl'))
          : supervisorResultText(r.decision.stage, t3.summary);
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
    const [command, rootArg, value, previous, stage, source, checkpoint, freeOnly] = process.argv.slice(2), root = realpathSync(rootArg);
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
      const d = await admit(root, value === 'true', previous || null,
        { stage, source, checkpoint: checkpoint === undefined || checkpoint === '' ? undefined : checkpoint,
          freeOnly: freeOnly === 'true' });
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
        outcome.verdict ?? (outcome.quota_reselect_safe ? 'safe-go-quota-free-reselection' :
          outcome.fallback_safe ? 'safe-technical-free-failure' : 'no-fallback'));
    }
    else if (command === 'checkpoint-stage') {
      console.log(checkpointStage(root, value));
    }
    else if (command === 'checkpoint-recovery') {
      const recovery = checkpointRecovery(root, value);
      console.log([recovery.stage, recovery.source_run_id, recovery.advice_run_id ?? '-', recovery.prior_report_run_id ?? '-'].join('\n'));
    }
    else throw Error('Unknown router operation');
  } catch (e) {
    console.error(`Router: ${e.safe ? e.message : 'invalid configuration or local state; inspect privately'}`);
    process.exitCode = e.code === 'credits_reselect' ? 76 : 75;
  }
}
