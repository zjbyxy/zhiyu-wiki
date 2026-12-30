import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const exec = promisify(execFile);
function scriptPath() {
  return fileURLToPath(new URL('./ocr.ps1', import.meta.url)).replace(
    'app.asar',
    'app.asar.unpacked'
  );
}
async function invoke(args: string[], signal?: AbortSignal) {
  if (process.platform !== 'win32') throw new Error('本地 OCR 需要 Windows 10 或更新系统');
  try {
    const { stdout } = await exec(
      path.join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32/WindowsPowerShell/v1.0/powershell.exe'
      ),
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath(),
        ...args
      ],
      { windowsHide: true, timeout: 90000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8', signal }
    );
    return JSON.parse(stdout.replace(/^\uFEFF/, '').trim());
  } catch (e: any) {
    if (signal?.aborted) throw signal.reason;
    throw new Error('本地 OCR 不可用：' + (e.stderr?.trim() || e.message));
  }
}
export async function probeOcr() {
  return invoke(['-Probe']);
}
export async function recognizePage(page: any, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const { createCanvas } = await import('@napi-rs/canvas');
  const original = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({
    scale: Math.min(2, 2400 / Math.max(original.width, original.height))
  });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const render = page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport });
  const cancel = () => render.cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    await render.promise;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
  signal?.throwIfAborted();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'llmwiki-ocr-'));
  try {
    const file = path.join(dir, 'page.png');
    await fs.writeFile(file, canvas.toBuffer('image/png'));
    return String((await invoke(['-ImagePath', file], signal)).text).replace(
      /(?<=[\u3400-\u9fff])[ \t]+(?=[\u3400-\u9fff，。；：！？])/g,
      ''
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
