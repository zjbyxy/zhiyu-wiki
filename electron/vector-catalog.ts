import type { DatabaseSync } from 'node:sqlite';
import { hash } from './library';
import { columns } from './retrieval';
import type { RetrievalChunk } from './vector-index';

// Keep citation identity distinct from the input used to compute an embedding.
export const chunkKey = (c: RetrievalChunk) =>
  hash(JSON.stringify(['chunk-1', c.path, c.hash, c.title, c.location, c.text]));
export const vectorInput = (c: RetrievalChunk) => c.title.slice(0, 200) + '\n' + c.text;
export type Slot = { id: number; key: string; legacy: string; chars: number; wiki?: number };
export type Catalog = { slots: Slot[]; read: (id: number) => RetrievalChunk };
function slot(id: number, chunk: RetrievalChunk): Slot {
  const input = vectorInput(chunk);
  return {
    id,
    key: hash('input-1\n' + input),
    legacy: chunkKey(chunk),
    chars: input.length,
    wiki: Number(chunk.path.startsWith('wiki/'))
  };
}
export function inMemory(chunks: RetrievalChunk[]): Catalog {
  return { slots: chunks.map((c, i) => slot(i, c)), read: (id) => chunks[id] };
}

// Built lazily on first vector use. Subsequent questions read compact keys only.
// The trigger removes old identities even if an older client replaces a passage.
export async function catalog(
  db: DatabaseSync,
  scope: string,
  signal: AbortSignal
): Promise<Catalog> {
  db.exec(
    'CREATE TABLE IF NOT EXISTS passage_keys(id INTEGER PRIMARY KEY,key TEXT NOT NULL,legacy TEXT NOT NULL,chars INTEGER NOT NULL);' +
      'CREATE TRIGGER IF NOT EXISTS drop_passage_key AFTER DELETE ON passages BEGIN DELETE FROM passage_keys WHERE id=old.id; END;'
  );
  const pending = db.prepare(
    'SELECT p.id,' +
      columns +
      ' FROM passages p LEFT JOIN passage_keys k ON k.id=p.id WHERE (' +
      scope +
      ') AND p.id>? AND k.id IS NULL ORDER BY p.id LIMIT 400'
  );
  const insert = db.prepare('INSERT INTO passage_keys VALUES(?,?,?,?)');
  let after = 0;
  while (true) {
    signal.throwIfAborted();
    const rows = pending.all(after) as unknown as (RetrievalChunk & { id: number })[];
    if (!rows.length) break;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of rows) {
        const s = slot(row.id, row);
        insert.run(s.id, s.key, s.legacy, s.chars);
        after = s.id;
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    await new Promise((r) => setImmediate(r));
  }
  const slots = db
    .prepare(
      "SELECT k.*, p.path LIKE 'wiki/%' AS wiki FROM passages p JOIN passage_keys k ON k.id=p.id WHERE " +
        scope +
        ' ORDER BY p.id'
    )
    .all() as unknown as Slot[];
  const load = db.prepare(
    'SELECT ' + columns + ' FROM passages p WHERE (' + scope + ') AND p.id=?'
  );
  return {
    slots,
    read(id) {
      const row = load.get(id);
      if (!row) throw Error('资料索引发生变化，请重新检查');
      return row as unknown as RetrievalChunk;
    }
  };
}
