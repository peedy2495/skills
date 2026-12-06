import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, cpSync, rmSync, symlinkSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const base = mkdtempSync(join(tmpdir(), 'coding-tool-discovery-'));
const script = fileURLToPath(new URL('discover-coding-tools.mjs', import.meta.url));
const bin = join(base, 'bin'); mkdirSync(bin);
const called = join(base, 'unexpected-execution');
for (const name of ['t3', 't3code', 'herdr', 'herdr-triggers', 'agenthook', 'webhook', 'node-red', 'opencode', 'codex', 'claude']) {
  writeFileSync(join(bin, name), '#!/bin/sh\ntouch "$DISCOVERY_UNEXPECTED"\nexit 99\n', { mode: 0o755 });
}
const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, DISCOVERY_UNEXPECTED: called, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_CONFIG_COUNT']) delete env[key];
const git = (root, args) => spawnSync('git', ['-C', root, ...args], { env, encoding: 'utf8' });
let serial = 0;
function fixture() { const root = join(base, `project ${serial++}`); mkdirSync(root); assert.equal(git(root, ['init', '-q']).status, 0); return root; }
const run = (root, args = [], overrides = {}) => spawnSync(process.execPath, [script, '--project', root, ...args], { env: { ...env, ...overrides }, encoding: 'utf8', timeout: 10000 });
const cache = root => join(root, '.agents/coding-tools.json');
const read = root => JSON.parse(readFileSync(cache(root), 'utf8'));
after(() => { assert.equal(existsSync(called), false, 'Discovery executed a coding/automation tool'); rmSync(base, { recursive: true, force: true }); });

test('one project-local profile records known runtimes, exact tool identities and no configuration values', () => {
  const root = fixture(); mkdirSync(join(root, '.agents'));
  writeFileSync(join(root, '.agents/executor.json'), JSON.stringify({ model: 'opencode/example', instructions: ['AGENTS.md'] }));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { '@openai/codex': '*', 'node-red': '*' }, scripts: { local: 'https://secret-host.invalid/secret-token' } }));
  writeFileSync(join(root, 'agenthook.yaml'), 'runner: https://github.com/danielbbarcelos/agenthook\npassword: never-copy-this-secret\n');
  writeFileSync(join(root, 'compose.yaml'), 'image: nodered/node-red\nenvironment:\n  SECRET: never-copy-this-secret\n');
  const result = run(root, ['--runtime', 't3code']); assert.equal(result.status, 0, result.stderr);
  const profile = read(root); assert.equal(profile.preferred_transport, 't3code-native-events');
  assert.equal(profile.tools.t3code.usage, 'declared'); assert.equal(profile.tools.opencode.usage, 'configured');
  assert.equal(profile.tools.codex.usage, 'configured'); assert.equal(profile.tools['node-red'].usage, 'configured');
  assert.equal(profile.tools['agenthook-danielbbarcelos'].usage, 'referenced'); assert.equal(profile.tools['agenthook-skyfallsin'].usage, 'not_detected');
  const raw = readFileSync(cache(root), 'utf8') + result.stdout + result.stderr;
  for (const value of ['never-copy-this-secret', 'secret-host.invalid', 'secret-token', root, base]) assert.equal(raw.includes(value), false);
  assert.equal(git(root, ['check-ignore', '--no-index', '.agents/coding-tools.json']).status, 0);
  assert.equal(run(root, ['--check']).status, 0);
});

test('repeated discovery is byte-stable; changed inputs require explicit refresh without losing runtime declarations', () => {
  const root = fixture(); assert.equal(run(root, ['--runtime', 't3code']).status, 0);
  const before = readFileSync(cache(root), 'utf8');
  writeFileSync(join(root, 'package.json'), '{"dependencies":{"node-red":"*"}}');
  const repeated = run(root, ['--runtime', 'codex']); assert.equal(repeated.status, 0, repeated.stderr); assert.equal(JSON.parse(repeated.stdout).status, 'cached');
  assert.equal(readFileSync(cache(root), 'utf8'), before);
  const check = run(root, ['--check']); assert.equal(check.status, 65); assert.match(check.stderr, /inputs changed/);
  assert.equal(readFileSync(cache(root), 'utf8'), before);
  assert.equal(run(root, ['--refresh']).status, 0); assert.equal(read(root).tools.t3code.usage, 'declared'); assert.equal(read(root).tools['node-red'].usage, 'configured');
  assert.equal(read(root).tools.codex.usage, 'not_detected'); assert.equal(run(root, ['--check']).status, 0);
});

