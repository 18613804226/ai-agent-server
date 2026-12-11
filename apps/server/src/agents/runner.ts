import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  AgentOrchestrator,
  classifyComplexity,
  formatRoutingThought,
  providerForModel,
  resolveModelCandidates,
  type AgentEngineType,
  type AgentEvent,
  type AgentPromptContext,
  type GraphCheckpointSummary,
  type OrchestratorEngine,
  type RegisteredTool,
} from '@repo/agent-orchestrator';
import { LangGraphOrchestrator } from '@repo/agent-orchestrator-langgraph';
import type { AgentDefinition } from './types.js';

export interface AgentRunInput {
  query: string;
  /** 历史消息（不含本轮 user），由宿主从库里取 */
  history?: Array<Record<string, unknown>>;
  signal?: AbortSignal;
  /** 客户端指定的模型；设置后覆盖后端级联 */
  modelOverride?: string;
  /** 覆盖 agent 的工具集（云端模式用「代理工具」把执行转给客户端） */
  toolsOverride?: RegisteredTool[];
  /** 覆盖系统提示（云端模式用客户端的本地工作区根目录） */
  systemPromptOverride?: string;
  /** 关闭 agent 定义的自动验证（云端代理模式：客户端通过 verify_workspace 验证） */
  disableAutoVerify?: boolean;
  /** 编辑器上下文（active file / 选区） */
  context?: AgentPromptContext;
  /** 本轮附带的图片（base64 data URL） */
  images?: string[];
  /** 会话线程 ID（供 LangGraph 检查点与时间旅行关联） */
  threadId?: string;
  /** 可选覆盖引擎：'custom' | 'langgraph' */
  engine?: AgentEngineType;
  /** LangGraph 多角色规划-编码-审查模式 */
  multiRole?: boolean;
}

/**
 * 把一个 AgentDefinition 跑起来：
 * 组装消息 → 推导候选链 → 推送路由思考 → 交给共享编排器。
 *
 * 各 agent 只提供工具集和系统提示，循环完全复用同一个编排器。
 */
@Injectable()
export class AgentRunner {
  constructor(
    @Inject(AgentOrchestrator)
    private readonly orchestrator: OrchestratorEngine,
    @Optional()
    private readonly langGraphOrchestrator?: LangGraphOrchestrator,
  ) {}

  private resolveLangGraph(): LangGraphOrchestrator | null {
    if (this.orchestrator instanceof LangGraphOrchestrator) {
      return this.orchestrator;
    }
    return this.langGraphOrchestrator ?? null;
  }

  async getGraphHistory(threadId: string): Promise<GraphCheckpointSummary[]> {
    const lg = this.resolveLangGraph();
    if (!lg || !threadId) return [];
    return await lg.getHistory(threadId, 30);
  }

  async *run(
    agent: AgentDefinition,
    input: AgentRunInput,
  ): AsyncGenerator<AgentEvent> {
    // 图片以多模态内容随本轮 user 消息发送（历史消息只保留文本）
    const userMessage: Record<string, unknown> = input.images?.length
      ? {
          role: 'user',
          content: [
            { type: 'text', text: input.query },
            ...input.images.map((url) => ({
              type: 'image_url',
              image_url: { url },
            })),
          ],
        }
      : { role: 'user', content: input.query };

    const messages: Array<Record<string, unknown>> = [
      {
        role: 'system',
        content:
          input.systemPromptOverride ??
          agent.buildSystemPrompt({
            query: input.query,
            context: input.context,
          }),
      },
      ...(input.history ?? []),
      userMessage,
    ];

    const complexity = classifyComplexity({
      userQuery: input.query,
      hasImages: Boolean(input.images?.length),
    });
    const candidates = input.modelOverride
      ? [
          {
            provider: providerForModel(input.modelOverride),
            model: input.modelOverride,
          },
        ]
      : resolveModelCandidates(
          complexity,
          // 编辑器用固定模型，不参与问答链路「有次数限制的首选模型」调度
          { ...this.orchestrator.modelConfig, priorityModel: '' },
          { zhipuAvailable: this.orchestrator.zhipuAvailable },
        );

    const lg = this.resolveLangGraph();
    const activeEngine: OrchestratorEngine =
      input.engine === 'langgraph' && lg ? lg : this.orchestrator;

    // 编辑器是固定模型（用户选定），只提示当前使用的模型与循环上限；
    // 其他 agent（如问答）保留完整的模型选择路由思考。
    if (candidates.length && agent.id === 'editor') {
      const rounds = agent.maxToolRounds;
      const engineTag =
        activeEngine instanceof LangGraphOrchestrator
          ? ` · 引擎：LangGraph${input.multiRole ? ' (多角色)' : ''}`
          : '';
      yield {
        type: 'thought',
        content: `当前模型：${candidates[0].model}${
          rounds ? ` · 循环上限：${rounds} 轮` : ''
        }${engineTag}`,
      };
    } else if (activeEngine.showRoutingThought && candidates.length) {
      yield {
        type: 'thought',
        content: formatRoutingThought(
          complexity,
          candidates,
          activeEngine.modelConfig,
        ),
      };
    }

    yield* activeEngine.run({
      messages,
      tools: input.toolsOverride ?? agent.tools,
      candidates,
      complexity,
      includeTools: agent.includeTools ?? true,
      verifyAfterTools: input.disableAutoVerify
        ? undefined
        : agent.verifyAfterTools,
      editToolNames: agent.editToolNames,
      // agent 自带有分级循环上限（编辑器 15 轮），未配置时用编排器默认值
      maxToolRounds: agent.maxToolRounds,
      approvalPolicy: agent.approvalPolicy,
      requestApproval: agent.requestApproval,
      threadId: input.threadId,
      multiRole: input.multiRole,
      signal: input.signal,
    });
  }

  async *replayFromCheckpoint(
    agent: AgentDefinition,
    input: {
      threadId: string;
      checkpointId: string;
      overridePrompt?: string;
      signal?: AbortSignal;
      modelOverride?: string;
      toolsOverride?: RegisteredTool[];
      disableAutoVerify?: boolean;
      multiRole?: boolean;
    },
  ): AsyncGenerator<AgentEvent> {
    const lg = this.resolveLangGraph();
    if (!lg) {
      throw new Error('云端服务未启用 LangGraph 编排器');
    }
    const candidates = input.modelOverride
      ? [
          {
            provider: providerForModel(input.modelOverride),
            model: input.modelOverride,
          },
        ]
      : resolveModelCandidates(
          { tier: 'text', complexity: 'complex', score: 0, reasons: [] },
          { ...lg.modelConfig, priorityModel: '' },
          { zhipuAvailable: lg.zhipuAvailable },
        );

    yield* lg.replayFromCheckpoint({
      threadId: input.threadId,
      checkpointId: input.checkpointId,
      overridePrompt: input.overridePrompt,
      runtimeInput: {
        tools: input.toolsOverride ?? agent.tools,
        candidates,
        includeTools: agent.includeTools ?? true,
        verifyAfterTools: input.disableAutoVerify
          ? undefined
          : agent.verifyAfterTools,
        editToolNames: agent.editToolNames,
        maxToolRounds: agent.maxToolRounds,
        approvalPolicy: agent.approvalPolicy,
        requestApproval: agent.requestApproval,
        multiRole: input.multiRole,
        signal: input.signal,
      },
    });
  }
}
