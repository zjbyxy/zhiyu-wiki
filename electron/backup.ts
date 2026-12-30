import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { DatabaseSync } from 'node:sqlite';
import type { Library } from './library';
import { checkState, saveState } from './backup-state';
import type { BackupProgress, BackupReport } from '../src/backup-types';

type Entry = { relative: string; file: string; stamp: string; bytes: number; directory: boolean };
type RecordEntry = { path: string; bytes: number; sha256: string };
type Manifest = {
  format: 'llm-wiki-1';
  created: string;
  files: RecordEntry[];
  skipped: string[];
  included: number;
};
type Options = { signal: AbortSignal; progress: (p: BackupProgress) => void };
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const byPath = (a: Entry, b: Entry) =>
  a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0;
const inside = (base: string, target: string) => {
  const p = path.relative(base, target);
  return !path.isAbsolute(p) && p !== '..' && !p.startsWith('..' + path.sep);
};
const roots = ['wiki', 'sources', 'raw', 'AGENTS.md', '.llmwiki/transactions'];
function valid(name: string) {
  if (
    name
      .split('/')
      .some(
        (p) =>
          !p ||
          p === '.' ||
          p === '..' ||
          /[\\:<>"|?*\x00-\x1f]/.test(p) ||
          /[. ]$/.test(p) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(p)
      )
  )
    throw Error('不支持的文件路径 ' + name);
}
async function entry(file: string, relative: string) {
  const s = await fs.lstat(file, { bigint: true });
  if (s.isSymbolicLink() || (!s.isFile() && !s.isDirectory()))
    throw Error('不支持链接或特殊文件 ' + relative);
  return {
    relative,
    file,
    stamp: [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('/'),
    bytes: s.isDirectory() ? 0 : Number(s.size),
    directory: s.isDirectory()
  };
}
async function inventory(root: string, opts: Options, lib?: Library, linked = false) {
  const entries: Entry[] = [],
    skipped = new Set<string>();
  let included = 0;
  async function walk(rel: string) {
    opts.signal.throwIfAborted();
    valid(rel);
    if (entries.length > 150000 || rel.split('/').length > 80)
      throw Error('文件数量或目录深度超过备份上限');
    const file = path.join(root, rel);
    const stat = await fs.lstat(file);
    if (stat.isSymbolicLink()) {
      if (!lib || rel === 'wiki' || rel.startsWith('.llmwiki/'))
        throw Error('不能使用含链接的备份或恢复目录 ' + rel);
      skipped.add(rel);
      return;
    }
    const item = await entry(file, rel);
    entries.push(item);
    if (item.directory) for (const child of await fs.readdir(file)) await walk(rel + '/' + child);
  }
  if (lib) {
    lib.safeWrite('.llmwiki/transactions/probe.json');
    const names = await fs.readdir(root);
    for (const rel of roots)
      if (names.includes(rel) || rel.startsWith('.llmwiki/')) await walk(rel);
    const remaps = Object.keys(JSON.parse(lib.meta('sourceRemaps') || '{}'));
    for (const rel of remaps) {
      valid(rel);
      skipped.add(rel);
    }
    if (linked && skipped.size) {
      const existing = new Set(entries.map((e) => e.relative.toLowerCase()));
      const prefixes = [...skipped].filter((p) => /^(raw|sources)(\/|$)/.test(p));
      for (const source of lib.sources()) {
        opts.signal.throwIfAborted();
        const rel = source.path;
        if (!prefixes.some((p) => rel === p || rel.startsWith(p + '/'))) continue;
        valid(rel);
        if (existing.has(rel.toLowerCase()))
          throw Error('库内文件与重新定位的资料路径重叠，请分开备份 ' + rel);
        const file = await fs.realpath(lib.sourcePath(rel));
        const item = await entry(file, rel);
        if (item.directory) throw Error('资料已变成目录 ' + rel);
        for (
          let parent = path.posix.dirname(rel);
          parent !== '.';
          parent = path.posix.dirname(parent)
        ) {
          if (existing.has(parent.toLowerCase())) break;
          existing.add(parent.toLowerCase());
          entries.push({ file: '', relative: parent, stamp: 'virtual', bytes: 0, directory: true });
        }
        existing.add(rel.toLowerCase());
        entries.push(item);
        included++;
      }
    }
  } else {
    for (const name of await fs.readdir(root)) {
      if (!['wiki', 'raw', 'sources', 'AGENTS.md', '.llmwiki', 'state.sqlite'].includes(name))
        throw Error('备份中有未知文件 ' + name);
      if (name === '.llmwiki') {
        await entry(path.join(root, name), name);
        const children = await fs.readdir(path.join(root, name));
        if (children.length !== 1 || children[0] !== 'transactions')
          throw Error('备份中的恢复目录无效');
        await walk('.llmwiki/transactions');
      } else await walk(name);
    }
  }
  if (
    !entries.some((e) => e.relative === 'wiki' && e.directory) ||
    !entries.some((e) => e.relative === '.llmwiki/transactions' && e.directory)
  )
    throw Error('缺少 Wiki 或恢复记录目录');
  return { entries: entries.sort(byPath), skipped: [...skipped].sort(), included };
}
async function checksum(item: Entry, signal: AbortSignal) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(item.file, { signal })) hash.update(chunk);
  if (item.stamp !== (await entry(item.file, item.relative)).stamp)
    throw Error('校验时文件发生变化 ' + item.relative);
  return hash.digest('hex');
}
async function transfer(
  entries: Entry[],
  opts: Options,
  destination?: string,
  expected?: RecordEntry[]
) {
  if (expected && expected.length !== entries.length) throw Error('文件数量与备份清单不符');
  const records: RecordEntry[] = [];
  for (const [i, item] of entries.entries()) {
    opts.signal.throwIfAborted();
    const { relative, bytes, directory } = item;
    const record = expected?.[i];
    if (expected && (!record || record.path !== relative || record.bytes !== bytes))
      throw Error('文件与备份清单不符 ' + relative);
    opts.progress({
      phase: destination ? '复制并校验' : '校验备份',
      done: i,
      total: entries.length
    });
    const target = destination && path.join(destination, relative);
    let sha256 = '';
    if (directory) {
      if (target) await fs.mkdir(target, { recursive: true });
    } else {
      if (relative.startsWith('.llmwiki/transactions/')) {
        const journal = JSON.parse(await fs.readFile(item.file, 'utf8'));
        if (
          !['committed', 'undone', 'rolled-back'].includes(journal.status) ||
          relative !== '.llmwiki/transactions/' + journal.id + '.json' ||
          !Array.isArray(journal.changes)
        )
          throw Error('恢复记录未完成或格式无效 ' + relative);
      }
      if (target) {
        const hash = createHash('sha256');
        const stream = createReadStream(item.file);
        stream.on('data', (chunk) => hash.update(chunk));
        await pipeline(stream, createWriteStream(target, { flags: 'wx' }), { signal: opts.signal });
        sha256 = hash.digest('hex');
        if (sha256 !== (await checksum(await entry(target, relative), opts.signal)))
          throw Error('复制后校验失败 ' + relative);
      } else sha256 = await checksum(item, opts.signal);
    }
    if (record && record.sha256 !== sha256) throw Error('文件校验失败 ' + relative);
    records.push({ path: relative, bytes, sha256 });
  }
  return records;
}
// Destination is selected by the native dialog, never supplied by the renderer.
async function checkParent(parent: string, lib?: Library, skipped: string[] = []) {
  for (let current = parent; ; current = path.dirname(current)) {
    const exists = (name: string) =>
      fs.lstat(path.join(current, name)).then(
        () => true,
        () => false
      );
    if (
      (await exists('manifest.sha256')) &&
      (await exists('manifest.json')) &&
      (await exists('files'))
    )
      throw Error('请在已有备份之外选择存放位置');
    if ((await exists('wiki')) && (await exists('.llmwiki')))
      throw Error('请在已有知识库之外选择存放位置');
    if (current === path.dirname(current)) break;
  }
  if (lib)
    for (const link of skipped) {
      if (!/^(raw|sources)(\/|$)/.test(link)) continue;
      const source =
        link === 'raw' || link === 'sources' ? path.join(lib.root, link) : lib.sourcePath(link);
      const real = await fs.realpath(source).catch(() => undefined);
      if (real && inside(real, parent)) throw Error('请在链接资料目录之外选择存放位置 ' + link);
    }
}
async function stage(
  parent: string,
  kind: '备份' | '恢复',
  opts: Options,
  work: (folder: string) => Promise<BackupReport>
) {
  const folder = await fs.mkdtemp(path.join(parent, '.llmwiki-partial-'));
  try {
    const result = await work(folder);
    opts.signal.throwIfAborted();
    const final = path.join(
      parent,
      'LLM-Wiki-' +
        kind +
        '-' +
        new Date().toISOString().slice(0, 10) +
        '-' +
        randomUUID().slice(0, 8)
    );
    await fs.rename(folder, final);
    return { ...result, folder: final };
  } catch (e) {
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 3 });
    throw e;
  }
}
function report(
  operation: BackupReport['operation'],
  folder: string,
  manifest: Manifest,
  state: ReturnType<typeof checkState>
): BackupReport {
  return {
    operation,
    folder,
    created: manifest.created,
    files: manifest.files.filter((f) => f.sha256).length,
    bytes: manifest.files.reduce((n, f) => n + f.bytes, 0),
    skipped: manifest.skipped,
    included: manifest.included,
    ...state
  };
}

