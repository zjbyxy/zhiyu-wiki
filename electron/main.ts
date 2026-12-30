import { checkUpdates, discoverChatModels, releasesPage } from './updates';
import { app, BrowserWindow, ipcMain, dialog, safeStorage, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Library, hash } from './library';
import { runScenarios, startReport } from './scenarios';
import type { ScenarioReport } from '../src/scenario-types';
import { createBackup, useBackup } from './backup';
import type { BackupProgress, BackupReport } from '../src/backup-types';
import { extract } from './extract';
import { completion, endpoint, TaskRunner, type ModelConfig } from './model';
import type { Change, Task } from '../src/shared';
import { validateTrashTarget } from './library-management';
import { needsProviderKey } from '../src/model-providers';
import { updateModelSettings } from './model-settings';
import { Intelligence } from './intelligence';
import { probeOcr } from './ocr';
import { ImportQueue } from './import-queue';
import { VisionService, describeImage } from './vision';
import { visionTestImage } from './visual-assets';
import { readSource } from './source-cache';
import { embed, updateEmbedding, type StoredEmbedding, type EmbeddingConfig } from './embeddings';

const here = path.dirname(fileURLToPath(import.meta.url));
if (process.env.LLMWIKI_USER_DATA) app.setPath('userData', process.env.LLMWIKI_USER_DATA);
let win: BrowserWindow,
  library: Library | undefined,
  runner: TaskRunner | undefined,
  watcher: fs.FSWatcher | undefined;
let revision = 0,
  refreshTimer: ReturnType<typeof setTimeout>;
let managingLibrary = false;
let transfer: AbortController | undefined;
let transferProgress: BackupProgress | undefined;
let lastTransfer: BackupReport | undefined;
let intelligence: Intelligence | undefined;
let previewActive = false;
let imports: ImportQueue | undefined;
let connectionTesting = false;
let vision: VisionService | undefined;
let scenario: ScenarioReport | undefined, scenarioController: AbortController | undefined;
const backgroundBusy = () =>
  !!scenarioController ||
  runner?.busy ||
  intelligence?.busy ||
  previewActive ||
  imports?.busy ||
  connectionTesting ||
  vision?.busy;
function intelligenceService() {
  lib();
  if (!intelligence) throw new Error('知识服务未就绪');
  return intelligence;
}
type Config = {
  recent: string[];
  baseUrl: string;
  model: string;
  encryptedKey?: string;
  consent: boolean;
  testedAt?: string;
  embedding?: StoredEmbedding;
  vision?: {
    baseUrl: string;
    model: string;
    consent: boolean;
    encryptedKey?: string;
    testedAt?: string;
  };
};
let config: Config = { recent: [], baseUrl: '', model: '', consent: false };
const configFile = () => path.join(app.getPath('userData'), 'settings.json');
const persistConfig = (next: Config = config) => {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  const tmp = configFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, configFile());
};
const publicConfig = () => ({
  baseUrl: config.baseUrl,
  model: config.model,
  hasKey: !!config.encryptedKey,
  consent: config.consent,
  testedAt: config.testedAt
});
function prepareModel(input: Parameters<typeof updateModelSettings>[1]) {
  return updateModelSettings(config, input, (key) => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭据加密不可用，密钥未保存');
    return safeStorage.encryptString(key).toString('base64');
  });
}
function commitModel(updated: ReturnType<typeof prepareModel>, testedAt?: string) {
  const next = { ...config, ...updated, testedAt };
  persistConfig(next);
  config = next;
  return publicConfig();
}
function modelConfig(candidate: ReturnType<typeof prepareModel> = config): ModelConfig {
  const { baseUrl, model, consent, encryptedKey } = candidate;
  return {
    baseUrl,
    model,
    consent,
    key: encryptedKey ? safeStorage.decryptString(Buffer.from(encryptedKey, 'base64')) : ''
  };
}
const storedEmbedding = (): StoredEmbedding =>
  config.embedding || { baseUrl: '', model: '', consent: false };
