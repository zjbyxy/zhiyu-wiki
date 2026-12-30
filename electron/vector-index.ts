import { endianness, freemem, totalmem } from 'node:os';
import { VectorScorer } from './vector-scorer';
import { setTimeout as delay } from 'node:timers/promises';
import { chunkKey, inMemory, vectorInput, type Slot, type Catalog } from './vector-catalog';
import { EmbeddingRateLimit } from './embeddings';
import { MAX_CHUNKS } from './retrieval';
import { Library, hash } from './library';
import { embed, normalizeVector, type EmbeddingConfig } from './embeddings';
import { embeddingEndpoint } from '../src/embedding-types';
import type { Evidence } from '../src/intelligence-types';
export type RetrievalChunk = Omit<Evidence, 'id' | 'score'>;
export { chunkKey };
export function fingerprint(c: EmbeddingConfig) {
  return hash(JSON.stringify(['embedding-1', embeddingEndpoint(c.baseUrl), c.model, c.dimensions]));
}
export function fuseRanks(keyword: Evidence[], semantic: Evidence[], topK: number): Evidence[] {
  const scores = new Map<string, { chunk: Evidence; score: number }>();
  for (const list of [keyword, semantic])
    list.forEach((c, i) => {
      const k = chunkKey(c),
        old = scores.get(k);
      const matchedBy = old ? 'both' : list === keyword ? 'keyword' : 'semantic';
      scores.set(k, { chunk: { ...c, matchedBy }, score: (old?.score || 0) + 1 / (60 + i + 1) });
    });
  return [...scores.values()]
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.chunk.path.localeCompare(b.chunk.path) ||
        chunkKey(a.chunk).localeCompare(chunkKey(b.chunk))
    )
    .slice(0, topK)
    .map((r, i) => ({ ...r.chunk, id: i + 1, score: r.score }));
}
const batchSize = 256;
const littleEndian = endianness() === 'LE';

// Keep only complete blocks, with one active scope and model per library.
// On low-memory machines the uncached tail is still searched exactly.
export function vectorCacheBudget(total = totalmem(), free = freemem()) {
  return Math.floor(Math.min(256 * 1024 * 1024, total / 32, free / 4));
}

type Candidate = { id: number; score: number };
function offer(best: Candidate[], limit: number, id: number, score: number) {
  const last = best[best.length - 1];
  if (best.length === limit && (score < last.score || (score === last.score && id >= last.id)))
    return;
  let lo = 0,
    hi = best.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1,
      other = best[mid];
    if (score > other.score || (score === other.score && id < other.id)) hi = mid;
    else lo = mid + 1;
  }
  if (best.length === limit) best.pop();
  best.splice(lo, 0, { id, score });
}

function loadBlock(
  read: import('node:sqlite').StatementSync,
  fp: string,
  keys: string[],
  stride: number
) {
  const rows = read.all(fp, JSON.stringify(keys)) as unknown as {
    id: string;
    dimensions: number;
    vector: Uint8Array;
  }[];
  if (rows.length !== keys.length) throw new Error('向量缓存发生变化，请重新检查');
  const matrix = new Float32Array(keys.length * stride);
  const positions = new Map(keys.map((key, i) => [key, i * stride]));
  for (const { id, dimensions, vector } of rows) {
    if (dimensions !== stride || vector.byteLength !== stride * 4)
      throw new Error('向量缓存损坏，请清除后重建');
    const offset = positions.get(id)!;
    if (littleEndian && vector.byteOffset % 4 === 0) {
      matrix.set(new Float32Array(vector.buffer, vector.byteOffset, stride), offset);
    } else {
      const view = new DataView(vector.buffer, vector.byteOffset, vector.byteLength);
      for (let i = 0; i < stride; i++) matrix[offset + i] = view.getFloat32(i * 4, true);
    }
  }
  return matrix;
}

