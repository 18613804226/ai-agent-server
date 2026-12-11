import { randomUUID } from 'node:crypto';
import {
  Annotation,
  Command,
  END,
  START,
  StateGraph,
  interrupt,
  type LangGraphRunnableConfig,
} from '@langchain/langgraph';
import {
  MemorySaver,
  type BaseCheckpointSaver,
} from '@langchain/langgraph-checkpoint';
import {
  ArtifactStore,
  ContextManager,
  DEFAULT_CLARIFICATION_TOOL_NAMES,
  DEFAULT_EDIT_TOOL_NAMES,
  ToolRuntime,
  capVerdict,
  parseFileEdit,
  parseTodoList,
  resolveModelCandidates,
  splitTokensByChars,
  validateToolArgs,
  type AccumulatedToolCall,
  type AgentEvent,
  type AgentInput,
  type ApprovalHook,
  type ApprovalPolicy,
  type ClarificationHook,
  type ContentGate,
  type ContextStats,
  type GraphCheckpointSummary,
  type ModelCandidate,
  type ModelCascadeConfig,
  type OrchestratorConfig,
  type OrchestratorEngine,
  type RegisteredTool,
  type TodoItem,
} from '@repo/agent-orchestrator';
import { FileCheckpointSaver } from './file-checkpointer.js';
import { streamLlmRound, type StreamRoundUsage } from './stream-llm.js';

export interface LangGraphOrchestratorConfig extends OrchestratorConfig {
  /** 可选外部 Checkpointer；不传时若配置 checkpointFilePath 则自动落盘，否则用 MemorySaver */
  checkpointer?: BaseCheckpointSaver;
  /** 本地持久化检查点文件路径（桌面端默认存放在 userData） */
  checkpointFilePath?: string;
  /** 默认是否开启多角色节点（planner -> agent -> reviewer） */
  defaultMultiRole?: boolean;
}

export interface HumanGateItem {
  callId: string;
  kind: 'approval' | 'clarification';
  toolName: string;
  args: Record<string, unknown>;
  question?: string;
  options?: string[];
  allowCustom?: boolean;
}

type HumanGateDecisions = Record<
  string,
  { approved: boolean; answer?: string }
>;

interface ActiveRuntime {
  input: AgentInput;
  tools: RegisteredTool[];
  chain: ModelCandidate[];
  artifacts: ArtifactStore;
  resultCache: Map<string, string>;
  gate?: ContentGate;
  editToolNames: string[];
  clarificationToolNames: string[];
}

interface UsageAggregate {
  usedTokens: number;
  usedCompletionTokens: number;
  usedInputTokens: number;
  usedReasoningTokens: number;
  reasoningTokensReported: boolean;
  usedCachedTokens: number;
  thoughtChars: number;
  answerChars: number;
  firstTokenAt: number | null;
  firstAnswerAt: number | null;
  generationMs: number;
  thoughtMs: number;
  answerMs: number;
}

const EMPTY_USAGE: UsageAggregate = {
  usedTokens: 0,
  usedCompletionTokens: 0,
  usedInputTokens: 0,
  usedReasoningTokens: 0,
  reasoningTokensReported: false,
  usedCachedTokens: 0,
  thoughtChars: 0,
  answerChars: 0,
  firstTokenAt: null,
  firstAnswerAt: null,
  generationMs: 0,
  thoughtMs: 0,
  answerMs: 0,
};

function mergeUsage(
  prev: UsageAggregate,
  round: StreamRoundUsage,
): UsageAggregate {
  return {
    usedTokens: prev.usedTokens + round.usedTokens,
    usedCompletionTokens: prev.usedCompletionTokens + round.usedCompletionTokens,
    usedInputTokens: prev.usedInputTokens + round.usedInputTokens,
    usedReasoningTokens: prev.usedReasoningTokens + round.usedReasoningTokens,
    reasoningTokensReported:
      prev.reasoningTokensReported || round.reasoningTokensReported,
    usedCachedTokens: prev.usedCachedTokens + round.usedCachedTokens,
    thoughtChars: prev.thoughtChars + round.thoughtChars,
    answerChars: prev.answerChars + round.answerChars,
    firstTokenAt: prev.firstTokenAt ?? round.firstTokenAt ?? null,
    firstAnswerAt: prev.firstAnswerAt ?? round.firstAnswerAt ?? null,
    generationMs: prev.generationMs + round.generationMs,
    thoughtMs: prev.thoughtMs + round.thoughtMs,
    answerMs: prev.answerMs + round.answerMs,
  };
}

function replaceVal<T>(defaultVal: () => T) {
  return Annotation<T>({
    reducer: (_prev, next) => next,
    default: defaultVal,
  });
}

