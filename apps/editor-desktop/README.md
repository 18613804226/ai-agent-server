# Editor Desktop

Cursor 式代码助手 demo：Electron + React，支持 **本地 / 云端** 双模式。

| 模式 | agent 循环在哪跑 | 工具在哪执行 | 编辑的文件 | 模型 |
|------|-----------------|--------------|------------|------|
| 本地 | Electron 主进程 | Electron 主进程 | 用户打开的本地项目 | 客户端配置的 key |
| 云端 | NestJS 后端 | **客户端本地**（后端通过 `tool_request` 委托） | 用户打开的本地项目 | 后端 key |

两种模式都编辑本地项目，区别只是「编排器跑在哪」。

顶栏可随时切换，模式会持久化到 `localStorage`；切换时会中止当前流并重置会话。

## 开发

```bash
# 仓库根目录安装依赖
pnpm install

# 启动（会自动拉起 Vite dev server + Electron）
pnpm --filter @repo/editor-desktop dev
```

### 本地模式配置

**API Key 从环境变量读取，不写进配置文件。**

在 `apps/editor-desktop/.env` 里配置（复制 `.env.example`）：

```bash
GLM_API_KEY=xxx          # 智谱（默认免费模型 glm-4.5-flash）
OPENAI_API_KEY=xxx       # 通义千问 / 其它 OpenAI 兼容
```

也可以在启动 Electron 前直接设置环境变量；修改 `.env` 后需重启应用。

默认只显示**一个免费模型** `glm-4.5-flash`；更多模型/提供商在「设置 → 提供商」里添加
（参考 Cursor / Cherry Studio 的自定义提供商表单）：

- 提供商 ID、显示名称、基础 URL
- **Provider API 预设**：OpenAI / OpenAI Compatible / DeepSeek / Moonshot (Kimi) /
  通义千问 / 智谱 GLM / Ollama（本地，免 key）/ OpenRouter / Groq / Mistral /
  xAI (Grok) / SiliconFlow / Azure OpenAI；选中后自动填 Base URL、Key 环境变量、
  默认模型
- **API Key 环境变量**（例如 `GLM_API_KEY`）
- 模型列表：ID / 名称 / 推理 / 图片，支持「获取模型」从 `/models` 拉取

默认提供商：

| 提供商 | Key 环境变量 | 默认模型 |
|--------|--------------|----------|
| 智谱 GLM（免费） | `GLM_API_KEY` | `glm-4.5-flash` |

**只有配置了 key 的提供商，其模型才会出现在顶栏模型下拉里**；一个 key 都没配时
会提示「没有可用模型」。顶栏模型下拉本地/云端都能切换：本地直接换模型，云端把
模型名透传给后端。

> 默认只内置免费 `glm-4.5-flash`；**不预置通义/付费模型**。需要更强的模型请自行
> 添加提供商。云端模式也会显式带上选中的模型，不会落到后端的付费级联。

首次启动**不预置任何工作区**（文件树为空）；点「打开文件夹」选择项目后，
文件树和 AI 读写都会作用于该目录，并记住下次启动恢复。

### 云端模式

后端地址写死在 `src/renderer/src/cloud.ts` 的 `CLOUD_BACKEND_URL`，部署时改这里即可。
顶栏切到「云端」后：

1. `POST /auth/anonymous-login` 拿 token；
2. 后端跑编排器（`/agent/editor/session/:id/stream` SSE）；
3. 需要调工具时，后端下发 `tool_request`，客户端在**本地**执行后
   `POST /agent/editor/session/:id/tool-result` 回传结果。

所以云端模式改的仍是本地项目，模型用后端的 key；模型可在顶栏下拉切换，
默认带 `glm-4.5-flash`，不会落到后端的付费级联。

## 构建与校验

```bash
pnpm --filter @repo/editor-desktop build      # electron-vite build
pnpm --filter @repo/editor-desktop typecheck  # node + web 两套 tsconfig
pnpm --filter @repo/editor-desktop dist:dir   # 构建并打包免安装版到 release/win-unpacked
pnpm --filter @repo/editor-desktop dist:win   # 构建并生成 Windows 安装包（electron-builder）
```

