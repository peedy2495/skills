import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { assert, digest, local, object, SELECTION_CONTRACT, text } from './routing-schema.mjs';

// A reviewed partial checkpoint is an immutable statement of what already
// happened plus explicit approval and revalidation. It never authorizes
// replaying completed tasks and never classifies free-form failure text.
export const CHECKPOINT_SCHEMA_VERSION = 1;
const hashPattern = /^[a-f0-9]{64}$/;
const instant = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(s) && Number.isFinite(Date.parse(s));
const modelPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./:-]+$/;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;
const errorPattern = /^provider\.(?:rate-limit|internal|transport|go-limit|free-limit|quota|budget-limit|model-budget-limit|auth|no-route|timeout|invalid-request|invalid-output|unsupported-operation|content-filter|unknown)$/;
const checkStatuses = ['passed', 'failed', 'skipped', 'unknown'];
const hashKeys = ['input', 'workspace', 'plan', 'task', 'catalog', 'policy', 'budget'];
const fail = (message, code) => { throw Object.assign(Error(message), { safe: true, code }); };

function list(value, name, { allowEmpty = true } = {}) {
  assert(Array.isArray(value) && (allowEmpty || value.length > 0), `Invalid checkpoint ${name}`);
  assert(value.length <= 1000, `Checkpoint ${name} exceeds supported size`);
  assert(value.every(v => typeof v === 'string' && v.length > 0 && v.length <= 500 && !/[\r\n\0]/.test(v)), `Invalid checkpoint ${name}`);
  assert(new Set(value).size === value.length, `Duplicate checkpoint ${name}`);
  return [...value];
}

function safePath(value) {
  assert(typeof value === 'string' && value.length > 0 && value.length <= 500 && !/[\r\n\0]/.test(value), 'Invalid checkpoint ownership path');
  assert(!isAbsolute(value) && !value.includes('\\'), 'Checkpoint ownership path must be relative');
  const normalized = relative('.', resolve('.', value));
  assert(normalized === value && normalized !== '..' && !normalized.startsWith('../') && normalized !== '.', 'Checkpoint ownership path escapes project');
  return value;
}

// Build the canonical approved payload. Insertion order is fixed so independent
// JSON serializers produce the same checkpoint hash.
export function checkpointPayload(cp) {
  object(cp, ['schema_version', 'checkpoint_id', 'task_id', 'source_run_id', 'source_model', 'hashes',
    'outcome', 'completed_tasks', 'remaining_tasks', 'uncertain_effects', 'ownership'],
    ['checkpoint_hash', 'approval', 'revalidation']);
  const h = cp.hashes, o = cp.outcome, own = cp.ownership;
  object(h, hashKeys);
  object(o, ['status', 'known_checks'], ['error_type']);
  object(own, ['repository_hash', 'owner'], ['paths']);
  const outcome = {
    status: o.status,
    error_type: o.error_type ?? null,
    known_checks: (o.known_checks ?? []).map(check => {
      object(check, ['name', 'status', 'evidence']);
      return { name: check.name, status: check.status, evidence: check.evidence };
    })
  };
  return {
    schema_version: cp.schema_version,
    checkpoint_id: cp.checkpoint_id,
    task_id: cp.task_id,
    source_run_id: cp.source_run_id,
    source_model: cp.source_model,
    hashes: Object.fromEntries(hashKeys.map(k => [k, h[k]])),
    outcome,
    completed_tasks: [...(cp.completed_tasks ?? [])],
    remaining_tasks: [...(cp.remaining_tasks ?? [])],
    uncertain_effects: [...(cp.uncertain_effects ?? [])],
    ownership: { repository_hash: own.repository_hash, owner: own.owner, paths: [...(own.paths ?? [])] }
  };
}

export function checkpointHash(cp) {
  return digest(checkpointPayload(cp));
}