const GraphStateAnnotation = Annotation.Root({
  messages: replaceVal<Array<Record<string, unknown>>>(() => []),
  round: replaceVal<number>(() => 0),
  maxRounds: replaceVal<number>(() => 4),
  multiRole: replaceVal<boolean>(() => false),
  planned: replaceVal<boolean>(() => false),
  reviewCount: replaceVal<number>(() => 0),
  pendingToolCalls: replaceVal<AccumulatedToolCall[]>(() => []),
  approvalDecisions: replaceVal<HumanGateDecisions>(() => ({})),
  editedThisTurn: replaceVal<boolean>(() => false),
  editedPaths: replaceVal<string[]>(() => []),
  lastReply: replaceVal<string>(() => ''),
  rawFullReply: replaceVal<string>(() => ''),
  lastFinishReason: replaceVal<string>(() => ''),
  usedModel: replaceVal<string>(() => ''),
  toolCallSeq: replaceVal<number>(() => 0),
  emptyRetries: replaceVal<number>(() => 0),
  usage: replaceVal<UsageAggregate>(() => ({ ...EMPTY_USAGE })),
  contextStats: replaceVal<ContextStats | undefined>(() => undefined),
  lastNode: replaceVal<string>(() => 'start'),
  stepSummary: replaceVal<string>(() => ''),
});

type GraphState = typeof GraphStateAnnotation.State;

function parseArgs(call: AccumulatedToolCall): Record<string, unknown> {
  try {
    return JSON.parse(call.function.arguments || '{}');
  } catch {
    return {};
  }
}

function parsePlannerTodos(text: string): TodoItem[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^(\d+[.)]|[-*])\s+/.test(l))
    .map((l) => l.replace(/^(\d+[.)]|[-*])\s+/, '').trim())
    .filter(Boolean)
    .slice(0, 6);
  return lines.map((content, idx) => ({
    content,
    status: idx === 0 ? 'in_progress' : 'pending',
    group: 'LangGraph 规划',
  }));
}

function summarizeCalls(calls: AccumulatedToolCall[]): string {
  const names = [...new Set(calls.map((c) => c.function.name))];
  return names.length ? names.join(', ') : '工具调用';
}

/**
 * 基于 @langchain/langgraph StateGraph 实现的编排引擎：
 * - 实现与 AgentOrchestrator 完全一致的 OrchestratorEngine 接口，可与宿主零缝切换
 * - 用 LangGraph 原生 interrupt() / Command({ resume }) 处理人工审批与 ask_user 澄清
 * - 支持多角色分支（planner -> agent_llm -> verify_node -> reviewer）与持久化 Checkpointer 时间旅行
 */
export class LangGraphOrchestrator implements OrchestratorEngine {
  private readonly checkpointer: BaseCheckpointSaver;
  private readonly toolRuntime: ToolRuntime;
  private readonly contextManager: ContextManager;
  private readonly runtimes = new Map<string, ActiveRuntime>();
  private readonly compiledGraph;
  private readonly defaultMultiRole: boolean;

  constructor(private readonly config: LangGraphOrchestratorConfig) {
    this.toolRuntime = new ToolRuntime({
      timeoutMs: config.toolTimeoutMs,
      maxResultChars: config.toolMaxResultChars,
    });
    this.contextManager = new ContextManager(config.contextOptions);
    this.defaultMultiRole = Boolean(config.defaultMultiRole);
    this.checkpointer =
      config.checkpointer ??
      (config.checkpointFilePath
        ? new FileCheckpointSaver(config.checkpointFilePath)
        : new MemorySaver());
    this.compiledGraph = this.buildGraph();
  }

  get modelConfig(): ModelCascadeConfig {
    return this.config.modelConfig;
  }

  get showRoutingThought(): boolean {
    return this.config.showRoutingThought;
  }

  get zhipuAvailable(): boolean {
    return !!this.config.getClient('zhipu');
  }

  private getRuntime(config: LangGraphRunnableConfig): ActiveRuntime {
    const runId = config.configurable?.runId;
    if (typeof runId !== 'string') {
      throw new Error('LangGraph 运行上下文缺少 runId');
    }
    const rt = this.runtimes.get(runId);
    if (!rt) {
      throw new Error(`LangGraph 运行上下文已过期：${runId}`);
    }
    return rt;
  }

  private buildGateItems(
    calls: AccumulatedToolCall[],
    rt: ActiveRuntime,
  ): HumanGateItem[] {
    const items: HumanGateItem[] = [];
    for (const call of calls) {
      const args = parseArgs(call);
      if (
        rt.clarificationToolNames.includes(call.function.name) &&
        rt.input.requestClarification
      ) {
        items.push({
          callId: call.id,
          kind: 'clarification',
          toolName: call.function.name,
          args,
          question: String(args.question ?? '请补充确认以下信息'),
          options: Array.isArray(args.options)
            ? args.options.map((o) => String(o))
            : [],
          allowCustom: args.allowCustom !== false,
        });
        continue;
      }

      const policy = rt.input.approvalPolicy?.(call.function.name, args) ?? 'allow';
      if (policy === 'ask') {
        items.push({
          callId: call.id,
          kind: 'approval',
          toolName: call.function.name,
          args,
        });
      }
    }
    return items;
  }

