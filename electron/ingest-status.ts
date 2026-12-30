import fs from 'node:fs';
import { initVisionCache } from './vision-cache';
import crypto from 'node:crypto';
import type { Library } from './library';
import type { LibraryInfo, Source, Task, Transaction } from '../src/shared';

type Saved = { task: Task; date: string; summaries: string[] };

// Use commit order, not task creation order. Undo can expose an earlier baseline.
export function savedSummaries(tasks: Task[], transactions: Transaction[]) {
  const byId = new Map(
    tasks
      .filter((t) => t.kind === 'ingest' && t.status === 'completed' && t.transactionId)
      .map((t) => [t.transactionId, t])
  );
  const saved = new Map<string, Saved>();
  for (const tx of transactions) {
    const task = byId.get(tx.id);
    if (!task || tx.status !== 'committed') continue;
    const accepted = task.changes.filter(
      (c) => c.accepted && c.path.startsWith('wiki/summaries/') && tx.paths.includes(c.path)
    );
    for (const path of task.sources) {
      if (saved.has(path)) continue;
      // Older drafts have no structured source list. Use the generated footer,
      // not arbitrary links in the model's text or an excluded page.
      const summaries = accepted
        .filter((c) => {
          if (c.sources) return c.sources.includes(path);
          const footer = c.after.split('## 本次整理来源').at(-1);
          return (
            c.after.includes('## 本次整理来源') &&
            footer?.split(/\r?\n/).some((line) => line.trim() === '- [[' + path + ']]')
          );
        })
        .map((c) => c.path);
      if (summaries.length) saved.set(path, { task, date: tx.date, summaries });
    }
  }
  return saved;
}

function stamp(file: string) {
  const s = fs.statSync(file, { bigint: true });
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('/');
}

// Only fingerprint previously saved inputs, and never use this display cache
// to authorize a save. Library.verifySources always reads the file again.
export class IngestStatus {
  private cache = new Map<string, { stamp: string; digest: string }>();
  private async digest(file: string) {
    const key = stamp(file),
      old = this.cache.get(file);
    if (old?.stamp === key) return old.digest;
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    if (stamp(file) !== key) throw Error('资料在检查时发生变化');
    const digest = hash.digest('hex');
    this.cache.set(file, { stamp: key, digest });
    return digest;
  }

  async overview(lib: Library, info: LibraryInfo) {
    const saved = savedSummaries(info.tasks, info.transactions);
    const pages = new Set(info.pages.map((p) => p.path));
    initVisionCache(lib);
    const illustrated = new Set(
      lib.db
        .prepare(
          "SELECT DISTINCT source FROM vision_notes WHERE json_valid(json) AND json_extract(json,'$.accepted')=1"
        )
        .all()
        .map((r) => r.source)
    );
    for (const source of info.sources) {
      if (/\.(png|jpe?g)$/i.test(source.path)) {
        source.needsVision = true;
        if (illustrated.has(source.path) && source.size <= 50 * 1024 * 1024) {
          try {
            source.needsVision =
              lib.visualHash(source.path, await this.digest(lib.sourcePath(source.path))) ===
              emptyVision;
          } catch {
            source.error = '图片暂时无法读取';
          }
        }
      }
      const entry = saved.get(source.path);
      if (!entry) continue;
      const { task, date, summaries } = entry;
      const set = (status: NonNullable<Source['ingest']>['status'], reason: string) => {
        source.ingest = { status, reason, date, summaries };
      };
      const expected = task.sourceHashes?.[source.path],
        visual = task.visualHashes?.[source.path];
      if (!summaries.every((p) => pages.has(p))) set('changed', '原有摘要已移走或删除');
      else if (!expected) set('unknown', '旧任务没有原文校验记录');
      else if (source.size > 50 * 1024 * 1024) set('unknown', '文件超过 50 MB，请拆分后整理');
      else
        try {
          const digest = await this.digest(lib.sourcePath(source.path));
          if (digest !== expected) set('changed', '原始文件内容已变更');
          else if (lib.visualHash(source.path, digest) !== (visual ?? emptyVision))
            set('changed', '已确认的图片解读有变化');
          else set('current', '资料内容与上次保存摘要时一致');
        } catch {
          set('unknown', '无法核对当前文件，请重新扫描');
        }
    }
    return info;
  }
}
const emptyVision = crypto.createHash('sha256').update('[]').digest('hex');