要构建并推送 Windows 便携版到阿里云，在 GitHub Actions 手动运行
`Release Editor Desktop (Windows)`，或推送 `desktop-v*` Tag。工作流会上传带版本号的便携版和
稳定文件名 `DieTai-Editor-Desktop-latest.exe`；需配置 `SSH_PRIVATE_KEY`，并可用 `SERVER_HOST`、`SERVER_USER`、
`SSH_PORT` 与 `EDITOR_REMOTE_DIR` 覆盖连接参数（默认目录为 `/var/www/downloads/editor`）。
下载页可指向 `https://dietai.space/downloads/editor/DieTai-Editor-Desktop-latest.exe`。

产物在 `out/` 与 `release/`：

- `out/main/index.js`（ESM）
- `out/preload/index.mjs`（`"type": "module"` 下 electron-vite 产出 ESM 预加载）
- `out/renderer/`（Vite 打包的静态资源）
- `release/win-unpacked/`（`dist:dir` 输出；原生模块 `node-pty` 通过 `electron-builder.yml` 的 `asarUnpack` 解包）

> 主进程按 `.mjs` 指向预加载脚本，并关闭了 `sandbox`（ESM preload 需要）。

## 架构

```
renderer
  ├── ModeContext              # local | remote，持久化
  ├── AgentTransport           # LocalTransport(IPC) / RemoteTransport(SSE + tool RPC)
  ├── WorkspaceProvider        # LocalWorkspace(IPC)，两种模式共用
  ├── Editor + Diagnostics     # Monaco、inlineCompletion（Ghost Text）、diagnosticsStore（Problems）、symbols
  └── Git / DB / xterm / LSP   # GitDiffEditor、DatabasePanel、Xterm 终端、monacoLsp

main
  ├── LocalAgent               # AgentOrchestrator + createEditorAgent(openedFolder)
  ├── agent/inline-*           # Ctrl+K 行内编辑与 Tab 幽灵补全
  ├── format / search / lsp    # Prettier/gofmt 格式化、工作区检索替换、Python/Go/Java LSP 管理
  ├── terminal-pty / database  # node-pty（ConPTY + 管道降级）交互式终端、SQLite/PG/MySQL 管理
  ├── git / watcher / browser  # Git 操作与监听、工作区文件监听、内置预览与 MCP 管理
  └── ipc                      # agent:* / workspace:* / git:* / terminal:* / lsp:* / db:*

backend（云端模式）
  ├── AgentOrchestrator        # 跑循环，工具 handler 换成 proxy
  ├── PendingToolService       # 等待客户端 tool-result 的 resolver
  └── POST .../tool-result     # 客户端回传工具结果
```

编辑器工具在共享包 `packages/editor-agent`，通过 `createEditorTools(root)` 注入工作区根目录：
后端用 `AGENT_WORKSPACE_ROOT`，桌面用用户打开的文件夹，**同一份实现**。

## 内置工具

`read_file` / `write_file` / `edit_file` / `apply_patch` / `delete_file` / `move_file` /
`create_directory` / `list_dir` / `search_files` / `glob` / `run_terminal` /
`http_request` / `open_in_browser` / `git_status` / `git_diff` /
`describe_database` / `query_database` / `execute_sql` / `verify_workspace` /
`read_artifact` / `ask_user` / `todo_write`

> `http_request` 等价 curl，用来调试接口：支持 method / headers / body，
> 返回状态码、耗时、响应头和响应体（默认 30s 超时、结果截断）。
> MCP Server 的工具会额外注入，命名为 `mcp_<服务>_<工具>`。

## MCP Server

在「设置 → MCP Server」里添加，保存后自动重连（本地模式生效）：

- **stdio**：填启动命令、参数（每行一个）、可选工作目录与环境变量，
  例如 `npx` + `-y` + `@modelcontextprotocol/server-filesystem` + `.`
- **HTTP**：填 Streamable HTTP 地址，如 `http://127.0.0.1:3001/mcp`

