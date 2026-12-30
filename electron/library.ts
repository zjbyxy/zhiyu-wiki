import { linksOf, wikiTargets } from '../src/wiki-links';
import { IngestStatus } from './ingest-status';
import { visionNotes } from './vision-cache';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import matter from 'gray-matter';
import type { Change, LibraryInfo, Page, Source, Task, Transaction } from '../src/shared';

export const hash = (s: string | null) =>
  s === null ? 'missing' : crypto.createHash('sha256').update(s).digest('hex');
export const normalize = (s: string) => s.replaceAll('\\', '/');
const supported = new Set(['.md', '.txt', '.pdf', '.docx', '.png', '.jpg', '.jpeg']);
const ignored = new Set(['.git', '.obsidian', '.llmwiki', 'node_modules', '90_原始资料']);
export { linksOf };
export const defaultRules =
  '使用中文，结论先行。每条关键结论附来源路径和页码或章节。保留不同观点并明确分歧；不能把推测当成事实。优先更新已有词条，禁止修改原始资料。';
const stamp = () => new Date().toISOString();
type Journal = {
  id: string;
  date: string;
  label: string;
  status: string;
  changes: Change[];
  undoOf?: string;
};

export class Library {
  root: string;
  db: DatabaseSync;
  warnings: string[] = [];
  blocked = false;
  // Injection point only for crash-recovery tests, never reachable over IPC.
  afterWrite?: (index: number) => void;
  constructor(root: string, create = false) {
    this.root = fs.realpathSync(root);
    if (create) {
      if (fs.readdirSync(root).length) throw new Error('新知识库需要一个空文件夹，请另建文件夹。');
      for (const dir of [
        'raw',
        'sources',
        'wiki/concepts',
        'wiki/entities',
        'wiki/summaries',
        'wiki/syntheses'
      ])
        fs.mkdirSync(path.join(root, dir), { recursive: true });
      fs.writeFileSync(
        path.join(root, 'wiki/index.md'),
        '# 知识库索引\n\n欢迎来到你的 LLM Wiki。\n'
      );
      fs.writeFileSync(path.join(root, 'wiki/log.md'), '# 知识库日志\n');
    }
    if (!fs.existsSync(path.join(root, 'wiki')))
      throw new Error('未找到 wiki 文件夹，请选择兼容知识库，或使用“创建新库”。');
    this.safeWrite('wiki/index.md');
    this.safeWrite('.llmwiki/index.sqlite');
    this.safeWrite('.llmwiki/transactions/probe.json');
    this.safeWrite('.llmwiki/index.sqlite-wal');
    this.safeWrite('.llmwiki/index.sqlite-shm');
    fs.mkdirSync(path.join(root, '.llmwiki/transactions'), { recursive: true });
    this.db = new DatabaseSync(path.join(root, '.llmwiki/index.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS pages(path TEXT PRIMARY KEY,title TEXT,content TEXT,hash TEXT,updated REAL);
      CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(path UNINDEXED,title,content,tokenize='trigram');
      CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);`);
    for (const t of this.tasks())
      if (['queued', 'parsing', 'generating'].includes(t.status)) {
        t.status = 'failed';
        t.error = '上次运行已中断，原始资料和正式页面未更改。可重试。';
        this.putTask(t);
      }
    this.recover();
    this.refresh();
  }
  close() {
    this.db.close();
  }
  safeWrite(relative: string): string {
    if (
      typeof relative !== 'string' ||
      relative.includes('\0') ||
      relative.includes(':') ||
      relative.includes('\\') ||
      path.isAbsolute(relative)
    )
      throw new Error('无效路径');
    const pieces = relative.split('/');
    if (
      !['wiki', 'sources', '.llmwiki'].includes(pieces[0]) ||
      pieces.some(
        (p) =>
          !p ||
          p === '..' ||
          p === '.' ||
          /[<>"|?*]/.test(p) ||
          /[. ]$/.test(p) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(p)
      )
    )
      throw new Error('路径不在可写范围内');
    let current = this.root;
    for (const piece of pieces) {
      current = path.join(current, piece);
      try {
        if (fs.lstatSync(current).isSymbolicLink())
          throw new Error('不能写入目录链接或符号链接：' + relative);
      } catch (e: any) {
        if (e.code !== 'ENOENT') throw e;
      }
    }
    return current;
  }
  read(relative: string): string | null {
    const p = this.safeWrite(relative);
    try {
      return fs.readFileSync(p, 'utf8');
    } catch (e: any) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  }
  private atomic(relative: string, content: string) {
    const file = this.safeWrite(relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      const fd = fs.openSync(tmp, 'wx');
      try {
        fs.writeFileSync(fd, content);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, file);
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
  }
  private walk(base: string, follow = false): string[] {
    const result: string[] = [],
      visited = new Set<string>();
    const walk = (dir: string, depth: number) => {
      if (depth > 24 || result.length > 20000) {
        this.warnings.push('目录过大，部分资料未列出，请缩小资料目录。');
        return;
      }
      let real: string;
      try {
        real = fs.realpathSync(dir);
      } catch {
        this.warnings.push('目录链接失效或不可读：' + normalize(path.relative(this.root, dir)));
        return;
      }
      if (visited.has(real.toLowerCase())) return;
      visited.add(real.toLowerCase());
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        this.warnings.push('无法读取目录：' + dir);
        return;
      }
      for (const e of entries) {
        if (ignored.has(e.name) || e.name.startsWith('.')) continue;
        const p = path.join(dir, e.name);
        try {
          if (e.isSymbolicLink() && !follow) {
            this.warnings.push('跳过 Wiki 中的链接：' + e.name);
            continue;
          }
          if (fs.statSync(p).isDirectory()) walk(p, depth + 1);
          else result.push(normalize(path.relative(this.root, p)));
        } catch {
          this.warnings.push('资料链接失效：' + normalize(path.relative(this.root, p)));
        }
      }
    };
    if (fs.existsSync(path.join(this.root, base))) walk(path.join(this.root, base), 0);
    return result;
  }
  private wikiStamps = new Map<string, string>();
  refresh(incremental = false) {
    this.warnings = this.blocked
      ? ['存在恢复冲突，保存已暂停。请恢复冲突文件后点击“重新检查恢复”。']
      : [];
    const pages: Page[] = [];
    const old = new Set(
      (this.db.prepare('SELECT path FROM pages').all() as { path: string }[]).map((row) => row.path)
    );
    const stamps = new Map<string, string>();
    for (const p of this.walk('wiki').filter((p) => p.endsWith('.md'))) {
      try {
        const filename = this.safeWrite(p);
        const stat = fs.statSync(filename, { bigint: true });
        const stamp = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
        if (incremental && this.wikiStamps.get(p) === stamp && old.has(p)) {
          stamps.set(p, stamp);
          old.delete(p);
          continue;
        }
        const content = this.read(p)!;
        let title = path.basename(p, '.md');
        // Only parse a restricted YAML schema: never instantiate tagged objects.
        try {
          const m = matter(content);
          title = String(m.data.title || content.match(/^#\s+(.+)$/m)?.[1] || title);
        } catch {
          this.warnings.push('页面属性无法解析：' + p);
        }
        pages.push({
          path: p,
          title,
          content,
          hash: hash(content),
          links: linksOf(content),
          updated: Number(stat.mtimeNs) / 1e6
        });
        stamps.set(p, stamp);
      } catch {
        this.warnings.push('页面不可读：' + p);
      }
    }
    this.db.exec('BEGIN');
    try {
      const drop = this.db.prepare('DELETE FROM pages WHERE path=?');
      const unindex = this.db.prepare('DELETE FROM search WHERE path=?');
      for (const p of old) {
        drop.run(p);
        unindex.run(p);
      }
      const put = this.db.prepare('INSERT INTO pages VALUES(?,?,?,?,?)'),
        search = this.db.prepare('INSERT INTO search VALUES(?,?,?)');
      for (const p of pages) {
        put.run(p.path, p.title, p.content, p.hash, p.updated);
        search.run(p.path, p.title, p.content);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    this.wikiStamps = stamps;
    return incremental ? this.pages() : pages;
  }
  pages(): Page[] {
    return (this.db.prepare('SELECT * FROM pages ORDER BY path').all() as any[]).map((p) => ({
      ...p,
      links: linksOf(p.content)
    }));
  }
  search(query: string): Page[] {
    query = query.trim();
    if (!query) return this.pages();
    const escaped = query.replaceAll('!', '!!').replaceAll('%', '!%').replaceAll('_', '!_');
    const rows =
      [...query].length < 3
        ? this.db
            .prepare(
              "SELECT * FROM pages WHERE title LIKE ? ESCAPE '!' OR content LIKE ? ESCAPE '!' LIMIT 100"
            )
            .all(`%${escaped}%`, `%${escaped}%`)
        : this.db
            .prepare(
              'SELECT p.* FROM search s JOIN pages p ON p.path=s.path WHERE search MATCH ? ORDER BY rank LIMIT 100'
            )
            .all('"' + query.replaceAll('"', '""') + '"');
    return (rows as any[]).map((p) => ({ ...p, links: linksOf(p.content) }));
  }
  sources(): Source[] {
    const all = new Set([...this.walk('raw', true), ...this.walk('sources', true)]);
    const remaps: Record<string, string> = JSON.parse(this.meta('sourceRemaps') || '{}');
    for (const [logical, physical] of Object.entries(remaps)) {
      const visited = new Set<string>();
      const scan = (rel: string, file: string, depth: number) => {
        if (depth > 24 || all.size > 20000) return;
        try {
          const real = fs.realpathSync(file);
          if (visited.has(real.toLowerCase())) return;
          visited.add(real.toLowerCase());
          if (fs.statSync(file).isDirectory()) {
            for (const e of fs.readdirSync(file, { withFileTypes: true }))
              if (!ignored.has(e.name) && !e.name.startsWith('.'))
                scan(rel + '/' + e.name, path.join(file, e.name), depth + 1);
          } else all.add(rel);
        } catch {
          this.warnings.push('重新定位的资料不可读：' + rel);
        }
      };
      scan(logical, physical, 0);
      this.warnings = this.warnings.filter(
        (w) => !w.endsWith('：' + logical) || w.startsWith('重新定位')
      );
    }
    return [...all]
      .filter((p) => supported.has(path.extname(p).toLowerCase()))
      .flatMap((p) => {
        try {
          return [{ path: p, name: path.basename(p), size: fs.statSync(this.sourcePath(p)).size }];
        } catch {
          this.warnings.push('资料不可读：' + p);
          return [];
        }
      });
  }
  sourcePath(relative: string) {
    if (
      typeof relative !== 'string' ||
      !/^(raw|sources)\//.test(relative) ||
      relative.includes('\\') ||
      relative.includes(':') ||
      relative.split('/').includes('..') ||
      relative.includes('\0')
    )
      throw new Error('无效资料路径');
    const remaps: Record<string, string> = JSON.parse(this.meta('sourceRemaps') || '{}');
    const prefix = Object.keys(remaps)
      .sort((a, b) => b.length - a.length)
      .find((k) => relative === k || relative.startsWith(k + '/'));
    return prefix
      ? path.join(remaps[prefix], ...relative.slice(prefix.length).split('/').filter(Boolean))
      : path.join(this.root, relative);
  }
  relocate(relative: string, selected: string) {
    if (
      !/^(raw|sources)\//.test(relative) ||
      relative.includes('..') ||
      relative.includes('\\') ||
      relative.includes(':')
    )
      throw new Error('仅可重新定位资料路径');
    const remaps = JSON.parse(this.meta('sourceRemaps') || '{}');
    remaps[relative] = fs.realpathSync(selected);
    this.meta('sourceRemaps', JSON.stringify(remaps));
  }
  importFiles(files: string[]) {
    const inputs: string[] = [],
      seen = new Set<string>();
    const collect = (p: string, depth = 0) => {
      if (depth > 24 || inputs.length > 2000) throw new Error('单次最多导入 2000 个文件');
      const real = fs.realpathSync(p);
      if (seen.has(real.toLowerCase())) return;
      seen.add(real.toLowerCase());
      if (fs.statSync(p).isDirectory()) {
        for (const e of fs.readdirSync(p, { withFileTypes: true }))
          if (!e.isSymbolicLink() && !ignored.has(e.name) && !e.name.startsWith('.'))
            collect(path.join(p, e.name), depth + 1);
      } else if (supported.has(path.extname(p).toLowerCase())) inputs.push(p);
    };
    files.forEach((p) => collect(p));
    const imported: string[] = [];
    for (const f of inputs) {
      const parsed = path.parse(f);
      let rel = 'sources/' + parsed.base,
        i = 1;
      while (fs.existsSync(this.safeWrite(rel))) rel = `sources/${parsed.name}-${i++}${parsed.ext}`;
      fs.mkdirSync(path.dirname(this.safeWrite(rel)), { recursive: true });
      fs.copyFileSync(f, this.safeWrite(rel), fs.constants.COPYFILE_EXCL);
      imported.push(rel);
    }
    return imported;
  }
  meta(key: string, value?: string): string {
    if (value !== undefined)
      this.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(key, value);
    return String(
      (this.db.prepare('SELECT value FROM meta WHERE key=?').get(key) as any)?.value || ''
    );
  }
  rules() {
    if (this.meta('rules')) return this.meta('rules');
    const existing = path.join(this.root, 'AGENTS.md');
    if (fs.existsSync(existing) && !fs.lstatSync(existing).isSymbolicLink())
      return defaultRules + '\n\n现有知识库规则：\n' + fs.readFileSync(existing, 'utf8');
    return defaultRules;
  }
  sourceHash(relative: string) {
    return crypto
      .createHash('sha256')
      .update(fs.readFileSync(this.sourcePath(relative)))
      .digest('hex');
  }
  visualHash(relative: string, digest = this.sourceHash(relative)) {
    return hash(
      JSON.stringify(
        visionNotes(this, relative, digest)
          .filter((n) => n.accepted)
          .sort((a, b) => a.assetId.localeCompare(b.assetId))
          .map((n) => [n.assetId, n.text])
      )
    );
  }
  verifySources(task: Task) {
    for (const [p, h] of Object.entries(task.visualHashes || {}))
      if (this.visualHash(p) !== h) throw new Error('图片解读已发生变化，请重新整理：' + p);
    for (const [p, h] of Object.entries(task.sourceHashes || {}))
      if (this.sourceHash(p) !== h) throw new Error('来源资料已发生变化，请重新整理：' + p);
  }
  tasks(): Task[] {
    return (this.db.prepare('SELECT json FROM tasks ORDER BY rowid DESC').all() as any[]).map((x) =>
      JSON.parse(x.json)
    );
  }
  putTask(task: Task) {
    this.db
      .prepare('INSERT INTO tasks VALUES(?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json')
      .run(task.id, JSON.stringify(task));
  }
  private journals(): Journal[] {
    return fs
      .readdirSync(path.join(this.root, '.llmwiki/transactions'))
      .filter((p) => p.endsWith('.json'))
      .map((p) => JSON.parse(fs.readFileSync(this.safeWrite('.llmwiki/transactions/' + p), 'utf8')))
      .sort((a, b) => b.date.localeCompare(a.date));
  }
  transactions(): Transaction[] {
    return this.journals().map((j) => ({
      id: j.id,
      date: j.date,
      label: j.label,
      status: j.status,
      paths: j.changes.map((c) => c.path)
    }));
  }
  private saveJournal(j: Journal) {
    this.atomic(`.llmwiki/transactions/${j.id}.json`, JSON.stringify(j, null, 2));
  }
  private restore(j: Journal) {
    let conflict = false;
    for (const c of [...j.changes].reverse()) {
      const current = this.read(c.path);
      if (hash(current) === hash(c.before)) continue;
      if (hash(current) !== hash(c.after)) {
        conflict = true;
        continue;
      }
      if (c.before === null) fs.unlinkSync(this.safeWrite(c.path));
      else this.atomic(c.path, c.before);
    }
    j.status = conflict ? 'recovery-conflict' : 'rolled-back';
    this.saveJournal(j);
    if (conflict) this.blocked = true;
  }
  recover() {
    this.blocked = false;
    for (const j of this.journals()) {
      if (['prepared', 'applying', 'recovery-conflict'].includes(j.status)) this.restore(j);
      if (j.status === 'committed' && j.undoOf) {
        const old = this.journals().find((x) => x.id === j.undoOf);
        if (old && old.status !== 'undone') {
          old.status = 'undone';
          this.saveJournal(old);
        }
      }
    }
    // A crash after file commit but before task persistence must not cause duplicate writes.
    for (const t of this.tasks())
      if (t.status === 'review') {
        const j = this.journals().find(
          (j) => j.label === '整理任务 ' + t.id && j.status === 'committed'
        );
        if (j) {
          t.status = 'completed';
          t.transactionId = j.id;
          this.putTask(t);
        }
      }
  }
  private validate(c: Change) {
    if (!/^wiki\/(concepts|entities|summaries|syntheses)\/[^/]+\.md$/.test(c.path))
      throw new Error('页面必须保存到 Wiki 分类目录，不能覆盖索引或来源');
    this.safeWrite(c.path);
    if (typeof c.after !== 'string' || c.after.length > 500000 || !c.after.trim())
      throw new Error('页面内容为空或过大');
    if (hash(this.read(c.path)) !== c.baseHash || hash(c.before) !== c.baseHash)
      throw new Error('文件已被外部修改，请重新审阅：' + c.path);
  }
  brokenLinks(changes: Change[]): string[] {
    const all = this.pages()
      .filter((p) => !changes.some((c) => c.path === p.path))
      .map((p) => p.path)
      .concat(changes.map((c) => c.path));
    const resolve = wikiTargets(all);
    const warnings: string[] = [];
    for (const c of changes)
      for (const link of linksOf(c.after)) {
        if (/^(raw|sources)\//.test(link)) {
          try {
            if (!fs.existsSync(this.sourcePath(link))) warnings.push(`来源失效：${link}`);
          } catch {
            warnings.push(`来源无效：${link}`);
          }
          continue;
        }
        const matches = resolve(link);
        if (matches.length !== 1)
          warnings.push(
            `${c.path} → ${link}：${matches.length ? '同名链接不明确，请改为完整路径' : '链接目标不存在'}`
          );
      }
    return [...new Set(warnings)];
  }
  commit(changes: Change[], label: string) {
    if (this.blocked) throw new Error('请先解决恢复冲突');
    changes = changes.filter((c) => c.accepted);
    if (!changes.length) throw new Error('至少接受一个页面');
    const paths = changes.map((c) => c.path.toLowerCase());
    if (new Set(paths).size !== paths.length) throw new Error('变更包含重复路径');
    changes.forEach((c) => this.validate(c));
    const broken = this.brokenLinks(changes);
    if (broken.length) throw new Error('请修复链接后保存：\n' + broken.join('\n'));
    const indexBefore = this.read('wiki/index.md'),
      logBefore = this.read('wiki/log.md');
    let index = indexBefore || '# 知识库索引\n';
    for (const c of changes)
      if (
        !index.includes(`[[${c.path.slice(5, -3)}`) &&
        !index.includes(`[[${path.basename(c.path, '.md')}]]`)
      )
        index += `\n- [[${c.path.slice(5, -3)}|${path.basename(c.path, '.md')}]]`;
    const log = `# 知识库日志\n\n## ${stamp()} · ${label}\n${changes.map((c) => '- [[' + c.path.slice(5, -3) + ']]').join('\n')}\n\n${(logBefore || '').replace(/^# 知识库日志\s*/, '')}`;
    const metadata = (p: string, before: string | null, after: string): Change => ({
      path: p,
      before,
      after,
      baseHash: hash(before),
      reason: '同步索引日志',
      accepted: true
    });
    const j: Journal = {
      id: crypto.randomUUID(),
      date: stamp(),
      label,
      status: 'prepared',
      changes: [
        ...changes,
        metadata('wiki/index.md', indexBefore, index),
        metadata('wiki/log.md', logBefore, log)
      ]
    };
    this.apply(j);
    this.refresh();
    return j.id;
  }
  private apply(j: Journal) {
    this.saveJournal(j);
    try {
      j.status = 'applying';
      this.saveJournal(j);
      j.changes.forEach((c, i) => {
        if (hash(this.read(c.path)) !== c.baseHash)
          throw new Error('保存时发现外部修改：' + c.path);
        if ((c.after as string | null) === null) fs.unlinkSync(this.safeWrite(c.path));
        else this.atomic(c.path, c.after);
        this.afterWrite?.(i);
      });
      j.status = 'committed';
      this.saveJournal(j);
    } catch (e) {
      this.restore(j);
      throw e;
    }
  }
  undo(id: string) {
    if (this.blocked) throw new Error('请先解决恢复冲突');
    const j = this.journals().find((j) => j.id === id);
    if (!j || j.status !== 'committed') throw new Error('此记录不可撤销');
    for (const c of j.changes)
      if (hash(this.read(c.path)) !== hash(c.after))
        throw new Error('撤销冲突，文件已有后续修改：' + c.path);
    const undo: Journal = {
      id: crypto.randomUUID(),
      date: stamp(),
      label: '撤销 ' + j.label,
      status: 'prepared',
      undoOf: j.id,
      changes: j.changes.map((c) => ({
        ...c,
        before: c.after,
        after: c.before as string,
        baseHash: hash(c.after)
      }))
    };
    this.apply(undo);
    j.status = 'undone';
    this.saveJournal(j);
    this.refresh();
  }
  private ingestStatus = new IngestStatus();
  overview() {
    return this.ingestStatus.overview(this, this.info());
  }
  info(): LibraryInfo {
    return {
      root: this.root,
      name: path.basename(this.root),
      pages: this.pages(),
      sources: this.sources(),
      tasks: this.tasks(),
      transactions: this.transactions(),
      warnings: [...new Set(this.warnings)],
      rules: this.rules()
    };
  }
}
