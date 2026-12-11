import {
  createContentSanitizer,
  displayModelName,
  errorMessage,
  errorStatus,
  finalizeToolCalls,
  isDegradableError,
  isRateLimitError,
  mergeToolCallDeltas,
  reasoningEffortForModel,
  samplingForModel,
  withIdleTimeout,
  withTimeout,
  zhipuThinkingParam,
  type AccumulatedToolCall,
  type AgentEvent,
  type ContentGate,
  type ModelCandidate,
  type OrchestratorConfig,
  type RegisteredTool,
  type ToolCallAccumulator,
} from '@repo/agent-orchestrator';

export interface StreamRoundUsage {
  usedTokens: number;
  usedCompletionTokens: number;
  usedInputTokens: number;
  usedReasoningTokens: number;
  reasoningTokensReported: boolean;
  usedCachedTokens: number;
  thoughtChars: number;
  answerChars: number;
  firstTokenAt?: number;
  firstAnswerAt?: number;
  generationMs: number;
  thoughtMs: number;
  answerMs: number;
}

export interface StreamLlmResult {
  reply: string;
  reasoning: string;
  toolCalls: AccumulatedToolCall[];
  finishReason: string;
  usedModel: string;
  chain: ModelCandidate[];
  usage: StreamRoundUsage;
}

async function createChatStream(
  config: OrchestratorConfig,
  candidates: ModelCandidate[],
  payload: Record<string, unknown>,
  signal: AbortSignal | undefined,
  onThought?: (text: string) => void,
  sampling?: { temperature?: number; top_p?: number; max_tokens?: number },
): Promise<{
  stream: any;
  candidate: ModelCandidate;
  remainingChain: ModelCandidate[];
  release?: () => void;
  dispose: () => void;
}> {
  const connectTimeoutMs = config.connectTimeoutMs ?? 60_000;
  const lockAcquireTimeoutMs = config.lockAcquireTimeoutMs ?? 30_000;
  let lastError: any = null;
  let attempted = 0;

  for (let idx = 0; idx < candidates.length; idx += 1) {
    const candidate = candidates[idx];
    const client = config.getClient(candidate.provider);
    if (!client) continue;

    attempted += 1;
    let release: (() => void) | undefined;
    try {
      release =
        candidate.provider === 'zhipu'
          ? await config.zhipuLock.acquire(lockAcquireTimeoutMs)
          : undefined;
    } catch (err: any) {
      lastError = err;
      onThought?.(`${displayModelName(candidate.model)} 并发已满，切换备用模型…`);
      continue;
    }

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const dispose = () => {
      controller.abort();
      signal?.removeEventListener('abort', onAbort);
    };

    const maxTries = config.rateLimitRetries + 1;
    for (let attempt = 1; attempt <= maxTries; attempt += 1) {
      try {
        const body = {
          ...payload,
          model: candidate.model,
          ...(candidate.provider === 'zhipu' ? zhipuThinkingParam() : {}),
          ...samplingForModel(sampling, candidate.model),
          ...reasoningEffortForModel(candidate.model),
        };
        const stream = await withTimeout(
          client.chat.completions.create(body as any, {
            signal: controller.signal,
          }),
          connectTimeoutMs,
          controller.signal,
          `模型建连超时（${candidate.model}，${connectTimeoutMs}ms）`,
        );
        return {
          stream,
          candidate,
          remainingChain: candidates.slice(idx),
          release,
          dispose,
        };
      } catch (err: any) {
        if (signal?.aborted) {
          dispose();
          release?.();
          throw err;
        }
        lastError = err;
        const rateLimited = isRateLimitError(err);
        const isPriorityModel =
          !!config.modelConfig.priorityModel &&
          candidate.model === config.modelConfig.priorityModel;
        const canRetry = rateLimited && attempt < maxTries && !isPriorityModel;

        if (canRetry) {
          onThought?.(
            `免费层请求繁忙，稍后重试（第 ${attempt}/${maxTries - 1} 次）…`,
          );
          await new Promise((r) => setTimeout(r, 800 * attempt));
          continue;
        }

        const label = isPriorityModel ? '首选模型' : '模型';
        onThought?.(
          `${label} ${displayModelName(candidate.model)} 暂时不可用，正在切换备用模型…`,
        );
        if (!isDegradableError(err)) {
          dispose();
          release?.();
          throw err;
        }
        dispose();
        release?.();
        break;
      }
    }
  }

  if (lastError) throw lastError;
  if (attempted === 0) {
    throw new Error('没有可用的模型客户端，请检查 API Key 配置');
  }
  throw new Error('所有候选模型均调用失败');
}

