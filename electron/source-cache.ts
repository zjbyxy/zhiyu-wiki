import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import type { Library } from './library';
import { extract, type ExtractOptions } from './extract';
import type { Extracted } from '../src/shared';
import { overlayVision, visionNotes } from './vision-cache';

export const parserVersion = 'structure-3';
export const extractionCacheKey = (digest: string, ocr = false) =>
  `${digest}:parser=${parserVersion}:ocr=${ocr}`;
export function initializeSourceCache(lib: Library) {
  lib.db.exec(
    'CREATE TABLE IF NOT EXISTS source_text(path TEXT PRIMARY KEY,hash TEXT NOT NULL,json TEXT NOT NULL)'
  );
}
export async function readSource(
  lib: Library,
  relative: string,
  options: ExtractOptions = {},
  parse = extract
): Promise<Extracted> {
  initializeSourceCache(lib);
  options.signal?.throwIfAborted();
  if ((await fs.stat(lib.sourcePath(relative))).size > 50 * 1024 * 1024)
    throw new Error('单个资料超过 50 MB，请拆分后导入。');
  const digest = lib.sourceHash(relative),
    key = extractionCacheKey(digest, options.ocr);
  const cached = lib.db
    .prepare('SELECT json FROM source_text WHERE path=? AND hash=?')
    .get(relative, key) as { json: string } | undefined;
  if (cached) return overlayVision(lib, JSON.parse(cached.json), digest);
  let result: Extracted;
  try {
    result = await parse(lib.sourcePath(relative), relative, options);
  } catch (e: any) {
    options.signal?.throwIfAborted();
    if (lib.sourceHash(relative) !== digest) throw new Error('来源已改变，请重试');
    if (!visionNotes(lib, relative, digest).some((n) => n.accepted)) throw e;
    return overlayVision(
      lib,
      {
        path: relative,
        blocks: [],
        warnings: ['正文解析未完成，仅使用已确认图片/页的解读：' + e.message],
        sourceHash: digest
      },
      digest
    );
  }
  options.signal?.throwIfAborted();
  if (lib.sourceHash(relative) !== digest) throw new Error('读取过程中资料发生变化，请重试');
  const enriched: Extracted = {
    ...result,
    schemaVersion: 2,
    parserVersion,
    sourceHash: digest,
    assets: result.assets || [],
    blocks: result.blocks.map((b, i) => ({
      ...b,
      kind: b.kind || 'text',
      id: crypto
        .createHash('sha256')
        .update(`${digest}:${i}:${b.location}:${b.text}`)
        .digest('hex')
        .slice(0, 24)
    }))
  };
  lib.db
    .prepare('INSERT OR REPLACE INTO source_text VALUES(?,?,?)')
    .run(relative, key, JSON.stringify(enriched));
  return overlayVision(lib, enriched, digest);
}
