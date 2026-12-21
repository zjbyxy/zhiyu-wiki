# 知隅 · LLM Wiki 0.9.9 Beta 的第三方组件

本产品的自有代码按 MIT 发布。第三方软件、字体和数据保留各自的许可。本说明和许可正文随 Windows x64 安装程序一起交付，可在程序安装目录直接阅读。

- 根目录中的 LICENSE、THIRD_PARTY_NOTICES.md、WINDOWS-NOTICES.txt 分别列出项目许可、npm 生产依赖及 PDF.js 资源许可、原生组件的版本和许可。后者按相同正文去重，每个 T 编号指向文件中的完整文本。
- Electron 45.6.0 使用 Chromium 156.0.8078.114。见 LICENSE.electron.txt 与 LICENSES.chromium.html。[Electron 源码及构建说明](https://github.com/electron/electron/tree/v45.6.0)和 [Chromium 依赖版本](https://chromium.googlesource.com/chromium/src/+/156.0.8078.114/DEPS)可供核对。
- PDF.js 6.5.438 使用系统字体。Windows 发行包排除未使用的 LiberationSans 字体文件。CMap、色彩配置、Foxit 字体及 WebAssembly 模块的附带许可见 THIRD_PARTY_NOTICES.md。
- 以 [Canvas 1.2.1 源码](https://github.com/Brooooooklyn/canvas/tree/040880ce4d72e7353319657d816536878fd478f8)和 [Skia 固定版本](https://github.com/google/skia/tree/37e919d8669ebe4a8912dcef03db14b9b55f70c7)核对原生组件。清单覆盖 129 个来自 crates.io 的归档、两个本地 Rust 项目、12 个 Skia 外部依赖及 1 个原生二进制条目。它也包括构建工具，不能据此推断所有列出的代码都链接进程序。
- SBOM 未列明的 anstyle、clap、clap_builder、clap_lex、cxxbridge-cmd 在对应 Cargo.toml 中均提供 MIT 或 Apache-2.0 选项，本版选用 MIT。strsim 为 MIT。canvas 本地包随仓库 MIT 许可，Windows 平台包声明 MIT，二进制还包含第三方代码。skia-fontations 的清单位于 Canvas，实际入口指向 Skia 的 BSD 代码。ICU 以固定版本 LICENSE 中的 Unicode 条款及所附第三方声明为准。

## 获取对应源码 / Corresponding source

[0.9.9 Beta 下载页](https://github.com/zjbyxy/zhiyu-wiki/releases/tag/v0.9.9) 同时提供 LLM-Wiki-0.9.9-component-sources.zip。无需付费或注册。MPL-2.0 组件的原始 .crate 包可按 gzip 压缩的 tar 文件解开，独立下载地址及 SHA-256 见 WINDOWS-NOTICES.txt。

This application uses an unmodified Electron runtime including the shared FFmpeg library. FFmpeg is covered by the LGPL v2.1 or later as specified in its source. See LICENSES.chromium.html. Users may replace the shared library with a compatible version and modify or reverse-engineer it to debug their modifications. No further restrictions on rights under those licenses are imposed by this application.

The [same release](https://github.com/zjbyxy/zhiyu-wiki/releases/tag/v0.9.9) offers LLM-Wiki-0.9.9-component-sources.zip at no charge. It includes the [pinned Chromium FFmpeg source](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/9db86ce5b5b454dfc96c435f9f0723012980c37f/), the [Electron patches in application order](https://github.com/electron/electron/tree/v45.6.0/patches/ffmpeg), build instructions and the unmodified MPL-2.0 sources of cssparser, cssparser-macros, dtoa-short and selectors. We made no changes to these upstream component sources. Follow the Electron v45.6.0 Windows build instructions with its pinned dependencies and patch set. The FFmpeg library can be rebuilt using the ffmpeg target.

This software is based in part on the work of the Independent JPEG Group. Portions of this software are copyright © The FreeType Project (www.freetype.org). All rights reserved.
