import { safeStorage } from 'electron';
import { embed, updateEmbedding } from '../embeddings';
import { updateModelSettings } from '../model-settings';
import { probeOcr } from '../ocr';
import { runScenarios, startReport } from '../scenarios';
import { describeImage } from '../vision';
import { visionTestImage } from '../visual-assets';
import type { ActionMap, AppContext } from './context';

export function createIntelligenceHandlers(ctx: AppContext): ActionMap {
  return {
    'scenario.state': () => ctx.scenario,
    'scenario.cancel': () => ctx.scenarioController?.abort(),
    'scenario.start': ({ mode }) => {
      if (mode !== 'local' && mode !== 'model') throw Error('请选择本地或模型验收');
      if (ctx.backgroundBusy()) throw Error('请等待当前任务完成');
      if (mode === 'model' && (!ctx.config.baseUrl || !ctx.config.consent || !ctx.config.model))
        throw Error('请先保存模型配置并确认资料发送说明');
      const selected = mode === 'model' ? ctx.modelConfig() : undefined;
      const settings = selected && {
        baseUrl: selected.baseUrl,
        key: selected.key,
        model: selected.model,
        consent: selected.consent
      };
      const current = (ctx.scenario = startReport(mode, settings?.model || '本地检索'));
      const controller = (ctx.scenarioController = new AbortController());
      void runScenarios(current, settings, controller.signal)
        .catch((e) => {
          current.status = controller.signal.aborted ? 'cancelled' : 'failed';
          current.progress = controller.signal.aborted
            ? '已取消，未完成项不计入通过数'
            : current.progress + ' · ' + e.message;
        })
        .finally(() => {
          ctx.scenarioController = undefined;
        });
      return current;
    },
    'intelligence.state': (args) => ctx.intelligenceService().state(args?.chatOnly === true),
    'intelligence.configure': (value) => {
      if (ctx.backgroundBusy()) throw new Error('任务运行时不能修改检索或 OCR 设置');
      return ctx.intelligenceService().configure(value);
    },
    'intelligence.index': (input) => {
      if (ctx.backgroundBusy()) throw new Error('请先等待当前任务完成');
      return ctx.intelligenceService().buildLocal(input?.retry === true);
    },
    'intelligence.preview': ({ jobId, offset, hasEvidence }) =>
      ctx.intelligenceService().preview(jobId, offset, hasEvidence),
    'intelligence.ask': ({ question, conversationId, stream, style }) => {
      if (ctx.backgroundBusy()) throw new Error('请先等待当前任务完成');
      return ctx.intelligenceService().ask(question, conversationId, stream !== false, style);
    },
    'intelligence.conversation.new': () => {
      if (ctx.backgroundBusy()) throw new Error('请先等待当前任务完成');
      return ctx.intelligenceService().newConversation();
    },
    'intelligence.conversation.open': ({ id }) => {
      if (ctx.backgroundBusy()) throw new Error('请先等待当前任务完成');
      return ctx.intelligenceService().openConversation(id);
    },
    'intelligence.cancel': () => {
      ctx.intelligenceService().cancel();
      return true;
    },
    'evaluation.cases': ({ cases }) => ctx.intelligenceService().saveCases(cases),
    'evaluation.generate': () => ctx.intelligenceService().generateCases(),
    'evaluation.start': ({ kind }) => {
      if (ctx.backgroundBusy()) throw new Error('请先等待当前任务完成');
      return ctx.intelligenceService().evaluate(kind);
    },
    'evaluation.baseline': ({ id }) => ctx.intelligenceService().baseline(id),
    'ocr.probe': () => probeOcr(),
    'vision.settings': () => ctx.publicVision(),
    'vision.save': (input) => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成');
      const old = ctx.storedVision();
      const next = updateModelSettings(old, input, (key) => {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭据加密不可用');
        return safeStorage.encryptString(key).toString('base64');
      });
      ctx.config.vision = {
        ...next,
        testedAt:
          next.baseUrl === old.baseUrl &&
          next.model === old.model &&
          next.consent === old.consent &&
          next.encryptedKey === old.encryptedKey
            ? old.testedAt
            : undefined
      };
      ctx.persistConfig();
      return ctx.publicVision();
    },
    'vision.clearKey': () => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成');
      ctx.config.vision = { ...ctx.storedVision(), encryptedKey: undefined, testedAt: undefined };
      ctx.persistConfig();
      return ctx.publicVision();
    },
    'vision.test': async () => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成');
      ctx.connectionTesting = true;
      try {
        ctx.config.vision = { ...ctx.storedVision(), testedAt: undefined };
        ctx.persistConfig();
        await describeImage(ctx.visionConfig(), visionTestImage());
        ctx.config.vision = { ...ctx.storedVision(), testedAt: new Date().toISOString() };
        ctx.persistConfig();
        return ctx.publicVision();
      } finally {
        ctx.connectionTesting = false;
      }
    },
    'vision.assets': async ({ path: p }) => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成');
      ctx.previewActive = true;
      try {
        return await ctx.visionService().assets(p);
      } finally {
        ctx.previewActive = false;
      }
    },
    'vision.preview': async ({ path: p, assetId, mark }) => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成');
      ctx.previewActive = true;
      try {
        return await ctx.visionService().preview(p, assetId, mark);
      } finally {
        ctx.previewActive = false;
      }
    },
    'vision.state': ({ path: p }) => ctx.visionService().state(p),
    'vision.generate': ({ path: p, assetId, sourceHash }) => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成');
      if (!ctx.storedVision().testedAt)
        throw new Error('请先在设置 → 扫描件 OCR 中保存并测试视觉连接');
      return ctx.visionService().generate(p, assetId, sourceHash);
    },
    'vision.note.save': ({ path: p, assetId, revision: r, text, accepted }) => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成');
      const result = ctx.visionService().save(p, assetId, r, text, accepted);
      ctx.intelligence?.invalidate();
      ctx.revision++;
      return result;
    },
    'vision.cancel': () => {
      ctx.visionService().cancel();
      return true;
    },
    'embedding.settings': () => ctx.publicEmbedding(),
    'embedding.save': (input) => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成后修改向量设置');
      const next = updateEmbedding(ctx.storedEmbedding(), input, (key) => {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭据加密不可用，密钥未保存');
        return safeStorage.encryptString(key).toString('base64');
      });
      ctx.config.embedding = next;
      ctx.persistConfig();
      return ctx.publicEmbedding();
    },
    'embedding.clearKey': () => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成');
      ctx.config.embedding = {
        ...ctx.storedEmbedding(),
        encryptedKey: undefined,
        testedAt: undefined,
        dimensions: undefined
      };
      ctx.persistConfig();
      return ctx.publicEmbedding();
    },
    'embedding.test': async () => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成');
      ctx.connectionTesting = true;
      try {
        ctx.config.embedding = {
          ...ctx.storedEmbedding(),
          testedAt: undefined,
          dimensions: undefined
        };
        ctx.persistConfig();
        const [vector] = await embed(ctx.embeddingConfig(), ['向量连接测试，不含知识库内容。']);
        ctx.config.embedding = {
          ...ctx.storedEmbedding(),
          dimensions: vector.length,
          testedAt: new Date().toISOString()
        };
        ctx.persistConfig();
        return ctx.publicEmbedding();
      } finally {
        ctx.connectionTesting = false;
      }
    },
    'embedding.status': () => ctx.intelligenceService().vectorStatus(),
    'embedding.inspect': () => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成');
      return ctx.intelligenceService().buildVectors(true);
    },
    'embedding.build': () => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成');
      return ctx.intelligenceService().buildVectors();
    },
    'embedding.clear': () => {
      if (ctx.backgroundBusy()) throw new Error('请等待当前任务完成');
      return ctx.intelligenceService().clearVectors();
    }
  };
}
