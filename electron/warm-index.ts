import fs from 'node:fs';
import path from 'node:path';
import type { RetrievalOptions } from '../src/intelligence-types';
import type { PassageIndex, Corpus } from './passage-index';

const scope = (o: RetrievalOptions) => JSON.stringify([o.wiki, o.sources, o.ocr]);

// One writer per library. Queries can join a refresh but never read a partial
// snapshot. The desktop explicitly enables this, other callers sync on demand.
export class WarmIndex {
  private snapshot?: { key: string; data: Corpus; at: number };
  private pending?: Promise<void>;
  private generation = 0;
  private enabled = false;
  private stop = new AbortController();
  private timer?: ReturnType<typeof setTimeout>;
  private interval?: ReturnType<typeof setInterval>;
  private watches = new Map<string, fs.FSWatcher>();
  constructor(
    private index: PassageIndex,
    private selected: () => RetrievalOptions,
    private busy: () => boolean,
    private preload?: (data: Corpus, signal: AbortSignal, idle: () => boolean) => Promise<void>
  ) {}
  start(root: string) {
    if (this.enabled) return;
    this.enabled = true;
    const observe = (folder: string) => {
      this.watches.get(folder)?.close();
      this.watches.delete(folder);
      try {
        const watch = fs.watch(
          path.join(root, folder),
          { recursive: !!folder, persistent: false },
          (event, file) => {
            if (!this.enabled || this.watches.get(folder) !== watch) return;
            if (folder || !file) {
              this.invalidate();
              return;
            }
            // A library opened without sources/ has no recursive watcher for it.
            // Attach one when a source directory is created or replaced.
            if (event === 'rename' && /^(wiki|sources|raw)$/i.test(file)) {
              observe(file.toLowerCase());
              this.invalidate();
            }
          }
        );
        watch.on('error', () => {
          if (this.watches.get(folder) !== watch) return;
          this.watches.delete(folder);
          watch.close();
          this.invalidate();
        });
        this.watches.set(folder, watch);
      } catch {
        /* Missing directories and external mounts are covered by periodic checks. */
      }
    };
    for (const folder of ['', 'wiki', 'sources', 'raw']) observe(folder);
    this.interval = setInterval(() => {
      if (!this.pending && !this.busy()) this.invalidate();
    }, 45000);
    this.interval.unref();
    this.invalidate();
  }
  invalidate() {
    this.snapshot = undefined;
    this.generation++;
    if (!this.enabled) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.prime(), 550);
    this.timer.unref();
  }
  private prime() {
    if (!this.enabled || this.snapshot) return;
    if (this.pending || this.busy()) {
      this.timer = setTimeout(() => this.prime(), 1000);
      this.timer.unref();
      return;
    }
    const version = this.generation;
    this.pending = (async () => {
      const options = this.selected();
      if (options.mode === 'never') return;
      const data = await this.index.sync(options, this.stop.signal, () => {});
      const idle = () => version === this.generation && this.enabled && !this.busy();
      if (options.engine === 'hybrid' && idle() && this.preload) {
        // A cache failure must not invalidate an otherwise usable lexical snapshot.
        try {
          await this.preload(data, this.stop.signal, idle);
        } catch {
          /* Foreground search reports failures. */
        }
      }
      if (version === this.generation && this.enabled)
        this.snapshot = { key: scope(options), data, at: Date.now() };
    })()
      .catch(() => {
        this.snapshot = undefined;
      })
      .finally(() => {
        this.pending = undefined;
      });
  }
  async get(
    options: RetrievalOptions,
    signal: AbortSignal,
    progress: (s: string) => void,
    force = false,
    retry = false
  ) {
    if (this.pending) {
      progress('正在完成本地索引更新');
      const interrupt = () => this.stop.abort();
      signal.addEventListener('abort', interrupt, { once: true });
      try {
        await this.pending;
      } finally {
        signal.removeEventListener('abort', interrupt);
      }
      if (this.enabled && this.stop.signal.aborted) this.stop = new AbortController();
    }
    signal.throwIfAborted();
    const snap = this.snapshot,
      key = scope(options);
    if (!force && snap && snap.key === key && Date.now() - snap.at < 45000) {
      return Object.assign(Object.create(snap.data) as Corpus, {
        updated: 0,
        reused: snap.data.reused + snap.data.updated,
        warm: true
      });
    }
    this.snapshot = undefined;
    const version = this.generation;
    const data = await this.index.sync(options, signal, progress, retry);
    if (this.enabled && version === this.generation) this.snapshot = { key, data, at: Date.now() };
    return Object.assign(data, { warm: false });
  }
  close() {
    this.enabled = false;
    this.snapshot = undefined;
    this.stop.abort();
    clearTimeout(this.timer);
    clearInterval(this.interval);
    for (const watch of this.watches.values()) watch.close();
    this.watches.clear();
  }
}