test('a retained profile remains valid after moving the project without probing a new workplace', () => {
  const root = fixture(); writeFileSync(join(root, 'package.json'), '{"dependencies":{"@openai/codex":"*"}}');
  assert.equal(run(root, ['--runtime', 't3code']).status, 0);
  const before = readFileSync(cache(root), 'utf8'), moved = join(base, 'another workplace'); cpSync(root, moved, { recursive: true });
  rmSync(root, { recursive: true, force: true });
  assert.equal(run(moved, ['--check']).status, 0); assert.equal(run(moved).status, 0); assert.equal(readFileSync(cache(moved), 'utf8'), before);
});

test('generic agenthook config and binary availability do not identify either agenthook project', () => {
  const root = fixture(); writeFileSync(join(root, 'agenthook.yaml'), 'enabled: true\npassword: secret\n');
  assert.equal(run(root).status, 0); const profile = read(root);
  assert.equal(profile.tools['agenthook-danielbbarcelos'].usage, 'not_detected'); assert.equal(profile.tools['agenthook-skyfallsin'].usage, 'not_detected');
  assert.equal(profile.tools['adnanh-webhook'].usage, 'not_detected'); assert.equal(profile.preferred_transport, 'undetermined');
});

test('Home, environment files, foreign links and oversized inputs supply no evidence', () => {
  const root = fixture(), home = join(base, 'private-home'); mkdirSync(home);
  writeFileSync(join(home, 'opencode.json'), '{"password":"HOME-SECRET"}');
  const outside = join(home, 'package.json'); writeFileSync(outside, '{"dependencies":{"node-red":"*"},"secret":"HOME-SECRET"}');
  symlinkSync(outside, join(root, 'package.json')); writeFileSync(join(root, '.env'), 'TOKEN=ENV-SECRET');
  writeFileSync(join(root, 'compose.yaml'), 'SECRET'.repeat(200000));
  assert.equal(run(root, [], { HOME: home }).status, 0);
  const profile = read(root); assert.equal(profile.tools['node-red'].usage, 'not_detected');
  for (const path of ['package.json', 'compose.yaml']) assert.equal(profile.inputs.find(i => i.path === path).state, 'skipped');
  assert.equal(readFileSync(cache(root), 'utf8').includes('HOME-SECRET'), false); assert.equal(readFileSync(cache(root), 'utf8').includes('ENV-SECRET'), false);
});

test('read-only checks and invalid arguments create no runtime state', () => {
  const root = fixture(); assert.equal(run(root, ['--check']).status, 65);
  assert.equal(run(root, ['--runtime', 'unknown-runner']).status, 65); assert.equal(run(root, ['--check', '--refresh']).status, 65);
  assert.equal(existsSync(join(root, '.agents')), false); assert.equal(existsSync(join(root, '.gitignore')), false);
});

test('tracked and malformed profiles are preserved, including on refresh, without leaking their contents', () => {
  const root = fixture(); assert.equal(run(root).status, 0); assert.equal(git(root, ['add', '-f', '.agents/coding-tools.json']).status, 0);
  const before = readFileSync(cache(root), 'utf8'); assert.equal(run(root, ['--refresh']).status, 65); assert.equal(readFileSync(cache(root), 'utf8'), before);
  const other = fixture(); assert.equal(run(other).status, 0); const profile = read(other); profile.password = 'secret-cache-value';
  writeFileSync(cache(other), JSON.stringify(profile)); const malformed = readFileSync(cache(other), 'utf8');
  const result = run(other, ['--refresh']); assert.equal(result.status, 65); assert.equal((result.stdout + result.stderr).includes('secret-cache-value'), false);
  assert.equal(readFileSync(cache(other), 'utf8'), malformed);
});

test('foreign or shared output files are never followed or overwritten', () => {
  for (const kind of ['agents', 'profile', 'ignore', 'hardlink']) {
    const root = fixture(), outside = join(base, `external-${kind}`); writeFileSync(outside, 'untouched');
    if (kind === 'agents') symlinkSync(base, join(root, '.agents'));
    else if (kind === 'ignore') symlinkSync(outside, join(root, '.gitignore'));
    else { mkdirSync(join(root, '.agents')); if (kind === 'profile') symlinkSync(outside, cache(root)); else linkSync(outside, cache(root)); }
    assert.equal(run(root).status, 65, kind); assert.equal(readFileSync(outside, 'utf8'), 'untouched');
  }
});