function validatePayload(payload) {
  const { hashes: h, outcome: o, ownership: own } = payload;
  assert(payload.schema_version === CHECKPOINT_SCHEMA_VERSION, 'Unsupported checkpoint schema');
  assert(typeof payload.checkpoint_id === 'string' && idPattern.test(payload.checkpoint_id), 'Invalid checkpoint ID');
  assert(typeof payload.task_id === 'string' && text(payload.task_id), 'Invalid checkpoint task ID');
  assert(typeof payload.source_run_id === 'string' && idPattern.test(payload.source_run_id), 'Invalid checkpoint source run ID');
  assert(typeof payload.source_model === 'string' && modelPattern.test(payload.source_model), 'Invalid checkpoint source model');
  for (const k of hashKeys) assert(typeof h[k] === 'string' && hashPattern.test(h[k]), `Invalid checkpoint ${k} hash`);
  assert(o.status === 'PARTIAL', 'Checkpoint outcome must record PARTIAL work');
  assert(o.error_type === null || (typeof o.error_type === 'string' && errorPattern.test(o.error_type)), 'Checkpoint error type must be structured catalog/provider type');
  assert(Array.isArray(o.known_checks) && o.known_checks.length <= 100, 'Invalid checkpoint known checks');
  const checkNames = new Set();
  for (const check of o.known_checks) {
    assert(text(check.name) && check.name.length <= 100 && !checkNames.has(check.name), 'Invalid or duplicate checkpoint check name');
    assert(checkStatuses.includes(check.status), 'Invalid checkpoint check status');
    assert(text(check.evidence), 'Checkpoint checks require bounded evidence');
    checkNames.add(check.name);
  }
  assert(Array.isArray(payload.completed_tasks) && payload.completed_tasks.length > 0, 'Checkpoint requires completed tasks');
  assert(Array.isArray(payload.remaining_tasks) && payload.remaining_tasks.length > 0, 'Checkpoint requires remaining tasks');
  list(payload.completed_tasks, 'completed tasks', { allowEmpty: false });
  list(payload.remaining_tasks, 'remaining tasks', { allowEmpty: false });
  assert(!payload.completed_tasks.some(t => payload.remaining_tasks.includes(t)), 'Completed and remaining tasks may not overlap');
  list(payload.uncertain_effects, 'uncertain effects');
  assert(typeof own.repository_hash === 'string' && hashPattern.test(own.repository_hash), 'Invalid checkpoint repository ownership');
  assert(text(own.owner), 'Checkpoint requires a named owner');
  assert(Array.isArray(own.paths) && own.paths.length <= 1000, 'Invalid checkpoint ownership paths');
  const paths = own.paths.map(safePath);
  assert(new Set(paths).size === paths.length, 'Duplicate checkpoint ownership path');
}

export function validateCheckpoint(cp) {
  object(cp, ['schema_version', 'checkpoint_id', 'task_id', 'source_run_id', 'source_model', 'hashes',
    'outcome', 'completed_tasks', 'remaining_tasks', 'uncertain_effects', 'ownership',
    'checkpoint_hash', 'approval', 'revalidation']);
  const payload = checkpointPayload(cp);
  validatePayload(payload);
  const hash = digest(payload);
  assert(cp.checkpoint_hash === hash, 'Checkpoint hash does not match approved content');
  object(cp.approval, ['status', 'reviewer', 'approved_at', 'checkpoint_hash']);
  assert(cp.approval.status === 'approved' && text(cp.approval.reviewer) && cp.approval.reviewer.length <= 100, 'Checkpoint requires explicit approval');
  assert(instant(cp.approval.approved_at), 'Invalid checkpoint approval timestamp');
  assert(cp.approval.checkpoint_hash === hash, 'Checkpoint approval binds different content');
  object(cp.revalidation, ['status', 'verified_at', 'checkpoint_hash', 'input_hash', 'workspace_hash']);
  assert(cp.revalidation.status === 'verified', 'Checkpoint requires completed revalidation');
  assert(instant(cp.revalidation.verified_at) && Date.parse(cp.revalidation.verified_at) >= Date.parse(cp.approval.approved_at), 'Checkpoint revalidation must follow approval');
  assert(cp.revalidation.checkpoint_hash === hash && cp.revalidation.input_hash === payload.hashes.input &&
    cp.revalidation.workspace_hash === payload.hashes.workspace, 'Checkpoint revalidation binds different inputs');
  return { payload, hash };
}

// Authors construct the immutable payload, obtain review, then seal approval and
// revalidation together. A changed payload/hash invalidates both records.
export function sealCheckpoint(cp, { reviewer, approved_at, verified_at = approved_at } = {}) {
  const payload = checkpointPayload(cp);
  validatePayload(payload);
  assert(text(reviewer) && reviewer.length <= 100, 'Checkpoint approval requires a named reviewer');
  assert(instant(approved_at) && instant(verified_at) && Date.parse(verified_at) >= Date.parse(approved_at), 'Invalid checkpoint approval or revalidation timestamp');
  const hash = digest(payload);
  const sealed = {
    ...payload,
    checkpoint_hash: hash,
    approval: { status: 'approved', reviewer, approved_at, checkpoint_hash: hash },
    revalidation: { status: 'verified', verified_at, checkpoint_hash: hash,
      input_hash: payload.hashes.input, workspace_hash: payload.hashes.workspace }
  };
  validateCheckpoint(sealed);
  return sealed;
}