  private async runSingleToolCall(
    call: AccumulatedToolCall,
    args: Record<string, unknown>,
    opts: {
      rt: ActiveRuntime;
      decision?: { approved: boolean; answer?: string };
    },
  ): Promise<string> {
    const { rt, decision } = opts;
    if (rt.clarificationToolNames.includes(call.function.name)) {
      if (decision && typeof decision.answer === 'string') {
        return decision.answer
          ? `用户的选择：${decision.answer}`
          : '（用户未作选择，请按最合理的方案继续。）';
      }
      if (rt.input.requestClarification) {
        const answer = await rt.input.requestClarification({
          toolName: call.function.name,
          question: String(args.question ?? ''),
          options: Array.isArray(args.options)
            ? args.options.map((o) => String(o))
            : [],
          allowCustom: args.allowCustom !== false,
          signal: rt.input.signal,
        });
        return answer
          ? `用户的选择：${answer}`
          : '（用户未作选择，请按最合理的方案继续。）';
      }
    }

    const tool = rt.tools.find(
      (t) => t.definition.function.name === call.function.name,
    );
    const policy = rt.input.approvalPolicy?.(call.function.name, args) ?? 'allow';

    if (policy === 'deny') {
      return `工具被策略拒绝：${call.function.name}`;
    }
    if (policy === 'ask') {
      const approved = decision ? decision.approved : false;
      if (!approved) {
        return `用户拒绝执行：${call.function.name}`;
      }
    }

    if (!tool) return `未知工具：${call.function.name}`;
    const invalid = validateToolArgs(tool.definition, args);
    if (invalid) return `工具参数错误（${call.function.name}）：${invalid}`;

    const key = `${call.function.name}:${JSON.stringify(args)}`;
    if (tool.readOnly) {
      const cached = rt.resultCache.get(key);
      if (cached !== undefined) {
        return `【重复调用】与之前相同，结果已省略（原长 ${cached.length} 字符）。如需完整内容请重新读取。`;
      }
    }

    const result = await this.toolRuntime.execute(tool, args, {
      signal: rt.input.signal,
      toolName: call.function.name,
      artifacts: rt.artifacts,
    });
    if (tool.readOnly) rt.resultCache.set(key, result);
    return result;
  }

