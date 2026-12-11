import {
  AgentOrchestrator,
  loadModelCascadeConfig,
  providerForModel,
  SimpleLock,
  type OrchestratorConfig,
  type OrchestratorEngine,
} from '@repo/agent-orchestrator';
import { LangGraphOrchestrator } from '@repo/agent-orchestrator-langgraph';
import { ModelClients } from './model-clients.js';

function envMs(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  // 空串不能当成 0：那会让上下文预算变 0、每轮都触发压缩
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

/** 构造双引擎共用的编排配置（共享智谱免费层并发锁） */
export function buildSharedOrchestratorConfig(
  clients: ModelClients,
  zhipuLock = new SimpleLock(),
): OrchestratorConfig {
  const modelConfig = loadModelCascadeConfig();
  // 只有首选本身是 ModelScope 模型时，缺 Token 才摘掉它；
  // 走主网关（OPENAI_BASE_URL）的首选不能被这段逻辑误伤。
  if (
    modelConfig.priorityModel &&
    providerForModel(modelConfig.priorityModel) === 'modelscope' &&
    !clients.modelscope
  ) {
    modelConfig.priorityModel = '';
  }

  return {
    getClient: (provider) => clients.getClient(provider),
    modelConfig,
    showRoutingThought: process.env.CHAT_SHOW_ROUTING_THOUGHT !== 'false',
    rateLimitRetries: Math.max(
      0,
      Number(process.env.CHAT_RATE_LIMIT_RETRIES ?? '2'),
    ),
    zhipuLock,
    // 模型空响应时自动追问，避免多步任务半路停住
    emptyRetryLimit: 2,
    // 策略层：所有“可能永远不返回”的边界都要有超时
    connectTimeoutMs: envMs('CHAT_MODEL_CONNECT_TIMEOUT_MS', 60_000),
    streamIdleTimeoutMs: envMs('CHAT_MODEL_IDLE_TIMEOUT_MS', 90_000),
    lockAcquireTimeoutMs: envMs('CHAT_ZHIPU_LOCK_TIMEOUT_MS', 5_000),
    toolTimeoutMs: envMs('CHAT_TOOL_TIMEOUT_MS', 120_000),
    toolMaxResultChars: envMs('CHAT_TOOL_MAX_RESULT_CHARS', 8_000),
    // 上下文治理：旧工具结果压成预览，控制多轮工具调用的输入 token。
    // 与 chat 链路的初始窗口同源：基准 + 工具循环余量；显式 env 仍可完全覆盖。
    // 注意：编辑器有自己的 AgentOrchestrator 实例且不传 contextOptions，
    //       这里改动不会影响它（包内默认值也不要动）。
    contextOptions: {
      maxInputTokens: envInt(
        'CHAT_CONTEXT_MAX_INPUT_TOKENS',
        envInt('CHAT_MAX_INPUT_TOKENS', 16_000) + 18_000,
      ),
      keepRecentToolResults: envInt('CHAT_CONTEXT_KEEP_RECENT_TOOLS', 3),
      keepRecentToolCallRounds: envInt(
        'CHAT_CONTEXT_KEEP_RECENT_TOOL_ROUNDS',
        2,
      ),
      toolResultPreviewChars: envMs('CHAT_CONTEXT_TOOL_PREVIEW_CHARS', 240),
      oldMessagePreviewChars: envMs(
        'CHAT_CONTEXT_OLD_MESSAGE_PREVIEW_CHARS',
        800,
      ),
    },
  };
}

/** 构造 LangGraph 状态图编排器（供默认切换或云端客户端显式指定） */
export function createLangGraphOrchestrator(
  clients: ModelClients,
  zhipuLock?: SimpleLock,
): LangGraphOrchestrator {
  const checkpointFile = process.env.AGENT_CHECKPOINT_FILE?.trim();
  return new LangGraphOrchestrator({
    ...buildSharedOrchestratorConfig(clients, zhipuLock),
    defaultMultiRole: process.env.AGENT_LANGGRAPH_MULTI_ROLE === 'true',
    ...(checkpointFile ? { checkpointFilePath: checkpointFile } : {}),
  });
}

/** 用给定的客户端集构造编排器实例；设置 AGENT_ENGINE=langgraph 时启用 LangGraph 状态图引擎 */
export function createOrchestrator(
  clients: ModelClients,
  zhipuLock?: SimpleLock,
): OrchestratorEngine {
  if ((process.env.AGENT_ENGINE ?? '').trim().toLowerCase() === 'langgraph') {
    return createLangGraphOrchestrator(clients, zhipuLock);
  }
  return new AgentOrchestrator(buildSharedOrchestratorConfig(clients, zhipuLock));
}
