import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ActionMap, AppContext } from './ipc/context';
import { createIntelligenceHandlers } from './ipc/intelligence-handlers';
import { createLibraryHandlers } from './ipc/library-handlers';
import { createSystemHandlers } from './ipc/system-handlers';

const here = path.dirname(fileURLToPath(import.meta.url));
if (process.env.LLMWIKI_USER_DATA) app.setPath('userData', process.env.LLMWIKI_USER_DATA);

const ctx = new AppContext();
const actions: ActionMap = {
  ...createLibraryHandlers(ctx),
  ...createIntelligenceHandlers(ctx),
  ...createSystemHandlers(ctx)
};

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    ctx.win?.show();
    ctx.win?.focus();
  });
  app
    .whenReady()
    .then(async () => {
      ctx.loadConfig();
      ctx.win = new BrowserWindow({
        width: 1440,
        height: 950,
        minWidth: 1040,
        minHeight: 720,
        backgroundColor: '#0e131c',
        titleBarStyle: 'hidden',
        titleBarOverlay: { color: '#0b1018', symbolColor: '#9aa8bc', height: 38 },
        title: '知隅 · LLM Wiki',
        icon: path.join(here, '../dist/zhiyu.png'),
        show: !process.env.LLMWIKI_HEADLESS,
        webPreferences: {
          preload: path.join(here, 'preload.cjs'),
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          spellcheck: false
        }
      });
      ctx.win.on('close', (event) => {
        if (ctx.scenarioController || ctx.transfer) {
          event.preventDefault();
          ctx.scenarioController?.abort();
          ctx.transfer?.abort();
        }
      });
      ctx.win.setMenuBarVisibility(false);
      ctx.win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      ctx.win.webContents.on('will-navigate', (e) => e.preventDefault());
      ctx.win.webContents.session.setPermissionRequestHandler((_w, _p, callback) =>
        callback(false)
      );
      const index = path.join(here, '../dist/index.html');
      ipcMain.handle('wiki:invoke', async (event, method: string, args = {}) => {
        if (
          event.sender !== ctx.win.webContents ||
          event.senderFrame !== ctx.win.webContents.mainFrame ||
          typeof method !== 'string' ||
          !Object.hasOwn(actions, method)
        )
          return { ok: false, error: '请求不被允许' };
        try {
          if (
            ctx.managingLibrary &&
            !['boot', 'status', 'backup.progress', 'backup.cancel'].includes(method)
          )
            throw new Error('正在管理知识库，请稍后再操作');
          return { ok: true, value: await actions[method](args || {}) };
        } catch (e: any) {
          return { ok: false, error: e.message || '操作失败' };
        }
      });
      await ctx.win.loadFile(index);
    })
    .catch((e) => {
      dialog.showErrorBox('启动失败', e.message);
      app.quit();
    });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (ctx.scenarioController || ctx.transfer) {
      event.preventDefault();
      ctx.scenarioController?.abort();
      ctx.transfer?.abort();
      return;
    }
    ctx.disposeOnQuit();
  });
}
