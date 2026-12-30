import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

export const iconSizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];

// Each ICO directory entry points to a complete PNG, including its alpha channel.
export function encodeIcon(frames) {
  const directory = Buffer.alloc(6 + 16 * frames.length);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(frames.length, 4);
  let offset = directory.length;
  for (const [index, { size, png }] of frames.entries()) {
    const start = 6 + index * 16;
    directory[start] = directory[start + 1] = size === 256 ? 0 : size;
    directory.writeUInt16LE(1, start + 4);
    directory.writeUInt16LE(32, start + 6);
    directory.writeUInt32LE(png.length, start + 8);
    directory.writeUInt32LE(offset, start + 12);
    offset += png.length;
  }
  return Buffer.concat([directory, ...frames.map((frame) => frame.png)]);
}

export async function buildBrand() {
  const source = await readFile('brand/zhiyu.svg', 'utf8');
  const image = await loadImage(
    Buffer.from(source.replace('width="256" height="256"', 'width="1024" height="1024"'))
  );
  const frames = iconSizes.map((size) => {
    const canvas = createCanvas(size, size);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, size, size);
    return { size, png: canvas.toBuffer('image/png') };
  });
  await mkdir('dist', { recursive: true });
  await writeFile('dist/zhiyu.ico', encodeIcon(frames));
  await writeFile('dist/zhiyu.png', frames.at(-1).png);
}