export class VectorIndex {
  constructor(
    private lib: Library,
    private call = embed,
    private cacheBudget = vectorCacheBudget
  ) {
    lib.db.exec(
      'CREATE TABLE IF NOT EXISTS vector_chunks(fingerprint TEXT NOT NULL,id TEXT NOT NULL,dimensions INTEGER NOT NULL,vector BLOB NOT NULL,PRIMARY KEY(fingerprint,id));' +
        'CREATE TABLE IF NOT EXISTS vector_legacy_inputs(legacy TEXT PRIMARY KEY,key TEXT NOT NULL);'
    );
  }
  private ready(c: EmbeddingConfig) {
    if (
      !c.consent ||
      !c.testedAt ||
      !Number.isInteger(c.dimensions) ||
      !c.dimensions ||
      c.dimensions > 4096
    )
      throw new Error('请先保存并测试向量模型连接');
  }
  count(c: EmbeddingConfig) {
    try {
      this.ready(c);
      return Number(
        (
          this.lib.db
            .prepare('SELECT count(*) n FROM vector_chunks WHERE fingerprint=?')
            .get(fingerprint(c)) as any
        ).n
      );
    } catch {
      return 0;
    }
  }
  private recent?: Scan;
  private scorer = new VectorScorer();
  release() {
    this.recent = undefined;
    this.scorer.dispose();
  }
  clear() {
    this.recent = undefined;
    this.scorer.dispose();
    this.lib.db.exec('DELETE FROM vector_chunks;DELETE FROM vector_legacy_inputs;');
  }

  private plan(input: RetrievalChunk[] | Catalog, c: EmbeddingConfig) {
    this.ready(c);
    const data = Array.isArray(input) ? inMemory(input) : input;
    if (data.slots.length > MAX_CHUNKS)
      throw new Error('当前范围超过 ' + MAX_CHUNKS + ' 个片段，请缩小范围后建立向量索引');
    const fp = fingerprint(c);
    // Retain an input mapping for exact 0.8.3 hits without copying vector blobs.
    // This also lets an unchanged section survive a later edit elsewhere.
    const keys = new Set<string>(),
      legacy = new Map<string, string>();
    const existing = this.lib.db.prepare(
      'SELECT v.id,l.key FROM vector_chunks v LEFT JOIN vector_legacy_inputs l ON l.legacy=v.id WHERE v.fingerprint=?'
    );
    for (const row of existing.iterate(fp) as Iterable<{ id: string; key: string | null }>) {
      keys.add(row.id);
      if (row.key) legacy.set(row.key, row.id);
    }
    const found = data.slots.filter((s) => keys.has(s.legacy) && !legacy.has(s.key));
    if (found.length) {
      const link = this.lib.db.prepare('INSERT OR IGNORE INTO vector_legacy_inputs VALUES(?,?)');
      this.lib.db.exec('BEGIN IMMEDIATE');
      try {
        for (const s of found) {
          link.run(s.legacy, s.key);
          legacy.set(s.key, s.legacy);
        }
        this.lib.db.exec('COMMIT');
      } catch (e) {
        this.lib.db.exec('ROLLBACK');
        throw e;
      }
    }
    const covered = new Map<string, Slot[]>(),
      missing = new Map<string, Slot[]>();
    let indexed = 0;
    for (const entry of data.slots) {
      const key = keys.has(entry.key) ? entry.key : legacy.get(entry.key);
      if (key) indexed++;
      const group = key ? covered : missing,
        id = key || entry.key;
      const list = group.get(id);
      if (list) list.push(entry);
      else group.set(id, [entry]);
    }
    const batchSize =
      /^text-embedding-v[34]$/i.test(c.model) ||
      /(^|\.)(aliyuncs\.com|aliyun\.com)$/.test(new URL(c.baseUrl).hostname)
        ? 10
        : 16;
    return { data, covered, missing: [...missing.values()], batchSize, fp, indexed };
  }
  coverage(input: RetrievalChunk[] | Catalog, c: EmbeddingConfig) {
    return this.plan(input, c).indexed;
  }
  private summary(plan: Plan) {
    const { data, missing, batchSize, indexed } = plan;
    return {
      total: data.slots.length,
      indexed,
      pending: missing.length,
      characters: missing.reduce((n, list) => n + list[0].chars, 0),
      batches: Math.ceil(missing.length / batchSize)
    };
  }
  inspect(input: RetrievalChunk[] | Catalog, c: EmbeddingConfig) {
    return this.summary(this.plan(input, c));
  }

