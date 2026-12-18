import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { assert, digest, integer, json, local, object, text } from './routing-schema.mjs';
import { atomicJSON, withLock } from './budget.mjs';

const file = 'artifacts/opencode/host-usage.json';
const rows = root => existsSync(local(root, file)) ? json(root, file) : [];
export function hostMode(snapshot, now = Date.now()) {
  if (snapshot?.status !== 'ok') return 'unknown';
  const bucket = snapshot.buckets.find(b => b.id === 'codex');
  const current = [bucket?.primary, bucket?.secondary].filter(w => w && Date.parse(w.resets_at) > now);
  if (!current.length) return 'unknown';
  return current.some(w => w.remaining_percent < 10) ? 'compact' : 'normal';
}

export function compare(root, scope) {
  const values = rows(root).filter(r => r.scope === scope);
  const stats = workflow => {
    const group = values.filter(r => r.workflow === workflow);
    const accepted = group.filter(r => r.accepted).length;
    const tokens = group.reduce((n,r) => n + r.tokens, 0);
    return { attempts: group.length, accepted, tokens, per_acceptance: accepted ? tokens / accepted : null };
  };
  const B = stats('B'), C = stats('C');
  const comparable = B.accepted > 0 && C.accepted > 0;
  const preferB = comparable && B.per_acceptance < C.per_acceptance && B.accepted * C.attempts >= C.accepted * B.attempts;
  return { B, C, difference_B_minus_C: comparable ? B.per_acceptance - C.per_acceptance : null, preferred: preferB ? 'B' : 'C' };
}

export async function record(root, input) {
  object(input, ['run_id','usage_id','tokens','accepted']);
  assert(text(input.usage_id) && text(input.run_id) && integer(input.tokens) && input.tokens > 0 && typeof input.accepted === 'boolean', 'Invalid attributed host result');
  const run = json(root,'artifacts/opencode/budget/state.json').runs[input.run_id];
  assert(run?.state === 'finished' && run.decision_hash === digest(run.decision) && run.decision.run_id === input.run_id, 'Unknown or unsettled run');
  const { stage, workflow_scope: scope, package_id, task_id } = run.decision;
  assert(scope && !run.outcome.fallback_safe && (!stage || ['review','recheck'].includes(stage)) &&
    run.outcome.verdict !== 'REPAIR', 'Requires final individual package outcome with host binding');
  assert(!input.accepted || (run.outcome.exit === 0 && (!stage || run.outcome.verdict === 'ACCEPT' && !run.outcome.supervisor_violation)), 'Cannot accept failed work');
  const row = { scope, workflow: stage ? 'C' : 'B', evidence: digest(input.usage_id), task: digest(package_id ?? task_id),
    tokens: input.tokens, accepted: input.accepted };
  return withLock(local(root,file + '.lock'), () => {
    const all = rows(root);
    assert(!all.some(r => r.evidence === row.evidence || r.task === row.task), 'Duplicate host evidence or package');
    atomicJSON(local(root,file), [...all, row]);
    return compare(root, scope);
  });
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assert(process.argv.length === 2, 'Pass one attributed result on stdin');
    console.log(JSON.stringify(await record(process.cwd(), JSON.parse(readFileSync(0,'utf8')))));
  } catch (e) { console.error(e.safe ? e.message : 'Invalid or missing local evidence'); process.exitCode = 65; }
}
