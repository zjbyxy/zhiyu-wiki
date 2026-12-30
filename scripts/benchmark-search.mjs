import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const outfile = path.resolve('.test-build/bench.mjs');
await build({
  stdin: {
    contents:
      'export {Library} from "./electron/library"; export {Intelligence} from "./electron/intelligence"',
    resolveDir: process.cwd()
  },
  platform: 'node',
  format: 'esm',
  packages: 'external',
  bundle: true,
  outfile
});
const { Library, Intelligence } = await import(pathToFileURL(outfile).href);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-wiki-bench-'));
const lib = new Library(root, true);
const hybrid = process.argv.includes('--hybrid');
const cfg = {
  baseUrl: 'http://localhost:12345/v1',
  model: 'simulated',
  consent: true,
  testedAt: 'ok',
  dimensions: 256
};
const embedding = async (_, input) =>
  input.map((text) => {
    const vector = new Array(cfg.dimensions).fill(0);
    vector[text.includes('大熊猫') ? 0 : 1] = 1;
    return vector;
  });
const service = new Intelligence(
  lib,
  () => ({ consent: true, model: 'fixture' }),
  async () => JSON.stringify({ answer: '[1]', insufficient: false }),
  () => cfg,
  embedding
);
try {
  for (let i = 0; i < 305; i++) {
    const sections = Array.from(
      { length: i === 304 ? 66 : 100 },
      (_, j) =>
        '# 观察 ' +
        i +
        '-' +
        j +
        '\n' +
        (i === 151 && j === 6 ? '大熊猫的主要食物是竹子。' : '种植农作物的灌溉与采收管理。') +
        '每周记录一次生长情况和天气。'.repeat(22)
    );
    fs.writeFileSync(path.join(root, 'sources', i + '.md'), sections.join('\n'));
  }
  service.configure({
    mode: 'always',
    wiki: false,
    sources: true,
    topK: 5,
    ocr: false,
    engine: hybrid ? 'hybrid' : 'keyword'
  });
  service.startBackground();
  if (hybrid) {
    const start = performance.now();
    service.buildVectors();
    while (service.busy) await new Promise((r) => setTimeout(r, 20));
    assert.equal(service.job.status, 'completed', service.job.error);
    console.log('Mock index (ms)', Math.round(performance.now() - start), service.vectorStatus());
  }
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    service.ask('帮我查一下大熊猫的主要食物');
    while (service.busy) await new Promise((r) => setTimeout(r, 5));
    const elapsed = Math.round(performance.now() - start);
    assert.equal(service.job.status, 'completed', service.job.error);
    const answer = service.state().answers[0];
    assert.equal(answer.retrieval.total, 30466);
    if (hybrid) {
      assert.equal(answer.retrieval.used, 'hybrid');
      assert.equal(answer.retrieval.indexed, 30466);
      assert.equal(answer.evidence[0].matchedBy, 'both');
    }
    assert.equal(answer.evidence[0].path, 'sources/151.md');
    console.log({
      run: i,
      ms: elapsed,
      rssMiB: Math.round(process.memoryUsage().rss / 1024 / 1024),
      ...answer.retrieval,
      ...answer.timings
    });
  }
} finally {
  service.dispose();
  lib.close();
  if (
    path.dirname(root) === path.resolve(os.tmpdir()) &&
    path.basename(root).startsWith('llm-wiki-bench-')
  )
    fs.rmSync(root, { recursive: true });
}
