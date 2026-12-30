<p align="center"><img src="brand/zhiyu.svg" alt="Zhiyu open cube" width="88" height="88"></p>

<h1 align="center">Zhiyu · LLM Wiki</h1>

<p align="center">Personal knowledge in Markdown, with answers you can trace back to your files.<br>
Windows x64 · 0.9.10 beta · Simplified Chinese UI · MIT</p>

<p align="center"><strong><a href="https://github.com/zjbyxy/zhiyu-wiki/releases/download/v0.9.10/LLM-Wiki-0.9.10-x64-Setup.exe">Download for Windows x64 · 0.9.10 Beta</a></strong> · <a href="docs/windows.md">Installation guide (Chinese)</a></p>

See the [release notes and SHA-256 checksums](https://github.com/zjbyxy/zhiyu-wiki/releases/tag/v0.9.10) and [third-party notices](licenses/DISTRIBUTION.md). Test installers are unsigned. Keep your library outside the installation directory and back it up before upgrading. Use Settings → About to check manually for updates.

[中文首页](README.md) · [Release notes](docs/releases/v0.9.8.md) · [Roadmap](ROADMAP.md) · [Privacy](PRIVACY.md) · [Contributing](CONTRIBUTING.md)

Zhiyu helps you turn a folder of documents into an editable wiki. Ask a question and open a numbered reference to check the passage. Add another source later and review proposed changes to related pages before saving. Your Markdown pages and `[[links]]` remain readable in Obsidian.

![Reviewing a change alongside its sources](docs/preview/review.png)

The review example preserves two different recommendations from two notes. You decide what to keep.

## Run from source

Use **Windows x64, Node.js 26 and npm**. Open PowerShell in the folder containing `package.json`. The first run needs internet access for dependencies and the Electron runtime.

```powershell
npm ci
npm run build
npm start
```

The Windows installer is an unsigned test build. Automated checks cover installation, upgrading from 0.9.8, and removal on a disposable Windows runner.

## Try it without an API key

1. Choose **用示例资料体验** and select an empty folder outside this repository.
2. Open **Wiki 知识库**, select **可追溯知识** and follow a link to **增量整理**.
3. In **整理与审阅**, click **体验审阅示例**. The example lets you inspect a draft without writing it into your wiki.
4. For your own files, create a library in an empty folder and import Markdown, TXT, PDF or DOCX from **文档管理**. To try an existing library, open a copy of the folder containing `wiki/`.

## Ask a question

In **设置 → 模型接入**, configure a compatible local or hosted Chat Completions service. Read the data disclosure, save and test the connection. Try “怎样让自己的笔记变成可追溯知识？” in the sample library. Click a citation to compare the answer with the source.

![An example answer and citation panel using a simulated model](docs/preview/chat.png)

The screenshot uses a mock service. Model quality, latency and fees depend on the service and source material. Keyword search uses SQLite FTS5 and BM25. Optional embeddings add semantic candidates, combined with keyword results using reciprocal rank fusion. An embedding model is optional for chat.

## Where your data goes

- Reading, editing, keyword indexing and local Windows OCR work offline. Existing `raw/` files stay read-only. Imported copies go into `sources/` and reviewed Markdown goes into `wiki/`.
- Opening a library updates `.llmwiki/`. Keep this directory when backing up. It contains conversations, drafts, corrections and recovery records as well as indexes. Check linked external sources separately.
- Chat sends the question, limited conversation history and selected passages to your configured provider. AI organization can send source text, locations, library rules, page names and paths, index excerpts and relevant pages.
- Building an embedding index sends missing chunks and titles in the chosen scope to the embedding endpoint. Hybrid search sends the query. Vision analysis sends a selected image or rendered page on request. Windows protects saved keys in the local application profile.
- Keep real libraries outside the source tree. See the [data flow table](PRIVACY.md) and [model configuration guide](MODEL_PROVIDERS.md) in Chinese before connecting external services.

## For contributors

Start with `npm test`, `npm run test:release`, `npm run check:source` and `npm run test:ui`. UI tests use temporary libraries and local mock services. The [chat pipeline](electron/intelligence.ts) and [draft generator](electron/model.ts) run behind restricted Electron IPC.

Report issues with synthetic examples. Never post keys, personal documents or unredacted diagnostics. Use a private channel for security issues as described in [SECURITY.md](SECURITY.md).

Project code is available under the [MIT license](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for dependency licenses.