const publicEmbedding = () => {
  const c = storedEmbedding();
  return {
    baseUrl: c.baseUrl,
    model: c.model,
    consent: c.consent,
    hasKey: !!c.encryptedKey,
    dimensions: c.dimensions,
    testedAt: c.testedAt
  };
};
const embeddingConfig = (): EmbeddingConfig => {
  const c = storedEmbedding();
  return {
    ...c,
    key: c.encryptedKey ? safeStorage.decryptString(Buffer.from(c.encryptedKey, 'base64')) : ''
  };
};
const storedVision = () =>
  config.vision || {
    baseUrl: '',
    model: '',
    consent: false,
    encryptedKey: undefined,
    testedAt: undefined
  };
const publicVision = () => {
  const c = storedVision();
  return {
    baseUrl: c.baseUrl,
    model: c.model,
    consent: c.consent,
    hasKey: !!c.encryptedKey,
    testedAt: c.testedAt
  };
};
const visionConfig = (): ModelConfig => {
  const c = storedVision();
  return {
    ...c,
    key: c.encryptedKey ? safeStorage.decryptString(Buffer.from(c.encryptedKey, 'base64')) : ''
  };
};
function visionService() {
  lib();
  if (!vision) throw new Error('图片服务未就绪');
  return vision;
}
function lib() {
  if (!library) throw new Error('请先打开知识库');
  return library;
}
function closeLibrary() {
  if (backgroundBusy()) throw new Error('任务仍在运行，请先取消或等待完成');
  watcher?.close();
  watcher = undefined;
  clearTimeout(refreshTimer);
  vision?.dispose();
  vision = undefined;
  intelligence?.dispose();
  intelligence = undefined;
  library?.close();
  library = undefined;
  runner = undefined;
  imports = undefined;
  revision++;
}
async function trashLibrary(expectedRoot: unknown) {
  if (backgroundBusy()) throw new Error('任务仍在运行，请先取消或等待完成，再删除知识库');
  const protectedPaths = [
    process.cwd(),
    app.getAppPath(),
    app.getPath('userData'),
    app.getPath('home'),
    app.getPath('desktop'),
    app.getPath('documents'),
    process.env.SystemRoot || 'C:\\Windows'
  ];
  const target = validateTrashTarget(lib().root, expectedRoot, protectedPaths);
  const confirmation = await dialog.showMessageBox(win, {
    type: 'warning',
    title: '删除知识库',
    message: `将“${path.basename(target.root)}”移到系统回收站？`,
    detail: `完整路径：\n${target.root}\n\n该文件夹内的 Wiki、原始资料、副本、草稿及其他文件都会一起移到回收站。目录链接指向的外部资料不在此文件夹内。\n\n如只想隐藏入口，请取消并使用“从最近列表移除”。回收站不可用时将保留文件并报错，不会永久删除。`,
    buttons: ['取消', '移到回收站'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  });
  if (confirmation.response !== 1) return { cancelled: true };
  const checked = validateTrashTarget(lib().root, expectedRoot, protectedPaths);
  if (checked.device !== target.device || checked.inode !== target.inode)
    throw new Error('知识库目录已被替换，已取消删除');
  closeLibrary(); // Release SQLite/WAL and filesystem watchers before moving the folder.
  try {
    await shell.trashItem(target.root);
  } catch {
    let info = null;
    try {
      if (fs.existsSync(target.root)) info = await openLibrary(target.root);
    } catch {}
    return {
      cancelled: false,
      trashed: false,
      info,
      error:
        '无法移到系统回收站；未执行永久删除。请检查文件占用、磁盘是否支持回收站及文件夹当前位置。'
    };
  }
  config.recent = config.recent.filter((p) => p !== target.root);
  let warning = '';
  try {
    persistConfig();
  } catch {
    warning = '文件夹已移到回收站，但最近列表保存失败，下次启动可能仍显示旧入口。';
  }
  return { cancelled: false, trashed: true, warning };
}
async function openLibrary(root: string, create = false) {
  if (backgroundBusy()) throw new Error('任务仍在运行，请先取消或等待完成，再切换知识库');
  if (library && fs.realpathSync(root) === library.root) {
    intelligence?.invalidate();
    library.refresh();
    return library.overview();
  }
  const next = new Library(root, create);
  watcher?.close();
  vision?.dispose();
  intelligence?.dispose();
  library?.close();
  library = next;
  intelligence = new Intelligence(next, modelConfig, completion, embeddingConfig);
  vision = new VisionService(next, visionConfig);
  runner = new TaskRunner(next, modelConfig, completion, () => intelligence!.options.ocr);
  imports = new ImportQueue(
    next,
    () => intelligence!.options.ocr,
    () => {
      intelligence?.invalidate();
      revision++;
    }
  );
  intelligence.startBackground(() => managingLibrary || !!backgroundBusy());
  watcher = fs.watch(path.join(next.root, 'wiki'), { recursive: true }, () => {
    intelligence?.invalidate();
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      try {
        next.refresh();
        revision++;
      } catch {
        /* read error appears on explicit refresh */
      }
    }, 500);
  });
  config.recent = [next.root, ...config.recent.filter((p) => p !== next.root)].slice(0, 8);
  persistConfig();
  revision++;
  return next.overview();
}
function getTask(id: string): Task {
  const t = lib()
    .tasks()
    .find((t) => t.id === id);
  if (!t) throw new Error('任务不存在');
  return t;
}
async function runBackup(operation: unknown, linked: unknown) {
  if (operation !== 'create' && operation !== 'verify' && operation !== 'restore')
    throw Error('无效的备份操作');
  if (backgroundBusy()) throw Error('请等待当前任务完成后再备份或恢复');
  managingLibrary = true;
  const controller = (transfer = new AbortController());
  const pick = async (title: string, create = false) => {
    const result = await dialog.showOpenDialog(win, {
      title,
      properties: create ? ['openDirectory', 'createDirectory'] : ['openDirectory']
    });
    return result.canceled ? undefined : result.filePaths[0];
  };
  const opts = {
    signal: controller.signal,
    progress: (p: BackupProgress) => {
      transferProgress = p;
    }
  };
  try {
    const creating = operation === 'create';
    const selected = await pick(
      creating
        ? '选择备份存放位置，将新建独立文件夹'
        : '选择包含 manifest.json 的 LLM Wiki 备份文件夹',
      creating
    );
    if (!selected) return null;
    let dest: string | undefined;
    if (operation === 'restore') {
      dest = await pick('选择恢复位置，将在此新建知识库文件夹', true);
      if (!dest) return null;
    }
    if (operation === 'restore' || (creating && linked === true)) {
      const result = await dialog.showMessageBox(win, {
        type: 'question',
        buttons: ['取消', creating ? '包含链接资料并备份' : '恢复到新目录'],
        defaultId: 0,
        cancelId: 0,
        message: creating ? '同时复制链接指向的库外资料？' : '确认这是你信任的备份？',
        detail: creating
          ? '将复制 raw 和 sources 链接、重新定位目录中能列出的支持格式资料。备份未加密，请确认可以存放在这里。\n' +
            selected
          : '仅恢复来自可信位置的备份。校验可以发现损坏，无法证明来源。\n备份文件夹  ' +
            selected +
            '\n恢复位置  ' +
            dest +
            '\n当前知识库保持不变。'
      });
      if (result.response !== 1) return null;
    }
    controller.signal.throwIfAborted();
    lastTransfer = creating
      ? await createBackup(lib(), selected, linked === true, opts)
      : await useBackup(selected, dest, opts, library);
    return lastTransfer;
  } catch (e: any) {
    if (controller.signal.aborted) throw Error('操作已取消，未生成正式目录。');
    if (e.code === 'ENOSPC') throw Error('磁盘空间不足，请选择其他存放位置。');
    if (e.code === 'ENOENT') throw Error('找不到备份清单或文件，请检查所选目录和资料链接。');
    throw e;
  } finally {
    transfer = undefined;
    transferProgress = undefined;
    managingLibrary = false;
  }
}
const actions: Record<string, (args: any) => any> = {
  'scenario.state': () => scenario,
  'scenario.cancel': () => scenarioController?.abort(),
  'scenario.start': ({ mode }) => {
    if (mode !== 'local' && mode !== 'model') throw Error('请选择本地或模型验收');
    if (backgroundBusy()) throw Error('请等待当前任务完成');
    if (mode === 'model' && (!config.baseUrl || !config.consent || !config.model))
      throw Error('请先保存模型配置并确认资料发送说明');
    const selected = mode === 'model' ? modelConfig() : undefined;
    const settings = selected && {
      baseUrl: selected.baseUrl,
      key: selected.key,
      model: selected.model,
      consent: selected.consent
    };
    const current = (scenario = startReport(mode, settings?.model || '本地检索'));
    const controller = (scenarioController = new AbortController());
    void runScenarios(current, settings, controller.signal)
      .catch((e) => {
        current.status = controller.signal.aborted ? 'cancelled' : 'failed';
        current.progress = controller.signal.aborted
          ? '已取消，未完成项不计入通过数'
          : current.progress + ' · ' + e.message;
      })
      .finally(() => {
        scenarioController = undefined;
      });
    return current;
  },
  'backup.run': ({ operation, linked }) => runBackup(operation, linked),
  'backup.progress': () => transferProgress,
  'backup.cancel': () => transfer?.abort(),
  'backup.reveal': () => {
    if (lastTransfer) shell.showItemInFolder(lastTransfer.folder);
  },
  'backup.open': () => {
    if (lastTransfer?.operation !== 'restore') throw Error('请先恢复一份备份');
    return openLibrary(lastTransfer.folder);
  },
  'updates.check': (input) => checkUpdates(app.getVersion(), input?.beta === true),
  'updates.open': () => shell.openExternal(releasesPage),
  'ollama.discover': () => discoverChatModels(),
  boot: () => ({ recent: config.recent, settings: publicConfig(), version: app.getVersion() }),
  'library.choose': async ({ create }: { create: boolean }) => {
    const r = await dialog.showOpenDialog(win, {
      title: create ? '选择一个空文件夹作为新知识库' : '打开含 wiki 文件夹的知识库',
      properties: ['openDirectory', 'createDirectory']
    });
    return r.canceled ? null : openLibrary(r.filePaths[0], create);
  },
  'library.example': async () => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成');
    const selected = await dialog.showOpenDialog(win, {
      title: '选择一个空文件夹保存示例库',
      properties: ['openDirectory', 'createDirectory']
    });
    if (selected.canceled) return null;
    await openLibrary(selected.filePaths[0], true);
    previewActive = true;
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
            const target = lib().safeWrite(relative);
            await fs.promises.mkdir(path.dirname(target), { recursive: true });
            await fs.promises.copyFile(path.join(base, relative), target);
          }
        }
      };
      await copy('wiki');
      await copy('sources');
      lib().refresh();
      revision++;
      return lib().overview();
    } finally {
      previewActive = false;
    }
  },
  'library.recent': ({ root }) => {
    if (!config.recent.includes(root)) throw new Error('不是最近使用的知识库');
    return openLibrary(root);
  },
  'library.forget': ({ root }) => {
    if (typeof root !== 'string' || !config.recent.includes(root))
      throw new Error('不是最近使用的知识库');
    const before = config.recent;
    config.recent = before.filter((p) => p !== root);
    try {
      persistConfig();
    } catch (e) {
      config.recent = before;
      throw e;
    }
    return config.recent;
  },
  'library.close': () => {
    closeLibrary();
    return true;
  },
  'library.trash': async ({ root }) => {
    managingLibrary = true;
    try {
      return await trashLibrary(root);
    } finally {
      managingLibrary = false;
    }
  },
  'library.info': () => lib().overview(),
  'library.refresh': () => {
    intelligence?.invalidate();
    lib().refresh();
    revision++;
    return lib().overview();
  },
  'library.recover': () => {
    lib().recover();
    lib().refresh();
    revision++;
    return lib().overview();
  },
  'library.search': ({ query }) => {
    if (typeof query !== 'string' || query.length > 500) throw new Error('搜索内容过长');
    return lib().search(query);
  },
  'library.rules': ({ rules }) => {
    if (typeof rules !== 'string' || rules.length > 12000) throw new Error('整理规则最多 12000 字');
    lib().meta('rules', rules);
    return true;
  },
  'library.reveal': () => shell.showItemInFolder(path.join(lib().root, 'wiki', 'index.md')),
  'source.plan': async ({ folder }) => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成或暂停后再导入');
    lib();
    previewActive = true;
    try {
      const r = await dialog.showOpenDialog(win, {
        title: '选择资料并预览导入计划',
        properties: folder ? ['openDirectory'] : ['openFile', 'multiSelections'],
        filters: [
          { name: '支持的资料', extensions: ['md', 'txt', 'pdf', 'docx', 'png', 'jpg', 'jpeg'] }
        ]
      });
      return r.canceled ? null : await imports!.plan(r.filePaths);
    } finally {
      previewActive = false;
    }
  },
  'source.importState': () => {
    lib();
    return imports!.state();
  },
  'source.importStart': ({ id }) => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成');
    lib();
    return imports!.start(id);
  },
  'source.importPause': () => {
    lib();
    imports!.cancel();
    return true;
  },
  'source.import': async ({ folder }) => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成');
    const r = await dialog.showOpenDialog(win, {
      title: '添加资料（复制原件，不覆盖已有文件）',
      properties: folder ? ['openDirectory'] : ['openFile', 'multiSelections'],
      filters: [
        { name: '支持的资料', extensions: ['md', 'txt', 'pdf', 'docx', 'png', 'jpg', 'jpeg'] }
      ]
    });
    if (!r.canceled) lib().importFiles(r.filePaths);
    return lib().overview();
  },
  'source.preview': async ({ path: p }) => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成后再预览');
    previewActive = true;
    try {
      return await readSource(lib(), p, { ocr: intelligenceService().options.ocr });
    } catch (e: any) {
      lib().sourcePath(p);
      if (!/\.(pdf|docx|png|jpe?g)$/i.test(p)) throw e;
      return { path: p, blocks: [], warnings: ['正文解析未完成：' + e.message] };
    } finally {
      previewActive = false;
    }
  },
  'source.open': async ({ path: p }) => {
    if (!/\.(md|txt|pdf|docx|png|jpe?g)$/i.test(p)) throw new Error('不支持打开此文件类型');
    const error = await shell.openPath(lib().sourcePath(p));
    if (error) throw new Error(error);
    return true;
  },
  'source.relocate': async ({ path: p, folder }) => {
    const r = await dialog.showOpenDialog(win, {
      title: '为失效资料选择新的位置',
      properties: folder ? ['openDirectory'] : ['openFile'],
      filters: [{ name: '资料', extensions: ['md', 'txt', 'pdf', 'docx', 'png', 'jpg', 'jpeg'] }]
    });
    if (!r.canceled) {
      lib().relocate(p, r.filePaths[0]);
      intelligence?.invalidate();
    }
    return lib().overview();
  },
  'page.save': ({ path: p, content, baseHash }) => {
    const before = lib().read(p);
    if (typeof content !== 'string' || typeof baseHash !== 'string') throw new Error('无效页面');
    if (hash(before) !== baseHash) throw new Error('文件已被外部修改，请刷新并重新核对');
    lib().commit(
      [{ path: p, before, after: content, baseHash, accepted: true, reason: '手动编辑' }],
      '编辑 ' + p
    );
    revision++;
    return lib().overview();
  },
  'task.start': ({ sources, kind }) => {
    if (intelligence?.busy || previewActive || imports?.busy || connectionTesting || vision?.busy)
      throw new Error('请等待问答、评测或预览完成');
    if (!['ingest', 'synthesis'].includes(kind)) throw new Error('无效任务类型');
    if (!config.consent || !config.model) throw new Error('请先完成模型设置和资料发送确认');
    return kind === 'ingest' && sources?.length > 20
      ? runner!.enqueueBatch(sources)
      : runner!.enqueue(sources, kind);
  },
  'task.cancel': ({ id }) => runner!.cancel(id),
  'task.retry': ({ id }) => {
    if (intelligence?.busy || previewActive || imports?.busy || connectionTesting || vision?.busy)
      throw new Error('请等待问答、评测或预览完成');
    return runner!.retry(id);
  },
  'task.draft': ({ id, changes }) => {
    const task = getTask(id);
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
    lib().putTask(task);
    return task;
  },
  'task.validate': ({ id }) => lib().brokenLinks(getTask(id).changes.filter((c) => c.accepted)),
  'task.commit': ({ id }) => {
    const task = getTask(id);
    if (task.status !== 'review') throw new Error('任务不在审阅状态');
    lib().verifySources(task);
    task.transactionId = lib().commit(task.changes, '整理任务 ' + task.id);
    task.status = 'completed';
    task.progress = '已保存，索引和日志已同步';
    lib().putTask(task);
    revision++;
    return lib().overview();
  },
  'transaction.undo': ({ id }) => {
    lib().undo(id);
    revision++;
    return lib().overview();
  },
  status: () => ({ tasks: library?.tasks() || [], revision }),
  'intelligence.state': (args) => intelligenceService().state(args?.chatOnly === true),
  'intelligence.configure': (value) => {
    if (backgroundBusy()) throw new Error('任务运行时不能修改检索或 OCR 设置');
    return intelligenceService().configure(value);
  },
  'intelligence.index': (input) => {
    if (backgroundBusy()) throw new Error('请先等待当前任务完成');
    return intelligenceService().buildLocal(input?.retry === true);
  },
  'intelligence.preview': ({ jobId, offset, hasEvidence }) =>
    intelligenceService().preview(jobId, offset, hasEvidence),
  'intelligence.ask': ({ question, conversationId, stream, style }) => {
    if (backgroundBusy()) throw new Error('请先等待当前任务完成');
    return intelligenceService().ask(question, conversationId, stream !== false, style);
  },
  'intelligence.conversation.new': () => {
    if (backgroundBusy()) throw new Error('请先等待当前任务完成');
    return intelligenceService().newConversation();
  },
  'intelligence.conversation.open': ({ id }) => {
    if (backgroundBusy()) throw new Error('请先等待当前任务完成');
    return intelligenceService().openConversation(id);
  },
  'intelligence.cancel': () => {
    intelligenceService().cancel();
    return true;
  },
  'evaluation.cases': ({ cases }) => intelligenceService().saveCases(cases),
  'evaluation.generate': () => intelligenceService().generateCases(),
  'evaluation.start': ({ kind }) => {
    if (backgroundBusy()) throw new Error('请先等待当前任务完成');
    return intelligenceService().evaluate(kind);
  },
  'evaluation.baseline': ({ id }) => intelligenceService().baseline(id),
  'ocr.probe': () => probeOcr(),
  'vision.settings': () => publicVision(),
  'vision.save': (input) => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成');
    const old = storedVision(),
      next = updateModelSettings(old, input, (key) => {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭据加密不可用');
        return safeStorage.encryptString(key).toString('base64');
      });
    config.vision = {
      ...next,
      testedAt:
        next.baseUrl === old.baseUrl &&
        next.model === old.model &&
        next.consent === old.consent &&
        next.encryptedKey === old.encryptedKey
          ? old.testedAt
          : undefined
    };
    persistConfig();
    return publicVision();
  },
  'vision.clearKey': () => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成');
    config.vision = { ...storedVision(), encryptedKey: undefined, testedAt: undefined };
    persistConfig();
    return publicVision();
  },
  'vision.test': async () => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成');
    connectionTesting = true;
    try {
      config.vision = { ...storedVision(), testedAt: undefined };
      persistConfig();
      await describeImage(visionConfig(), visionTestImage());
      config.vision = { ...storedVision(), testedAt: new Date().toISOString() };
      persistConfig();
      return publicVision();
    } finally {
      connectionTesting = false;
    }
  },
  'vision.assets': async ({ path: p }) => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成');
    previewActive = true;
    try {
      return await visionService().assets(p);
    } finally {
      previewActive = false;
    }
  },
  'vision.preview': async ({ path: p, assetId, mark }) => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成');
    previewActive = true;
    try {
      return await visionService().preview(p, assetId, mark);
    } finally {
      previewActive = false;
    }
  },
  'vision.state': ({ path: p }) => visionService().state(p),
  'vision.generate': ({ path: p, assetId, sourceHash }) => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成');
    if (!storedVision().testedAt) throw new Error('请先在设置 → 扫描件 OCR 中保存并测试视觉连接');
    return visionService().generate(p, assetId, sourceHash);
  },
  'vision.note.save': ({ path: p, assetId, revision: r, text, accepted }) => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成');
    const result = visionService().save(p, assetId, r, text, accepted);
    intelligence?.invalidate();
    revision++;
    return result;
  },
  'vision.cancel': () => {
    visionService().cancel();
    return true;
  },
  'embedding.settings': () => publicEmbedding(),
  'embedding.save': (input) => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成后修改向量设置');
    const next = updateEmbedding(storedEmbedding(), input, (key) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭据加密不可用，密钥未保存');
      return safeStorage.encryptString(key).toString('base64');
    });
    config.embedding = next;
    persistConfig();
    return publicEmbedding();
  },
  'embedding.clearKey': () => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成');
    config.embedding = {
      ...storedEmbedding(),
      encryptedKey: undefined,
      testedAt: undefined,
      dimensions: undefined
    };
    persistConfig();
    return publicEmbedding();
  },
  'embedding.test': async () => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成');
    connectionTesting = true;
    try {
      config.embedding = { ...storedEmbedding(), testedAt: undefined, dimensions: undefined };
      persistConfig();
      const [vector] = await embed(embeddingConfig(), ['向量连接测试，不含知识库内容。']);
      config.embedding = {
        ...storedEmbedding(),
        dimensions: vector.length,
        testedAt: new Date().toISOString()
      };
      persistConfig();
      return publicEmbedding();
    } finally {
      connectionTesting = false;
    }
  },
  'embedding.status': () => intelligenceService().vectorStatus(),
  'embedding.inspect': () => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成');
    return intelligenceService().buildVectors(true);
  },
  'embedding.build': () => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成');
    return intelligenceService().buildVectors();
  },
  'embedding.clear': () => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成');
    return intelligenceService().clearVectors();
  },
  'settings.save': (input) => {
    if (backgroundBusy()) throw new Error('任务正在运行，请等待完成或取消后再修改模型设置');
    const updated = prepareModel(input);
    const changed =
      config.baseUrl !== updated.baseUrl ||
      config.model !== updated.model ||
      config.encryptedKey !== updated.encryptedKey ||
      config.consent !== updated.consent;
    return commitModel(updated, changed ? undefined : config.testedAt);
  },
  'settings.clearKey': () => {
    if (backgroundBusy()) throw new Error('任务正在运行，请等待完成或取消后再清除密钥');
    delete config.encryptedKey;
    delete config.testedAt;
    persistConfig();
    return publicConfig();
  },
  'settings.test': async (input) => {
    if (backgroundBusy()) throw new Error('请等待当前任务完成');
    const saveAfterTest = !!input && Object.keys(input).length > 0;
    const candidate = saveAfterTest ? prepareModel(input) : config;
    if (needsProviderKey(candidate.baseUrl) && !candidate.encryptedKey)
      throw new Error('请填写这家服务商的 API 密钥');
    connectionTesting = true;
    try {
      const response = await completion(
        modelConfig(candidate),
        '只回复 OK。',
        '连接测试，不含任何知识库内容。',
        AbortSignal.timeout(20000),
        undefined,
        1
      );
      const testedAt = new Date().toISOString();
      if (saveAfterTest) return commitModel(candidate, testedAt);
      commitModel(config, testedAt);
      return response.slice(0, 120);
    } finally {
      connectionTesting = false;
    }
  },
  'diagnostics.export': async () => {
    const result = await dialog.showSaveDialog(win, {
      title: '导出脱敏诊断信息',
      defaultPath: 'LLM-Wiki-diagnostics.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (result.canceled || !result.filePath) return false;
    const tasks = library?.tasks() || [];
    const data = {
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      electron: process.versions.electron,
      generatedAt: new Date().toISOString(),
      modelConfigured: !!config.model,
      modelTested: !!config.testedAt,
      libraryOpen: !!library,
      pages: library?.pages().length || 0,
      taskCounts: Object.fromEntries(
        ['queued', 'parsing', 'generating', 'review', 'completed', 'failed', 'cancelled'].map(
          (status) => [status, tasks.filter((t) => t.status === status).length]
        )
      ),
      imports:
        imports?.state().map((b) => ({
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

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    win?.show();
    win?.focus();
  });
  app
    .whenReady()
    .then(async () => {
      try {
        config = { ...config, ...JSON.parse(fs.readFileSync(configFile(), 'utf8')) };
      } catch {}
      win = new BrowserWindow({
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
      win.on('close', (event) => {
        if (scenarioController || transfer) {
          event.preventDefault();
          scenarioController?.abort();
          transfer?.abort();
        }
      });
      win.setMenuBarVisibility(false);
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (e) => e.preventDefault());
      win.webContents.session.setPermissionRequestHandler((_w, _p, callback) => callback(false));
      const index = path.join(here, '../dist/index.html');
      ipcMain.handle('wiki:invoke', async (event, method: string, args = {}) => {
        if (
          event.sender !== win.webContents ||
          event.senderFrame !== win.webContents.mainFrame ||
          typeof method !== 'string' ||
          !Object.hasOwn(actions, method)
        )
          return { ok: false, error: '请求不被允许' };
        try {
          if (
            managingLibrary &&
            !['boot', 'status', 'backup.progress', 'backup.cancel'].includes(method)
          )
            throw new Error('正在管理知识库，请稍后再操作');
          return { ok: true, value: await actions[method](args || {}) };
        } catch (e: any) {
          return { ok: false, error: e.message || '操作失败' };
        }
      });
      await win.loadFile(index);
    })
    .catch((e) => {
      dialog.showErrorBox('启动失败', e.message);
      app.quit();
    });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (scenarioController || transfer) {
      event.preventDefault();
      scenarioController?.abort();
      transfer?.abort();
      return;
    }
    watcher?.close();
    clearTimeout(refreshTimer);
    vision?.dispose();
    intelligence?.dispose();
    imports?.cancel();
    if (!vision?.busy && !runner?.busy && !intelligence?.busy && !previewActive && !imports?.busy)
      library?.close();
  });
}
