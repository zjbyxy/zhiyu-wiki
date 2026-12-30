import fs from 'node:fs';
import path from 'node:path';

const checks = [];
const pass = (name, detail) => checks.push({ ok: true, name, detail });
const fail = (name, detail, fix) => checks.push({ ok: false, name, detail, fix });

// 1. Node.js version (>= 22.14.0)
const [major, minor] = process.versions.node.split('.').map(Number);
if (major > 22 || (major === 22 && minor >= 14)) {
  pass('Node.js', `v${process.versions.node}（满足 >=22.14.0）`);
} else {
  fail(
    'Node.js',
    `当前 v${process.versions.node}，需要 >=22.14.0`,
    '请升级到 Node.js 22.14+ LTS、24 LTS 或 26'
  );
}

// 2. Built-in node:sqlite
try {
  await import('node:sqlite');
  pass('node:sqlite', '内置 SQLite 模块可用');
} catch (err) {
  fail(
    'node:sqlite',
    err instanceof Error ? err.message : String(err),
    '请使用支持内置 node:sqlite 的 Node.js 版本（>=22.14.0）'
  );
}

// 3. Electron binary
const electronExe =
  process.platform === 'win32'
    ? path.join('node_modules', 'electron', 'dist', 'electron.exe')
    : process.platform === 'darwin'
      ? path.join('node_modules', 'electron', 'dist', 'Electron.app')
      : path.join('node_modules', 'electron', 'dist', 'electron');
if (fs.existsSync(electronExe)) {
  pass('Electron 二进制', electronExe);
} else {
  fail(
    'Electron 二进制',
    `未找到 ${electronExe}`,
    '运行: node node_modules/electron/install.js（可先设置 ELECTRON_MIRROR 或 electron_config_cache）'
  );
}

// 4. Biome CLI
const biomeBin = path.join(
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'biome.cmd' : 'biome'
);
if (fs.existsSync(biomeBin)) {
  pass('Biome', '格式化与静态检查工具已就绪');
} else {
  fail('Biome', '未安装 @biomejs/biome', '运行: npm ci');
}

// 5. Platform info
if (process.platform === 'win32') {
  pass('平台', `Windows ${process.arch}（支持本地 OCR 与 NSIS 打包）`);
} else {
  pass(
    '平台',
    `${process.platform} ${process.arch}（仅支持核心功能测试；OCR 与安装包面向 Windows）`
  );
}

let ok = true;
for (const c of checks) {
  const mark = c.ok ? '✔' : '✖';
  console.log(`${mark} ${c.name}: ${c.detail}`);
  if (!c.ok) {
    ok = false;
    if (c.fix) console.log(`  → ${c.fix}`);
  }
}

if (!ok) process.exit(1);