  private async request(
    c: EmbeddingConfig,
    inputs: string[],
    signal: AbortSignal,
    progress: (s: string) => void
  ) {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try {
        return await this.call(c, inputs, signal);
      } catch (error) {
        if (!(error instanceof EmbeddingRateLimit) || attempt >= 2) throw error;
        const ms = Math.max(1000 * 2 ** attempt, error.delayMs ?? 0);
        if (ms > 30000) throw error;
        progress(
          '服务限流，' + Math.ceil(ms / 1000) + ' 秒后重试本批次（' + (attempt + 1) + '/2）'
        );
        await delay(ms, undefined, { signal });
      }
    }
  }
  async build(
    input: RetrievalChunk[] | Catalog,
    c: EmbeddingConfig,
    signal: AbortSignal,
    progress: (s: string) => void,
    report?: (s: VectorCounts) => void
  ) {
    this.recent = undefined;
    const plan = this.plan(input, c),
      { data, missing, batchSize, fp } = plan,
      total = data.slots.length;
    const stats = this.summary(plan);
    report?.({ ...stats });
    const put = this.lib.db.prepare('INSERT OR REPLACE INTO vector_chunks VALUES(?,?,?,?)');
    const verify = (rows: RetrievalChunk[]) => {
      for (const [p, digest] of new Map(rows.map((x) => [x.path, x.hash]))) {
        if ((p.startsWith('wiki/') ? hash(this.lib.read(p)) : this.lib.sourceHash(p)) !== digest)
          throw new Error('索引建立期间资料发生变化，请重新更新索引：' + p);
      }
    };
    for (let i = 0; i < missing.length; i += batchSize) {
      signal.throwIfAborted();
      const groups = missing.slice(i, i + batchSize);
      const batch = groups.map((list) => data.read(list[0].id));
      progress('建立向量索引 ' + stats.indexed + '/' + total + ' · 剩余 ' + stats.batches + ' 批');
      verify(batch);
      const vectors = await this.request(c, batch.map(vectorInput), signal, progress);
      signal.throwIfAborted();
      if (vectors.length !== batch.length) throw new Error('向量数量不匹配');
      const buffers = vectors.map((v) =>
        Buffer.from(new Float32Array(normalizeVector(v, c.dimensions)).buffer)
      );
      verify(batch);
      this.lib.db.exec('BEGIN IMMEDIATE');
      try {
        groups.forEach(([entry], j) => put.run(fp, entry.key, c.dimensions!, buffers[j]));
        this.lib.db.exec('COMMIT');
      } catch (e) {
        this.lib.db.exec('ROLLBACK');
        throw e;
      }
      for (const group of groups) {
        stats.indexed += group.length;
        stats.pending--;
        stats.characters -= group[0].chars;
      }
      stats.batches--;
      report?.({ ...stats });
      await new Promise((r) => setImmediate(r));
    }
    progress('向量索引完成 ' + stats.indexed + '/' + total + ' 段');
    return stats.indexed;
  }

  private prepare(input: RetrievalChunk[] | Catalog, c: EmbeddingConfig): Scan {
    this.ready(c);
    if (this.recent?.plan.data === input && this.recent.plan.fp === fingerprint(c))
      return this.recent;
    this.recent = undefined;
    const plan = this.plan(input, c);
    const scan = {
      plan,
      keys: Array.from(plan.covered.keys()),
      groups: Array.from(plan.covered.values()),
      blocks: []
    };
    if (!Array.isArray(input)) this.recent = scan;
    return scan;
  }

  // Preloading only reads existing local vectors. It never embeds documents or queries.
  async preload(input: Catalog, c: EmbeddingConfig, signal: AbortSignal, idle: () => boolean) {
    signal.throwIfAborted();
    if (!idle()) return;
    const scan = this.prepare(input, c);
    await this.scanBlocks(scan, c.dimensions!, signal, undefined, idle);
  }

  private async scanBlocks(
    scan: Scan,
    stride: number,
    signal: AbortSignal,
    visit?: (matrix: Float32Array, start: number, end: number) => void | Promise<void>,
    idle?: () => boolean
  ) {
    const {
      keys,
      blocks,
      plan: { fp }
    } = scan;
    const capacity = this.recent === scan ? Math.floor(this.cacheBudget() / (stride * 4)) : 0;
    if (capacity < keys.length)
      blocks.length = Math.min(blocks.length, Math.floor(capacity / batchSize));
    let read: import('node:sqlite').StatementSync | undefined;
    let yielded = performance.now();
    for (let start = 0; start < keys.length; start += batchSize) {
      signal.throwIfAborted();
      const end = Math.min(start + batchSize, keys.length),
        block = start / batchSize;
      if (idle && (end > capacity || this.recent !== scan || !idle())) return;
      let matrix = blocks[block];
      if (!matrix) {
        read ??= this.lib.db.prepare(
          'SELECT id,dimensions,vector FROM vector_chunks WHERE fingerprint=? AND id IN (SELECT value FROM json_each(?))'
        );
        matrix = loadBlock(read, fp, keys.slice(start, end), stride);
        if (end <= capacity) blocks[block] = matrix;
      }
      if (visit) await visit(matrix, start, end);
      if (performance.now() - yielded >= 6) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        yielded = performance.now();
      }
    }
    signal.throwIfAborted();
  }

  async search(
    input: RetrievalChunk[] | Catalog,
    query: string,
    c: EmbeddingConfig,
    topK: number,
    signal: AbortSignal,
    onCoverage?: (n: number) => void,
    onWiki?: (rows: Evidence[]) => void
  ) {
    signal.throwIfAborted();
    const scan = this.prepare(input, c);
    const {
      plan: { data, indexed },
      groups
    } = scan;
    onCoverage?.(indexed);
    if (!indexed) throw Error('当前范围没有可用向量，请在设置中建立或更新索引');
    const [q] = await this.call(c, [query], signal);
    signal.throwIfAborted();
    const normalized = normalizeVector(q, c.dimensions),
      stride = normalized.length;
    const candidates: Candidate[] = [],
      wiki: Candidate[] = [];
    // Keep only the best passages, including distinct citations for a shared vector.
    const queryVec = new Float32Array(normalized);
    await this.scanBlocks(scan, stride, signal, async (matrix, start, end) => {
      const scores = await this.scorer.scoreBlock(queryVec, matrix, stride, end - start, signal);
      for (let j = start, row = 0; j < end; j++, row++) {
        const score = scores[row];
        if (score > 0 && topK > 0)
          for (const entry of groups[j]) {
            offer(candidates, topK, entry.id, score);
            // Use the same dot product. A large source collection can otherwise
            // crowd every overview out of the global shortlist.
            if (onWiki && entry.wiki) offer(wiki, 24, entry.id, score);
          }
      }
    });
    signal.throwIfAborted();
    const materialize = (r: Candidate, i: number) => ({
      ...data.read(r.id),
      id: i + 1,
      score: r.score
    });
    if (onWiki) onWiki(wiki.map(materialize));
    return candidates.map(materialize);
  }
}
type Scan = { plan: Plan; keys: string[]; groups: Slot[][]; blocks: Float32Array[] };
type Plan = ReturnType<VectorIndex['plan']>;
export type VectorCounts = Pick<
  import('../src/embedding-types').VectorSummary,
  'total' | 'indexed' | 'pending' | 'characters' | 'batches'
>;
