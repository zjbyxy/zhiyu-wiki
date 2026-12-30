import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

// Portable user data only. Machine paths, temporary jobs, imports and text
// indexes are intentionally absent. Never execute schema from a backup.
const definitions = {
  tasks: 'id TEXT PRIMARY KEY,json TEXT NOT NULL',
  meta: 'key TEXT PRIMARY KEY,value TEXT NOT NULL',
  chat_conversations:
    'id TEXT PRIMARY KEY,title TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL',
  intelligence_records:
    'id TEXT PRIMARY KEY,kind TEXT NOT NULL,json TEXT NOT NULL,created TEXT NOT NULL',
  vision_notes:
    'source TEXT NOT NULL,asset TEXT NOT NULL,json TEXT NOT NULL,PRIMARY KEY(source,asset)',
  vector_chunks:
    'fingerprint TEXT NOT NULL,id TEXT NOT NULL,dimensions INTEGER NOT NULL,vector BLOB NOT NULL,PRIMARY KEY(fingerprint,id)',
  vector_legacy_inputs: 'legacy TEXT PRIMARY KEY,key TEXT NOT NULL'
};
const portable = new Set(['chatActive', 'retrievalOptions', 'rules', 'evalCases', 'evalBaseline']);
export function checkState(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw Error('备份数据库损坏');
    const tables = db.prepare('SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL').all();
    if (
      tables.length !== Object.keys(definitions).length ||
      Object.entries(definitions).some(
        ([name, def]) =>
          !tables.some(
            (row) => row.name === name && row.sql === 'CREATE TABLE ' + name + '(' + def + ')'
          )
      )
    )
      throw Error('备份数据库结构不匹配');
    const counts: Record<string, number> = {};
    for (const name of Object.keys(definitions))
      counts[name] = Number(db.prepare('SELECT COUNT(*) AS n FROM ' + name).get()!.n);
    for (const key of db.prepare('SELECT key FROM meta').iterate())
      if (!portable.has(String(key.key))) throw Error('备份含不支持的本机设置');
    for (const table of ['tasks', 'vision_notes', 'intelligence_records']) {
      if (db.prepare('SELECT 1 FROM ' + table + ' WHERE NOT json_valid(json) LIMIT 1').get())
        throw Error('备份记录格式无效');
    }
    const drafts = Number(
      db
        .prepare("SELECT COUNT(*) AS n FROM tasks WHERE json_extract(json,'$.status')='review'")
        .get()!.n
    );
    return { counts, drafts };
  } finally {
    db.close();
  }
}

// Copy one row at a time rather than copying a live SQLite file without its WAL.
// The main process holds the library management lock throughout this operation.
export async function saveState(db: DatabaseSync, file: string, signal: AbortSignal) {
  const dest = new DatabaseSync(file);
  try {
    dest.exec('BEGIN');
    for (const [name, def] of Object.entries(definitions)) {
      dest.exec('CREATE TABLE ' + name + '(' + def + ')');
      if (!db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name=?").get(name))
        continue;
      const cols = dest
        .prepare('PRAGMA table_info(' + name + ')')
        .all()
        .map((column) => String(column.name));
      const put = dest.prepare(
        'INSERT INTO ' + name + ' VALUES(' + cols.map(() => '?').join(',') + ')'
      );
      let n = 0;
      for (const row of db
        .prepare('SELECT ' + cols.join(',') + ' FROM ' + name + ' ORDER BY rowid')
        .iterate()) {
        if (name === 'meta' && !portable.has(String(row.key))) continue;
        put.run(...cols.map((c) => row[c] as SQLInputValue));
        if (++n % 256 === 0) {
          await new Promise<void>((r) => setImmediate(r));
          signal.throwIfAborted();
        }
      }
    }
    dest.exec('COMMIT');
  } finally {
    dest.close();
  }
}
