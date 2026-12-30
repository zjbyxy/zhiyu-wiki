import fs from 'node:fs/promises';
import path from 'node:path';
import { zipSync, unzipSync } from 'fflate';
import { publicFiles, sha256 } from './release-policy.mjs';

const entries = publicFiles(process.cwd());
const pkg = JSON.parse(entries['package.json']);
const output = pkg.build.directories.output;
const prefix = 'LLM-Wiki-' + pkg.version;
const archive = prefix + '-source.zip';
const setup = prefix + '-x64-Setup.exe';
if (
  (
    await fs.lstat(output).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    })
  )?.isSymbolicLink()
)
  throw Error('拒绝向目录链接写入发布包');
await fs.mkdir(output, { recursive: true });
const zipped = zipSync(entries, { level: 9 });
const verified = unzipSync(zipped);
for (const [name, bytes] of Object.entries(entries))
  if (!verified[name] || !bytes.equals(verified[name])) throw Error('压缩包内容校验失败 ' + name);
const sums = [sha256(zipped) + '  ' + archive];
try {
  const installer = path.join(output, setup);
  if (!(await fs.lstat(installer)).isFile()) throw Error('安装包必须是常规文件');
  sums.push(sha256(await fs.readFile(installer)) + '  ' + setup);
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
}
for (const [name, data] of [
  [archive, zipped],
  ['SHA256SUMS.txt', sums.join('\n') + '\n']
]) {
  const dest = path.join(output, name);
  const tmp = dest + '.tmp';
  await fs.writeFile(tmp, data, { flag: 'wx' });
  await fs.rename(tmp, dest);
}
console.log(archive + ' · ' + Object.keys(entries).length + ' files verified');
