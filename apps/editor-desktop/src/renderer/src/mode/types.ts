export type AgentMode = 'local' | 'remote';

export interface WorkspaceNode {
  name: string;
  type: 'file' | 'dir';
  path: string;
  children?: WorkspaceNode[];
}

export interface WorkspaceRootInfo {
  name: string;
  path: string;
}

export interface ModelConfig {
  id: string;
  name?: string;
  reasoning?: boolean;
  vision?: boolean;
}

export interface ProviderConfig {
  id: string;
  name: string;
  api: string;
  baseUrl: string;
  apiKeyEnv: string;
  /** 直接配置的 API Key；优先于 apiKeyEnv 对应的环境变量 */
  apiKey?: string;
  requiresKey?: boolean;
  models: ModelConfig[];
}

export interface ProviderStatus {
  id: string;
  name: string;
  apiKeyEnv: string;
  hasKey: boolean;
  models: ModelConfig[];
}

export interface AppConfig {
  providers: ProviderConfig[];
  selectedModel: string;
  /** @deprecated 用 commandApproval / fileApproval */
  approvalMode?: 'ask' | 'auto';
  /** 命令执行审批：ask 询问 / auto 自动放行 */
  commandApproval: 'ask' | 'auto';
  /** 文件操作审批：ask 询问 / auto 自动放行 */
  fileApproval: 'ask' | 'auto';
  /** 数据库写操作审批：ask 询问 / auto 自动放行 */
  databaseApproval: 'ask' | 'auto';
  /** MCP Server 列表（本地模式注入工具） */
  mcpServers: McpServerConfig[];
  /** 非 TS 语言服务器（LSP）配置 */
  lspServers?: LspServerConfig[];
  /** Agent 编排引擎 */
  agentEngine?: AgentEngine;
  /** LangGraph 多角色规划-编码-审查模式 */
  langGraphMultiRole?: boolean;
  local: { workspaceRoot?: string };
  remote: { model?: string };
}

export type {
  McpServerConfig,
  McpServerStatus,
  McpTransport,
} from '../../../shared/mcp';
import type { McpServerConfig } from '../../../shared/mcp';
export type { LspServerConfig, LspServerStatus } from '../../../shared/lsp';
import type { LspServerConfig } from '../../../shared/lsp';
export type { AgentEngine, GraphCheckpointSummary } from '../../../shared/langgraph';
import type { AgentEngine, GraphCheckpointSummary } from '../../../shared/langgraph';

/** 数据库连接类型与演示 id 统一从 shared 引用，避免主/渲染进程漂移 */
export type {
  DatabaseConnection,
  DatabaseConfig,
  DatabaseConnectionInput,
} from '../../../shared/database';
export { DEMO_DB_ID } from '../../../shared/database';

export interface FileChange {
  path: string;
  kind: 'created' | 'modified' | 'deleted' | 'renamed';
  before?: string;
  after?: string;
  from?: string;
  /** true=待用户确认（diff 块审批），确认后才写入 */
  pending?: boolean;
}

/** 两种模式共用的流式事件（本地 IPC / 云端 SSE 结构一致） */
/** 审批预览：根据工具入参算出的 before/after */
export interface ApprovalPreview {
  kind: 'create' | 'modify' | 'delete' | 'rename' | 'command';
  path?: string;
  from?: string;
  before?: string;
  after?: string;
  command?: string;
}

export interface ChatEvent {
  type:
    | 'thought'
    | 'content'
    | 'tool_call'
    | 'tool_result'
    | 'sources'
    | 'error'
    | 'done'
    | 'file_edit'
    | string;
  content?: string;
  name?: string;
  /** tool_call 事件携带的已解析入参（读/写哪个文件、执行什么命令） */
  args?: Record<string, unknown>;
  result?: string;
  sources?: unknown[];
  model?: string;
  /** done 事件携带的累计 token（total_tokens，含输入） */
  tokens?: number;
  /** done 事件携带的生成 token（completion_tokens） */
  completionTokens?: number;
  /** done 事件携带的本轮文件改动 */
  changes?: FileChange[];
  /** file_edit 事件携带的编辑意图（流式动画用） */
  edit?: FileEdit;
  /** browser_open 事件携带的目标 URL */
  url?: string;
  /** approval_request 事件 */
  id?: string;
  toolName?: string;
  preview?: ApprovalPreview[];
  /** clarification_request 事件（ask_user）：问题、候选选项、是否允许自定义输入 */
  question?: string;
  options?: string[];
  allowCustom?: boolean;
  /** clarification_request / approval_request 的自动超时时间（毫秒） */
  timeoutMs?: number;
  /** todo_list 事件携带的任务清单 */
  todos?: TodoItem[];
  /** tool_call / tool_result 的本轮序号，UI 据此匹配 */
  index?: number;
}

