import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { publicFiles, privatePath, issues, reviewedScreenshot } from './release-policy.mjs';

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const entries = publicFiles(process.cwd());
console.log('已检查源码清单与示例内容，共 ' + Object.keys(entries).length + ' 个文件');
if (existsSync('.git')) {
  const tracked = new Set(git('ls-files', '-z').split('\0').filter(Boolean));
  const diff = [
    ...Object.keys(entries).filter((n) => !tracked.has(n)),
    ...[...tracked].filter((n) => !entries[n])
  ];
  if (diff.length) throw Error('Git 跟踪文件与公开清单不同，请先审核差异\n' + diff.join('\n'));
}
if (process.argv.includes('--history')) {
  // Read reachable Git objects in one batch. Never print matching text.
  const ids = git('rev-list', '--objects', '--all', '--no-object-names').trim();
  const data = execFileSync('git', ['cat-file', '--batch'], {
    input: ids + '\n',
    maxBuffer: 128 * 1024 * 1024
  });
  let blobs = 0,
    commits = 0;
  const flagged = [];
  for (let pos = 0; pos < data.length; ) {
    const end = data.indexOf(10, pos);
    if (end < 0) throw Error('Git 输出不完整');
    const [id, type, size] = data.toString('ascii', pos, end).split(' ');
    if (!/^\d+$/.test(size)) throw Error('无法读取 Git 对象 ' + id);
    const body = data.subarray(end + 1, end + 1 + Number(size));
    pos = end + 2 + Number(size);
    if (type === 'tree') continue;
    if (type === 'blob') blobs++;
    if (type === 'commit') commits++;
    if (type === 'blob' && reviewedScreenshot(body)) continue;
    const hits = issues(body);
    if (hits.length) flagged.push(id.slice(0, 12) + ' ' + hits.join('、'));
  }
  const paths = new Set(
    git('log', '--all', '--format=', '--name-only', '-z').split('\0').filter(Boolean)
  );
  for (const name of paths) if (privatePath(name)) flagged.push('历史路径 ' + name);
  console.log(
    'Git 可达历史共 ' + commits + ' 次提交，' + blobs + ' 个文件版本，' + paths.size + ' 个路径'
  );
  if (flagged.length) throw Error('需人工复查\n' + flagged.join('\n'));
}
