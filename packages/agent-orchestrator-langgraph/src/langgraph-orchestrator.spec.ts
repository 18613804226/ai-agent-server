import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type OpenAI from 'openai';
import { describe, expect, it, vi } from 'vitest';
import {
  SimpleLock,
  loadModelCascadeConfig,
  type AgentEvent,
  type RegisteredTool,
} from '@repo/agent-orchestrator';
import { FileCheckpointSaver } from './file-checkpointer.js';
import {
  LangGraphOrchestrator,
  type LangGraphOrchestratorConfig,
} from './langgraph-orchestrator.js';

function fakeClient(chunkSets: any[][]): {
  client: OpenAI;
  create: ReturnType<typeof vi.fn>;
} {
  const create = vi.fn(async () => {
    const chunks = chunkSets.shift() ?? [];
    return (async function* () {
      for (const c of chunks) yield c;
    })();
  });
  return {
    client: { chat: { completions: { create } } } as unknown as OpenAI,
    create,
  };
}

function makeConfig(
  overrides: Partial<LangGraphOrchestratorConfig> = {},
): LangGraphOrchestratorConfig {
  return {
    getClient: () => null,
    modelConfig: loadModelCascadeConfig(),
    showRoutingThought: false,
    rateLimitRetries: 0,
    zhipuLock: new SimpleLock(),
    ...overrides,
  };
}

const dashscope = (model: string) => ({
  provider: 'dashscope' as const,
  model,
});

async function collect(iter: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const ev of iter) events.push(ev);
  return events;
}

