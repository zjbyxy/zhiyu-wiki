import type { Task, Page, Extracted } from './shared';

// In-memory only. No library paths are read or written when trying the example.
const a = 'sources/读书会记录.md',
  b = 'sources/个人复盘.txt';
export const exampleSources: Record<string, Extracted> = {
  [a]: {
    path: a,
    warnings: [],
    blocks: [
      {
        location: '第 1 节 · 摘录',
        text: '摘录时保留书名和页码。读完一章后，把最有启发的一段改写成自己的话。'
      },
      {
        location: '第 2 节 · 整理节奏',
        text: '我们每周集中整理一次，给每张卡片起一个简短的标题，并链接到主题笔记。'
      }
    ]
  },
  [b]: {
    path: b,
    warnings: [],
    blocks: [
      {
        location: '第 1–2 行',
        text: '试了一个月，我更喜欢当天整理。到周末再回看，经常记不起当时为什么标记那句话。'
      }
    ]
  }
};
export const examplePages: Page[] = [
  {
    path: 'wiki/concepts/阅读笔记.md',
    title: '阅读笔记',
    content: '# 阅读笔记\n\n摘录时记录书名和页码。\n\n每周集中整理一次笔记。\n',
    hash: 'sample',
    links: [],
    updated: 0
  },
  {
    path: 'wiki/concepts/卡片笔记法.md',
    title: '卡片笔记法',
    content: '# 卡片笔记法\n\n每张卡片只记录一个观点。用自己的话重新表达，再与已有主题建立联系。',
    hash: 'sample',
    links: [],
    updated: 0
  }
];
export const exampleTask: Task = {
  id: 'review-example',
  kind: 'ingest',
  status: 'review',
  progress: '',
  created: '',
  sources: [a, b],
  warnings: [],
  changes: [
    {
      path: examplePages[0].path,
      baseHash: 'sample',
      before: examplePages[0].content,
      accepted: true,
      sources: [a, b],
      reason: '两份记录对整理频率有分歧。保留每周整理的做法，补充当天整理的适用场景。',
      after:
        '# 阅读笔记\n\n摘录时记录书名和页码。\n\n## 什么时候整理？\n\n- 读书会每周集中整理一次。\n- 个人复盘建议当天整理，以免忘记标记原文的原因。\n\n可将观点写成 [[concepts/卡片笔记]]，再链接到主题。\n\n## 本次整理来源\n- [[' +
        a +
        ']]\n- [[' +
        b +
        ']]\n'
    },
    {
      path: 'wiki/concepts/卡片笔记.md',
      baseHash: 'missing',
      before: null,
      accepted: true,
      sources: [a],
      reason: '提炼读书会记录中整理卡片的做法，便于从其他笔记引用。',
      after:
        '# 卡片笔记\n\n把有启发的段落改写成自己的话，为卡片起一个简短的标题，再关联到 [[concepts/阅读笔记]]。\n\n## 本次整理来源\n- [[' +
        a +
        ']]\n'
    },
    {
      path: 'wiki/summaries/读书会记录.md',
      baseHash: 'missing',
      before: null,
      accepted: true,
      sources: [a],
      reason: '为读书会记录生成精读摘要，保留章节位置。',
      after:
        '# 读书会记录\n\n- 第 1 节 · 摘录时保留书名与页码。\n- 第 2 节 · 每周回顾一次，并将卡片关联到主题笔记。\n\n## 本次整理来源\n- [[' +
        a +
        ']]\n'
    }
  ]
};
