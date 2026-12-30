<p align="center"><img src="brand/zhiyu.svg" alt="知隅，深蓝底上的开放立方体" width="88" height="88"></p>

<h1 align="center">知隅 · LLM Wiki</h1>

<p align="center"><strong>问答能查到出处，笔记能带走。</strong><br>
Windows x64 · 0.9.10 测试版 · 中文界面 · MIT</p>

<p align="center"><strong><a href="https://github.com/zjbyxy/zhiyu-wiki/releases/download/v0.9.10/LLM-Wiki-0.9.10-x64-Setup.exe">⬇ 下载 Windows x64 安装包 · 0.9.10 Beta</a></strong>　·　<a href="docs/windows.md">安装与升级指南</a><br>未签名测试版 · <a href="https://github.com/zjbyxy/zhiyu-wiki/releases/tag/v0.9.10">版本说明和校验文件</a></p>

<p align="center"><a href="README.en.md">English</a> · <a href="#快速开始">快速开始</a> · <a href="docs/releases/v0.9.8.md">首发说明</a> · <a href="ROADMAP.md">路线图</a> · <a href="MODEL_PROVIDERS.md">模型配置</a> · <a href="PRIVACY.md">数据与隐私</a> · <a href="CHANGELOG.md">版本记录</a> · <a href="CONTRIBUTING.md">参与开发</a></p>

知隅是一款本地优先的个人 AI 知识库。导入 PDF、DOCX、Markdown 或 TXT 后，你可以直接问原文，也可以让模型把新资料补充到已有词条。每次修改先看差异，再决定写入哪些页面。保存的 Markdown 和双链可以在 Obsidian 中继续使用。

![审阅修改时并排查看页面、差异与来源](docs/preview/review.png)

_内置审阅示例。两份笔记对整理时间有不同建议，草稿把两种说法都保留下来，供你核对。_

## 快速开始

