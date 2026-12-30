// Test-only browser bridge. Production uses the restricted Electron preload/IPC.
import fs from 'node:fs';
import path from 'node:path';
import { Library, hash } from '../electron/library';
import { TaskRunner, completion, type ModelConfig } from '../electron/model';
import { extract } from '../electron/extract';
import { Intelligence } from '../electron/intelligence';
import { ImportQueue } from '../electron/import-queue';
export function createHost() {
  let intelligence: Intelligence;
  let imports: ImportQueue;
  let lib: Library,
    runner: TaskRunner,
    selection = '',
    revision = 0;
  let config: ModelConfig = { baseUrl: '', model: '', key: '', consent: false };
  return {
    setSelection: (p: string) => {
      selection = p;
    },
    close: () => {
      intelligence?.dispose();
      lib?.close();
    },
    invoke: async (method: string, args: any = {}) => {
      switch (method) {
        case 'boot':
          return { recent: [], settings: { ...config, hasKey: false }, version: '0.1.0' };
        case 'library.choose':
          lib = new Library(selection, args.create);
          runner = new TaskRunner(lib, () => config);
          intelligence = new Intelligence(lib, () => config);
          imports = new ImportQueue(
            lib,
            () => false,
            () => {
              revision++;
            }
          );
          return lib.overview();
        case 'intelligence.state':
          return intelligence.state();
        case 'library.info':
          return lib.overview();
        case 'library.refresh':
          lib.refresh();
          revision++;
          return lib.overview();
        case 'library.search':
          return lib.search(args.query);
        case 'settings.save':
          config = { ...config, ...args };
          return { ...config, hasKey: false };
        case 'settings.test': {
          const candidate = { ...config, ...args };
          await completion(candidate, '只回复 OK。', '连接测试');
          config = candidate;
          return {
            baseUrl: config.baseUrl,
            model: config.model,
            consent: config.consent,
            hasKey: !!config.key,
            testedAt: new Date().toISOString()
          };
        }
        case 'source.plan':
          return imports.plan([selection]);
        case 'source.importState':
          return imports.state();
        case 'source.importStart':
          return imports.start(args.id);
        case 'source.importPause':
          return imports.cancel();
        case 'source.import':
          lib.importFiles([selection]);
          return lib.overview();
        case 'source.preview':
          return extract(lib.sourcePath(args.path), args.path);
        case 'task.start':
          return runner.enqueue(args.sources, args.kind);
        case 'status':
          return { tasks: lib?.tasks() || [], revision };
        case 'task.draft': {
          const t = lib.tasks().find((t) => t.id === args.id)!;
          t.changes = t.changes.map((c) => ({
            ...c,
            ...args.changes.find((x: any) => x.path === c.path)
          }));
          lib.putTask(t);
          return t;
        }
        case 'task.validate':
          return lib.brokenLinks(
            lib
              .tasks()
              .find((t) => t.id === args.id)!
              .changes.filter((c) => c.accepted)
          );
        case 'task.commit': {
          const t = lib.tasks().find((t) => t.id === args.id)!;
          lib.verifySources(t);
          t.transactionId = lib.commit(t.changes, '整理任务 ' + t.id);
          t.status = 'completed';
          lib.putTask(t);
          revision++;
          return lib.overview();
        }
        case 'page.save': {
          const before = lib.read(args.path);
          if (hash(before) !== args.baseHash) throw new Error('文件已被外部修改，请刷新并重新核对');
          lib.commit(
            [
              {
                path: args.path,
                before,
                after: args.content,
                baseHash: args.baseHash,
                reason: '手动编辑',
                accepted: true
              }
            ],
            '编辑页面'
          );
          revision++;
          return lib.overview();
        }
        default:
          throw new Error('请求不被允许');
      }
    }
  };
}
