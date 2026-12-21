# 参与知隅 · LLM Wiki

欢迎提交可复现的问题、文档改进和代码。当前支持 Windows x64；请先围绕已有完整流程提出小范围改动。

## 本地运行

安装 Node.js 26 与 Git，在源码目录执行：

```powershell
npm ci
npm run build
npm test
npm start
```

界面回归：`npm run test:ui`；连续追问：`npm run test:chat`；导入恢复：`npm run test:import`；向量及混合检索：`npm run test:embeddings`；图片与图表：`npm run test:vision`。测试使用临时库和模拟模型，不应填写自己的付费密钥或挂载个人资料。首次安装 npm 依赖和 Electron 运行时需要联网。

`npm run dist` 生成当前版本 Windows 安装包；`npm run source:archive` 生成仅含源码和公共示例的压缩包。打包前自动生成第三方许可说明。Windows 工作流运行构建与隔离界面回归，不上传安装包、测试截图、诊断文件或压缩包。首次远端运行仍需维护者查看结果。

若构建机无法重复下载 Electron，但已在本机按锁文件安装并校验同版本的 Windows x64 运行时，可在项目根目录复用它。安装包仍需 NSIS 等构建工具。

```powershell
node node_modules/electron/install.js
npm run dist -- --config.electronDist=node_modules/electron/dist
```

本地 OCR 测试和 `node scripts/test-intelligence.mjs` 依赖 Windows 中文 OCR 语言支持。默认 CI 不假设已安装该语言。

## 提交前检查

- `npm run test:release` 验证发布边界，`npm run check:source` 比对源码清单、示例内容与 Git 跟踪文件。需要 Git 历史时，在完整仓库中运行 `npm run check:history`。脚本只报告文件或对象标识和问题类别。
- 新增或删除源码时，同步维护 `scripts/public-files.json` 并将文件纳入版本管理。示例资料另有内容校验值，修改时要先人工核对内容，再更新 LF 规范化后的 SHA-256。示例文件列表也须与安装包 extraResources 一致。
- 解压源码包后无需 Git 即可构建。测试临时库和配置放在被忽略的 `.test-build/work/` 或系统临时目录。不要把个人资料加入示例库。提交前请人工检查变更、历史中的作者信息、路径及公开权限，规则扫描不能识别所有敏感数据。
- 生产依赖和开发工具分别检查，运行 `npm audit --omit=dev`、`npm audit` 和 `npm ls --all`。运行 `npm run notices` 后复核许可正文。不要自动强制降级打包器。
- `npm run dist` 默认产出未签名内部测试包。在同一目录运行 `npm run source:archive` 会同步生成源码 ZIP 和 SHA256SUMS.txt。校验和用于核对文件内容，发布者身份需另行验证。

## 图标与公开截图

- 修改 `brand/zhiyu.svg` 后运行 `npm run build`，生成的 PNG 和多尺寸 ICO 仅用于构建，不要提交到 Git。
- 在 Windows 构建后可运行 `node scripts/social-card.mjs`，在 `test-results/zhiyu-social.png` 生成 1280 × 640 的项目分享图。图片仅在本机生成，不会上传。
- 运行 `npm run preview:docs` 可在隔离配置中重现示例库截图，输出到 `test-results/preview/`。检查图片内容和元数据，确认无个人信息后再替换 `docs/preview/` 中对应图片。新文件的 SHA-256 需在 `scripts/release-policy.mjs` 单独登记。保留历史已审核图片的摘要以复核旧提交，其他二进制内容仍应拒绝。

## 修改约定

- raw/ 与 sources/ 对 AI 只读。模型返回草稿，只有经过校验和用户审阅的变更才能写 Wiki。
- 通过受限 IPC 暴露功能；不能向渲染进程提供任意文件写入、命令执行或明文密钥接口。
- 新增模型请求需说明发送内容，保留取消、失败及来源变化处理。
- 不把模拟模型的测试结果称为真实回答准确率。
- 存储变化需兼容旧库并提供恢复策略；不能删除 .llmwiki/ 来解决升级问题，其中有不可重建的对话和草稿。
- PR 描述写清用户可见变化、验证方式和剩余限制。涉及文件保存、任务恢复、凭据与检索证据的改动需增加对应回归。

本项目代码按 MIT 许可提供；提交内容须有权贡献，不得包含私人资料、真实凭据或未经允许的第三方内容。