**第一次打开**，点「离线体验审阅」就能查看草稿、差异和依据，无需建库或配置模型。安装版内置运行环境。选择[从源码运行](#安装与构建)时需要 Node.js 26。

**先离线试用。** 打开客户端，选「用示例资料体验」，指定一个空文件夹。在「Wiki 知识库」打开「可追溯知识」，沿着双链进入「增量整理」。再到「整理与审阅」点「体验审阅示例」。这两步无需密钥，示例审阅不会写回知识库。

**接入自己的资料。** 有兼容库时，选包含 `wiki/` 的上一级目录，首次建议使用副本。普通资料夹请先用另一个空目录建库，再从「文档管理」添加文件夹。确认导入后，新资料会复制到 `sources/`。

**开始提问。** 到「设置 → 模型接入」选择预设，或点击「检测本机 Ollama」选择已有的聊天模型，确认发送范围后保存并测试。默认用关键词检索，向量模型可选。试着问「怎样让自己的笔记变成可追溯知识？」，点回答旁的编号核对证据。

<details>
<summary>查看示例问答和引用面板</summary>

![资料问答及右侧的引用原文](docs/preview/chat.png)

截图使用内置示例库和模拟模型，展示操作方式。回答内容与耗时不代表真实模型表现。

</details>

<details>
<summary>查看本地 Markdown 阅读与双链</summary>

![示例库中带关联词条的知识页](docs/preview/wiki.png)

</details>

## 安装与构建

**测试安装包**　如果已有 `LLM-Wiki-0.9.10-x64-Setup.exe`，可先用 `Get-FileHash .\LLM-Wiki-0.9.10-x64-Setup.exe` 对照同版 `SHA256SUMS.txt`。当前安装包未签名，Windows 可能提示未知发布者。已在独立 Windows 环境自动验证安装、升级与卸载。请仅使用可信来源。0.9.8 起使用中文名「知隅」。应用 ID、程序文件名和配置位置沿用 LLM Wiki。

**从源码运行**　使用 Windows x64、Node.js 26 和 npm，在项目根目录执行以下命令。首次下载依赖和 Electron 运行时需要联网。

```powershell
npm ci
npm run doctor
npm run check
npm run build
npm start
```

**数据边界**　导入、阅读、编辑和关键词索引在本机完成。AI 整理会发送所选资料正文，还会使用库规则、页面目录、索引节选和相关词条。问答和向量索引各有独立的发送范围，详见[数据与隐私](PRIVACY.md)。打开库会创建或更新 `.llmwiki/`，其中的问答、草稿和图片修订需要单独保留。请勿将个人库放进源码目录。

## 技术架构

```text
React + TypeScript → 受限 IPC → Electron 主进程
                                ├─ 文件与解析 → 原文、位置、可选 OCR
                                ├─ 整理 → 提取笔记 → 词条草稿 → 审阅 → Markdown
                                └─ 问答 → 片段检索 → 证据重排 → 流式回答与引用
```

- SQLite FTS5 和 BM25 提供关键词检索。可选向量检索在本机计算相似度，再以 RRF 融合候选，按正文、场景、条号等规则筛选证据。图谱展示 Wiki 双链关系。
- 打开 [electron/intelligence.ts](electron/intelligence.ts) 可以追踪问答，打开 [electron/model.ts](electron/model.ts) 可以查看资料整理。模型只生成建议，保存由本地服务执行。
- [模型配置](MODEL_PROVIDERS.md) · [参与开发](CONTRIBUTING.md) · [安全反馈](SECURITY.md) · [发布检查](RELEASE_CHECKLIST.md) · [第三方许可](THIRD_PARTY_NOTICES.md)

## 文件与数据

```text
知识库/
├── raw/                 已有来源，只读，支持目录链接
├── sources/             客户端复制的新资料，只读使用、不覆盖同名文件
├── wiki/
│   ├── concepts/        概念
│   ├── entities/        实体
│   ├── summaries/       精读摘要
│   ├── syntheses/       专题
│   ├── index.md         索引
│   └── log.md           保存日志
└── .llmwiki/
    ├── index.sqlite     搜索索引、资料正文缓存、问答、评测、任务、规则和来源映射
    └── transactions/    文件变更记录与恢复日志
```

正式知识内容是 Markdown。建议使用“备份与恢复”迁移任务、问答、评测和已保存的草稿。若手动复制，请先关闭客户端并完整保留知识库和 .llmwiki/ 目录。外部来源请另行核对。

密钥不会进入知识库，而是经 Windows DPAPI 加密，保存到应用用户配置目录。连接测试使用内置测试内容。整理时会发送所选正文、来源位置、库规则、页面目录、索引节选和相关词条。问答发送本轮问题、有限的同一对话前文和命中片段，追问理解也会发送本轮问题与前文；模型评测发送问题、证据、回答及评测条件。本地 OCR 和关键词检索评测不调用模型；建立向量索引会发送所选范围缺少索引的正文片段，混合检索和评测会向向量服务发送检索问题。日志不记录密钥或模型错误响应正文。

已有库的 `AGENTS.md` 保持不变，其文本作为默认写作规则供模型参考；可在设置中为当前库覆盖。规则不能授予命令执行或来源写入权限。

## 冲突与恢复

- 页面在生成草稿后被 Obsidian 等外部工具修改：保存会失败并显示冲突路径。保留外部修改，点击“基于最新文件重新生成”，或手动核对后重新编辑。
- 来源资料在解析、生成或审阅期间发生变化：要求重新整理，避免旧结论对应新资料。
- 排除页面造成双链缺失或同名歧义：修改草稿中的链接，或重新接受依赖页面后保存。
- 多文件写入失败：自动恢复本次写入前的文件。下次打开时自动检查未完成事务。
- 如果恢复发现后续外部编辑：保留外部内容并暂停保存。在 `.llmwiki/transactions/` 对应记录中核对 `before` / `after`，备份冲突文件后恢复至其中一个已知版本，再点击提示区的“重新检查恢复”。
- 撤销遇到后续修改不会强行覆盖。先撤销较新的记录，或手动整理需要保留的内容。
- 外部来源移动后，在文档管理“重新定位文件或文件夹”指定原相对路径及新位置；不改动原来的目录链接。

## 当前边界

- 整理每任务最多 20 份资料（大选择自动分批排队），单文件最多 50 MB，最多处理 60 个正文分段。超过预算会明确失败，不静默截断。
- PDF 默认处理文本层；可启用 Windows 本地 OCR 识别扫描页。系统需具备适用的 OCR 语言，无文字或识别失败页仍拒绝整个资料的解析。
- DOCX 提取段落和表格，复杂排版仍需核对。主动发起图片解读时才将选中的图片或 PDF 页发给视觉服务。
- 问答、OCR、检索及问答评测已可使用；图谱支持真实双链的动态布局、拖拽、缩放和节点阅读。未包含网页采集、账号、多人协作和云同步。
- 模型服务需要支持非流式 Chat Completions，并能输出约定的 JSON 页面列表；错误输出不会写入正式 Wiki。
- 整理时优先考虑此前关联的摘要和标题匹配的词条。问答可独立启用向量混合检索。不能保证自动识别所有近义概念，审阅时应核对提示。
- 保存前和逐文件写入前检查内容散列。正常并行编辑会触发冲突；不声称能对不配合锁机制的外部编辑器提供跨进程数据库级事务隔离。重要库建议保留独立备份。
- 升级使用新安装包手动覆盖安装；卸载保留用户配置与知识库，不自动删除个人文件。

## 开发与验证

本版面向 Windows x64，开发环境需 Node.js >=22.14（支持内置
ode:sqlite，CI 在 Node.js 26 上验证）与 npm。

```powershell
npm ci
node node_modules/electron/install.js  # 若 npm 没有执行 Electron 下载脚本
npm run doctor
npm run check
npm run build
npm start
npm test
npm run test:release
npm run check:source
npm run test:ui
node scripts/test-providers.mjs
node scripts/test-intelligence.mjs
node scripts/test-ocr.mjs
npm run dist
```

网络访问 GitHub 受限时，可为 Electron 下载配置镜像；依赖版本已经锁定在 `package-lock.json`。运行时安装脚本与打包工具可分别使用 `electron_config_cache` 和 `ELECTRON_BUILDER_CACHE`。若打包时仍尝试下载运行时，参见[复用已校验运行时](CONTRIBUTING.md)。

`npm run test:ui` 启动独立的 Electron 测试窗口，使用独立临时知识库和本机模拟模型服务，不接触真实知识库。测试截图和结果位于 `test-results/`。`npm run test:ui:browser` 是使用真实业务服务的浏览器替代验证，不能代替 Electron IPC 测试。

[Windows 组件许可与对应源码](licenses/DISTRIBUTION.md)随测试版一同提供。问答回归使用模拟模型，真实效果和费用需要另行评估。