export function revalidateCheckpoint(cp, verified_at) {
  const { payload, hash } = validateCheckpoint(cp);
  assert(instant(verified_at) && Date.parse(verified_at) >= Date.parse(cp.revalidation.verified_at), 'Invalid checkpoint revalidation timestamp');
  const next = {
    ...payload,
    checkpoint_hash: hash,
    approval: { ...cp.approval },
    revalidation: { status: 'verified', verified_at, checkpoint_hash: hash,
      input_hash: payload.hashes.input, workspace_hash: payload.hashes.workspace }
  };
  validateCheckpoint(next);
  return next;
}

export function verifyCheckpoint(cp, context) {
  let validated;
  try { validated = validateCheckpoint(cp); }
  catch (e) { throw Object.assign(Error(e.safe ? e.message : 'Invalid checkpoint contract'), { safe: true, code: 'checkpoint_invalid' }); }
  const { payload, hash } = validated;
  try {
    object(context, ['repository_hash', 'task_id', 'hashes'], ['consumed', 'prior']);
    object(context.hashes, hashKeys);
  } catch { fail('Invalid checkpoint verification context', 'checkpoint_invalid'); }
  if (payload.uncertain_effects.length > 0) fail('Checkpoint records uncertain effects; pause for explicit reconciliation', 'checkpoint_uncertain');
  if (context.repository_hash !== payload.ownership.repository_hash) fail('Checkpoint belongs to another repository/workspace owner', 'checkpoint_unmatched');
  if (context.task_id !== payload.task_id) fail('Checkpoint task does not match the admitted task', 'checkpoint_unmatched');
  for (const k of hashKeys) {
    if (context.hashes[k] !== payload.hashes[k]) fail(`Checkpoint ${k} hash no longer matches current inputs/workspace`, 'checkpoint_unmatched');
  }
  const consumed = context.consumed ?? [];
  if (!Array.isArray(consumed) || !consumed.every(v => typeof v === 'string') || new Set(consumed).size !== consumed.length) fail('Invalid checkpoint consumption ledger', 'checkpoint_invalid');
  if (consumed.includes(hash) || consumed.includes(payload.checkpoint_id)) fail('Checkpoint already resumed; duplicate work denied', 'checkpoint_replayed');
  if (context.prior !== undefined) {
    const prior = context.prior;
    if (!prior || prior.state !== 'finished' || !prior.outcome) fail('Checkpoint source run is missing or unresolved', 'checkpoint_unmatched');
    if (prior.decision?.task_id !== payload.task_id || prior.decision?.run_id !== payload.source_run_id ||
      prior.decision?.model !== payload.source_model) fail('Checkpoint source run identity mismatch', 'checkpoint_unmatched');
    if (!Number.isSafeInteger(prior.outcome.exit) || prior.outcome.exit === 0) fail('Checkpoint cannot resume a successful or unknown source run', 'checkpoint_unmatched');
    const priorType = prior.outcome.error_type ?? null;
    if (priorType !== payload.outcome.error_type) fail('Checkpoint structured failure type differs from source outcome', 'checkpoint_unmatched');
    if (prior.outcome.complete !== true) fail('Checkpoint source run lacks complete structured evidence', 'checkpoint_unmatched');
    if (prior.decision?.selection_contract !== SELECTION_CONTRACT) fail('Checkpoint source run predates the current selection contract', 'checkpoint_unmatched');
  }
  return {
    ok: true, checkpoint_id: payload.checkpoint_id, checkpoint_hash: hash,
    resume: {
      task_id: payload.task_id, source_run_id: payload.source_run_id, source_model: payload.source_model,
      completed_tasks: [...payload.completed_tasks], remaining_tasks: [...payload.remaining_tasks],
      known_checks: payload.outcome.known_checks.map(c => ({ ...c })),
      hashes: { ...payload.hashes }, ownership: { owner: payload.ownership.owner, paths: [...payload.ownership.paths] },
      approval: { reviewer: cp.approval.reviewer, approved_at: cp.approval.approved_at },
      revalidation: { verified_at: cp.revalidation.verified_at }
    }
  };
}

export function readCheckpoint(root, reference) {
  try {
    assert(typeof reference === 'string' && reference.length > 0 && reference.length <= 500 && !/[\r\n\0]/.test(reference), 'Checkpoint path required');
    const path = local(root, reference);
    assert(existsSync(path), 'Checkpoint file missing');
    const info = lstatSync(path);
    assert(info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.size > 0 && info.size <= 1024 * 1024, 'Checkpoint must be one bounded local file');
    const cp = JSON.parse(readFileSync(path, 'utf8'));
    validateCheckpoint(cp);
    return cp;
  } catch (e) {
    throw Object.assign(Error(e.safe ? e.message : 'Invalid checkpoint file or contract'), { safe: true, code: 'checkpoint_invalid' });
  }
}