连接状态和工具数量可在设置里刷新查看。MCP 工具按「命令执行审批」开关决定是否弹确认。

## 功能

### AI 辅助编程
- **双引擎可切换架构（自研轻量引擎 / LangGraph 状态图）**：可在「设置 → Agent 引擎」切换；LangGraph 模式支持 `interrupt()` 原生审批断点、可选 **Plan → Code → Review** 多角色协同、节点轨迹与聊天区「时间旅行」分叉重跑（详见 [docs/langgraph-vs-custom.md](../../docs/langgraph-vs-custom.md)）
- **行内 AI 编辑（Ctrl+K）**：在代码选区或光标处就地弹出指令浮层，流式生成行内 diff 预览，一键接受或拒绝
- **AI Tab 灰色幽灵补全（Ghost Text）**：停止输入片刻后自动在光标后给出灰字续写建议，支持 `Tab` 接受、`Esc` 取消、LRU 缓存及设置开关
- **项目规则注入与丰富 `@` 上下文**：自动读取工作区根目录的 `AGENTS.md` / `.cursorrules` 注入系统提示；输入框 `@` 支持引用工作区文件及 `@git`（当前改动）、`@terminal`（最近终端输出与报错）、`@db`（当前数据库结构）
- **多会话管理与提问轮次导航**：右侧任务标签页支持新建/切换/删除，并配有历史会话管理抽屉（搜索/重命名/清理，持久化至 `chat-sessions.json`）；当消息轮次 ≥ 2 时在聊天区右侧显示提问刻度导航条，悬停预览 `#N / M` 摘要、点击平滑跳转
- **流式对话与精准改动审批**：实时渲染 `thought` / `content` / `tool_call` / `tool_result`，支持 Markdown、图片输入（选择/粘贴/拖拽/点击放大）；按路径聚合本轮改动并支持并排/合并 diff 逐块接受或回滚（二次确认影响范围）
- **工具审批与中断**：命令执行 / 文件操作独立审批开关（命令执行覆盖 `http_request` 与 MCP 工具）；生成中可随时「停止」或「暂停 / 继续」

### 编辑器与代码智能
- **Monaco 编辑器与偏好设置**：多语言语法高亮、代码缩略图、行号模式、自动保存及多项编辑器偏好集中管理
- **多语言 LSP 智能**：除 Monaco 内置 TS/JS/JSON/CSS/HTML 外，提供通用 JSON-RPC LSP 客户端支持 Python / Go / Java（补全、悬停提示、跳转定义与诊断），可在「设置 → 语言服务 (LSP)」查看与重启
- **问题汇总面板（Problems）与状态栏计数**：聚合 Monaco 内置与外部 LSP 诊断，状态栏左下角实时显示错误/警告数量，底部「问题」面板（`Ctrl+Shift+M`）支持级别筛选、搜索过滤与点击定位（切换时保活运行中的终端）
- **文件内符号大纲跳转（Ctrl+Shift+O）**：零延迟提取当前文件的函数、类、接口、变量、CSS 选择器与 Markdown 标题，键盘方向键快速定位
- **代码格式化与保存自动格式化**：支持 `Shift+Alt+F` 手动格式化（基于 Prettier + `.editorconfig`、`.go` 文件使用 `gofmt`，其余语言回退 Monaco 内置格式化），可在设置中开启「保存时自动格式化」
- **命令面板与全局搜索替换**：支持文件快速打开（`Ctrl+P`）、命令面板（`Ctrl+Shift+P`）及跨文件全文搜索与正则/大小写/批量替换（`Ctrl+Shift+F` / `Ctrl+Shift+H`）

### 工作区、预览与数据库
- **多根工作区管理与外部变更监听**：左侧支持多文件夹（VS Code 多根）展开/折叠、右键新建/重命名/删除/问 AI；监听磁盘变更并提示外部修改冲突
- **图片与 Markdown 预览**：内置图片查看器（缩放、适应窗口、尺寸与格式状态栏展示）；Markdown 支持源码 / 分屏 / 纯预览切换（`Ctrl+Shift+V`）
- **内置浏览器预览**：支持在编辑器标签中预览 `localhost` / `127.0.0.1` 页面及本地 HTML / SVG 文件，AI 亦可一键打开
- **数据库查询面板**：支持演示 SQLite 与 SQLite / PostgreSQL / MySQL 连接；集成 Monaco SQL 编辑器与表名/列名补全、默认只读开关、高危写语句二次确认、表结构外键 `FK` 标记与行数展示、结果表排序与 CSV 导出