export async function createBackup(lib: Library, parent: string, linked: boolean, opts: Options) {
  if (lib.blocked) throw Error('请先解决知识库恢复冲突');
  parent = await fs.realpath(parent);
  if (inside(lib.root, parent)) throw Error('请在知识库之外选择备份位置');
  opts.progress({ phase: '清点资料', done: 0, total: 0 });
  const plan = await inventory(lib.root, opts, lib, linked);
  await checkParent(parent, lib, plan.skipped);
  return stage(parent, '备份', opts, async (folder) => {
    const data = path.join(folder, 'files');
    await fs.mkdir(data);
    const files = await transfer(plan.entries, opts, data);
    opts.progress({ phase: '备份对话、草稿与图片解读', done: 0, total: 0 });
    const db = path.join(data, 'state.sqlite');
    await saveState(lib.db, db, opts.signal);
    const state = checkState(db);
    const snapshot = await entry(db, 'state.sqlite');
    files.push({
      path: snapshot.relative,
      bytes: snapshot.bytes,
      sha256: await checksum(snapshot, opts.signal)
    });
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    opts.progress({ phase: '复核资料变更', done: 0, total: 0 });
    const after = await inventory(lib.root, opts, lib, linked);
    if (JSON.stringify(after) !== JSON.stringify(plan))
      throw Error('备份期间知识库文件有变化，请稍后重试');
    const manifest: Manifest = {
      format: 'llm-wiki-1',
      created: new Date().toISOString(),
      files,
      skipped: plan.skipped,
      included: plan.included
    };
    const json = JSON.stringify(manifest, null, 2);
    await fs.writeFile(path.join(folder, 'manifest.json'), json, { flag: 'wx' });
    await fs.writeFile(path.join(folder, 'manifest.sha256'), digest(json), { flag: 'wx' });
    await readManifest(folder);
    return report('create', folder, manifest, state);
  });
}
async function readManifest(root: string) {
  for (const file of ['manifest.json', 'manifest.sha256', 'files']) {
    const stat = await entry(path.join(root, file), file);
    if (stat.directory !== (file === 'files') || stat.bytes > 64 * 1024 * 1024)
      throw Error('备份清单格式无效');
  }
  const json = await fs.readFile(path.join(root, 'manifest.json'), 'utf8');
  if (digest(json) !== (await fs.readFile(path.join(root, 'manifest.sha256'), 'utf8')))
    throw Error('备份清单校验失败');
  const m: Manifest = JSON.parse(json);
  if (
    m.format !== 'llm-wiki-1' ||
    !Array.isArray(m.files) ||
    !Array.isArray(m.skipped) ||
    !m.skipped.every((p) => typeof p === 'string') ||
    !Number.isSafeInteger(m.included) ||
    !Number.isFinite(Date.parse(m.created))
  )
    throw Error('备份格式不受支持');
  return m;
}
export async function useBackup(
  source: string,
  parent: string | undefined,
  opts: Options,
  active?: Library
) {
  source = await fs.realpath(source);
  const manifest = await readManifest(source);
  const data = path.join(source, 'files');
  const plan = await inventory(data, opts);
  if (!plan.entries.some((e) => e.relative === 'state.sqlite' && !e.directory))
    throw Error('备份缺少记录数据库');
  if (!parent) {
    await transfer(plan.entries, opts, undefined, manifest.files);
    return report('verify', source, manifest, checkState(path.join(data, 'state.sqlite')));
  }
  parent = await fs.realpath(parent);
  if (inside(source, parent) || (active && inside(active.root, parent)))
    throw Error('请在备份和当前知识库之外选择恢复位置');
  await checkParent(
    parent,
    active,
    active ? (await inventory(active.root, opts, active)).skipped : []
  );
  return stage(parent, '恢复', opts, async (folder) => {
    await transfer(plan.entries, opts, folder, manifest.files);
    const file = path.join(folder, 'state.sqlite');
    const state = checkState(file);
    const db = new DatabaseSync(file, { readOnly: true });
    const targetDb = path.join(folder, '.llmwiki', 'index.sqlite');
    opts.progress({ phase: '还原对话、草稿与图片解读', done: 0, total: 0 });
    try {
      await saveState(db, targetDb, opts.signal);
    } finally {
      db.close();
    }
    if (JSON.stringify(checkState(targetDb)) !== JSON.stringify(state))
      throw Error('恢复记录数量不一致');
    await fs.unlink(file);
    return report('restore', folder, manifest, state);
  });
}
