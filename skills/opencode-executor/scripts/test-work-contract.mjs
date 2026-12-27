import test from 'node:test';
import assert from 'node:assert/strict';
import { workContract } from './work-contract.mjs';
import { readCLIMetadata } from './read-cli-metadata.mjs';
import { adapterBinding, runtimeVersion } from './opencode-runtime.mjs';

test('host retains plan, selected effort and acceptance across routes', () => {
  for (const effort of [undefined, 'medium', 'high', 'xhigh']) {
    assert.deepEqual(workContract({ effort }), { route:'C', effort, plan:'GPT', detail:'supervisor', acceptance:'GPT' });
    assert.equal(workContract({ quality:'high', effort }).effort, effort);
  }
  for (const kind of ['question', 'mechanical']) assert.equal(workContract({ kind }).route, 'direct');
  const edit = { kind:'edit', isolated:true, lowRisk:true, economical:true };
  assert.equal(workContract(edit).route, 'direct');
  for (const key of ['isolated','lowRisk','economical']) assert.equal(workContract({ ...edit, [key]:false }).route, 'C');
  assert.equal(workContract({ ...edit, quality:'high' }).route, 'GPT');
  assert.equal(workContract({ authorized:false, quality:'high' }).route, 'stop');
  assert.throws(() => workContract({ quality:'unknown' }));
});

function capture(version, drift) {
  const root = process.cwd();
  return readCLIMetadata(root, null, (args, overlay) => {
    const [command, flag, operation] = args;
    if (command === '--version') return version;
    if (flag === '--help') return command === 'run'
      ? '--standalone --agent --model --title --format json stdin ' + (drift === 'variant' ? '' : '#variant')
      : drift === 'minor' ? '' : '--standalone';
    if (command === 'models') return 'fixture/model';
    if (command === 'debug') return JSON.stringify([{ info:drift === 'config' ? {} : overlay }]);
    assert.equal(command, 'api');
    const permissions = structuredClone(overlay?.agents.build.permissions ?? []);
    if (overlay && drift === 'allow') permissions.push({ action:'subagent', resource:'*', effect:'allow' });
    const data = {
      'model.list': [{ providerID:'fixture', id:'model', enabled:true, variants:[], cost:[] }],
      'provider.list': [{ id:'fixture', changed:!!overlay && drift === 'inventory' }],
      'agent.list': [{ id:'build', permissions, request:{} }],
    }[operation];
    return JSON.stringify({ location:{directory:root}, data });
  });
}
test('candidate verification checks restrictions, binds evidence and tightens new minors', () => {
  delete process.env.OPENCODE_CONFIG_CONTENT;
  for (const version of ['2.2.4','2.3.1','opencode v2.4.0']) {
    assert.equal(capture(version).verifiedAdapter, true);
    for (const drift of ['variant','allow','config']) assert.throws(() => capture(version, drift));
    const source = { cli_version:version, context_hash:'a', adapter_hash:adapterBinding(version,'a') };
    assert.equal(runtimeVersion(version,source).major,2);
    assert.throws(() => runtimeVersion(version,{ ...source, context_hash:'b' }));
  }
  for (const drift of ['minor','inventory']) assert.throws(() => capture('2.4.0',drift));
  for (const v of ['2.1.9','2.4.0-beta','3.0.0']) assert.throws(() => capture(v));
});
