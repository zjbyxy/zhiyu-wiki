import { app, dialog, shell } from 'electron';
import fs from 'node:fs';
import { needsProviderKey } from '../../src/model-providers';
import { completion } from '../model';
import { checkUpdates, discoverChatModels, releasesPage } from '../updates';
import type { ActionMap, AppContext } from './context';

export function createSystemHandlers(ctx: AppContext): ActionMap {
  return {
    'backup.run': ({ operation, linked }) => ctx.runBackup(operation, linked),
    'backup.progress': () => ctx.transferProgress,
    'backup.cancel': () => ctx.transfer?.abort(),
    'backup.reveal': () => {
      if (ctx.lastTransfer) shell.showItemInFolder(ctx.lastTransfer.folder);
    },
    'backup.open': () => {
      if (ctx.lastTransfer?.operation !== 'restore') throw Error('请先恢复一份备份');
      return ctx.openLibrary(ctx.lastTransfer.folder);
    },
    'updates.check': (input) => checkUpdates(app.getVersion(), input?.beta === true),
    'updates.open': () => shell.openExternal(releasesPage),
    'ollama.discover': () => discoverChatModels(),
    'settings.save': (input) => {
      if (ctx.backgroundBusy()) throw new Error('任务正在运行，请等待完成或取消后再修改模型设置');
      const updated = ctx.prepareModel(input);
      const changed =
        ctx.config.baseUrl !== updated.baseUrl ||
        ctx.config.model !== updated.model ||
        ctx.config.encryptedKey !== updated.encryptedKey ||
        ctx.config.consent !== updated.consent;
      return ctx.commitModel(updated, changed ? undefined : ctx.config.testedAt);
    },
    'settings.clearKey': () => {
      if (ctx.backgroundBusy()) throw new Error('任务正在运行，请等待完成或取消后再清除密钥');
      delete ctx.config.encryptedKey;
      delete ctx.config.testedAt;
      ctx.persistConfig();
      return ctx.publicConfig();
    },
    'settings.test': async (input) => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成');
      const saveAfterTest = !!input && Object.keys(input).length > 0;
      const candidate = saveAfterTest ? ctx.prepareModel(input) : ctx.config;
      if (needsProviderKey(candidate.baseUrl) && !candidate.encryptedKey)
        throw new Error('请填写这家服务商的 API 密钥');
      ctx.connectionTesting = true;
      try {
        const response = await completion(
          ctx.modelConfig(candidate),
          '只回复 OK。',
          '连接测试，不含任何知识库内容。',
          AbortSignal.timeout(20000),
          undefined,
          1
        );
        const testedAt = new Date().toISOString();
        if (saveAfterTest) return ctx.commitModel(candidate, testedAt);
        ctx.commitModel(ctx.config, testedAt);
        return response.slice(0, 120);
      } finally {
        ctx.connectionTesting = false;
      }
    },
    'diagnostics.export': async () => {
      const result = await dialog.showSaveDialog(ctx.win, {
        title: '导出脱敏诊断信息',
        defaultPath: 'LLM-Wiki-diagnostics.json',
        filters: [{ name: 'JSON', extensions: ['json'] }]
      });
      if (result.canceled || !result.filePath) return false;
      const tasks = ctx.library?.tasks() || [];
      const data = {
        version: app.getVersion(),
        platform: process.platform,
        arch: process.arch,
        electron: process.versions.electron,
        generatedAt: new Date().toISOString(),
        modelConfigured: !!ctx.config.model,
        modelTested: !!ctx.config.testedAt,
        libraryOpen: !!ctx.library,
        pages: ctx.library?.pages().length || 0,
        taskCounts: Object.fromEntries(
          ['queued', 'parsing', 'generating', 'review', 'completed', 'failed', 'cancelled'].map(
            (status) => [status, tasks.filter((t) => t.status === status).length]
          )
        ),
        imports:
          ctx.imports?.state().map((b) => ({
            status: b.status,
            items: b.items.length,
            failed: b.items.filter((i) => i.status === 'failed').length
          })) || []
      };
      await fs.promises.writeFile(result.filePath, JSON.stringify(data, null, 2));
      return true;
    },
    'link.external': ({ url }) => {
      const u = new URL(url);
      if (!['https:', 'http:'].includes(u.protocol)) throw new Error('不支持的链接');
      return shell.openExternal(u.toString());
    }
  };
}