  private buildGraph() {
    const emit = (config: LangGraphRunnableConfig, ev: AgentEvent) => {
      config.writer?.(ev);
    };

    const plannerNode = async (
      state: GraphState,
      config: LangGraphRunnableConfig,
    ): Promise<Partial<GraphState>> => {
      const rt = this.getRuntime(config);
      if (rt.input.signal?.aborted) {
        return { planned: true, lastNode: 'planner', stepSummary: '已取消规划' };
      }

      emit(config, {
        type: 'thought',
        content: '🧭 [LangGraph:planner] 拆解任务执行步骤…\n',
      });

      const planMessages: Array<Record<string, unknown>> = [
        ...state.messages,
        {
          role: 'user',
          content:
            '请先用简短的 2~5 条编号清单规划本轮实现与验证步骤（每条一行，以 1. 2. 开头，暂不调用工具或输出大段代码）。',
        },
      ];

      try {
        const res = await streamLlmRound({
          config: this.config,
          messages: planMessages,
          chain: rt.chain,
          tools: [],
          includeTools: false,
          signal: rt.input.signal,
          sampling: rt.input.sampling,
          suppressContentEvents: true,
          emit: (ev) => emit(config, ev),
        });

        rt.chain = res.chain;
        if (res.reply) {
          emit(config, {
            type: 'thought',
            content: `${res.reply.trim()}\n`,
          });
        }
        const todos = parsePlannerTodos(res.reply);
        if (todos.length) {
          emit(config, { type: 'todo_list', todos });
        }

        const nextMessages = res.reply.trim()
          ? [
              ...state.messages,
              {
                role: 'assistant',
                content: `【执行规划】\n${res.reply.trim()}`,
              },
              {
                role: 'user',
                content:
                  '请严格按上述规划开始执行。如需读写文件或查证信息，请直接调用工具。',
              },
            ]
          : state.messages;

        return {
          messages: nextMessages,
          planned: true,
          usedModel: res.usedModel,
          usage: mergeUsage(state.usage, res.usage),
          lastNode: 'planner',
          stepSummary: todos.length
            ? `生成 ${todos.length} 条任务清单`
            : '完成执行规划',
        };
      } catch {
        return {
          planned: true,
          lastNode: 'planner',
          stepSummary: '跳过规划，直接进入执行',
        };
      }
    };

    const agentLlmNode = async (
      state: GraphState,
      config: LangGraphRunnableConfig,
    ): Promise<Partial<GraphState>> => {
      const rt = this.getRuntime(config);
      if (rt.input.signal?.aborted) {
        return {
          pendingToolCalls: [],
          lastNode: 'agent_llm',
          stepSummary: '已中断',
        };
      }

      const emptyRetryLimit = this.config.emptyRetryLimit ?? 0;
      const nextRound = state.round + 1;
      const includeTools =
        rt.input.includeTools !== false &&
        rt.tools.length > 0 &&
        nextRound < state.maxRounds;

      let workingMessages = [...state.messages];
      const contextStats = this.contextManager.compact(workingMessages);

      const res = await streamLlmRound({
        config: this.config,
        messages: workingMessages,
        chain: rt.chain,
        tools: rt.tools,
        includeTools,
        signal: rt.input.signal,
        sampling: rt.input.sampling,
        gate: rt.gate,
        emit: (ev) => emit(config, ev),
      });

      rt.chain = res.chain;
      const nextUsage = mergeUsage(state.usage, res.usage);

      if (!res.toolCalls.length) {
        if (
          !res.reply &&
          emptyRetryLimit > 0 &&
          state.emptyRetries < emptyRetryLimit &&
          nextRound < state.maxRounds
        ) {
          if (rt.chain.length > 1) {
            rt.chain = rt.chain.slice(1);
          } else {
            workingMessages = [
              ...workingMessages,
              {
                role: 'user',
                content:
                  '你上一轮没有输出任何内容或工具调用。请继续完成用户的任务；如需执行操作请调用工具。',
              },
            ];
          }
          return {
            messages: workingMessages,
            emptyRetries: state.emptyRetries + 1,
            pendingToolCalls: [],
            usedModel: res.usedModel,
            usage: nextUsage,
            lastNode: 'agent_llm',
            stepSummary: '模型空响应重试',
          };
        }

        const nextRaw = `${state.rawFullReply}${res.reply}`;
        const updatedMessages = res.reply
          ? [
              ...workingMessages,
              {
                role: 'assistant',
                content: res.reply,
                ...(res.reasoning ? { reasoning_content: res.reasoning } : {}),
              },
            ]
          : workingMessages;

        return {
          messages: updatedMessages,
          round: nextRound,
          pendingToolCalls: [],
          lastReply: res.reply,
          rawFullReply: nextRaw,
          lastFinishReason: res.finishReason,
          usedModel: res.usedModel,
          usage: nextUsage,
          contextStats:
            contextStats.compactedToolResults > 0 ||
            contextStats.compactedToolCalls > 0 ||
            contextStats.compactedMessages > 0
              ? contextStats
              : state.contextStats,
          lastNode: 'agent_llm',
          stepSummary: `第 ${nextRound} 轮生成回复（${res.reply.length} 字）`,
        };
      }

      // 有工具要调：先推送 tool_call 给 UI，同时把带 tool_calls 的 assistant 消息入栈
      let seq = state.toolCallSeq;
      for (const call of res.toolCalls) {
        emit(config, {
          type: 'tool_call',
          name: call.function.name,
          args: parseArgs(call),
          index: seq++,
        });
      }

      const updatedMessages = [
        ...workingMessages,
        {
          role: 'assistant',
          content: res.reply || null,
          ...(res.reasoning ? { reasoning_content: res.reasoning } : {}),
          tool_calls: res.toolCalls,
        },
      ];

      return {
        messages: updatedMessages,
        round: nextRound,
        pendingToolCalls: res.toolCalls,
        approvalDecisions: {},
        toolCallSeq: seq,
        rawFullReply: `${state.rawFullReply}${res.reply}`,
        lastFinishReason: res.finishReason,
        usedModel: res.usedModel,
        usage: nextUsage,
        contextStats:
          contextStats.compactedToolResults > 0 ||
          contextStats.compactedToolCalls > 0 ||
          contextStats.compactedMessages > 0
            ? contextStats
            : state.contextStats,
        lastNode: 'agent_llm',
        stepSummary: `第 ${nextRound} 轮请求工具：${summarizeCalls(res.toolCalls)}`,
      };
    };

    const humanGateNode = async (
      state: GraphState,
      config: LangGraphRunnableConfig,
    ): Promise<Partial<GraphState>> => {
      const rt = this.getRuntime(config);
      const items = this.buildGateItems(state.pendingToolCalls, rt);
      if (!items.length) {
        return {
          approvalDecisions: {},
          lastNode: 'human_gate',
          stepSummary: '无需人工介入',
        };
      }
      // 使用 LangGraph 原生 interrupt() 挂起图状态，外层驱动响应后用 Command({ resume }) 恢复
      const decisions = interrupt<
        { kind: 'human_gate'; items: HumanGateItem[] },
        HumanGateDecisions
      >({
        kind: 'human_gate',
        items,
      });

      return {
        approvalDecisions: decisions ?? {},
        lastNode: 'human_gate',
        stepSummary: `人工决策完成（${items.map((i) => i.toolName).join(', ')}）`,
      };
    };

    const executeToolsNode = async (
      state: GraphState,
      config: LangGraphRunnableConfig,
    ): Promise<Partial<GraphState>> => {
      const rt = this.getRuntime(config);
      const calls = state.pendingToolCalls;
      const roundToolStartIndex = state.toolCallSeq - calls.length;
      const results = new Map<string, string>();
      const editedPaths = new Set<string>(state.editedPaths);
      let editedThisTurn = state.editedThisTurn;

      const isReadOnly = (call: AccumulatedToolCall) =>
        rt.tools.find((t) => t.definition.function.name === call.function.name)
          ?.readOnly === true;

      // 1. 写工具串行执行，并推送 file_edit / todo_list
      for (const call of calls) {
        if (isReadOnly(call)) continue;
        if (rt.input.signal?.aborted) break;
        const args = parseArgs(call);
        const tool = rt.tools.find(
          (t) => t.definition.function.name === call.function.name,
        );
        const policy =
          rt.input.approvalPolicy?.(call.function.name, args) ?? 'allow';
        const decision = state.approvalDecisions[call.id];
        const invalid = tool
          ? validateToolArgs(tool.definition, args)
          : null;
        const edit = invalid ? undefined : parseFileEdit(call.function.name, args);

        const deniedBeforeEdit =
          policy === 'deny' ||
          (policy === 'ask' && decision && !decision.approved) ||
          (policy === 'ask' && !decision);

        if (!deniedBeforeEdit && edit) {
          emit(config, { type: 'file_edit', edit });
        }
        if (call.function.name === 'todo_write') {
          emit(config, { type: 'todo_list', todos: parseTodoList(args) });
        }

        const result = await this.runSingleToolCall(call, args, {
          rt,
          decision,
        });
        results.set(call.id, result);

        if (rt.editToolNames.includes(call.function.name) && !deniedBeforeEdit) {
          editedThisTurn = true;
          if (edit?.path) editedPaths.add(edit.path);
        }
      }

      // 2. 只读工具并行执行
      const readOnlyCalls = calls.filter((c) => isReadOnly(c));
      await Promise.all(
        readOnlyCalls.map(async (call) => {
          const args = parseArgs(call);
          const result = await this.runSingleToolCall(call, args, {
            rt,
            decision: state.approvalDecisions[call.id],
          });
          results.set(call.id, result);
        }),
      );

      // 3. 按原始顺序回填 tool_result 事件与消息
      const nextMessages = [...state.messages];
      for (let i = 0; i < calls.length; i += 1) {
        const call = calls[i];
        const result = results.get(call.id) ?? '工具未执行';
        emit(config, {
          type: 'tool_result',
          name: call.function.name,
          result,
          index: roundToolStartIndex + i,
        });
        nextMessages.push({
          tool_call_id: call.id,
          role: 'tool',
          name: call.function.name,
          content: result,
        });
      }

      return {
        messages: nextMessages,
        pendingToolCalls: [],
        approvalDecisions: {},
        editedThisTurn,
        editedPaths: [...editedPaths],
        lastNode: 'execute_tools',
        stepSummary: `执行工具：${summarizeCalls(calls)}`,
      };
    };

    const verifyNode = async (
      state: GraphState,
      config: LangGraphRunnableConfig,
    ): Promise<Partial<GraphState>> => {
      const rt = this.getRuntime(config);
      const hook = rt.input.verifyAfterTools;
      if (!hook || rt.input.signal?.aborted) {
        return { lastNode: 'verify_node', stepSummary: '跳过自动验证' };
      }

      emit(config, {
        type: 'thought',
        content: '🔎 [LangGraph:verify] 自动验证改动…\n',
      });

      let verdict: string | null = null;
      try {
        verdict = await hook({
          toolNames: rt.editToolNames,
          signal: rt.input.signal,
        });
      } catch (e: any) {
        verdict = `验证执行失败：${e?.message ?? String(e)}`;
      }

      const nextMessages = verdict
        ? [
            ...state.messages,
            {
              role: 'user',
              content:
                `【自动验证】\n${capVerdict(verdict)}\n` +
                '请根据验证结果继续修复；如果验证已通过，直接给出最终答复。',
            },
          ]
        : state.messages;

      return {
        messages: nextMessages,
        lastNode: 'verify_node',
        stepSummary: verdict ? '自动验证已回填' : '无验证脚本，跳过',
      };
    };

    const reviewerNode = async (
      state: GraphState,
      config: LangGraphRunnableConfig,
    ): Promise<Partial<GraphState>> => {
      const rt = this.getRuntime(config);
      if (rt.input.signal?.aborted) {
        return {
          reviewCount: state.reviewCount + 1,
          lastNode: 'reviewer',
          stepSummary: '审查取消',
        };
      }

      emit(config, {
        type: 'thought',
        content: '🔍 [LangGraph:reviewer] 自检本轮文件改动…\n',
      });

      const reviewMessages: Array<Record<string, unknown>> = [
        ...state.messages,
        {
          role: 'user',
          content:
            `你是严格的代码审查节点，本轮修改过的文件：${
              state.editedPaths.length ? state.editedPaths.join(', ') : '（见上方工具调用记录）'
            }。\n` +
            '请快速检查是否遗漏需求、存在明显语法/类型/边界问题，或未完成用户要求。\n' +
            '- 若已无明显问题，只输出一行：`REVIEW_PASS`\n' +
            '- 若需要修复，请简明列出 1~3 点具体修复意见（不要输出 REVIEW_PASS）。',
        },
      ];

      try {
        const res = await streamLlmRound({
          config: this.config,
          messages: reviewMessages,
          chain: rt.chain,
          tools: [],
          includeTools: false,
          signal: rt.input.signal,
          sampling: rt.input.sampling,
          suppressContentEvents: true,
          emit: (ev) => emit(config, ev),
        });
        rt.chain = res.chain;
        const text = res.reply.trim();
        const passed = !text || /^REVIEW_PASS\b/i.test(text);

        if (passed) {
          emit(config, {
            type: 'thought',
            content: '✅ [LangGraph:reviewer] 审查通过\n',
          });
          return {
            reviewCount: state.reviewCount + 1,
            usage: mergeUsage(state.usage, res.usage),
            lastNode: 'reviewer',
            stepSummary: 'Reviewer 审查通过',
          };
        }

        emit(config, {
          type: 'thought',
          content: `🛠️ [LangGraph:reviewer] 发现可改进项，打回 agent 修正：\n${text}\n`,
        });

        return {
          messages: [
            ...state.messages,
            {
              role: 'user',
              content: `【Code Reviewer 意见】\n${text}\n请根据上述意见补充修复后再回复用户。`,
            },
          ],
          reviewCount: state.reviewCount + 1,
          usage: mergeUsage(state.usage, res.usage),
          lastNode: 'reviewer',
          stepSummary: 'Reviewer 打回修复',
        };
      } catch {
        return {
          reviewCount: state.reviewCount + 1,
          lastNode: 'reviewer',
          stepSummary: 'Reviewer 跳过',
        };
      }
    };

    const routeStart = (state: GraphState): string =>
      state.multiRole && !state.planned ? 'planner' : 'agent_llm';

    const routeAfterAgent = (
      state: GraphState,
      config: LangGraphRunnableConfig,
    ): string => {
      const rt = this.getRuntime(config);
      if (rt.input.signal?.aborted) return END;

      if (state.pendingToolCalls.length > 0 && state.round < state.maxRounds) {
        const gateItems = this.buildGateItems(state.pendingToolCalls, rt);
        return gateItems.length > 0 ? 'human_gate' : 'execute_tools';
      }

      if (
        !state.pendingToolCalls.length &&
        state.multiRole &&
        state.editedThisTurn &&
        state.reviewCount < 1 &&
        state.round < state.maxRounds
      ) {
        return 'reviewer';
      }

      return END;
    };

    const routeAfterTools = (
      state: GraphState,
      config: LangGraphRunnableConfig,
    ): string => {
      const rt = this.getRuntime(config);
      if (rt.input.signal?.aborted) return END;
      if (
        state.editedThisTurn &&
        rt.input.verifyAfterTools &&
        state.round < state.maxRounds
      ) {
        return 'verify_node';
      }
      return 'agent_llm';
    };

    const routeAfterReviewer = (state: GraphState): string => {
      const last = state.messages[state.messages.length - 1];
      const needsFix =
        last?.role === 'user' &&
        typeof last.content === 'string' &&
        last.content.startsWith('【Code Reviewer 意见】');
      return needsFix ? 'agent_llm' : END;
    };

    return new StateGraph(GraphStateAnnotation)
      .addNode('planner', plannerNode)
      .addNode('agent_llm', agentLlmNode)
      .addNode('human_gate', humanGateNode)
      .addNode('execute_tools', executeToolsNode)
      .addNode('verify_node', verifyNode)
      .addNode('reviewer', reviewerNode)
      .addConditionalEdges(START, routeStart, ['planner', 'agent_llm'])
      .addEdge('planner', 'agent_llm')
      .addConditionalEdges('agent_llm', routeAfterAgent, [
        'human_gate',
        'execute_tools',
        'reviewer',
        END,
      ])
      .addEdge('human_gate', 'execute_tools')
      .addConditionalEdges('execute_tools', routeAfterTools, [
        'verify_node',
        'agent_llm',
        END,
      ])
      .addEdge('verify_node', 'agent_llm')
      .addConditionalEdges('reviewer', routeAfterReviewer, ['agent_llm', END])
      .compile({ checkpointer: this.checkpointer });
  }

