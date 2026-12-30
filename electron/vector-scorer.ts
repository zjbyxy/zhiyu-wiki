import { Worker } from 'node:worker_threads';

const INVALID_SCORE_ERROR = '向量缓存数值无效，请清除后重建';
// Offload to Worker when floating-point work justifies structured-clone overhead (~256 x 256).
const DEFAULT_OFFLOAD_THRESHOLD = 65536;

export function scoreBlockInline(
  query: Float32Array,
  matrix: Float32Array,
  stride: number,
  count: number
): Float32Array {
  const scores = new Float32Array(count);
  const unrolled = stride - (stride % 4);
  for (let row = 0, offset = 0; row < count; row++, offset += stride) {
    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    let i = 0;
    for (; i < unrolled; i += 4) {
      s0 += query[i] * matrix[offset + i];
      s1 += query[i + 1] * matrix[offset + i + 1];
      s2 += query[i + 2] * matrix[offset + i + 2];
      s3 += query[i + 3] * matrix[offset + i + 3];
    }
    let score = s0 + s1 + s2 + s3;
    for (; i < stride; i++) score += query[i] * matrix[offset + i];
    if (!Number.isFinite(score)) throw new Error(INVALID_SCORE_ERROR);
    scores[row] = score;
  }
  return scores;
}

const WORKER_SOURCE = `
const { parentPort } = require('node:worker_threads');
parentPort.on('message', (msg) => {
  const { id, query, matrix, stride, count } = msg;
  try {
    const scores = new Float32Array(count);
    const unrolled = stride - (stride % 4);
    for (let row = 0, offset = 0; row < count; row++, offset += stride) {
      let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
      let i = 0;
      for (; i < unrolled; i += 4) {
        s0 += query[i] * matrix[offset + i];
        s1 += query[i + 1] * matrix[offset + i + 1];
        s2 += query[i + 2] * matrix[offset + i + 2];
        s3 += query[i + 3] * matrix[offset + i + 3];
      }
      let score = s0 + s1 + s2 + s3;
      for (; i < stride; i++) score += query[i] * matrix[offset + i];
      if (!Number.isFinite(score)) {
        parentPort.postMessage({ id, error: '${INVALID_SCORE_ERROR}' });
        return;
      }
      scores[row] = score;
    }
    parentPort.postMessage({ id, scores }, [scores.buffer]);
  } catch (err) {
    parentPort.postMessage({ id, error: err && err.message ? err.message : String(err) });
  }
});
`;

type Pending = {
  resolve: (scores: Float32Array) => void;
  reject: (err: Error) => void;
};

export class VectorScorer {
  private worker?: Worker;
  private workerBroken = false;
  private nextId = 1;
  private pending = new Map<number, Pending>();

  constructor(private offloadThreshold = DEFAULT_OFFLOAD_THRESHOLD) {}

  private ensureWorker(): Worker | undefined {
    if (this.workerBroken) return undefined;
    if (this.worker) return this.worker;
    try {
      const worker = new Worker(WORKER_SOURCE, { eval: true });
      worker.unref();
      worker.on('message', (msg: { id: number; scores?: Float32Array; error?: string }) => {
        const task = this.pending.get(msg.id);
        if (!task) return;
        this.pending.delete(msg.id);
        if (msg.error) task.reject(new Error(msg.error));
        else if (msg.scores) task.resolve(msg.scores);
        else task.reject(new Error('向量计算线程返回空结果'));
      });
      worker.on('error', (err) => {
        this.worker = undefined;
        this.workerBroken = true;
        this.rejectAll(err instanceof Error ? err : new Error(String(err)));
      });
      worker.on('exit', (code) => {
        if (this.worker === worker) this.worker = undefined;
        if (code !== 0) this.rejectAll(new Error('向量计算线程异常退出'));
      });
      this.worker = worker;
      return worker;
    } catch {
      this.workerBroken = true;
      return undefined;
    }
  }

  private rejectAll(err: Error) {
    for (const task of this.pending.values()) task.reject(err);
    this.pending.clear();
  }

  async scoreBlock(
    query: Float32Array,
    matrix: Float32Array,
    stride: number,
    count: number,
    signal?: AbortSignal
  ): Promise<Float32Array> {
    signal?.throwIfAborted();
    if (count * stride < this.offloadThreshold) {
      return scoreBlockInline(query, matrix, stride, count);
    }
    const worker = this.ensureWorker();
    if (!worker) {
      return scoreBlockInline(query, matrix, stride, count);
    }
    const id = this.nextId++;
    return new Promise<Float32Array>((resolve, reject) => {
      const onAbort = () => {
        this.pending.delete(id);
        reject(signal?.reason instanceof Error ? signal.reason : new Error('操作已取消'));
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.pending.set(id, {
        resolve: (scores) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(scores);
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        }
      });
      worker.postMessage({ id, query, matrix, stride, count });
    });
  }

  dispose() {
    const w = this.worker;
    this.worker = undefined;
    this.rejectAll(new Error('向量计算线程已释放'));
    if (w) void w.terminate();
  }
}
