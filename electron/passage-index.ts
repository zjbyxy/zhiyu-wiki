import { catalog, type Catalog } from './vector-catalog';
import fs from 'node:fs';
import { hash, type Library } from './library';
import { parserVersion, readSource } from './source-cache';
import { initVisionCache } from './vision-cache';
import { columns, initializeSearch, writer, MAX_CHUNKS, search, searchTogether } from './retrieval';
import { passages } from './chunking';
import type { Evidence, RetrievalOptions } from '../src/intelligence-types';
import type { RetrievalChunk } from './vector-index';
import type { SourceBlock } from '../src/shared';

const version = 'passage-v2';
type Entry = { path: string; stamp: string; warnings: string; count: number; digest: string };
function fileStamp(filename: string) {
  const s = fs.statSync(filename, { bigint: true });
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('/');
}

export class PassageIndex {
  private catalogCache?: { scope: string; revision: number; keys?: Catalog };
  constructor(private lib: Library) {
    initializeSearch(lib.db);
    initVisionCache(lib);
    lib.db.exec(`CREATE TABLE IF NOT EXISTS indexed_files(
      path TEXT PRIMARY KEY,stamp TEXT NOT NULL,warnings TEXT NOT NULL,count INTEGER NOT NULL,digest TEXT NOT NULL)`);
  }
  async sync(
    options: RetrievalOptions,
    signal: AbortSignal,
    progress: (s: string) => void,
    retry = false
  ) {
    const { lib } = this,
      { db } = lib;
    const scope =
      options.wiki && options.sources
        ? '1'
        : options.wiki
          ? "p.path LIKE 'wiki/%'"
          : "p.path NOT LIKE 'wiki/%'";
    const records = db
      .prepare('SELECT * FROM indexed_files p WHERE ' + scope)
      .all() as unknown as Entry[];
    const pending = new Map(records.map((row) => [row.path, row]));
    const dropIndex = db.prepare(
      'DELETE FROM passage_search WHERE rowid IN (SELECT id FROM passages WHERE path=?)'
    );
    const dropRows = db.prepare('DELETE FROM passages WHERE path=?');
    const dropFile = db.prepare('DELETE FROM indexed_files WHERE path=?');
    // FTS5 tombstones can set lastInsertRowid above Number.MAX_SAFE_INTEGER.
    // Deleting a file does not need the numeric row ID.
    for (const stmt of [dropIndex, dropRows, dropFile]) stmt.setReadBigInts(true);
    const save = db.prepare('INSERT INTO indexed_files VALUES(?,?,?,?,?)');
    const insert = writer(db);
    const warnings: string[] = [],
      digests: string[] = [];
    let total = 0,
      reused = 0,
      updated = 0,
      failed = 0,
      partial = 0,
      waiting = 0;
    const remove = (path: string) => {
      this.catalogCache = undefined;
      dropIndex.run(path);
      dropRows.run(path);
      dropFile.run(path);
    };
    const append = (record: Entry) => {
      total += record.count;
      if (total > MAX_CHUNKS) throw Error('检索片段超过 100000，请缩小检索范围');
      digests.push(record.digest);
      const messages: string[] = JSON.parse(record.warnings);
      if (!record.count) waiting++;
      else if (messages.some((w) => w.includes('正文解析未完成'))) partial++;
      for (const w of messages) warnings.push(record.path + '：' + w);
    };
    const reuse = (path: string, stamp: string) => {
      const old = pending.get(path);
      if (!old || old.stamp !== stamp) return false;
      append(old);
      pending.delete(path);
      reused++;
      return true;
    };
    const replace = (
      path: string,
      title: string,
      stamp: string,
      digest: string,
      blocks: SourceBlock[],
      notes: string[]
    ) => {
      this.catalogCache = undefined;
      const row = {
        path,
        stamp,
        count: 0,
        warnings: JSON.stringify(notes),
        digest: hash(
          JSON.stringify([version, path, title, digest, blocks.map((b) => [b.location, b.id])])
        )
      };
      db.exec('BEGIN IMMEDIATE');
      try {
        if (pending.has(path)) remove(path);
        for (const c of passages(path, title, digest, blocks)) {
          if (total + ++row.count > MAX_CHUNKS) throw Error('检索片段超过 100000，请缩小检索范围');
          insert(c);
        }
        save.run(path, stamp, row.warnings, row.count, row.digest);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      append(row);
      pending.delete(path);
      updated++;
    };
    progress('检查本地资料变化');
    const pages = options.wiki ? lib.refresh(true) : [];
    for (const p of pages) {
      signal.throwIfAborted();
      const stamp = version + p.hash;
      if (!reuse(p.path, stamp))
        replace(p.path, p.title, stamp, p.hash, [{ location: 'Wiki 正文', text: p.content }], []);
    }
    if (options.sources) {
      const notes = new Map<string, string>();
      for (const r of db.prepare('SELECT source,json FROM vision_notes ORDER BY asset').all() as {
        source: string;
        json: string;
      }[]) {
        notes.set(r.source, (notes.get(r.source) || '') + hash(r.json));
      }
      const files = lib.sources();
      for (const [i, file] of files.entries()) {
        signal.throwIfAborted();
        if (i % 32 === 0) {
          progress('检查资料 ' + (i + 1) + '/' + files.length);
          await new Promise((r) => setImmediate(r));
        }
        signal.throwIfAborted();
        const { path, name } = file;
        let stamp: string,
          digest: string,
          blocks: SourceBlock[],
          messages: string[],
          force = false;
        try {
          const filename = lib.sourcePath(path);
          const before = fileStamp(filename);
          stamp = [version, parserVersion, options.ocr, before, notes.get(path)].join('/');
          const old = pending.get(path);
          force = !!(retry && old?.warnings.includes('正文解析未完成'));
          if (force || old?.stamp !== stamp) {
            progress('更新索引 ' + (i + 1) + '/' + files.length + ' · ' + name);
            const result = await readSource(lib, path, { ocr: options.ocr, signal, progress });
            signal.throwIfAborted();
            if (before !== fileStamp(filename)) throw Error('读取过程中资料发生变化，请重试');
            digest = result.sourceHash || lib.sourceHash(path);
            blocks = result.blocks;
            messages = result.warnings;
          } else {
            digest = '';
            blocks = [];
            messages = [];
          }
        } catch (error: any) {
          signal.throwIfAborted();
          failed++;
          warnings.push(path + '：未纳入检索 · ' + error.message);
          continue;
        }
        if (force || !reuse(path, stamp)) replace(path, name, stamp, digest, blocks, messages);
      }
    }
    // Any missing or unreadable file in this scope must disappear from both rankings.
    if (pending.size) {
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const path of pending.keys()) remove(path);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    warnings.push(...new Set(lib.warnings));
    // A periodic scan can refresh lexical results without evicting an unchanged
    // vector catalog. Local writes evict above, other SQLite connections change data_version.
    const revision = (db.prepare('PRAGMA data_version').get() as { data_version: number })
      .data_version;
    if (this.catalogCache?.scope !== scope || this.catalogCache.revision !== revision)
      this.catalogCache = { scope, revision };
    const shared = this.catalogCache;
    let cached: RetrievalChunk[] | undefined;
    // Each sync creates a new, scope-specific snapshot. Cache only local
    // candidates; never reuse answers, conversation state or vector results.
    const recent = new Map<string, Evidence[]>();
    const ranked = (key: string, run: () => Evidence[]) => {
      const hit = recent.get(key);
      if (hit) return hit.map((row) => ({ ...row }));
      const rows = run();
      if (rows.length <= 160) {
        if (recent.size >= 12) recent.delete(recent.keys().next().value!);
        recent.set(
          key,
          rows.map((row) => ({ ...row }))
        );
      }
      return rows;
    };
    return {
      total,
      reused,
      updated,
      failed,
      partial,
      waiting,
      warnings,
      corpusHash: hash(JSON.stringify(digests.sort())),
      together: (groups: string[][], limit: number) =>
        ranked(JSON.stringify([groups, limit]), () => searchTogether(db, scope, groups, limit)),
      rank: (query: string, limit: number, required?: string) =>
        ranked(JSON.stringify([query, limit, required]), () =>
          search(db, scope, query, limit, required)
        ),
      reference: (anchor: string, source?: string) => {
        // Resolve only indexed paths, never open a link supplied by a document.
        let target = source;
        if (!target) {
          const name = anchor
            .replace(/\\/g, '/')
            .replace(/^wiki\//, '')
            .replace(/\.md$/i, '');
          const paths = db
            .prepare(
              'SELECT path FROM indexed_files p WHERE (' +
                scope +
                ') AND (lower(path)=lower(?) OR lower(path)=lower(?) OR lower(substr(path,-length(?)))=lower(?)) LIMIT 2'
            )
            .all(name + '.md', 'wiki/' + name + '.md', '/' + name + '.md', '/' + name + '.md') as {
            path: string;
          }[];
          if (paths.length !== 1) return [];
          target = paths[0].path;
        }
        const sql =
          'SELECT ' +
          columns +
          ' FROM passages p WHERE (' +
          scope +
          ') AND p.path=? ' +
          (source ? 'AND instr(p.text,?)>0 ' : '') +
          'ORDER BY block,offset LIMIT 40';
        return db
          .prepare(sql)
          .all(target, ...(source ? [anchor] : [])) as unknown as RetrievalChunk[];
      },
      adjacent: (row: RetrievalChunk, forward: boolean) => {
        if (row.block == null || row.offset == null) return;
        const direction = forward ? 'ASC' : 'DESC';
        const sql =
          'SELECT ' +
          columns +
          ' FROM passages p WHERE (' +
          scope +
          ') AND path=? AND hash=? AND (block,offset) ' +
          (forward ? '>' : '<') +
          ' (?,?) ORDER BY block ' +
          direction +
          ',offset ' +
          direction +
          ' LIMIT 1';
        return db.prepare(sql).get(row.path, row.hash, row.block, row.offset) as
          | RetrievalChunk
          | undefined;
      },
      vectorCatalog: async (current = signal) =>
        (shared.keys ??= await catalog(db, scope, current)),
      get chunks() {
        return (cached ??= db
          .prepare('SELECT ' + columns + ' FROM passages p WHERE ' + scope + ' ORDER BY p.id')
          .all() as unknown as RetrievalChunk[]);
      }
    };
  }
}
export type Corpus = Awaited<ReturnType<PassageIndex['sync']>>;