/**
 * 调用级联模型流式接口并实时把 thought/content 推入 emit；
 * 完整复用自研编排器的级联降级、智谱并发锁、思考流、ContentGate 与用量口径。
 */
export async function streamLlmRound(opts: {
  config: OrchestratorConfig;
  messages: Array<Record<string, unknown>>;
  chain: ModelCandidate[];
  tools: RegisteredTool[];
  includeTools: boolean;
  signal?: AbortSignal;
  sampling?: { temperature?: number; top_p?: number; max_tokens?: number };
  gate?: ContentGate;
  emit?: (ev: AgentEvent) => void;
  /** 关闭正文推送（如 planner/reviewer 内部子调用只需思考或结构化结果） */
  suppressContentEvents?: boolean;
}): Promise<StreamLlmResult> {
  const {
    config,
    messages,
    tools,
    includeTools,
    signal,
    sampling,
    gate,
    emit,
    suppressContentEvents = false,
  } = opts;
  const streamIdleTimeoutMs = config.streamIdleTimeoutMs ?? 90_000;
  let activeChain = [...opts.chain];

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const toolAcc: ToolCallAccumulator = {};
    const sanitizeContent = createContentSanitizer();
    const usage: StreamRoundUsage = {
      usedTokens: 0,
      usedCompletionTokens: 0,
      usedInputTokens: 0,
      usedReasoningTokens: 0,
      reasoningTokensReported: false,
      usedCachedTokens: 0,
      thoughtChars: 0,
      answerChars: 0,
      generationMs: 0,
      thoughtMs: 0,
      answerMs: 0,
    };

    const payload = {
      messages,
      stream: true,
      tools:
        includeTools && tools.length
          ? tools.map((t) => t.definition)
          : undefined,
      tool_choice: includeTools && tools.length ? 'auto' : undefined,
      stream_options: { include_usage: true },
    };

    const pendingThoughts: string[] = [];
    const { stream, candidate, remainingChain, release, dispose } =
      await createChatStream(
        config,
        activeChain,
        payload,
        signal,
        config.showRoutingThought ? (t) => pendingThoughts.push(t) : undefined,
        sampling,
      );

    activeChain = remainingChain;
    const usedModel = `${candidate.provider}:${candidate.model}`;
    let roundReply = '';
    let roundReasoning = '';
    let finishReason = '';

    let gateOpen = !gate?.enabled || suppressContentEvents;
    let gateBuf = '';
    const gateThreshold = gate?.threshold ?? 120;
    let retryChain: ModelCandidate[] | null = null;

    let roundFirstTokenAt: number | undefined;
    let roundLastTokenAt: number | undefined;
    let roundFirstThoughtAt: number | undefined;
    let roundLastThoughtAt: number | undefined;
    let roundFirstAnswerAt: number | undefined;
    let roundLastAnswerAt: number | undefined;

    try {
      for (const t of pendingThoughts) {
        emit?.({ type: 'thought', content: t });
      }

      for await (const chunk of withIdleTimeout(
        stream,
        streamIdleTimeoutMs,
        signal,
        dispose,
      )) {
        if (signal?.aborted) break;

        const chunkUsage = (chunk as any).usage;
        if (chunkUsage) {
          usage.usedTokens += chunkUsage.total_tokens ?? 0;
          usage.usedCompletionTokens += chunkUsage.completion_tokens ?? 0;
          usage.usedInputTokens += chunkUsage.prompt_tokens ?? 0;
          usage.usedCachedTokens +=
            chunkUsage.prompt_tokens_details?.cached_tokens ??
            chunkUsage.cached_tokens ??
            0;
          const reasoning =
            chunkUsage.completion_tokens_details?.reasoning_tokens ??
            chunkUsage.reasoning_tokens;
          if (typeof reasoning === 'number') {
            usage.usedReasoningTokens += reasoning;
            usage.reasoningTokensReported = true;
          }
        }

        const chunkFinish = (chunk as any).choices?.[0]?.finish_reason;
        if (chunkFinish) finishReason = chunkFinish;

        const delta =
          (chunk as any).choices?.[0]?.delta || (chunk as any).message || {};

        if (delta.tool_calls?.length) {
          mergeToolCallDeltas(toolAcc, delta.tool_calls);
          const toolAt = Date.now();
          usage.firstTokenAt ??= toolAt;
          roundFirstTokenAt ??= toolAt;
          roundLastTokenAt = toolAt;
        }

        const reasoningContent =
          delta.reasoning_content ||
          delta.reasoning ||
          delta.thought ||
          (chunk as any).reasoning_content ||
          (chunk as any).thought ||
          (chunk as any).reasoning ||
          '';

        const textContent =
          delta.content ||
          delta.text ||
          delta.message ||
          (chunk as any).content ||
          (chunk as any).text ||
          (typeof chunk === 'string' ? chunk : '');

        if (!textContent && !reasoningContent) continue;

        const chunkAt = Date.now();
        usage.firstTokenAt ??= chunkAt;
        roundFirstTokenAt ??= chunkAt;
        roundLastTokenAt = chunkAt;

        if (reasoningContent) {
          roundReasoning += reasoningContent;
          usage.thoughtChars += reasoningContent.length;
          roundFirstThoughtAt ??= chunkAt;
          roundLastThoughtAt = chunkAt;
          emit?.({ type: 'thought', content: reasoningContent });
        }

        if (textContent) {
          const clean = sanitizeContent(textContent);
          if (!clean) continue;
          usage.firstAnswerAt ??= chunkAt;
          roundFirstAnswerAt ??= chunkAt;
          roundLastAnswerAt = chunkAt;
          usage.answerChars += clean.length;
          roundReply += clean;

          if (suppressContentEvents) continue;

          if (gateOpen) {
            emit?.({ type: 'content', content: clean });
          } else {
            gateBuf += clean;
            if (gateBuf.length >= gateThreshold) {
              if (gate!.isRefusal(gateBuf)) {
                const next = gate!.nextCandidates(activeChain);
                if (next?.length) {
                  retryChain = next;
                  break;
                }
              }
              gateOpen = true;
              emit?.({ type: 'content', content: gateBuf });
              gateBuf = '';
            }
          }
        }
      }

      if (!retryChain && !gateOpen && gateBuf) {
        if (gate!.isRefusal(gateBuf)) {
          const next = gate!.nextCandidates(activeChain);
          if (next?.length) retryChain = next;
        }
        if (!retryChain) {
          gateOpen = true;
          emit?.({ type: 'content', content: gateBuf });
          gateBuf = '';
        }
      }
    } finally {
      dispose();
      release?.();
    }

    if (retryChain) {
      activeChain = retryChain;
      continue;
    }

    if (roundFirstTokenAt !== undefined && roundLastTokenAt !== undefined) {
      usage.generationMs = roundLastTokenAt - roundFirstTokenAt;
    }
    if (roundFirstThoughtAt !== undefined && roundLastThoughtAt !== undefined) {
      usage.thoughtMs = roundLastThoughtAt - roundFirstThoughtAt;
    }
    if (roundFirstAnswerAt !== undefined && roundLastAnswerAt !== undefined) {
      usage.answerMs = roundLastAnswerAt - roundFirstAnswerAt;
    }

    return {
      reply: roundReply,
      reasoning: roundReasoning,
      toolCalls: finalizeToolCalls(toolAcc),
      finishReason,
      usedModel,
      chain: activeChain,
      usage,
    };
  }
}
