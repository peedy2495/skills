import { lstatSync, realpathSync, readFileSync, mkdirSync, appendFileSync, writeSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { atomicJSON } from '../skills/opencode-executor/scripts/budget.mjs';

export const discoveryPath = '.agents/coding-tools.json';
export const discoveryIgnores = ['/' + discoveryPath, '/' + discoveryPath + '.*'];
export const toolSources = {
  t3code: 'https://github.com/pingdotgg/t3code',
  herdr: 'https://github.com/herdrdev/herdr',
  'herdr-triggers': 'https://github.com/cantona/herdr-triggers',
  'agenthook-danielbbarcelos': 'https://github.com/danielbbarcelos/agenthook',
  'agenthook-skyfallsin': 'https://github.com/skyfallsin/agenthook',
  'adnanh-webhook': 'https://github.com/adnanh/webhook',
  'node-red': 'https://nodered.org/docs/user-guide/projects/',
  opencode: 'https://opencode.ai/docs/',
  codex: 'https://github.com/openai/codex',
  'claude-code': 'https://code.claude.com/docs/en/overview',
};
const inputs = ['.agents/executor.json', 'package.json', 'pyproject.toml', 'go.mod', 'Cargo.toml',
  'compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml',
  'opencode.json', 'opencode.jsonc', '.mcp.json', '.herdr/triggers.toml', '.herdr/triggers.json',
  '.node-red/package.json', 'agenthook.yaml', 'agenthook.yml', 'agenthook.json'];
const hash = value => createHash('sha256').update(value).digest('hex');
const assert = (condition, message) => { if (!condition) throw Object.assign(Error(message), { safe: true }); };
const info = path => { try { return lstatSync(path); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
export function validateRuntimes(values) {
  assert(Array.isArray(values) && values.every(id => Object.hasOwn(toolSources, id)), 'Unknown coding-tool ID; use a documented registry ID');
}
function safeLocal(root, name) {
  const parts = name.split('/'); let path = root;
  for (const part of parts) {
    assert(part && part !== '.' && part !== '..' && !part.includes('\\'), 'Invalid project-relative path');
    path = join(path, part); const s = info(path);
    assert(!s || !s.isSymbolicLink(), 'Discovery paths must not be symbolic links');
  }
  return path;
}
function assertFile(path) {
  const s = info(path); assert(!s || s.isFile() && !s.isSymbolicLink() && s.nlink === 1 && s.size <= 262144, 'Discovery state must be a bounded local file');
}
function scan(root) {
  const texts = new Map(), evidence = [];
  for (const path of inputs) {
    let file;
    try { file = safeLocal(root, path); } catch { evidence.push({ path, state: 'skipped' }); continue; }
    const s = info(file);
    if (!s) { evidence.push({ path, state: 'missing' }); continue; }
    if (!s.isFile() || s.nlink !== 1 || s.size > 1048576) { evidence.push({ path, state: 'skipped' }); continue; }
    const text = readFileSync(file, 'utf8'); texts.set(path, text); evidence.push({ path, state: 'file', sha256: hash(text) });
  }
  return { texts, evidence, digest: hash(JSON.stringify(evidence)) };
}
function validate(profile) {
  const keys = (value, allowed) => assert(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => allowed.includes(key)), 'Unexpected discovery fields; keep credentials and machine state out of the profile');
  keys(profile, ['schema_version', 'catalog_revision', 'scope', 'discovered_at', 'input_fingerprint', 'inputs', 'tools', 'preferred_transport']);
  assert(profile && profile.schema_version === 1 && profile.catalog_revision === 1 && profile.scope === 'project', 'Unsupported discovery profile; inspect before refreshing');
  assert(typeof profile.discovered_at === 'string' && Number.isFinite(Date.parse(profile.discovered_at)), 'Invalid discovery timestamp');
  assert(profile.tools && Object.keys(profile.tools).length === Object.keys(toolSources).length, 'Invalid discovery tools');
  for (const [id, source] of Object.entries(toolSources)) {
    const tool = profile.tools[id];
    keys(tool, ['usage', 'source', 'evidence']);
    assert(tool && tool.source === source && ['declared', 'configured', 'referenced', 'not_detected'].includes(tool.usage) && Array.isArray(tool.evidence), 'Invalid coding-tool evidence');
    for (const e of tool.evidence) {
      keys(e, e.kind === 'runtime' ? ['kind', 'id'] : ['kind', 'path']);
      assert(e.kind === 'runtime' && e.id === id || ['configuration', 'reference'].includes(e.kind) && inputs.includes(e.path), 'Invalid discovery evidence');
    }
    const expected = tool.evidence.some(e => e.kind === 'runtime') ? 'declared' : tool.evidence.some(e => e.kind === 'configuration') ? 'configured' : tool.evidence.length ? 'referenced' : 'not_detected';
    assert(tool.usage === expected, 'Discovery classification does not match its evidence');
  }
  assert(Array.isArray(profile.inputs) && profile.inputs.length === inputs.length, 'Invalid discovery inputs');
  for (const [index, e] of profile.inputs.entries()) {
    keys(e, e.state === 'file' ? ['path', 'state', 'sha256'] : ['path', 'state']);
    assert(e.path === inputs[index] && ['file', 'missing', 'skipped'].includes(e.state) && (e.state !== 'file' || /^[a-f0-9]{64}$/.test(e.sha256)), 'Invalid discovery fingerprint');
  }
  assert(profile.input_fingerprint === hash(JSON.stringify(profile.inputs)), 'Damaged discovery fingerprint');
  assert(['t3code-native-events', 'undetermined'].includes(profile.preferred_transport), 'Invalid preferred transport');
  assert((profile.preferred_transport === 't3code-native-events') === ['declared', 'configured'].includes(profile.tools.t3code.usage), 'Preferred transport does not match discovery');
  return profile;
}
function discover(texts, runtimes) {
  const tools = Object.fromEntries(Object.entries(toolSources).map(([id, source]) => [id, { usage: 'not_detected', source, evidence: [] }]));
  const rank = { not_detected: 0, referenced: 1, configured: 2, declared: 3 };
  const mark = (id, usage, evidence) => { const t = tools[id]; if (rank[usage] > rank[t.usage]) t.usage = usage; if (!t.evidence.some(e => JSON.stringify(e) === JSON.stringify(evidence))) t.evidence.push(evidence); };
  for (const id of new Set(runtimes)) mark(id, 'declared', { kind: 'runtime', id });
  const references = {
    t3code: /(?:pingdotgg\/t3code|@t3tools\/|@t3code\/)/i,
    herdr: /herdrdev\/herdr/i,
    'herdr-triggers': /(?:cantona\/herdr-triggers|cantona\.herdr-triggers)/i,
    'agenthook-danielbbarcelos': /danielbbarcelos\/agenthook/i,
    'agenthook-skyfallsin': /skyfallsin\/agenthook/i,
    'adnanh-webhook': /adnanh\/webhook/i,
    'node-red': /(?:nodered\/node-red|@node-red\/)/i,
    opencode: /(?:opencode-ai\/opencode|anomalyco\/opencode|@opencode-ai\/)/i,
    codex: /(?:openai\/codex|@openai\/codex)/i,
    'claude-code': /(?:anthropic\/claude-code|@anthropic-ai\/claude-code)/i,
  };
  for (const [path, text] of texts) {
    for (const [id, pattern] of Object.entries(references)) if (pattern.test(text)) mark(id, 'referenced', { kind: 'reference', path });
    if (path === '.agents/executor.json') {
      try { if (typeof JSON.parse(text).model === 'string') mark('opencode', 'configured', { kind: 'configuration', path }); } catch {}
    }
    if (path === 'opencode.json' || path === 'opencode.jsonc') mark('opencode', 'configured', { kind: 'configuration', path });
    if (path === '.herdr/triggers.toml' || path === '.herdr/triggers.json') mark('herdr', 'configured', { kind: 'configuration', path });
    if (path.endsWith('package.json')) {
      try {
        const p = JSON.parse(text), dependencies = { ...p.dependencies, ...p.devDependencies, ...p.optionalDependencies };
        for (const [id, pattern] of Object.entries(references)) if (Object.keys(dependencies).some(name => pattern.test(name))) mark(id, 'configured', { kind: 'configuration', path });
        if (Object.hasOwn(dependencies, 'node-red') || Object.hasOwn(p, 'node-red')) mark('node-red', 'configured', { kind: 'configuration', path });
      } catch {}
    }
  }
  return tools;
}
export function discoverCodingTools({ root, runtimes = [], refresh = false, check = false }) {
  validateRuntimes(runtimes); assert(!(refresh && check), '--refresh and --check are mutually exclusive');
  root = realpathSync(root); assert(realpathSync(git(root, ['rev-parse', '--show-toplevel'])) === root, 'Run discovery at a consumer Git root');
  const file = safeLocal(root, discoveryPath), ignore = safeLocal(root, '.gitignore'); assertFile(file); assertFile(ignore);
  assert(!git(root, ['ls-files', '--', discoveryPath]), 'Discovery state is tracked; reconcile it explicitly before using local discovery');
  const existing = info(file) ? validate(JSON.parse(readFileSync(file, 'utf8'))) : null;
  if (check) {
    assert(existing, 'Discovery profile missing; initialize it explicitly');
    assert(git(root, ['check-ignore', '--no-index', '--', discoveryPath]) === discoveryPath, 'Discovery profile must be Git-ignored');
    assert(scan(root).digest === existing.input_fingerprint, 'Discovery inputs changed; explicitly refresh the project profile');
    return { status: 'valid', path: discoveryPath, profile: existing };
  }
  if (existing && !refresh) {
    assert(git(root, ['check-ignore', '--no-index', '--', discoveryPath]) === discoveryPath, 'Discovery profile must be Git-ignored');
    return { status: 'cached', path: discoveryPath, profile: existing };
  }
  const current = scan(root), inherited = existing ? Object.entries(existing.tools).filter(([, t]) => t.evidence.some(e => e.kind === 'runtime')).map(([id]) => id) : [];
  const tools = discover(current.texts, runtimes.length ? runtimes : inherited);
  const profile = validate({ schema_version: 1, catalog_revision: 1, scope: 'project', discovered_at: new Date().toISOString(),
    input_fingerprint: current.digest, inputs: current.evidence, tools,
    preferred_transport: ['declared', 'configured'].includes(tools.t3code.usage) ? 't3code-native-events' : 'undetermined' });
  const content = info(ignore) ? readFileSync(ignore, 'utf8') : '', missing = discoveryIgnores.filter(rule => !content.split(/\r?\n/).includes(rule));
  if (missing.length) appendFileSync(ignore, `${content && !content.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`);
  assert(git(root, ['check-ignore', '--no-index', '--', discoveryPath]) === discoveryPath, 'An ignore override exposes discovery state; reconcile .gitignore');
  mkdirSync(join(root, '.agents'), { recursive: true, mode: 0o700 }); atomicJSON(file, profile, 2);
  return { status: existing ? 'refreshed' : 'created', path: discoveryPath, profile };
}
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { project: { type: 'string' }, runtime: { type: 'string', multiple: true }, refresh: { type: 'boolean' }, check: { type: 'boolean' } } });
    const result = discoverCodingTools({ root: values.project ?? process.cwd(), runtimes: values.runtime ?? [], refresh: values.refresh, check: values.check });
    writeSync(1, JSON.stringify({ status: result.status, path: result.path, preferred_transport: result.profile.preferred_transport,
      tools: Object.fromEntries(Object.entries(result.profile.tools).map(([id, t]) => [id, t.usage])) }) + '\n');
  } catch (e) { writeSync(2, `Coding-tool discovery failed: ${e.safe ? e.message : 'inspect project-local metadata; file contents suppressed'}. No services or model calls were started.\n`); process.exitCode = 65; }
}
