import type { LibraryInfo, Source } from './shared';

export const progressLabels = {
  pending: '待整理',
  changed: '有变更',
  active: '整理中',
  review: '待审阅',
  current: '已整理',
  vision: '待解读',
  unknown: '待核对'
};
export type Progress = keyof typeof progressLabels;
export function ingestProgress(lib: Pick<LibraryInfo, 'tasks' | 'sources'>) {
  const states = new Map<string, Progress>();
  for (const s of lib.sources) {
    states.set(
      s.path,
      s.error || s.size > 50 * 1024 * 1024
        ? 'unknown'
        : s.needsVision
          ? 'vision'
          : (s.ingest?.status ?? 'pending')
    );
  }
  // Apply the live queue on top of the last saved snapshot, even while polling.
  for (const task of lib.tasks) {
    if (task.kind !== 'ingest') continue;
    const busy = ['queued', 'parsing', 'generating'].includes(task.status);
    if (!busy && task.status !== 'review') continue;
    for (const p of task.sources) {
      if (states.has(p) && states.get(p) !== 'active') states.set(p, busy ? 'active' : 'review');
    }
  }
  return states;
}

export function incrementalPaths(sources: Source[], states: Map<string, Progress>) {
  return sources
    .filter(
      (s) => ['pending', 'changed'].includes(states.get(s.path) ?? '') && s.size <= 50 * 1024 * 1024
    )
    .map((s) => s.path);
}
