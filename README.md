# AI Agent Monorepo

> 基于 **pnpm + Turborepo** 的全栈 AI Agent 工程：宿主无关的双引擎编排器 + NestJS 生产级 AI 服务端 + Cursor 式 Electron 桌面端 IDE。

## 核心亮点

### 1. 宿主无关 · 双引擎可插拔编排（Custom / LangGraph）
- **同一套核心跑双端**：纯 TypeScript 编排器对外暴露统一 `AsyncGenerator<AgentEvent>`，不依赖 NestJS / Prisma / HTTP；同一套编辑器工具工厂（`createEditorTools(root)`）同时驱动服务端与 Electron 桌面端。
- **双引擎热切换**：内置**自研轻量引擎**（零框架依赖，吞吐直接）与 **LangGraph `StateGraph` 引擎**，可在桌面端设置或服务端环境变量（`AGENT_ENGINE=langgraph`）随时切换。
- **LangGraph 进阶能力**：支持原生 `interrupt()` 审批断点、可选 **Plan → Code → Review** 多角色协同、持久化检查点与**节点级时间旅行分叉重跑**（架构对比见 [docs/langgraph-vs-custom.md](docs/langgraph-vs-custom.md)）。

### 2. Cursor 式桌面端 AI IDE（`apps/editor-desktop`）
- **本地 / 云端双模式无缝切换**：两种模式均直接操作用户打开的本地项目——本地模式在 Electron 主进程跑编排器与工具；云端模式由 NestJS 后端跑编排器，通过 `tool_request` RPC 委托客户端本地执行工具并回传结果。
- **完整 AI 辅助编码体验**：
  - `Ctrl+K` 行内 AI 编辑与就地 diff 预览，一键接受 / 拒绝；
  - `Tab` AI 灰色幽灵补全（Ghost Text + LRU 缓存）；
  - 自动注入工作区 `AGENTS.md` / `.cursorrules`，输入框 `@` 支持引用文件及 `@git` / `@terminal` / `@db`；
  - 按文件聚合本轮改动，支持并排 / 合并 diff 逐块审批、命令与写文件独立审批开关与二次确认回滚；
  - 多会话抽屉（搜索 / 重命名 / 清理）与聊天区右侧提问轮次刻度导航条。
- **现代 IDE 基础设施**：
  - **Monaco + 通用 LSP**：内置 TS/JS/JSON/CSS/HTML 诊断，支持 Python / Go / Java 外部 LSP（补全、悬停、跳转定义与诊断）；
  - **问题汇总与代码导航**：底部 Problems 面板（`Ctrl+Shift+M`）、文件符号跳转（`Ctrl+Shift+O`）、`Ctrl+P` 快速打开与跨文件搜索替换；
  - **格式化与 Git**：接入 Prettier / `gofmt` 及保存自动格式化；内置 Git 源代码管理、Gutter 增删改标记与 AI 生成提交信息；
  - **终端、数据库与预览**：`@xterm/xterm` + `node-pty` 真交互式多标签终端；内置数据库面板（SQLite / PostgreSQL / MySQL、Monaco SQL 补全、只读保护、危险写确认与 CSV 导出）；内置浏览器预览（`localhost` / HTML / SVG）、Markdown 分屏预览与多套主题皮肤。

### 3. 模型分层级联调度（Model Cascade）
- **纯规则零开销分流**：按输入复杂度与模态分级路由，免费层（智谱 `glm-4.5-flash`）承接大部分简单请求，复杂 / 视觉 / 高难度任务路由至付费层（DashScope `qwen3.7-flash` / `qwen3.8-max-0902`）。
- **高可用降级与防限流**：进程内全局串行锁规避免费层单并发 429 限流，建连失败自动退避重试并无缝切换候选链，不重复推送已吐字内容。

### 4. 生产级 AI 服务端（`apps/server`）
- **多模态 RAG 与双源联网**：PostgreSQL + `pgvector` 语义检索（支持文档级启用开关与来源精准回溯）；实时联网支持 **Tavily / 国内博查**切换与失败自动降级。
- **垂直业务能力**：聊天文档/视频附件解析（独立持久化与历史复活，不污染知识库）、Excel 七类公式错误与四类数据质量自动巡检、语音 ASR / TTS、离线演示回放（`CHAT_DEMO_REPLAY`）。
- **上下文记忆与可观测性**：Token 预算滚动摘要、跨会话白名单用户画像、结构化 SSE（`thought` / `tool_call` / `tool_result` / `sources` / `done` 含 TTFT、吐字速率与 token 拆分）。

---

## 仓库结构

```text
apps/
  server/                        # NestJS 后端（/chat 全模态问答 + /agent/:agentId 编排路由）
  editor-desktop/                # Electron + React AI 代码编辑器（本地 / 云端双模式）
packages/
  agent-orchestrator/            # 自研纯 TS 编排器（模型级联、工具循环、上下文治理、断点续跑）
  agent-orchestrator-langgraph/  # LangGraph StateGraph 编排引擎（interrupt、多角色、时间旅行）
  editor-agent/                  # 编辑器工具集与提示词（createEditorTools(root)，双端共用）
  general-agent/                 # 通用工具集（天气 / 计算 / 联网 / 农历节日）与提示词
  agent-types/                   # 跨包共享的 SSE 事件与工具契约类型
```

### 桌面端双模式对比

| 模式 | 编排循环位置 | 工具执行位置 | 操作的项目 | 模型 Key |
|------|-------------|-------------|-----------|---------|
| **本地** | Electron 主进程 | Electron 主进程 | 用户打开的本地项目 | 客户端配置（优先 `safeStorage` 加密） |
| **云端** | NestJS 后端 | **客户端本地**（RPC 委托） | 用户打开的本地项目 | 后端配置 |

