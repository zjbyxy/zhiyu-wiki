import assert from 'node:assert/strict';
import test from 'node:test';
import { scoreBlockInline, VectorScorer } from '../electron/vector-scorer';

test('VectorScorer worker produces identical dot-product scores to inline kernel', async () => {
  const stride = 64;
  const count = 32;
  const query = new Float32Array(stride);
  const matrix = new Float32Array(count * stride);
  for (let i = 0; i < stride; i++) query[i] = Math.sin(i + 1) * 0.25;
  for (let j = 0; j < count * stride; j++) matrix[j] = Math.cos((j % 97) + 1) * 0.25;

  const expected = scoreBlockInline(query, matrix, stride, count);
  const scorer = new VectorScorer(0);
  try {
    const actual = await scorer.scoreBlock(query, matrix, stride, count);
    assert.equal(actual.length, expected.length);
    for (let i = 0; i < expected.length; i++) {
      assert.ok(Math.abs(actual[i] - expected[i]) < 1e-5, `mismatch at ${i}`);
    }
  } finally {
    scorer.dispose();
  }
});

test('VectorScorer rejects non-finite cached vector values in both inline and worker paths', async () => {
  const query = new Float32Array([1, 0, 0, 0]);
  const bad = new Float32Array([Number.NaN, 0, 0, 0]);
  assert.throws(() => scoreBlockInline(query, bad, 4, 1), /向量缓存数值无效/);

  const scorer = new VectorScorer(0);
  try {
    await assert.rejects(() => scorer.scoreBlock(query, bad, 4, 1), /向量缓存数值无效/);
  } finally {
    scorer.dispose();
  }
});

test('VectorScorer respects AbortSignal before dispatching work', async () => {
  const scorer = new VectorScorer(0);
  try {
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    await assert.rejects(
      () =>
        scorer.scoreBlock(
          new Float32Array([1, 0]),
          new Float32Array([1, 0]),
          2,
          1,
          controller.signal
        ),
      /cancelled/
    );
  } finally {
    scorer.dispose();
  }
});