### Git、终端与体验工程
- **完整 Git 源代码管理与行内 Gutter**：左侧 Git 面板与标签页支持分支切换/创建、暂存/撤销、提交/撤销上次提交、Stash、提交历史浏览、AI 自动生成 Commit Message，并在编辑器行号栏实时展示增删改高亮条
- **真交互式终端（xterm.js + node-pty）**：多终端标签，Windows 下使用 ConPTY（异常时自动降级管道模式），支持交互式 CLI、ANSI 彩色输出与 `PowerShell` / `cmd` / `Git Bash` 切换，链接可直接单击/Ctrl+单击打开
- **多主题皮肤与安全退出拦截**：支持深色/浅色模式及多套预设皮肤；关闭应用窗口或含未保存修改的标签页前拦截确认（保存 / 放弃 / 取消），防止误关丢稿

## 快捷键

| 快捷键 | 功能 |
|--------|------|
| `Ctrl+K` | 行内 AI 编辑 / 生成代码 |
| `Tab` | 接受 AI 灰色幽灵补全建议 |
| `Ctrl+S` | 保存当前文件（支持开启保存时自动格式化） |
| `Shift+Alt+F` | 格式化当前文档 |
| `Ctrl+P` | 快速打开文件 |
| `Ctrl+Shift+P` | 打开命令面板 |
| `Ctrl+Shift+O` | 转到当前文件中的符号 |
| `Ctrl+Shift+F` / `H` | 全局搜索 / 全局替换 |
| `Ctrl+Shift+E` / `G` | 切换到资源管理器 / 源代码管理 |
| `Ctrl+Shift+M` | 显示 / 隐藏问题汇总面板 |
| `Ctrl+Shift+V` | 切换 Markdown 源码 / 分屏 / 预览模式 |
| `` Ctrl+` `` | 显示 / 隐藏交互式终端 |
| `Ctrl+B` | 显示 / 隐藏侧边栏 |
| `Ctrl+W` / `Ctrl+Tab` | 关闭当前标签 / 切换标签页 |
| `Ctrl+,` | 打开设置 |
| `Esc` | 关闭浮层 / 弹窗 / 取消幽灵补全 |

## 应用图标

| 位置 | 作用 |
|------|------|
| `resources/icon.ico` / `resources/icon.png` | 开发/运行时的窗口与任务栏图标（`BrowserWindow.icon` 自动读取，Windows 建议 `.ico`） |
| `build/icon.ico` / `build/icon.icns` / `build/icon.png` | 打包后的应用图标（electron-builder 的 `build.icon`） |
| `src/renderer/index.html` 的 `<link rel="icon">` | 页面 favicon（只影响浏览器标签，不影响 Electron 窗口） |
| `src/main/index.ts` 的 `title` + `index.html` 的 `<title>` | 窗口标题（当前 `DieTai Editor Desktop`） |

把图标放到 `resources/` 下（`icon.ico` 优先，其次 `icon.png`），重启 Electron 即可。

## 安全说明

- 所有文件工具都限制在工作区根目录内，越界路径直接拒绝。
- `run_terminal` 有破坏性命令黑名单；`delete_file` 只能删文件。
- `http_request` 只允许 http/https，默认 30s 超时。
- MCP Server 由你自行配置，工具按「命令执行审批」开关决定是否弹确认。
- 模型 API Key 存在 Electron `userData/config.json`，`safeStorage` 可用时用系统钥匙串加密。
- 本地模式支持「工具直接写入」与「diff 块审批」：文件操作审批开启时，AI 改动先不落盘，消息里显示「待确认」，确认后才写入；也可在 diff 视图逐块接受/拒绝。