  private resolveInterruptDecisions(
    interruptPayload: unknown,
    rt: ActiveRuntime,
  ): Promise<HumanGateDecisions> {
    const items = Array.isArray((interruptPayload as any)?.items)
      ? ((interruptPayload as any).items as HumanGateItem[])
      : [];

    return (async () => {
      const decisions: HumanGateDecisions = {};
      for (const item of items) {
        if (rt.input.signal?.aborted) {
          decisions[item.callId] = { approved: false };
          continue;
        }
        if (item.kind === 'clarification' && rt.input.requestClarification) {
          const answer = await rt.input.requestClarification({
            toolName: item.toolName,
            question: item.question ?? '',
            options: item.options ?? [],
            allowCustom: item.allowCustom !== false,
            signal: rt.input.signal,
          });
          decisions[item.callId] = { approved: true, answer };
        } else if (rt.input.requestApproval) {
          const approved = await rt.input.requestApproval({
            toolName: item.toolName,
            args: item.args,
            signal: rt.input.signal,
          });
          decisions[item.callId] = { approved };
        } else {
          decisions[item.callId] = { approved: false };
        }
      }
      return decisions;
    })();
  }

  private async *driveGraph(opts: {
    graphInput: Partial<GraphState> | null;
    threadId: string;
    checkpointId?: string;
    runtime: ActiveRuntime;
    maxToolRounds: number;
  }): AsyncGenerator<AgentEvent> {
    const runStartTime = Date.now();
    const runId = randomUUID();
    this.runtimes.set(runId, opts.runtime);

    const configurable: Record<string, string> = {
      thread_id: opts.threadId,
      runId,
      ...(opts.checkpointId ? { checkpoint_id: opts.checkpointId } : {}),
    };

    try {
      let currentInput: unknown = opts.graphInput;
      // eslint-disable-next-line no-constant-condition
      while (true) {
        let pendingInterruptValue: unknown = undefined;
        let hasInterrupt = false;

        const stream = await this.compiledGraph.stream(currentInput as any, {
          configurable,
          streamMode: ['custom', 'updates'],
          recursionLimit: Math.max(40, opts.maxToolRounds * 6 + 20),
          signal: opts.runtime.input.signal,
        });

        for await (const item of stream as AsyncIterable<[string, any]>) {
          if (opts.runtime.input.signal?.aborted) break;
          const [mode, chunk] = item;
          if (mode === 'custom' && chunk && typeof chunk === 'object') {
            yield chunk as AgentEvent;
          } else if (
            mode === 'updates' &&
            chunk &&
            typeof chunk === 'object' &&
            Array.isArray((chunk as any).__interrupt__) &&
            (chunk as any).__interrupt__.length > 0
          ) {
            hasInterrupt = true;
            pendingInterruptValue = (chunk as any).__interrupt__[0]?.value;
          }
        }

        if (opts.runtime.input.signal?.aborted) return;

        if (hasInterrupt) {
          const decisions = await this.resolveInterruptDecisions(
            pendingInterruptValue,
            opts.runtime,
          );
          if (opts.runtime.input.signal?.aborted) return;
          // 恢复时不再携带旧 checkpoint_id，让 Checkpointer 沿最新挂起节点续跑
          delete configurable.checkpoint_id;
          currentInput = new Command({ resume: decisions });
          continue;
        }
        break;
      }

      const finalSnapshot = await this.compiledGraph.getState({
        configurable: { thread_id: opts.threadId },
      });
      const state = finalSnapshot?.values as Partial<GraphState> | undefined;
      const usage = state?.usage ?? EMPTY_USAGE;
      const rawFullReply = state?.rawFullReply ?? '';
      const fullReply = rawFullReply
        .replace(/<think>[\s\S]*?<\/think>/g, '')
        .replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '')
        .replace(/<\/?think>/g, '')
        .replace(/<\/?tool_call>/g, '')
        .trimStart();

      const doneInputTokens =
        usage.usedInputTokens > 0
          ? usage.usedInputTokens
          : Math.max(0, usage.usedTokens - usage.usedCompletionTokens);
      const doneReasoningTokens =
        usage.reasoningTokensReported || !usage.usedCompletionTokens
          ? usage.usedReasoningTokens
          : splitTokensByChars(
              usage.usedCompletionTokens,
              usage.thoughtChars,
              usage.answerChars,
            );
      const positive = (ms: number) => (ms > 0 ? ms : undefined);

      yield {
        type: 'done',
        model: state?.usedModel || '',
        tokens: usage.usedTokens,
        completionTokens: usage.usedCompletionTokens,
        fullReply,
        finishReason: state?.lastFinishReason || '',
        truncated: state?.lastFinishReason === 'length',
        context: state?.contextStats,
        inputTokens: doneInputTokens,
        outputTokens: usage.usedCompletionTokens,
        reasoningTokens: doneReasoningTokens,
        cachedTokens: usage.usedCachedTokens,
        firstTokenMs:
          usage.firstTokenAt === null
            ? undefined
            : Math.max(0, usage.firstTokenAt - runStartTime),
        firstAnswerTokenMs:
          usage.firstAnswerAt === null
            ? undefined
            : Math.max(0, usage.firstAnswerAt - runStartTime),
        generationDurationMs: positive(usage.generationMs),
        thoughtDurationMs: positive(usage.thoughtMs),
        answerDurationMs: positive(usage.answerMs),
      };
    } finally {
      this.runtimes.delete(runId);
    }
  }

  async *run(input: AgentInput, gate?: ContentGate): AsyncGenerator<AgentEvent> {
    const {
      messages,
      tools = [],
      maxToolRounds = this.config.defaultMaxRounds ?? 4,
      candidates,
      complexity = {
        tier: 'text',
        complexity: 'complex',
        score: 0,
        reasons: [],
      },
      threadId = randomUUID(),
      checkpointId,
      multiRole = this.defaultMultiRole,
      editToolNames = DEFAULT_EDIT_TOOL_NAMES,
      clarificationToolNames = DEFAULT_CLARIFICATION_TOOL_NAMES,
    } = input;

    const chain = candidates?.length
      ? [...candidates]
      : resolveModelCandidates(complexity, this.config.modelConfig, {
          zhipuAvailable: this.zhipuAvailable,
        });

    if (!chain.length) {
      throw new Error('没有可用的模型候选（请检查模型与 API Key 配置）');
    }

    const runtime: ActiveRuntime = {
      input,
      tools,
      chain,
      artifacts: new ArtifactStore(),
      resultCache: new Map<string, string>(),
      gate,
      editToolNames,
      clarificationToolNames,
    };

    yield* this.driveGraph({
      graphInput: {
        messages: [...messages],
        round: 0,
        maxRounds: maxToolRounds,
        multiRole,
        planned: false,
        reviewCount: 0,
        pendingToolCalls: [],
        approvalDecisions: {},
        editedThisTurn: false,
        editedPaths: [],
        lastReply: '',
        rawFullReply: '',
        lastFinishReason: '',
        usedModel: '',
        toolCallSeq: 0,
        emptyRetries: 0,
        usage: { ...EMPTY_USAGE },
        lastNode: 'start',
        stepSummary: '开始运行',
      },
      threadId,
      checkpointId,
      runtime,
      maxToolRounds,
    });
  }

  /** 读取指定会话线程的历史节点检查点（最新在前），供时间旅行 UI 展示 */
  async getHistory(
    threadId: string,
    limit = 30,
  ): Promise<GraphCheckpointSummary[]> {
    const out: GraphCheckpointSummary[] = [];
    for await (const snap of this.compiledGraph.getStateHistory(
      { configurable: { thread_id: threadId } },
      { limit: limit + 10 },
    )) {
      const vals = (snap.values ?? {}) as Partial<GraphState>;
      const step =
        typeof (snap.metadata as any)?.step === 'number'
          ? (snap.metadata as any).step
          : -1;
      const checkpointId = snap.config?.configurable?.checkpoint_id;
      if (!checkpointId || step < 0) continue;

      out.push({
        checkpointId,
        threadId,
        parentCheckpointId: snap.parentConfig?.configurable?.checkpoint_id,
        step,
        node: vals.lastNode || 'state',
        nextNodes: Array.isArray(snap.next) ? snap.next : [],
        summary: vals.stepSummary || `节点 ${vals.lastNode || 'state'}`,
        messageCount: Array.isArray(vals.messages) ? vals.messages.length : 0,
        round: vals.round ?? 0,
        createdAt: snap.createdAt,
      });
      if (out.length >= limit) break;
    }
    return out;
  }

  /**
   * 时间旅行：从指定的历史检查点分叉恢复执行，可选注入新指令（overridePrompt）。
   * 未传 overridePrompt 且原检查点已无后续节点时，从 planner -> agent_llm 重新推理一遍。
   */
  async *replayFromCheckpoint(
    opts: {
      threadId: string;
      checkpointId: string;
      overridePrompt?: string;
      runtimeInput: Omit<AgentInput, 'messages' | 'threadId' | 'checkpointId'>;
    },
    gate?: ContentGate,
  ): AsyncGenerator<AgentEvent> {
    const snap = await this.compiledGraph.getState({
      configurable: {
        thread_id: opts.threadId,
        checkpoint_ns: '',
        checkpoint_id: opts.checkpointId,
      },
    });
    if (!snap?.config?.configurable?.checkpoint_id) {
      throw new Error(`未找到检查点：${opts.checkpointId}`);
    }

    const {
      tools = [],
      maxToolRounds = this.config.defaultMaxRounds ?? 4,
      candidates,
      complexity = {
        tier: 'text',
        complexity: 'complex',
        score: 0,
        reasons: [],
      },
      multiRole = this.defaultMultiRole,
      editToolNames = DEFAULT_EDIT_TOOL_NAMES,
      clarificationToolNames = DEFAULT_CLARIFICATION_TOOL_NAMES,
    } = opts.runtimeInput;

    const chain = candidates?.length
      ? [...candidates]
      : resolveModelCandidates(complexity, this.config.modelConfig, {
          zhipuAvailable: this.zhipuAvailable,
        });
    if (!chain.length) {
      throw new Error('没有可用的模型候选（请检查模型与 API Key 配置）');
    }

    let forkCheckpointId = opts.checkpointId;
    const prevVals = (snap.values ?? {}) as Partial<GraphState>;
    const trimmedPrompt = opts.overridePrompt?.trim() || '';
    const needForceReenterAgent =
      Boolean(trimmedPrompt) || !snap.next || snap.next.length === 0;

    if (needForceReenterAgent) {
      const nextMessages = trimmedPrompt
        ? [
            ...(Array.isArray(prevVals.messages) ? prevVals.messages : []),
            { role: 'user', content: trimmedPrompt },
          ]
        : [...(Array.isArray(prevVals.messages) ? prevVals.messages : [])];

      const updatedCfg = await this.compiledGraph.updateState(
        {
          configurable: {
            thread_id: opts.threadId,
            checkpoint_ns: '',
            checkpoint_id: opts.checkpointId,
          },
        },
        {
          messages: nextMessages,
          maxRounds: maxToolRounds,
          multiRole,
          planned: true,
          pendingToolCalls: [],
          approvalDecisions: {},
          editedThisTurn: false,
          editedPaths: [],
          reviewCount: 0,
          lastReply: '',
          rawFullReply: '',
          lastFinishReason: '',
          usage: { ...EMPTY_USAGE },
          lastNode: 'time_travel',
          stepSummary: trimmedPrompt
            ? `分叉指令：${trimmedPrompt.slice(0, 60)}`
            : `从步骤 #${(snap.metadata as any)?.step ?? '?'} 分叉重跑`,
        },
        // 利用 planner -> agent_llm 边，从更新后的状态直接调度 agent_llm 节点
        'planner',
      );
      if (updatedCfg?.configurable?.checkpoint_id) {
        forkCheckpointId = updatedCfg.configurable.checkpoint_id;
      }
    }

    const runtime: ActiveRuntime = {
      input: {
        ...opts.runtimeInput,
        messages: Array.isArray(prevVals.messages) ? [...prevVals.messages] : [],
      },
      tools,
      chain,
      artifacts: new ArtifactStore(),
      resultCache: new Map<string, string>(),
      gate,
      editToolNames,
      clarificationToolNames,
    };

    yield {
      type: 'thought',
      content: `⏪ [LangGraph] 已从检查点 ${opts.checkpointId.slice(0, 8)} 分叉重跑…\n`,
    };

    yield* this.driveGraph({
      graphInput: null,
      threadId: opts.threadId,
      checkpointId: forkCheckpointId,
      runtime,
      maxToolRounds,
    });
  }
}
