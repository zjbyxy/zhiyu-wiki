import type { Library } from './library';
import type { VisionNote } from '../src/vision-types';
import type { Extracted } from '../src/shared';
export function initVisionCache(lib: Library) {
  lib.db.exec(
    'CREATE TABLE IF NOT EXISTS vision_notes(source TEXT NOT NULL,asset TEXT NOT NULL,json TEXT NOT NULL,PRIMARY KEY(source,asset))'
  );
}
export function visionNotes(lib: Library, source: string, digest: string): VisionNote[] {
  initVisionCache(lib);
  return lib.db
    .prepare('SELECT json FROM vision_notes WHERE source=?')
    .all(source)
    .map((r: any) => JSON.parse(r.json))
    .filter((n) => n.sourceHash === digest);
}
export function overlayVision(lib: Library, result: Extracted, digest: string): Extracted {
  const notes = visionNotes(lib, result.path, digest).filter((n) => n.accepted);
  return {
    ...result,
    blocks: [
      ...result.blocks,
      ...notes.map((n) => ({
        text: n.text,
        kind: 'image' as const,
        assetId: n.assetId,
        id: n.revision,
        location: `${n.location}（视觉模型解读，用户已确认；非原文转录）`
      }))
    ],
    warnings: notes.length
      ? [
          ...result.warnings.filter((w) => !w.startsWith('图片已导入，尚未解读')),
          '包含已确认的视觉模型解读，仍可能误读图示或数字，请核对图片原文；只覆盖已确认的图片/页。'
        ]
      : result.warnings
  };
}
