# 双引擎架构对比：自研编排器 vs LangGraph 状态图

本仓库在同一套工具层（`packages/editor-agent`）、同一套事件协议（`AgentEvent` / `OrchestratorEngine`）和同一套宿主 UI 下，并存了两套可热切换的编排引擎实现：

- **自研轻量引擎**：[`packages/agent-orchestrator`](../packages/agent-orchestrator)（`AgentOrchestrator`）
- **LangGraph 状态图引擎**：[`packages/agent-orchestrator-langgraph`](../packages/agent-orchestrator-langgraph)（`LangGraphOrchestrator`）

---

## 1. 核心架构对照

| 维度 | 自研轻量引擎（`custom`） | LangGraph 状态图引擎（`langgraph`） |
|------|--------------------------|------------------------------------|
| **状态流转建模** | 显式 `for` 工具循环 | 基于 `@langchain/langgraph` `StateGraph` + `Annotation.Root` |
| **模型建流与级联** | 内置 `model-cascade` + 智谱单并发锁 + `ContentGate` | 复用同一套 `streamLlmRound`（`config.writer` 实时写出 `AgentEvent`） |
| **思考流与标签清洗** | 原生透传 `reasoning_content`，增量剥离 `<think>` | 100% 保留 `reasoning_content` 与 `<think>` 清洗，无转换损耗 |
| **工具并发与缓存** | 只读并行、写串行、只读去重、大结果进 `ArtifactStore` | 完全复用 `ToolRuntime` 与 `ArtifactStore`，行为对齐 |
| **人工审批与 `ask_user`** | `Promise` 回调挂起（`requestApproval` / `requestClarification`） | LangGraph 原生 `interrupt()` 挂起图状态，外层响应后 `Command({ resume })` 恢复 |
| **多角色协作** | 单循环推进 | 可选开启 `planner → agent_llm → execute_tools → verify_node → reviewer` 多节点图 |
| **断点持久化与回溯** | `RunStore` 仅在显式暂停/取消时保存轮次级检查点 | `FileCheckpointSaver` 持久化每个节点快照，支持节点轨迹查看与**时间旅行分叉重跑** |
| **主进程打包增量** | `out/main/index.js` = `283.33 kB`（零 LangChain 依赖） | `out/main/index.js` = `287.94 kB`（`+4.61 kB`，外部引用 `@langchain/core` `7.64 MB`、`langgraph` `4.46 MB`、`langgraph-checkpoint` `0.50 MB`） |

---

## 2. LangGraph 状态图拓扑

```mermaid
flowchart LR
  START((START)) --> route{"multiRole & !planned?"}
  route -->|true| planner["planner\n(拆解步骤 -> todo_list)"]
  route -->|false| agent["agent_llm\n(ContextManager 压缩 + 流式推理)"]
  planner --> agent
  agent -->|含 tool_calls 且需审批/澄清| gate["human_gate\n(原生 interrupt() 挂起)"]
  agent -->|含 tool_calls 且全自动放行| tools["execute_tools\n(只读并行 / 写串行)"]
  gate -->|Command resume| tools
  tools -->|有编辑且存在 verifyHook| verify["verify_node\n(自动校验回填)"]
  tools -->|无验证需求| agent
  verify --> agent
  agent -->|无 tool_calls 且 multiRole 首次| reviewer["reviewer\n(Diff 审查，有缺陷打回)"]
  reviewer -->|需要修复| agent
  reviewer -->|REVIEW_PASS| END((END))
  agent -->|普通结束| END
```

### 设计亮点与避坑经验

1. **图状态与运行期回调严格分离**：
   LangGraph 的 Checkpointer 要求状态可完整 JSON 序列化；工具函数、MCP 客户端连接、`AbortSignal`、`verifyAfterTools` 回调不能直接放进 `State`。因此 `LangGraphOrchestrator` 通过仅存在单次运行生命周期中的 `runId -> ActiveRuntime` 注册表映射回调，确保 `StateSnapshot` 随时可安全落盘到 JSON 并跨进程重启恢复。
2. **用 `MemorySaver` 语义 + 原子 JSON 落盘实现零原生依赖持久化**：
   桌面端 [`file-checkpointer.ts`](../packages/agent-orchestrator-langgraph/src/file-checkpointer.ts) 继承 `@langchain/langgraph-checkpoint` 的 `MemorySaver`，并在每次 `put` / `putWrites` / `deleteThread` 时归一化 `checkpoint_ns`（补齐 `MemorySaver.putWrites` 对 `undefined` 命名空间的校验差异）、按单线程上限淘汰过旧历史，并通过临时文件原子重命名落盘到 Electron `userData/langgraph-checkpoints/state.json`。
3. **保留原生 OpenAI SDK 建流而非强制切换 `@langchain/openai`**：
   国产/推理模型（如智谱免费层锁控、Kimi `reasoning_content` 伴随 `tool_calls` 原样回传、拒答重试 `ContentGate`）细节多；通过 `streamLlmRound` 直接复用 `model-cascade` 并经 `config.writer` 桥接到 LangGraph `custom` 流模式，既获得 LangGraph 的图控/断点/时间旅行能力，又零成本继承了全部线上稳定性策略。

---

## 3. 如何切换

### Electron 桌面端
1. 打开 **设置 → Agent 引擎**（[`AgentEngineSettings.tsx`](../apps/editor-desktop/src/renderer/src/components/AgentEngineSettings.tsx)）：
   - 选择 **自研轻量引擎（Custom）** 或 **LangGraph 状态图（StateGraph）**；
   - 选择 LangGraph 后可按需开启 **多角色协同模式（Plan → Code → Review）**。
2. 切为 LangGraph 且处于本地模式时，聊天区右上角会出现 **「LangGraph 检查点轨迹与时间旅行」** 按钮（[`GraphHistoryPopover.tsx`](../apps/editor-desktop/src/renderer/src/components/GraphHistoryPopover.tsx)），可查看节点执行轨迹并选中任意检查点输入可选分叉指令从当时状态重跑。

### NestJS 服务端
在启动环境变量中配置（详见 [`orchestrator.factory.ts`](../apps/server/src/agent/orchestrator.factory.ts)）：

```bash
AGENT_ENGINE=langgraph                # 默认 custom；设为 langgraph 启用 LangGraph 引擎
AGENT_LANGGRAPH_MULTI_ROLE=true       # 可选：开启 Planner + Reviewer 多角色模式
AGENT_CHECKPOINT_FILE=./data/lg.json  # 可选：服务端开启本地文件持久化检查点
```

---

## 4. 选型建议

- **日常高频单 Agent 编码 / 极致轻量化分发**：优先用 **自研轻量引擎（`custom`）**，零额外依赖、链路最直白。
- **需要人工审批流持久化、节点级可观测/时间旅行调试、或多角色分工（Planner / Coder / Reviewer）**：切换为 **LangGraph 状态图引擎（`langgraph`）**。