---

## 快速开始

环境要求：**Node.js 24**（兼容 `>= 20`）、**pnpm 9**（`packageManager: pnpm@9.15.0`）；仅启动后端时需要 PostgreSQL（启用 `pgvector`）。

```bash
# 1. 仓库根目录安装依赖（postinstall 自动执行 prisma generate）
pnpm install

# 2. 全局构建 / 单测 / Lint
pnpm build
pnpm test
pnpm lint
```

### 启动桌面端 IDE（`apps/editor-desktop`）

```bash
# 可选：复制 apps/editor-desktop/.env.example 填写 GLM_API_KEY / OPENAI_API_KEY
# 也可启动后直接在「设置 → 提供商」中配置 Key 与 10+ 模型预设（含 Ollama 免 Key）
pnpm --filter @repo/editor-desktop dev

# 类型检查 / 构建 / 打包 Windows 安装包与便携版
pnpm --filter @repo/editor-desktop typecheck
pnpm --filter @repo/editor-desktop build
pnpm --filter @repo/editor-desktop dist:win
```

### 启动 AI 服务端（`apps/server`）

```bash
# 1. 参考 apps/server/.env.example 创建 apps/server/.env（配置 DATABASE_URL、模型与检索 Key）
# 2. 同步数据库表结构（本项目使用 prisma db push）
pnpm --filter @repo/server exec prisma db push

# 3. 启动开发服务器
pnpm --filter @repo/server start:dev
```

---

## 桌面端高频快捷键

| 快捷键 | 功能 | 快捷键 | 功能 |
|--------|------|--------|------|
| `Ctrl+K` | 行内 AI 编辑 / 生成 | `Tab` / `Esc` | 接受 / 取消 AI 幽灵补全 |
| `Ctrl+P` | 快速打开文件 | `Ctrl+Shift+P` | 打开命令面板 |
| `Ctrl+Shift+O` | 转到文件符号 | `Ctrl+Shift+F` / `H` | 全局搜索 / 替换 |
| `Shift+Alt+F` | 格式化当前文档 | `Ctrl+Shift+M` | 显示 / 隐藏问题面板 |
| `` Ctrl+` `` | 显示 / 隐藏终端 | `Ctrl+Shift+V` | Markdown 源码 / 分屏 / 预览 |
| `Ctrl+S` | 保存（支持自动格式化） | `Ctrl+,` | 打开设置 |

---

## 安全与测试

- **沙箱与审批防护**：文件工具严格限制在工作区根目录内，拒绝越界路径；终端内置破坏性命令黑名单；桌面端支持文件写入与终端命令独立审批及一键回滚；聊天附件独立目录存放并排除 HTML/SVG 防止存储型 XSS。
- **测试分层**：
  - `pnpm test`：各包纯函数单测（全 mock，无外部依赖，CI 必跑）；
  - `pnpm --filter @repo/server test:integration`：真实 PostgreSQL / Excel 集成测试；
  - `pnpm --filter @repo/server test:e2e`：端到端验证。

---

## 部署与 CI/CD

### Docker Compose 部署后端

构建上下文为仓库根目录，配置文件见 [docker-compose.4001.yml](docker-compose.4001.yml)（`.env` 位于 `apps/server/.env`）：

```bash
docker compose -f docker-compose.4001.yml --env-file apps/server/.env build backend
docker compose -f docker-compose.4001.yml --env-file apps/server/.env up -d --no-build
```

> 启动时一次性服务 `db-push` 会自动完成 `prisma db push`，待成功后拉起 `backend`；图片与附件通过命名卷持久化。

### GitHub Actions 流水线

| 工作流 | 触发方式 | 作用 |
|--------|----------|------|
| [ci.yml](.github/workflows/ci.yml) | Push（`main` / `feat/**`）、PR、手动 | Ubuntu 跑全包与后端构建 / Lint / 单测；Windows 跑桌面端依赖构建、`typecheck` 与 `build` |
| [deploy.yml](.github/workflows/deploy.yml) | Push 到 `main`（忽略仅桌面/文档改动）、手动 | 先跑后端构建与单测门禁，通过后 SSH 更新阿里云 ECS、同步表结构并重启容器 |
| [release-desktop.yml](.github/workflows/release-desktop.yml) | Tag 推送（`desktop-v*`）或手动触发 | Windows 打包 `-Setup.exe` 与 `-Portable.exe`，上传 Artifact、通过 SSH 推送便携版及 `DieTai-Editor-Desktop-latest.exe` 到阿里云，并可自动创建 GitHub Release（手动触发默认勾选 `publish_release`，`release_tag` 留空自动生成） |

```bash
# 示例：通过 Tag 触发桌面端 Release 发布（也可直接在 GitHub Actions 手动点 Run workflow）
git tag desktop-v0.1.0
git push origin desktop-v0.1.0
```

桌面端发布复用仓库部署 Secrets：`SSH_PRIVATE_KEY`（必填），`SERVER_HOST` / `SERVER_USER`（默认 `8.148.205.221` / `deploy`），`SSH_PORT`（默认 `22`），以及可选的 `EDITOR_REMOTE_DIR`（默认 `/var/www/downloads/editor`）。Actions 手动运行和 `desktop-v*` Tag 构建会把便携版及稳定文件名 `DieTai-Editor-Desktop-latest.exe` 上传到该目录；GitHub Release 仍附带安装版、便携版与 `.blockmap`。
