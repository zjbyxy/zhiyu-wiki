import React from 'react';
import type { LibraryInfo, Settings } from './shared';

import { completionEndpoint, needsProviderKey } from './model-providers';

export function missingSetting(settings: Settings) {
  if (!settings.baseUrl.trim()) return '请选择服务商，或填写本机服务地址';
  try {
    completionEndpoint(settings.baseUrl);
  } catch (e) {
    return e instanceof TypeError
      ? '请填写完整的服务地址，例如 http://localhost:11434/v1'
      : (e as Error).message;
  }
  if (!settings.model.trim()) return '请填写模型名称，可从上方选择预设';
  if (needsProviderKey(settings.baseUrl) && !settings.hasKey) return '请填写这家服务商的 API 密钥';
  if (!settings.consent) return '请阅读并勾选资料发送说明';
  return '';
}
export function connectionState(settings: Settings) {
  return missingSetting(settings) ? '待配置' : settings.testedAt ? '已验证' : '待测试';
}

export function friendlyError(detail: string) {
  const message = detail.replace(/^Error invoking remote method .*?: (?:Error: )?/, '');
  if (message.includes('新知识库需要一个空文件夹'))
    return '这个文件夹已有内容。请选一个空文件夹建库，再到「文档管理」添加原资料文件夹。已有 wiki/ 目录可直接打开。';
  if (message.includes('未找到 wiki 文件夹'))
    return '请选择包含 wiki/ 的上一级文件夹。如果只有普通资料，请先用空文件夹创建新库，再添加资料。';
  if (/timed out|timeout/i.test(message))
    return '连接超时，请检查网络及服务是否运行，本机模型首次加载后可再试。';
  if (/fetch failed|ECONNREFUSED/i.test(message))
    return '无法连接模型服务，请检查地址、网络和本机服务端口。';
  if (/HTTP 404/.test(message)) return '找不到接口或模型（HTTP 404），请核对服务地址和模型 ID。';
  if (/HTTP 5\d\d/.test(message)) return message + '，服务暂时不可用，请稍后再试。';
  if (/Invalid URL/.test(message)) return '请填写完整的服务地址，包含 https:// 或本机 http://';
  return message;
}

export function GettingStarted({
  lib,
  settings,
  go
}: {
  lib: LibraryInfo;
  settings: Settings;
  go: (tab: string) => void;
}) {
  const status = connectionState(settings);
  const ready = status !== '待配置';
  const reviews = lib.tasks.filter((t) => t.status === 'review').length;
  const sources = lib.sources.length;
  const pages = lib.pages.filter(
    (p) => !/^wiki\/(index|log)\.md$/i.test(p.path) && p.content.trim()
  ).length;
  const hasText = pages > 0 || lib.sources.some((s) => !s.error && !s.needsVision);
  const next = reviews ? 3 : !hasText ? 0 : !ready ? 1 : 2;
  const hints = [
    sources
      ? '先查看资料的解析结果，处理扫描件或图片。'
      : '添加文件或文件夹，确认预览后即可离线阅读。',
    '现在可以离线阅读。想问原文或整理 Wiki，只需配置聊天模型。',
    '试着问一个具体问题，再点击回答中的引用核对原文。',
    '有 ' + reviews + ' 个任务待审阅。检查修改和来源后再保存。'
  ];
  const steps = [
    ['添加资料', sources ? sources + ' 份原始资料' : '离线可用', '导入副本，保留原文件', 'sources'],
    ['连接模型', status, ready ? settings.model : '选择服务商或本机服务', 'settings'],
    ['带着问题阅读', hasText ? '可查阅资料' : '等待资料', '支持追问和原文定位', 'agent'],
    [
      reviews ? '审阅草稿' : '整理成 Wiki',
      reviews ? reviews + ' 个待审阅' : '按需整理',
      reviews ? '逐页比较，确认后写入' : '选择资料，先生成草稿',
      reviews ? 'tasks' : 'sources'
    ]
  ];
  return (
    <section className="getting-started panel" aria-label="入门引导">
      <div className="setup-header">
        <h2>从第一份资料开始</h2>
        <span>下一步</span>
        <p>{hints[next]}</p>
      </div>
      <p className="setup-note">
        导入不会调用模型。问答和整理无需先配置向量模型，使用云端服务时会发送相关内容。
      </p>
      <div className="setup-steps">
        {steps.map(([title, state, detail, target], i) => (
          <button
            key={title}
            aria-current={i === next ? 'step' : undefined}
            onClick={() => go(target)}
          >
            <small>
              0{i + 1} · {state}
            </small>
            <strong>{title}</strong>
            <span>{detail}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

export function ModelCapabilities({ settings }: { settings: Settings }) {
  const status = connectionState(settings);
  const capabilities = [
    [
      '整理、带引用问答、多轮对话',
      settings.testedAt && status === '已验证'
        ? '最近连接测试 ' +
          new Date(settings.testedAt).toLocaleString('zh-CN') +
          '，仅验证接口能否返回文本。'
        : '连接测试只发送测试文本，不包含库内资料。',
      status
    ],
    ['本地 OCR', '扫描 PDF 识字，无需 API 密钥。在“扫描件 OCR”中开启。', '可选'],
    ['语义检索', '在“检索策略”中配置向量模型、建立索引并开启混合检索。', '可选'],
    [
      '图片与图表理解',
      '在“扫描件 OCR”中配置视觉模型。按需解读图片或 PDF 页，确认后参与检索。',
      '可选'
    ],
    ['证据重排', '客户端按主题、条号和场景等规则筛选片段，未接入独立的重排模型。', '本地规则']
  ];
  return (
    <section className="model-capabilities">
      <h3>基础使用与增强能力</h3>
      {capabilities.map(([name, description, state]) => (
        <div className="setting-row" key={name}>
          <div>
            <strong>{name}</strong>
            <small>{description}</small>
          </div>
          <span className="pill">{state}</span>
        </div>
      ))}
    </section>
  );
}