describe('LangGraphOrchestrator', () => {
  it('纯文本流式对话：透传 reasoning thought、清洗 <think> 并汇总 done 用量', async () => {
    const { client } = fakeClient([
      [
        { choices: [{ delta: { reasoning_content: '思考一步' } }] },
        { choices: [{ delta: { content: '<think>hidden</think>你好，LangGraph' } }] },
        {
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: {
            total_tokens: 120,
            prompt_tokens: 80,
            completion_tokens: 40,
            completion_tokens_details: { reasoning_tokens: 15 },
          },
        },
      ],
    ]);

    const orch = new LangGraphOrchestrator(
      makeConfig({ getClient: () => client }),
    );

    const events = await collect(
      orch.run({
        messages: [{ role: 'user', content: 'hi' }],
        candidates: [dashscope('qwen-test')],
        threadId: 'thread-pure-1',
      }),
    );

    expect(
      events.filter((e) => e.type === 'thought').map((e) => e.content).join(''),
    ).toBe('思考一步');
    expect(
      events.filter((e) => e.type === 'content').map((e) => e.content).join(''),
    ).toBe('你好，LangGraph');

    const done = events.at(-1);
    expect(done?.type).toBe('done');
    expect(done?.fullReply).toBe('你好，LangGraph');
    expect(done?.tokens).toBe(120);
    expect(done?.inputTokens).toBe(80);
    expect(done?.reasoningTokens).toBe(15);
  });

  it('工具循环：支持只读并行、file_edit 动画与 todo_list 事件', async () => {
    const readSpy = vi.fn(async () => 'file body');
    const writeSpy = vi.fn(async () => 'ok');
    const todoSpy = vi.fn(async () => 'saved todos');
    const tools: RegisteredTool[] = [
      {
        readOnly: true,
        definition: {
          type: 'function',
          function: {
            name: 'read_file',
            description: 'read',
            parameters: {
              type: 'object',
              properties: { path: { type: 'string' } },
              required: ['path'],
            },
          },
        },
        handler: readSpy,
      },
      {
        definition: {
          type: 'function',
          function: {
            name: 'write_file',
            description: 'write',
            parameters: {
              type: 'object',
              properties: {
                path: { type: 'string' },
                content: { type: 'string' },
              },
              required: ['path', 'content'],
            },
          },
        },
        handler: writeSpy,
      },
      {
        definition: {
          type: 'function',
          function: {
            name: 'todo_write',
            description: 'todo',
            parameters: {
              type: 'object',
              properties: { todos: { type: 'array' } },
              required: ['todos'],
            },
          },
        },
        handler: todoSpy,
      },
    ];

    const { client } = fakeClient([
      [
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_r',
                    function: { name: 'read_file', arguments: '{"path":"a.ts"}' },
                  },
                  {
                    index: 1,
                    id: 'call_w',
                    function: {
                      name: 'write_file',
                      arguments: '{"path":"b.ts","content":"hello"}',
                    },
                  },
                  {
                    index: 2,
                    id: 'call_t',
                    function: {
                      name: 'todo_write',
                      arguments:
                        '{"todos":[{"content":"写文件","status":"completed"}]}',
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        },
      ],
      [
        {
          choices: [
            { delta: { content: '已完成读写。' }, finish_reason: 'stop' },
          ],
        },
      ],
    ]);

    const orch = new LangGraphOrchestrator(
      makeConfig({ getClient: () => client }),
    );
    const events = await collect(
      orch.run({
        messages: [{ role: 'user', content: '执行工具' }],
        tools,
        candidates: [dashscope('qwen-test')],
        maxToolRounds: 4,
        threadId: 'thread-tools-1',
      }),
    );

    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(writeSpy).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.type === 'file_edit' && e.edit?.path === 'b.ts')).toBe(
      true,
    );
    expect(
      events.some(
        (e) =>
          e.type === 'todo_list' &&
          e.todos?.[0]?.content === '写文件' &&
          e.todos?.[0]?.status === 'completed',
      ),
    ).toBe(true);
    expect(events.at(-1)?.fullReply).toBe('已完成读写。');
  });

  it('原生 interrupt() 审批与澄清：支持放行、拒绝和 ask_user 回答恢复', async () => {
    const execSpy = vi.fn(async () => 'ran command');
    const tools: RegisteredTool[] = [
      {
        definition: {
          type: 'function',
          function: {
            name: 'run_terminal',
            description: 'run',
            parameters: {
              type: 'object',
              properties: { command: { type: 'string' } },
              required: ['command'],
            },
          },
        },
        handler: execSpy,
      },
      {
        definition: {
          type: 'function',
          function: {
            name: 'ask_user',
            description: 'ask',
            parameters: {
              type: 'object',
              properties: { question: { type: 'string' } },
              required: ['question'],
            },
          },
        },
        handler: async () => 'fallback',
      },
    ];

    const { client } = fakeClient([
      // 第 1 次调 ask_user（需要澄清）
      [
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'c_ask',
                    function: {
                      name: 'ask_user',
                      arguments: '{"question":"选哪个端口？","options":["3000","8080"]}',
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        },
      ],
      // 第 2 次调 run_terminal（拒绝执行）
      [
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'c_deny',
                    function: {
                      name: 'run_terminal',
                      arguments: '{"command":"rm -rf dist"}',
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        },
      ],
      // 第 3 次调 run_terminal（放行执行）
      [
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'c_allow',
                    function: {
                      name: 'run_terminal',
                      arguments: '{"command":"pnpm test"}',
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        },
      ],
      [{ choices: [{ delta: { content: '处理完成' }, finish_reason: 'stop' }] }],
    ]);

    const requestApproval = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const requestClarification = vi.fn().mockResolvedValueOnce('8080');

    const orch = new LangGraphOrchestrator(
      makeConfig({ getClient: () => client }),
    );
    const events = await collect(
      orch.run({
        messages: [{ role: 'user', content: 'run' }],
        tools,
        candidates: [dashscope('qwen-test')],
        maxToolRounds: 6,
        approvalPolicy: (name) => (name === 'run_terminal' ? 'ask' : 'allow'),
        requestApproval,
        requestClarification,
        threadId: 'thread-interrupt-1',
      }),
    );

    expect(requestClarification).toHaveBeenCalledTimes(1);
    expect(requestApproval).toHaveBeenCalledTimes(2);
    // 只有第二次（放行）真正执行了 run_terminal
    expect(execSpy).toHaveBeenCalledTimes(1);

    const toolResults = events
      .filter((e) => e.type === 'tool_result')
      .map((e) => e.result);
    expect(toolResults).toContain('用户的选择：8080');
    expect(toolResults).toContain('用户拒绝执行：run_terminal');
    expect(toolResults).toContain('ran command');
  });

  it('verify_node：编辑工具执行后触发自动验证，未通过可回填下一轮修复', async () => {
    const tools: RegisteredTool[] = [
      {
        definition: {
          type: 'function',
          function: {
            name: 'write_file',
            description: 'write',
            parameters: {
              type: 'object',
              properties: { path: { type: 'string' }, content: { type: 'string' } },
              required: ['path', 'content'],
            },
          },
        },
        handler: async () => 'written',
      },
    ];

    const verifyAfterTools = vi.fn(async () => 'TS error on line 3');
    const { client, create } = fakeClient([
      [
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'w1',
                    function: {
                      name: 'write_file',
                      arguments: '{"path":"src/a.ts","content":"bad"}',
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        },
      ],
      [{ choices: [{ delta: { content: '已修复报错。' }, finish_reason: 'stop' }] }],
    ]);

    const orch = new LangGraphOrchestrator(
      makeConfig({ getClient: () => client }),
    );
    const events = await collect(
      orch.run({
        messages: [{ role: 'user', content: 'write code' }],
        tools,
        candidates: [dashscope('qwen-test')],
        maxToolRounds: 4,
        verifyAfterTools,
        threadId: 'thread-verify-1',
      }),
    );

    expect(verifyAfterTools).toHaveBeenCalledTimes(1);
    // 第二次调 LLM 的消息列表里包含自动验证结果
    const secondMessages = create.mock.calls[1][0].messages as Array<any>;
    expect(
      secondMessages.some(
        (m) => typeof m.content === 'string' && m.content.includes('TS error on line 3'),
      ),
    ).toBe(true);
    expect(events.at(-1)?.fullReply).toBe('已修复报错。');
  });

  it('多角色模式（planner -> agent -> tools -> reviewer）：支持审查打回修正并限 1 轮', async () => {
    const tools: RegisteredTool[] = [
      {
        definition: {
          type: 'function',
          function: {
            name: 'write_file',
            description: 'write',
            parameters: {
              type: 'object',
              properties: { path: { type: 'string' }, content: { type: 'string' } },
              required: ['path', 'content'],
            },
          },
        },
        handler: async () => 'written',
      },
    ];

    const { client } = fakeClient([
      // 1. planner
      [{ choices: [{ delta: { content: '1. 创建文件\n2. 检查导出' } }] }],
      // 2. agent_llm 调用 write_file
      [
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'w_multi',
                    function: {
                      name: 'write_file',
                      arguments: '{"path":"index.ts","content":"export const x = 1"}',
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        },
      ],
      // 3. agent_llm 首次回答
      [{ choices: [{ delta: { content: '初版完成' } }] }],
      // 4. reviewer 打回
      [{ choices: [{ delta: { content: '缺少注释说明，请补充。' } }] }],
      // 5. agent_llm 修正后回答（reviewCount=1 后直接 END，不再重复审查）
      [{ choices: [{ delta: { content: '已补充注释并完成。' } }] }],
    ]);

    const orch = new LangGraphOrchestrator(
      makeConfig({ getClient: () => client, defaultMultiRole: true }),
    );
    const events = await collect(
      orch.run({
        messages: [{ role: 'user', content: '实现导出' }],
        tools,
        candidates: [dashscope('qwen-test')],
        maxToolRounds: 6,
        threadId: 'thread-multirole-1',
      }),
    );

    expect(
      events.some(
        (e) =>
          e.type === 'todo_list' &&
          e.todos?.length === 2 &&
          e.todos[0].content === '创建文件',
      ),
    ).toBe(true);

    const thoughts = events
      .filter((e) => e.type === 'thought')
      .map((e) => e.content)
      .join('');
    expect(thoughts).toContain('[LangGraph:planner]');
    expect(thoughts).toContain('[LangGraph:reviewer]');
    expect(thoughts).toContain('缺少注释说明');
    expect(events.at(-1)?.fullReply).toContain('已补充注释并完成。');
  });

  it('FileCheckpointSaver 跨实例持久化 + getHistory + replayFromCheckpoint 时间旅行分叉', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lg-cp-'));
    const cpFile = join(dir, 'checkpoints.json');
    try {
      const { client: c1 } = fakeClient([
        [{ choices: [{ delta: { content: '第一版方案' }, finish_reason: 'stop' }] }],
      ]);

      const orch1 = new LangGraphOrchestrator(
        makeConfig({
          getClient: () => c1,
          checkpointFilePath: cpFile,
        }),
      );

      await collect(
        orch1.run({
          messages: [{ role: 'user', content: '给个方案' }],
          candidates: [dashscope('qwen-test')],
          threadId: 'thread-tt-1',
        }),
      );

      // 模拟重启：新建 FileCheckpointSaver 和新的 LangGraphOrchestrator 实例
      const { client: c2, create: create2 } = fakeClient([
        [{ choices: [{ delta: { content: '按 TypeScript 改写后的分叉方案' }, finish_reason: 'stop' }] }],
      ]);

      const orch2 = new LangGraphOrchestrator(
        makeConfig({
          getClient: () => c2,
          checkpointer: new FileCheckpointSaver(cpFile),
        }),
      );

      const history = await orch2.getHistory('thread-tt-1');
      expect(history.length).toBeGreaterThanOrEqual(1);
      const targetCp = history[0];
      expect(targetCp.threadId).toBe('thread-tt-1');

      const forkEvents = await collect(
        orch2.replayFromCheckpoint({
          threadId: 'thread-tt-1',
          checkpointId: targetCp.checkpointId,
          overridePrompt: '请改成 TypeScript 版本',
          runtimeInput: {
            candidates: [dashscope('qwen-test')],
            maxToolRounds: 4,
          },
        }),
      );

      const sentMsgs = create2.mock.calls[0][0].messages as Array<any>;
      expect(
        sentMsgs.some((m) => m.content === '请改成 TypeScript 版本'),
      ).toBe(true);
      expect(forkEvents.at(-1)?.fullReply).toBe(
        '按 TypeScript 改写后的分叉方案',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