/** 流式文件编辑意图：工具调用解析出的单次编辑，供编辑器做「一行一行往下刷」动画 */
export interface FileEdit {
  path: string;
  kind: 'create' | 'modify' | 'delete' | 'rename';
  before?: string;
  after?: string;
  from?: string;
  to?: string;
  old_string?: string;
  new_string?: string;
}

/** 任务清单项（todo_write 工具产出，渲染为面板） */
export interface TodoItem {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
  group?: string;
}

export interface WorkspaceProvider {
  /** 主工作区根目录 */
  root(): Promise<string>;
  /** 所有工作区文件夹 */
  roots(): Promise<WorkspaceRootInfo[]>;
  /** 目录树（每个文件夹是顶层节点） */
  tree(): Promise<WorkspaceNode[]>;
  /** 读文件 */
  readFile(path: string): Promise<string>;
  /** 读图片（返回 data URL 与大小） */
  readImage?(path: string): Promise<{
    path: string;
    dataUrl: string;
    sizeBytes: number;
    mime: string;
  }>;
  /** 写文件（手动保存） */
  writeFile?(path: string, content: string): Promise<void>;
  /** 清空当前工作区 */
  clear?(): Promise<void>;
  /** 添加文件夹（多选） */
  open?(): Promise<void>;
  /** 打开内置演示文件夹 */
  openDemo?(): Promise<void>;
  /** 移除某个文件夹 */
  removeRoot?(path: string): Promise<void>;
}

export interface ChatHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

export interface AgentPromptContext {
  activeFile?: string;
  activeContent?: string;
  selection?: string;
}

export interface RunStateInfo {
  state: string;
  checkpoint: {
    id: string;
    query: string;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
    context?: {
      activeFile?: string;
      activeContent?: string;
      selection?: string;
    };
    changes: Array<{
      path: string;
      kind: 'created' | 'modified' | 'deleted' | 'renamed';
      before?: string;
      after?: string;
      from?: string;
    }>;
    state: string;
    updatedAt: number;
  } | null;
}

export interface AgentTransport {
  run(
    query: string,
    onEvent: (ev: ChatEvent) => void,
    signal?: AbortSignal,
    options?: {
      model?: string;
      history?: ChatHistoryItem[];
      context?: AgentPromptContext;
      /** 本轮附带的图片（base64 data URL） */
      images?: string[];
      /** 会话 ID（供 LangGraph 持久化 Checkpointer 作为 thread_id） */
      sessionId?: string;
      /** 编排引擎覆盖 */
      engine?: AgentEngine;
      /** LangGraph 多角色规划-编码-审查模式 */
      multiRole?: boolean;
    },
  ): Promise<void>;
  /** 断点续跑：从检查点继续（本地/云端都支持） */
  resume?(onEvent: (ev: ChatEvent) => void, signal?: AbortSignal): Promise<void>;
  /** 查询 LangGraph 节点检查点历史（本地 / 云端共用） */
  getGraphHistory?(threadId: string): Promise<GraphCheckpointSummary[]>;
  /** LangGraph 时间旅行：从指定检查点分叉重跑 */
  timeTravel?(
    threadId: string,
    checkpointId: string,
    overridePrompt: string | undefined,
    onEvent: (ev: ChatEvent) => void,
    signal?: AbortSignal,
  ): Promise<void>;
  /** 暂停当前运行 */
  pause(): Promise<RunStateInfo>;
  /** 取消当前运行 */
  cancel(): Promise<RunStateInfo>;
  /** 查询运行态与检查点 */
  getRunState(): Promise<RunStateInfo>;
  abort(): void;
}
