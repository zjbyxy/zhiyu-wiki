import fs from 'node:fs/promises';
import { createReadStream, constants } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Library } from './library';
import type { ImportBatch, ImportItem } from '../src/import-types';
import { readSource, initializeSourceCache } from './source-cache';

type Entry = ImportItem & { input: string; digest?: string; owned?: boolean };
type Stored = Omit<ImportBatch, 'items'> & { items: Entry[] };
const extensions = new Set(['.md', '.txt', '.pdf', '.docx', '.png', '.jpg', '.jpeg']);
const ignored = new Set(['.git', '.obsidian', '.llmwiki', 'node_modules']);
const sizeLimit = 50 * 1024 * 1024;
async function digest(file: string, signal?: AbortSignal) {
  const hash = crypto.createHash('sha256');
  const stream = createReadStream(file, { signal });
  for await (const bytes of stream) hash.update(bytes);
  return hash.digest('hex');
}
const keyOf = (file: string, hash: string) => path.extname(file).toLowerCase() + ':' + hash;

/** Copy/parse only. No network and no changes to formal Wiki pages. */
export class ImportQueue {
  private active?: AbortController;
  private scanning = false;
  constructor(
    private lib: Library,
    private ocr = () => false,
    private changed = () => {},
    private parse = readSource
  ) {
    initializeSourceCache(lib);
    lib.db.exec('CREATE TABLE IF NOT EXISTS imports(id TEXT PRIMARY KEY,json TEXT NOT NULL)');
    for (const batch of this.records())
      if (batch.status === 'running') {
        batch.status = 'paused';
        batch.progress = '上次导入中断，可继续；已完成文件保留';
        for (const item of batch.items)
          if (['copying', 'parsing'].includes(item.status)) item.status = 'ready';
        this.save(batch);
      }
  }
  get busy() {
    return !!this.active || this.scanning;
  }
  private records(): Stored[] {
    return this.lib.db
      .prepare('SELECT json FROM imports ORDER BY rowid DESC')
      .all()
      .map((x: any) => JSON.parse(x.json));
  }
  private get(id: string) {
    const row = this.lib.db.prepare('SELECT json FROM imports WHERE id=?').get(id) as
      | { json: string }
      | undefined;
    if (!row) throw new Error('导入记录不存在');
    return JSON.parse(row.json) as Stored;
  }
  private save(b: Stored) {
    this.lib.db
      .prepare('INSERT INTO imports VALUES(?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json')
      .run(b.id, JSON.stringify(b));
  }
  private public(b: Stored): ImportBatch {
    return { ...b, items: b.items.map(({ input, digest, owned, ...item }) => item) };
  }
  state() {
    return this.records().map((b) => this.public(b));
  }
  cancel() {
    this.active?.abort();
  }
  async plan(paths: string[]): Promise<ImportBatch> {
    if (this.busy) throw new Error('请先等待或暂停当前导入');
    this.scanning = true;
    try {
      const batch: Stored = {
        id: crypto.randomUUID(),
        created: new Date().toISOString(),
        status: 'preview',
        progress: '请核对文件后确认导入；不会调用模型',
        items: []
      };
      const seen = new Set<string>();
      let visited = 0;
      const add = (input: string, relative: string, size: number, error?: string) => {
        if (batch.items.length >= 2000)
          throw new Error('本次包含超过 2000 个文件，请分批选择；尚未复制文件');
        batch.items.push({
          id: crypto.randomUUID(),
          name: path.basename(input),
          input,
          relative,
          size,
          status: error ? 'skipped' : 'ready',
          error
        });
      };
      const scan = async (input: string, relative: string, depth: number): Promise<void> => {
        if (++visited > 20000 || depth > 24)
          throw new Error('目录过大或过深，请选择较小的子目录；尚未复制文件');
        let stat;
        try {
          stat = await fs.lstat(input);
        } catch {
          add(input, relative, 0, '文件不可读取');
          return;
        }
        if (stat.isSymbolicLink()) {
          add(input, relative, 0, '跳过目录链接或符号链接，请直接选择实际资料目录');
          return;
        }
        const real = await fs.realpath(input);
        if (seen.has(real.toLowerCase())) return;
        seen.add(real.toLowerCase());
        if (stat.isDirectory()) {
          const relToRoot = path.relative(this.lib.root, real);
          if (relToRoot === '' || (!relToRoot.startsWith('..') && !path.isAbsolute(relToRoot))) {
            add(input, relative, 0, '已在当前知识库内，无需再次导入');
            return;
          }
          let children;
          try {
            children = await fs.readdir(input, { withFileTypes: true });
          } catch {
            add(input, relative, 0, '文件夹不可读取');
            return;
          }
          for (const child of children.sort((a, b) => a.name.localeCompare(b.name)))
            if (!child.name.startsWith('.') && !ignored.has(child.name))
              await scan(path.join(input, child.name), relative + '/' + child.name, depth + 1);
        } else if (stat.isFile()) {
          add(
            input,
            relative,
            stat.size,
            !extensions.has(path.extname(input).toLowerCase())
              ? '暂不支持此格式'
              : stat.size > sizeLimit
                ? '超过 50 MB，请拆分文件'
                : undefined
          );
        }
      };
      for (const input of paths) await scan(input, path.basename(input), 0);
      const known = new Map<string, string>();
      for (const source of this.lib.sources())
        if (source.size <= sizeLimit) {
          try {
            known.set(
              keyOf(source.path, await digest(this.lib.sourcePath(source.path))),
              source.path
            );
          } catch {
            /* An unreadable existing source cannot prove a duplicate. */
          }
        }
      for (const item of batch.items)
        if (item.status === 'ready') {
          try {
            this.lib.safeWrite('sources/' + item.relative);
            item.digest = await digest(item.input);
            const key = keyOf(item.input, item.digest),
              existing = known.get(key);
            if (existing) {
              item.status = 'duplicate';
              item.target = existing;
            }
            // Within-batch duplicates are resolved during execution, after the first copy succeeds.
          } catch (e: any) {
            item.status = 'skipped';
            item.error = e.message;
          }
        }
      this.save(batch);
      return this.public(batch);
    } finally {
      this.scanning = false;
    }
  }
  start(id: string): ImportBatch {
    if (this.busy) throw new Error('已有导入任务运行中');
    const batch = this.get(id);
    for (const item of batch.items)
      if (item.status === 'failed') {
        item.status = 'ready';
        item.error = undefined;
      }
    if (!batch.items.some((i) => i.status === 'ready')) throw new Error('没有待处理文件');
    batch.status = 'running';
    batch.ocr = this.ocr();
    batch.progress = '准备复制与解析';
    this.save(batch);
    const controller = new AbortController();
    this.active = controller;
    void this.run(batch, controller.signal).finally(() => {
      this.active = undefined;
      this.changed();
    });
    return this.public(batch);
  }
  private async run(batch: Stored, signal: AbortSignal) {
    try {
      const known = new Map<string, string>();
      for (const source of this.lib.sources())
        if (source.size <= sizeLimit) {
          signal.throwIfAborted();
          try {
            known.set(
              keyOf(source.path, await digest(this.lib.sourcePath(source.path), signal)),
              source.path
            );
          } catch {
            signal.throwIfAborted();
          }
        }
      for (const [index, item] of batch.items.entries()) {
        if (item.status !== 'ready') continue;
        signal.throwIfAborted();
        const tempRelative = `.llmwiki/import-${batch.id}-${item.id}.tmp`;
        try {
          batch.progress = `${index + 1}/${batch.items.length} · ${item.name}`;
          const expected = item.digest!;
          // Interrupted copies are reused only if their exact reserved path still has the planned bytes.
          let copied = false;
          if (item.owned && item.target) {
            const target = this.lib.safeWrite(item.target);
            try {
              if ((await digest(target, signal)) !== expected)
                throw new Error('已导入副本被修改，请保留该文件并重新选择原资料导入');
              copied = true;
            } catch (e: any) {
              if (e.code !== 'ENOENT') throw e;
            }
          }
          if (!copied) {
            if (
              (await fs.lstat(item.input)).isSymbolicLink() ||
              (await fs.stat(item.input)).size !== item.size ||
              (await digest(item.input, signal)) !== expected
            )
              throw new Error('原资料在预览后发生变化，请重新选择导入');
            const key = keyOf(item.input, expected),
              existing = known.get(key);
            if (existing && existing !== item.target) {
              // Recheck deduplication against current bytes, not a stale preview.
              if ((await digest(this.lib.sourcePath(existing), signal)) === expected) {
                item.status = 'duplicate';
                item.target = existing;
                this.save(batch);
                continue;
              }
            }
            item.status = 'copying';
            this.save(batch);
            const temp = this.lib.safeWrite(tempRelative);
            await fs.copyFile(item.input, temp);
            if ((await digest(temp, signal)) !== expected)
              throw new Error('复制期间原资料发生变化，请重新选择导入');
            const parsed = path.posix.parse(item.relative);
            let suffix = 0;
            for (;;) {
              signal.throwIfAborted();
              const rel = `sources/${parsed.dir ? parsed.dir + '/' : ''}${parsed.name}${suffix ? '-' + suffix : ''}${parsed.ext}`;
              const target = this.lib.safeWrite(rel);
              await fs.mkdir(path.dirname(target), { recursive: true });
              this.lib.safeWrite(rel);
              item.target = rel;
              item.owned = true;
              this.save(batch);
              // Same-volume exclusive hard link publishes a complete file and never replaces existing content.
              try {
                await fs.link(temp, target);
                break;
              } catch (e: any) {
                if (e.code !== 'EEXIST')
                  throw new Error(
                    '无法安全创建资料副本，请确认知识库磁盘支持硬链接（如 NTFS）且有写入权限：' +
                      e.code
                  );
                suffix++;
              }
            }
            known.set(key, item.target!);
          }
          signal.throwIfAborted();
          item.status = 'parsing';
          this.save(batch);
          this.changed();
          const result = await this.parse(this.lib, item.target!, {
            ocr: batch.ocr,
            signal,
            progress: (text) => {
              batch.progress = text;
              this.save(batch);
            }
          });
          item.warnings = result.warnings;
          item.status = result.blocks.length ? 'completed' : 'stored';
          item.error = undefined;
        } catch (e: any) {
          if (signal.aborted) {
            item.status = 'ready';
            throw e;
          }
          item.status = 'failed';
          item.error = e.message || '导入失败';
        } finally {
          await fs.unlink(this.lib.safeWrite(tempRelative)).catch(() => {});
          this.save(batch);
          this.changed();
        }
      }
      batch.status = batch.items.some(
        (i) => i.status === 'failed' || i.status === 'skipped' || i.status === 'stored'
      )
        ? 'partial'
        : 'completed';
      batch.progress = '导入处理结束；请查看逐文件结果。AI 整理需另行发起';
    } catch (e: any) {
      batch.status = 'paused';
      batch.progress = signal.aborted
        ? '已暂停；已完成文件保留，可继续'
        : '导入中断，可继续：' + e.message;
    } finally {
      this.save(batch);
    }
  }
}
