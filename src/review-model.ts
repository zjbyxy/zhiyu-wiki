import type { Change, Page, Task } from './shared';
import { linksOf, wikiTargets } from './wiki-links';

export const pageName = (path: string) => path.split('/').at(-1)!.replace(/\.md$/, '');
export function pageSources(c: Change, task: Task) {
  // Legacy drafts predate structured attribution. Never treat an arbitrary link
  // or a file with the same basename as a verified source.
  const footer = c.after.split('## 本次整理来源');
  const paths = c.sources ?? (footer.length > 1 ? linksOf(footer.at(-1)!) : []);
  return [...new Set(paths.filter((path) => task.sources.includes(path)))];
}

type Issue = { message: string; target?: number };
type Peer = { path: string; content: string; title: string; draft: boolean; exact: boolean };
const key = (name: string) =>
  name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
function names(path: string, title: string) {
  return [...new Set([key(pageName(path)), key(title)].filter(Boolean))];
}
// Conservative title suggestions only. A name match never decides a merge.
function related(a: string, b: string) {
  const small = Math.min(a.length, b.length);
  return (
    small >= 3 && small / Math.max(a.length, b.length) >= 0.6 && (a.includes(b) || b.includes(a))
  );
}
export function inspectReview(changes: Change[], pages: Page[], task: Task) {
  const existing = new Map(pages.map((p) => [p.path, p]));
  const selected = changes.filter((c) => c.accepted);
  const resolve = wikiTargets([...new Set([...existing.keys(), ...selected.map((c) => c.path)])]);
  const excluded = wikiTargets(
    changes.filter((c) => !c.accepted && !existing.has(c.path)).map((c) => c.path)
  );
  const indexes = new Map(changes.map((c, i) => [c.path, i]));
  const candidates = [
    ...pages.map((p) => ({ path: p.path, title: p.title, content: p.content, draft: false })),
    ...changes
      .filter((c) => c.accepted && !existing.has(c.path))
      .map((c) => ({
        path: c.path,
        title: c.after.match(/^#\s+(.+)$/m)?.[1] || pageName(c.path),
        content: c.after,
        draft: true
      }))
  ].map((p) => ({ ...p, names: names(p.path, p.title) }));
  return changes.map((c) => {
    const issues: Issue[] = [];
    const notes: string[] = [];
    const peers: Peer[] = [];
    const sources = pageSources(c, task);
    const current = existing.get(c.path);
    const links = new Set(linksOf(c.after));
    if (!c.after.trim()) issues.push({ message: '草稿为空，请补充正文或排除此页。' });
    if (c.before === null ? !!current : !current || current.hash !== c.baseHash)
      issues.push({ message: '生成后库内页面已变更，请对照当前版本，或基于最新文件重新生成。' });
    if (c.accepted) {
      for (const link of links) {
        if (/^(raw|sources)\//.test(link)) continue;
        const matches = resolve(link);
        if (matches.length > 1)
          issues.push({ message: '[[' + link + ']] 对应多个页面，请改用完整路径。' });
        if (!matches.length) {
          const targets = excluded(link);
          if (targets.length === 1)
            issues.push({
              message: '[[' + link + ']] 指向已排除的新页，请恢复该页或修改链接。',
              target: indexes.get(targets[0])
            });
          else issues.push({ message: '[[' + link + ']] 找不到目标，请修改链接。' });
        }
      }
    }
    if (!sources.length) notes.push('缺少逐页来源记录。已列出整批资料，请自行核对。');
    else if (sources.some((p) => !links.has(p)))
      notes.push('草稿缺少部分原文双链，建议保存前补上出处。');
    if (/冲突|矛盾|分歧|说法不一|近义|同义/.test(c.reason))
      notes.push('修改理由提到了观点或术语差异，请核对原文。');
    if (c.before === null) {
      const own = names(c.path, c.after.match(/^#\s+(.+)$/m)?.[1] ?? '');
      for (const p of candidates) {
        if (p.path === c.path) continue;
        const exact = p.names.some((n) => own.includes(n));
        if (exact || p.names.some((a) => own.some((b) => related(a, b))))
          peers.push({ ...p, exact });
      }
      peers.sort((a, b) => Number(b.exact) - Number(a.exact));
    }
    return {
      issues,
      notes,
      peers,
      sources,
      current,
      attention: !!(issues.length || notes.length || peers.length)
    };
  });
}
