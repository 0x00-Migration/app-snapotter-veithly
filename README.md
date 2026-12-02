# SnapOtter for Dopame OS

SnapOtter 的离线桌面版：压缩并转换图片、按顺序合并 PDF、转码视频，以及批量转换图片并查看实时进度。打开 SnapOtter 后，从首页进入「本地文件工作台」。工作台与原有工具页使用同一个 SnapOtter API 和任务队列。

## 原项目

- [SnapOtter v2.3.0](https://github.com/snapotter-hq/SnapOtter/releases/tag/v2.3.0)，提交 `5cb6ac06a45e4cc0ef8bb5adb33d6280608a4e43`，固定在 `upstream/` 子模块。
- 社区版采用 [AGPL-3.0](LICENSE)，保留原项目署名和第三方声明。商业 `packages/enterprise` 不随包分发。

## 安装与构建

下载 [GitHub Actions](https://github.com/0x00-Migration/app-snapotter-veithly/actions) 中的 `snapotter-linux-x64.tar.gz`。在 Dopame OS **x86_64** 上，把归档内容解到 `~/.local/share/acde/packages/snapotter/`（配置了 `XDG_DATA_HOME` 时用对应目录）。`package.json` 要直接位于该目录，然后从系统启动器打开 SnapOtter。保留归档内的可执行权限和相对符号链接。升级前关掉应用窗口；应用数据不在安装目录里。

从源码构建需要 Git、Bun 1.4.5、acdev 1.2.3 和可构建 Linux/amd64 镜像的 Docker（Buildx）：

```sh
git clone --recurse-submodules https://github.com/0x00-Migration/app-snapotter-veithly.git
cd app-snapotter-veithly
bun install --frozen-lockfile
bun run prepare:app
acdev check --platform linux
acdev build
sh scripts/test-package.sh
```

`.acde/` 是构建产物。Docker 只用于构建和隔离测试，安装后不需要 Docker、数据库服务、账号或 API 密钥。可在 Linux x86_64 上用 `acdev dev --headless` 跑桌面测试；Apple Silicon 可构建 x86_64 包，但不能直接运行此包的 Linux 二进制。

## 改了什么

- [`patches/001-dopame-api.patch`](patches/001-dopame-api.patch)：保留 Fastify、Drizzle 和 BullMQ；旧 SQLite 导入改用 `bun:sqlite`。桌面模式关闭可选的 Python/AI 启动和服务端 SPA 入口，并适配 acdev 的 Unix 套接字响应结束时序。
- [`patches/002-dopame-web.patch`](patches/002-dopame-web.patch)：将 React 界面作为应用本地资源加载，用 Hash 路由保留页面导航，API 仍使用同源 `/api/`。加入「本地文件工作台」，保留原有工具首页。
- [`src/server.ts`](src/server.ts)：启动随包服务、等待就绪、将文件和数据库放入应用数据目录。[`src/desktop/`](src/desktop/) 包含工作台、系统文件读写和总管动作。构建时禁用上游遥测；核心任务不需要联网。

## 服务

| 随包组件 | 版本 | 怎样运行 |
| --- | --- | --- |
| PostgreSQL | 17.12 | 首次启动在应用数据目录初始化；通过私有 `.s.PGSQL.5432` 连接，不监听 TCP |
| Valkey（Redis 兼容） | 8.1.1 | BullMQ 使用私有 `valkey.sock`；队列持久化到本应用目录 |
| Fastify / BullMQ | 见上游锁文件 | 原项目的 API 和任务队列消费者在 Bun 后端内运行；Dopame 将 API 映射到私有 `1349.sock`，页面用 `/api/` |
| Sharp / FFmpeg / qpdf / Ghostscript / ExifTool | 0.35.5 / 8.1.2 / 12.2.0 / 10.05.1 / 13.25 | Sharp 带 Linux x86_64 的 N-API 模块；其余随包程序以子进程方式运行 |

无需现场安装服务。包内 `backend/.stage/native/licenses/` 有 Debian 组件版本和许可文件。[FFmpeg 构建配方](https://github.com/wader/static-ffmpeg)见构建脚本所用镜像；[FFmpeg 源码](https://github.com/FFmpeg/FFmpeg/tree/n8.1.2)可按同版本获取。可选模型、商业功能和需额外程序的长尾工具不在四项赛事验收范围，此包不随附 Python 模型、Chromium 或 LibreOffice。

## 核心功能怎么验

可用 `bun scripts/fixtures.mjs <新目录>` 生成两个 PNG、两份单页 PDF 和一个 MP4（生成样例需要开发机上的 FFmpeg）。也可以用自己的普通媒体文件。下列操作从首页的「本地文件工作台」开始。

1. **图片压缩并换格式**：选「压缩并转换图片」，选 `sample.png`，格式选 WebP、质量 72，点「转换文件」。样例从 26,458 字节变成 8,132 字节。保存后用图片查看器打开，确认画面未损坏。
2. **合并两份 PDF**：选「合并 PDF」，按 `01-cover.pdf`、`02-details.pdf` 的顺序选入，可用「上移」调整。点「合并文件」并保存，打开结果确认两页且顺序正确（窄页在前、宽页在后）。
3. **视频转换格式**：选「视频转码」，选 `clip.mp4`，输出 WebM，点「转换文件」。保存 `.webm` 并用支持 VP9 的播放器打开；样例为 320×180、18 帧、约 1.5 秒。
4. **批量任务实时进度**：选「批量转换图片」，选两个或更多 PNG，点「启动批量任务」。查看实时已处理数量或进度条，保存 ZIP 并确认每张图片都有独立的 WebP 输出。任务太快时可用较大图片或多选几张。

[`scripts/test-package.sh`](scripts/test-package.sh) 在断网、非 root 的 Linux x86_64 容器中启动构建包，逐项检查输出及批量 SSE 的处理中与完成事件，并确认关闭后重新启动能取回字节完全相同的 ZIP。四项桌面流程、四个动作和下面的新功能也已在 Linux x86_64 的 acdev 1.2.3 运行时通过测试。正式 Dopame OS 桌面的安装和总管审批由赛事验收确认。

要重跑桌面测试，在有可用 Vulkan 驱动的 Linux x86_64 上，从仓库目录运行 `acdev dev --headless .acde`。看到界面的 **Local workbench** 入口后，在另一个终端运行 `bun scripts/desktop-check.mjs "$(pwd)/.acde"`。测试使用英文界面，通过语义控件和系统文件选择器操作，并检查实际保存的文件。

## 新功能

- **三档压缩比较**：选择一张图片，点「比较三档质量」，切换 90、72、50 三个实际生成的结果。各档显示文件大小，可以预览或单独保存。
- **从目录导入批次**：在「批量转换图片」中点「导入图片文件夹」，选样例目录。工作台只加入该目录内支持的图片，不递归、不导入其中的 PDF 或视频。
- **直接导出批量结果**：转换完成后点「将图片导出到文件夹」，选择目标目录。应用在新建的 `SnapOtter-<任务 ID>` 子目录中保存图片，不改动原文件。
- **导出任务报告**：转换完成后点「导出处理报告」，打开保存的 JSON，核对输入、处理参数、输出文件大小和批次失败数。

## 总管

**总管能操作**：四种任务有可读名称，文件列表、输出格式、质量、进度和保存都可通过语义树定位。评测可直接按上面的四项步骤操作，无需点坐标或提供外部账号。

**总管能调用**：在提供 `acde:actions` 的运行时上，把样本放进 Downloads，再用相对路径调用下列动作。旧运行时仍可使用工作台，只是不注册总管动作。动作只读取 Downloads 内明确指定的输入，不覆盖原件；结果保存在 `Downloads/SnapOtter Results/<任务 ID>/`，返回保存位置和字节数。批量动作另报进度和失败数。

| 动作 | 参数示例 |
| --- | --- |
| `compress_convert_image` | `{"file":"sample.png","format":"webp","quality":72}` |
| `merge_pdf` | `{"files":["01-cover.pdf","02-details.pdf"]}` |
| `transcode_video` | `{"file":"clip.mp4","format":"webm","quality":"balanced"}` |
| `batch_convert_images` | `{"files":["sample.png","second.png"],"format":"webp"}` |

调试示例：`acdev action snapotter compress_convert_image '{"file":"sample.png"}'`。`acdev dev` 的 Downloads 指向开发会话的共享目录，路径见 `acdev dev` 输出。正式系统的总管审批和计分以赛事环境为准。

## AI 工具

使用 OpenAI GPT（Pi / T3 Code）辅助编写适配代码、自动化测试和 README。构建与验收不调用外部 AI 服务。
