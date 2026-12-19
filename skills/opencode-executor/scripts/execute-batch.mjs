import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, digest, json, local, object, taskDirectory } from './routing-schema.mjs';

function ordered(packages) {
  assert(Array.isArray(packages) && packages.length, 'Empty package list');
  const pending = new Map(), done = new Set();
  for (const p of packages) {
    object(p, ['id', 'after']);
    assert(typeof p.id === 'string' && p.id && !pending.has(p.id) && Array.isArray(p.after) &&
      new Set(p.after).size === p.after.length, 'Invalid or duplicate package');
    taskDirectory(p.id);
    pending.set(p.id, p);
  }
  while (pending.size) {
    const next = [...pending.values()].find(p => p.after.every(id => done.has(id)));
    assert(next, 'Unknown or cyclic package dependency');
    pending.delete(next.id); done.add(next.id);
  }
  return [...done];
}

const [root, check, xhigh] = process.argv.slice(2);
const runner = fileURLToPath(new URL('execute-plan.sh', import.meta.url));
const manifest = '.agents/executor-batch.json';
let lease;
try {
  assert(!process.env.SKILLS_EXECUTOR_ACTIVE, 'Nested executor invocation denied.');
  assert(!process.env.SKILLS_PACKAGE_ID && ['true','false'].includes(check) && ['true','false'].includes(xhigh), 'Invalid batch invocation');
  const data = json(root, manifest);
  object(data, ['schema_version','packages']);
  assert(data.schema_version === 1, 'Invalid batch version');
  const ids = ordered(data.packages);
  const files = [manifest, '.agents/executor.json', ...ids.flatMap(id => ['PLAN.md','executor-task.json'].map(f => join(taskDirectory(id), f)))];
  const stamp = file => {
    const path = local(root, file);
    assert(realpathSync(path) === path && lstatSync(path).isFile(), 'Package inputs must be local files');
    return digest(readFileSync(path));
  };
  const expected = new Map(files.map(f => [f, stamp(f)]));
  for (const id of ids) {
    const report = local(root, taskDirectory(id) + '/IMPLEMENTATION_REPORT.md');
    if (existsSync(report)) assert(lstatSync(report).isFile() && lstatSync(report).nlink === 1, 'Unsafe package report');
    else assert(!lstatSync(report, { throwIfNoEntry: false }), 'Dangling package report');
  }
  const lock = local(root, 'artifacts/opencode/workspace.lock');
  const token = randomUUID();
  function run(id, preview) {
    const res = spawnSync('bash', [runner, '--project', root, ...(preview ? ['--check'] : []), ...(xhigh === 'true' ? ['--allow-xhigh'] : [])],
      { cwd: root, env: { ...process.env, SKILLS_PACKAGE_ID: id, SKILLS_BATCH_LEASE: token,
        SKILLS_PREREQUISITES: data.packages.find(p => p.id === id).after.map(k => taskDirectory(k) + '/IMPLEMENTATION_REPORT.md').join(' ') },
        stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
    assert(res.status === 0, 'Package stopped: ' + id);
    if (!preview) {
      const match = res.stdout.match(/state=completed stage=(?:review|recheck) summary=(.+) report=/);
      assert(match, 'Missing package acceptance');
      return match[1];
    }
  }
  for (const id of ids) run(id, true);
  if (check === 'true') console.log('Batch preflight OK. No inference or report writes.');
  else {
    mkdirSync(local(root, 'artifacts/opencode'), { recursive: true, mode: 0o700 });
    mkdirSync(lock, { mode: 0o700 });
    mkdirSync(join(lock, token)); lease = join(lock, token);
    const results = [];
    for (const id of ids) {
      assert([...expected].every(([file, hash]) => stamp(file) === hash), 'Batch inputs changed. Reassess remaining work.');
      const summary = run(id, false);
      const plan = join(taskDirectory(id), 'PLAN.md');
      expected.set(plan, stamp(plan));
      const report = join(taskDirectory(id), 'IMPLEMENTATION_REPORT.md');
      expected.set(report, stamp(report));
      results.push({ id, summary, report });
    }
    assert([...expected].every(([file, hash]) => stamp(file) === hash), 'Batch evidence changed');
    console.log(JSON.stringify({ state: 'ready_for_gpt_acceptance', packages: results }));
  }
} catch (e) {
  console.error(e.safe ? e.message : 'Batch unavailable. Inspect local inputs and workspace lock.');
  process.exitCode = 75;
} finally {
  // Interrupted child starts retain their nested lock and the outer lease.
  if (lease && !existsSync(join(lease, 'current'))) {
    rmdirSync(lease); rmdirSync(resolve(lease, '..'));
  }
}
