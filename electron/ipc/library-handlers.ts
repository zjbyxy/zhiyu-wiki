import { app, dialog, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { hash } from '../library';
import { readSource } from '../source-cache';
import type { ActionMap, AppContext } from './context';

export function createLibraryHandlers(ctx: AppContext): ActionMap {
  return {
    boot: () => ({
      recent: ctx.config.recent,
      settings: ctx.publicConfig(),
      version: app.getVersion()
    }),
    'library.choose': async ({ create }: { create: boolean }) => {
      const r = await dialog.showOpenDialog(ctx.win, {
        title: create ? '选择一个空文件夹作为新知识库' : '打开含 wiki 文件夹的知识库',
        properties: ['openDirectory', 'createDirectory']
      });
      return r.canceled ? null : ctx.openLibrary(r.filePaths[0], create);
    },
    'library.example': async () => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成');
      const selected = await dialog.showOpenDialog(ctx.win, {
        title: '选择一个空文件夹保存示例库',
        properties: ['openDirectory', 'createDirectory']
      });
      if (selected.canceled) return null;
      await ctx.openLibrary(selected.filePaths[0], true);
      ctx.previewActive = true;
      try {
        const base = app.isPackaged
          ? path.join(process.resourcesPath, 'example-library')
          : path.join(app.getAppPath(), 'example-library');
        const copy = async (dir: string) => {
          for (const item of await fs.promises.readdir(path.join(base, dir), {
            withFileTypes: true
          })) {
            if (item.isSymbolicLink() || item.name.startsWith('.')) continue;
            const relative = dir + '/' + item.name;
            if (item.isDirectory()) await copy(relative);
            else if (/\.(md|txt)$/.test(item.name)) {
              const target = ctx.lib().safeWrite(relative);
              await fs.promises.mkdir(path.dirname(target), { recursive: true });
              await fs.promises.copyFile(path.join(base, relative), target);
            }
          }
        };
        await copy('wiki');
        await copy('sources');
        ctx.lib().refresh();
        ctx.revision++;
        return ctx.lib().overview();
      } finally {
        ctx.previewActive = false;
      }
    },
    'library.recent': ({ root }) => {
      if (!ctx.config.recent.includes(root)) throw new Error('不是最近使用的知识库');
      return ctx.openLibrary(root);
    },
    'library.forget': ({ root }) => {
      if (typeof root !== 'string' || !ctx.config.recent.includes(root))
        throw new Error('不是最近使用的知识库');
      const before = ctx.config.recent;
      ctx.config.recent = before.filter((p) => p !== root);
      try {
        ctx.persistConfig();
      } catch (e) {
        ctx.config.recent = before;
        throw e;
      }
      return ctx.config.recent;
    },
    'library.close': () => {
      ctx.closeLibrary();
      return true;
    },
    'library.trash': async ({ root }) => {
      ctx.managingLibrary = true;
      try {
        return await ctx.trashLibrary(root);
      } finally {
        ctx.managingLibrary = false;
      }
    },
    'library.info': () => ctx.lib().overview(),
    'library.refresh': () => {
      ctx.intelligence?.invalidate();
      ctx.lib().refresh();
      ctx.revision++;
      return ctx.lib().overview();
    },
    'library.recover': () => {
      ctx.lib().recover();
      ctx.lib().refresh();
      ctx.revision++;
      return ctx.lib().overview();
    },
    'library.search': ({ query }) => {
      if (typeof query !== 'string' || query.length > 500) throw new Error('搜索内容过长');
      return ctx.lib().search(query);
    },
    'library.rules': ({ rules }) => {
      if (typeof rules !== 'string' || rules.length > 12000)
        throw new Error('整理规则最多 12000 字');
      ctx.lib().meta('rules', rules);
      return true;
    },
    'library.reveal': () => shell.showItemInFolder(path.join(ctx.lib().root, 'wiki', 'index.md')),
    'source.plan': async ({ folder }) => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成或暂停后再导入');
      ctx.lib();
      ctx.previewActive = true;
      try {
        const r = await dialog.showOpenDialog(ctx.win, {
          title: '选择资料并预览导入计划',
          properties: folder ? ['openDirectory'] : ['openFile', 'multiSelections'],
          filters: [
            { name: '支持的资料', extensions: ['md', 'txt', 'pdf', 'docx', 'png', 'jpg', 'jpeg'] }
          ]
        });
        return r.canceled ? null : await ctx.imports!.plan(r.filePaths);
      } finally {
        ctx.previewActive = false;
      }
    },
    'source.importState': () => {
      ctx.lib();
      return ctx.imports!.state();
    },
    'source.importStart': ({ id }) => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成');
      ctx.lib();
      return ctx.imports!.start(id);
    },
    'source.importPause': () => {
      ctx.lib();
      ctx.imports!.cancel();
      return true;
    },
    'source.import': async ({ folder }) => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成');
      const r = await dialog.showOpenDialog(ctx.win, {
        title: '添加资料（复制原件，不覆盖已有文件）',
        properties: folder ? ['openDirectory'] : ['openFile', 'multiSelections'],
        filters: [
          { name: '支持的资料', extensions: ['md', 'txt', 'pdf', 'docx', 'png', 'jpg', 'jpeg'] }
        ]
      });
      if (!r.canceled) ctx.lib().importFiles(r.filePaths);
      return ctx.lib().overview();
    },
    'source.preview': async ({ path: p }) => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成后再预览');
      ctx.previewActive = true;
      try {
        return await readSource(ctx.lib(), p, { ocr: ctx.intelligenceService().options.ocr });
      } catch (e: any) {
        ctx.lib().sourcePath(p);
        if (!/\.(pdf|docx|png|jpe?g)$/i.test(p)) throw e;
        return { path: p, blocks: [], warnings: ['正文解析未完成：' + e.message] };
      } finally {
        ctx.previewActive = false;
      }
    },
    'source.open': async ({ path: p }) => {
      if (!/\.(md|txt|pdf|docx|png|jpe?g)$/i.test(p)) throw new Error('不支持打开此文件类型');
      const error = await shell.openPath(ctx.lib().sourcePath(p));
      if (error) throw new Error(error);
      return true;
    },
    'source.relocate': async ({ path: p, folder }) => {
      const r = await dialog.showOpenDialog(ctx.win, {
        title: '为失效资料选择新的位置',
        properties: folder ? ['openDirectory'] : ['openFile'],
        filters: [{ name: '资料', extensions: ['md', 'txt', 'pdf', 'docx', 'png', 'jpg', 'jpeg'] }]
      });
      if (!r.canceled) {
        ctx.lib().relocate(p, r.filePaths[0]);
        ctx.intelligence?.invalidate();
      }
      return ctx.lib().overview();
    },
    'page.save': ({ path: p, content, baseHash }) => {
      const before = ctx.lib().read(p);
      if (typeof content !== 'string' || typeof baseHash !== 'string') throw new Error('无效页面');
      if (hash(before) !== baseHash) throw new Error('文件已被外部修改，请刷新并重新核对');
      ctx
        .lib()
        .commit(
          [{ path: p, before, after: content, baseHash, accepted: true, reason: '手动编辑' }],
          '编辑 ' + p
        );
      ctx.revision++;
      return ctx.lib().overview();
    },
    'task.start': ({ sources, kind }) => {
      if (
        ctx.intelligence?.busy ||
        ctx.previewActive ||
        ctx.imports?.busy ||
        ctx.connectionTesting ||
        ctx.vision?.busy
      )
        throw new Error('请等待问答、评测或预览完成');
      if (!['ingest', 'synthesis'].includes(kind)) throw new Error('无效任务类型');
      if (!ctx.config.consent || !ctx.config.model)
        throw new Error('请先完成模型设置和资料发送确认');
      return kind === 'ingest' && sources?.length > 20
        ? ctx.runner!.enqueueBatch(sources)
        : ctx.runner!.enqueue(sources, kind);
    },
    'task.cancel': ({ id }) => ctx.runner!.cancel(id),
    'task.retry': ({ id }) => {
      if (
        ctx.intelligence?.busy ||
        ctx.previewActive ||
        ctx.imports?.busy ||
        ctx.connectionTesting ||
        ctx.vision?.busy
      )
        throw new Error('请等待问答、评测或预览完成');
      return ctx.runner!.retry(id);
    },
    'task.draft': ({ id, changes }) => {
      const task = ctx.getTask(id);
      if (task.status !== 'review') throw new Error('任务不在审阅状态');
      if (!Array.isArray(changes) || changes.length !== task.changes.length)
        throw new Error('草稿数量不匹配');
      task.changes = task.changes.map((c) => {
        const edited = changes.find((x: any) => x.path === c.path);
        if (
          !edited ||
          typeof edited.after !== 'string' ||
          edited.after.length > 500000 ||
          typeof edited.accepted !== 'boolean'
        )
          throw new Error('无效草稿');
        return { ...c, after: edited.after, accepted: edited.accepted };
      });
      ctx.lib().putTask(task);
      return task;
    },
    'task.validate': ({ id }) =>
      ctx.lib().brokenLinks(ctx.getTask(id).changes.filter((c) => c.accepted)),
    'task.commit': ({ id }) => {
      const task = ctx.getTask(id);
      if (task.status !== 'review') throw new Error('任务不在审阅状态');
      ctx.lib().verifySources(task);
      task.transactionId = ctx.lib().commit(task.changes, '整理任务 ' + task.id);
      task.status = 'completed';
      task.progress = '已保存，索引和日志已同步';
      ctx.lib().putTask(task);
      ctx.revision++;
      return ctx.lib().overview();
    },
    'transaction.undo': ({ id }) => {
      ctx.lib().undo(id);
      ctx.revision++;
      return ctx.lib().overview();
    },
    status: () => ({ tasks: ctx.library?.tasks() || [], revision: ctx.revision })
  };
}
