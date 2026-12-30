import { app, type BrowserWindow, dialog, safeStorage, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { BackupProgress, BackupReport } from '../../src/backup-types';
import type { ScenarioReport } from '../../src/scenario-types';
import type { Task } from '../../src/shared';
import { createBackup, useBackup } from '../backup';
import type { EmbeddingConfig, StoredEmbedding } from '../embeddings';
import { ImportQueue } from '../import-queue';
import { Intelligence } from '../intelligence';
import { Library } from '../library';
import { validateTrashTarget } from '../library-management';
import { completion, type ModelConfig, TaskRunner } from '../model';
import { updateModelSettings } from '../model-settings';
import { VisionService } from '../vision';

export type StoredVision = {
  baseUrl: string;
  model: string;
  consent: boolean;
  encryptedKey?: string;
  testedAt?: string;
};

export type AppConfig = {
  recent: string[];
  baseUrl: string;
  model: string;
  encryptedKey?: string;
  consent: boolean;
  testedAt?: string;
  embedding?: StoredEmbedding;
  vision?: StoredVision;
};

export type ActionMap = Record<string, (args: any) => any>;

export class AppContext {
  win!: BrowserWindow;
  library: Library | undefined;
  runner: TaskRunner | undefined;
  watcher: fs.FSWatcher | undefined;
  revision = 0;
  refreshTimer: ReturnType<typeof setTimeout> | undefined;
  managingLibrary = false;
  transfer: AbortController | undefined;
  transferProgress: BackupProgress | undefined;
  lastTransfer: BackupReport | undefined;
  intelligence: Intelligence | undefined;
  previewActive = false;
  imports: ImportQueue | undefined;
  connectionTesting = false;
  vision: VisionService | undefined;
  scenario: ScenarioReport | undefined;
  scenarioController: AbortController | undefined;
  config: AppConfig = { recent: [], baseUrl: '', model: '', consent: false };

  backgroundBusy() {
    return (
      !!this.scenarioController ||
      this.runner?.busy ||
      this.intelligence?.busy ||
      this.previewActive ||
      this.imports?.busy ||
      this.connectionTesting ||
      this.vision?.busy
    );
  }

  configFile() {
    return path.join(app.getPath('userData'), 'settings.json');
  }

  loadConfig() {
    try {
      this.config = { ...this.config, ...JSON.parse(fs.readFileSync(this.configFile(), 'utf8')) };
    } catch {}
  }

  persistConfig(next: AppConfig = this.config) {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    const tmp = this.configFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
    fs.renameSync(tmp, this.configFile());
  }

  publicConfig() {
    return {
      baseUrl: this.config.baseUrl,
      model: this.config.model,
      hasKey: !!this.config.encryptedKey,
      consent: this.config.consent,
      testedAt: this.config.testedAt
    };
  }

  prepareModel(input: Parameters<typeof updateModelSettings>[1]) {
    return updateModelSettings(this.config, input, (key) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭据加密不可用，密钥未保存');
      return safeStorage.encryptString(key).toString('base64');
    });
  }

  commitModel(updated: ReturnType<AppContext['prepareModel']>, testedAt?: string) {
    const next = { ...this.config, ...updated, testedAt };
    this.persistConfig(next);
    this.config = next;
    return this.publicConfig();
  }

  modelConfig(candidate: ReturnType<AppContext['prepareModel']> = this.config): ModelConfig {
    const { baseUrl, model, consent, encryptedKey } = candidate;
    return {
      baseUrl,
      model,
      consent,
      key: encryptedKey ? safeStorage.decryptString(Buffer.from(encryptedKey, 'base64')) : ''
    };
  }

  storedEmbedding(): StoredEmbedding {
    return this.config.embedding || { baseUrl: '', model: '', consent: false };
  }

  publicEmbedding() {
    const c = this.storedEmbedding();
    return {
      baseUrl: c.baseUrl,
      model: c.model,
      consent: c.consent,
      hasKey: !!c.encryptedKey,
      dimensions: c.dimensions,
      testedAt: c.testedAt
    };
  }

  embeddingConfig(): EmbeddingConfig {
    const c = this.storedEmbedding();
    return {
      ...c,
      key: c.encryptedKey ? safeStorage.decryptString(Buffer.from(c.encryptedKey, 'base64')) : ''
    };
  }

  storedVision(): StoredVision {
    return (
      this.config.vision || {
        baseUrl: '',
        model: '',
        consent: false,
        encryptedKey: undefined,
        testedAt: undefined
      }
    );
  }

  publicVision() {
    const c = this.storedVision();
    return {
      baseUrl: c.baseUrl,
      model: c.model,
      consent: c.consent,
      hasKey: !!c.encryptedKey,
      testedAt: c.testedAt
    };
  }

  visionConfig(): ModelConfig {
    const c = this.storedVision();
    return {
      ...c,
      key: c.encryptedKey ? safeStorage.decryptString(Buffer.from(c.encryptedKey, 'base64')) : ''
    };
  }

  lib() {
    if (!this.library) throw new Error('请先打开知识库');
    return this.library;
  }

  intelligenceService() {
    this.lib();
    if (!this.intelligence) throw new Error('知识服务未就绪');
    return this.intelligence;
  }

  visionService() {
    this.lib();
    if (!this.vision) throw new Error('图片服务未就绪');
    return this.vision;
  }

  getTask(id: string): Task {
    const t = this.lib()
      .tasks()
      .find((item) => item.id === id);
    if (!t) throw new Error('任务不存在');
    return t;
  }

  closeLibrary() {
    if (this.backgroundBusy()) throw new Error('任务仍在运行，请先取消或等待完成');
    this.watcher?.close();
    this.watcher = undefined;
    clearTimeout(this.refreshTimer);
    this.vision?.dispose();
    this.vision = undefined;
    this.intelligence?.dispose();
    this.intelligence = undefined;
    this.library?.close();
    this.library = undefined;
    this.runner = undefined;
    this.imports = undefined;
    this.revision++;
  }

  async openLibrary(root: string, create = false) {
    if (this.backgroundBusy()) throw new Error('任务仍在运行，请先取消或等待完成，再切换知识库');
    if (this.library && fs.realpathSync(root) === this.library.root) {
      this.intelligence?.invalidate();
      this.library.refresh();
      return this.library.overview();
    }
    const next = new Library(root, create);
    this.watcher?.close();
    this.vision?.dispose();
    this.intelligence?.dispose();
    this.library?.close();
    this.library = next;
    this.intelligence = new Intelligence(
      next,
      () => this.modelConfig(),
      completion,
      () => this.embeddingConfig()
    );
    this.vision = new VisionService(next, () => this.visionConfig());
    this.runner = new TaskRunner(
      next,
      () => this.modelConfig(),
      completion,
      () => this.intelligence!.options.ocr
    );
    this.imports = new ImportQueue(
      next,
      () => this.intelligence!.options.ocr,
      () => {
        this.intelligence?.invalidate();
        this.revision++;
      }
    );
    this.intelligence.startBackground(() => this.managingLibrary || !!this.backgroundBusy());
    this.watcher = fs.watch(path.join(next.root, 'wiki'), { recursive: true }, () => {
      this.intelligence?.invalidate();
      clearTimeout(this.refreshTimer);
      this.refreshTimer = setTimeout(() => {
        try {
          next.refresh();
          this.revision++;
        } catch {
          /* read error appears on explicit refresh */
        }
      }, 500);
    });
    this.config.recent = [next.root, ...this.config.recent.filter((p) => p !== next.root)].slice(
      0,
      8
    );
    this.persistConfig();
    this.revision++;
    return next.overview();
  }

  async trashLibrary(expectedRoot: unknown) {
    if (this.backgroundBusy()) throw new Error('任务仍在运行，请先取消或等待完成，再删除知识库');
    const protectedPaths = [
      process.cwd(),
      app.getAppPath(),
      app.getPath('userData'),
      app.getPath('home'),
      app.getPath('desktop'),
      app.getPath('documents'),
      process.env.SystemRoot || 'C:\\Windows'
    ];
    const target = validateTrashTarget(this.lib().root, expectedRoot, protectedPaths);
    const confirmation = await dialog.showMessageBox(this.win, {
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
    const checked = validateTrashTarget(this.lib().root, expectedRoot, protectedPaths);
    if (checked.device !== target.device || checked.inode !== target.inode)
      throw new Error('知识库目录已被替换，已取消删除');
    this.closeLibrary();
    try {
      await shell.trashItem(target.root);
    } catch {
      let info = null;
      try {
        if (fs.existsSync(target.root)) info = await this.openLibrary(target.root);
      } catch {}
      return {
        cancelled: false,
        trashed: false,
        info,
        error:
          '无法移到系统回收站；未执行永久删除。请检查文件占用、磁盘是否支持回收站及文件夹当前位置。'
      };
    }
    this.config.recent = this.config.recent.filter((p) => p !== target.root);
    let warning = '';
    try {
      this.persistConfig();
    } catch {
      warning = '文件夹已移到回收站，但最近列表保存失败，下次启动可能仍显示旧入口。';
    }
    return { cancelled: false, trashed: true, warning };
  }

  async runBackup(operation: unknown, linked: unknown) {
    if (operation !== 'create' && operation !== 'verify' && operation !== 'restore')
      throw Error('无效的备份操作');
    if (this.backgroundBusy()) throw Error('请等待当前任务完成后再备份或恢复');
    this.managingLibrary = true;
    const controller = (this.transfer = new AbortController());
    const pick = async (title: string, create = false) => {
      const result = await dialog.showOpenDialog(this.win, {
        title,
        properties: create ? ['openDirectory', 'createDirectory'] : ['openDirectory']
      });
      return result.canceled ? undefined : result.filePaths[0];
    };
    const opts = {
      signal: controller.signal,
      progress: (p: BackupProgress) => {
        this.transferProgress = p;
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
        const result = await dialog.showMessageBox(this.win, {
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
      this.lastTransfer = creating
        ? await createBackup(this.lib(), selected, linked === true, opts)
        : await useBackup(selected, dest, opts, this.library);
      return this.lastTransfer;
    } catch (e: any) {
      if (controller.signal.aborted) throw Error('操作已取消，未生成正式目录。');
      if (e.code === 'ENOSPC') throw Error('磁盘空间不足，请选择其他存放位置。');
      if (e.code === 'ENOENT') throw Error('找不到备份清单或文件，请检查所选目录和资料链接。');
      throw e;
    } finally {
      this.transfer = undefined;
      this.transferProgress = undefined;
      this.managingLibrary = false;
    }
  }

  disposeOnQuit() {
    this.watcher?.close();
    clearTimeout(this.refreshTimer);
    this.vision?.dispose();
    this.intelligence?.dispose();
    this.imports?.cancel();
    if (
      !this.vision?.busy &&
      !this.runner?.busy &&
      !this.intelligence?.busy &&
      !this.previewActive &&
      !this.imports?.busy
    )
      this.library?.close();
  }
}
