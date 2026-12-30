import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectRelease, checkUpdates, discoverChatModels, localService } from '../electron/updates';

function release(v: string, beta = false) {
  return {
    tag_name: 'v' + v,
    prerelease: beta,
    draft: false,
    assets: [{ name: 'LLM-Wiki-' + v + '-x64-Setup.exe', size: 1024, state: 'uploaded' }]
  };
}
test('numerical ordering, beta filter, drafts and source-only versions', () => {
  const versions = [
    release('0.9.9'),
    release('0.10.0'),
    release('0.10.1', true),
    { ...release('0.10.2'), assets: [] },
    { ...release('1.0.0'), draft: true },
    release('1.0.1/../x')
  ];
  const result = selectRelease(versions, '0.9.9', true);
  assert.equal(result.latest, '0.10.2');
  assert.equal(result.sourceOnly, true);
  assert.equal(result.update?.version, '0.10.1');
  assert.equal(selectRelease(versions, '0.9.9', false).update?.version, '0.10.0');
  assert.equal(selectRelease(versions, '0.10.1', true).update, null);
  assert.equal(selectRelease([], '0.9.9', false).latest, null);
  assert.throws(() => selectRelease({}, '0.9.9', false));
});
test('empty, broken or unrelated assets cannot be offered as installers', () => {
  const r = release('1.0.0');
  for (const patch of [{ state: 'open' }, { size: 0 }, { name: 'anything.exe' }]) {
    const broken = { ...r, assets: [{ ...r.assets[0], ...patch }] };
    assert.equal(selectRelease([broken], '0.9.9', true).update, null);
  }
});
test('update request handles rate limits, errors and malformed responses', async (t) => {
  for (const [status, hint] of [
    [403, /限制/],
    [429, /限制/],
    [503, /异常/],
    [200, /识别/],
    [0, /无法连接/]
  ] as const) {
    t.mock.method(globalThis, 'fetch', async () => {
      if (!status) throw Error();
      return new Response('error', { status });
    });
    await assert.rejects(checkUpdates('0.9.9', true), hint);
    t.mock.restoreAll();
  }
});
test('Ollama checks metadata only, excludes embedding, remote and unconfirmed models', async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, 'error');
    calls.push(url);
    if (url === localService + '/api/tags')
      return Response.json({
        models: ['chat', 'chat', 'embed', 'test:cloud', 'remote', 'unknown'].map((name) => ({
          name
        }))
      });
    const name = JSON.parse(String(init.body)).model;
    return Response.json({
      capabilities:
        name === 'unknown' ? undefined : [name === 'embed' ? 'embedding' : 'completion'],
      remote_host: name === 'remote' ? 'test' : undefined
    });
  });
  assert.deepEqual(await discoverChatModels(), { models: ['chat'], skipped: 1 });
  assert.deepEqual(calls, [
    localService + '/api/tags',
    ...Array(4).fill(localService + '/api/show')
  ]);
});
