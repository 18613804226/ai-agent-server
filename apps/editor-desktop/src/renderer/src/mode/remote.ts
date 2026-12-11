import {
  cancelAgentSession,
  createSession,
  getAgentRunState,
  getRemoteGraphHistory,
  getToken,
  login,
  pauseAgentSession,
  streamChatWithTools,
  streamTimeTravelWithTools,
} from '../api';
import type {
  AgentEngine,
  AgentPromptContext,
  AgentTransport,
  ChatEvent,
  GraphCheckpointSummary,
  RunStateInfo,
} from './types';

async function ensureLogin(): Promise<void> {
  if (!getToken()) await login();
}

/**
 * 云端模式：后端跑编排器，工具调用通过 tool_request 回到本地执行。
 * 文件树/文件内容始终读本地（与本地模式一致）。
 */
export class RemoteTransport implements AgentTransport {
  private sessionId: string | null = null;
  private controller?: AbortController;
  private lastContext?: AgentPromptContext;
  private lastRoots: string[] = [];
  private lastSummary = '';
  private lastModel?: string;
  private lastMultiRole?: boolean;
  private eventUnsubscribe: (() => void) | null = null;

  get session(): string | null {
    return this.sessionId;
  }

  /**
   * 订阅主进程 agent:event：本地工具执行产生的审批请求（approval_request）
   * 经此通道下发，否则云端模式无法弹出审批。
   */
  private subscribeEvents(onEvent: (ev: ChatEvent) => void): void {
    this.unsubscribeEvents();
    this.eventUnsubscribe = window.electron.agent.onEvent(
      (ev) => {
        onEvent(ev as ChatEvent);
      },
    );
  }

  private unsubscribeEvents(): void {
    this.eventUnsubscribe?.();
    this.eventUnsubscribe = null;
  }

  private async ensureSession(): Promise<string> {
    if (!this.sessionId) {
      await ensureLogin();
      const s = await createSession();
      this.sessionId = s.id;
    }
    return this.sessionId;
  }

  async run(
    query: string,
    onEvent: (ev: ChatEvent) => void,
    signal?: AbortSignal,
    options?: {
      model?: string;
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
      context?: {
        activeFile?: string;
        activeContent?: string;
        selection?: string;
      };
      images?: string[];
      sessionId?: string;
      engine?: AgentEngine;
      multiRole?: boolean;
    },
  ): Promise<void> {
    const sessionId = await this.ensureSession();
    const roots = await window.electron.workspace.roots();
    if (!roots.length) {
      throw new Error('请先点击「打开文件夹」选择项目');
    }
    const tree = await window.electron.workspace.tree();
    const flatten = (nodes: any[]): any[] =>
      nodes.flatMap((n) =>
        n.type === 'dir' ? flatten(n.children ?? []) : [n],
      );
    const files = flatten(tree.nodes as any[])
      .slice(0, 200)
      .map((n) => `  ${n.path}`)
      .join('\n');
    const workspaceSummary = `${(tree.nodes as any[])
      .map((n) => {
        const children = (n.children ?? [])
          .map(
            (c: any) => `${c.type === 'dir' ? '[dir]' : '     '} ${c.name}`,
          )
          .join('\n');
        return `【${n.name}】\n${children}`;
      })
      .join('\n\n')}\n文件（最多 200 个）：\n${files}`;

    // 新一轮开始前清空客户端改动收集
    await window.electron.agent.resetChanges();

    this.lastContext = options?.context;
    this.lastRoots = roots.map((r) => r.path);
    this.lastSummary = workspaceSummary;
    this.lastModel = options?.model;
    this.lastMultiRole = options?.multiRole;

    this.controller = new AbortController();
    const combined = signal
      ? AbortSignal.any([signal, this.controller.signal])
      : this.controller.signal;

    // 审批请求经主进程 agent:event 回到渲染层
    this.subscribeEvents(onEvent);
    try {
      await streamChatWithTools(
        sessionId,
        query,
        (ev) => {
          // 云端模式：done 时把客户端收集的改动挂上去，渲染层才能展示/撤销
          if (ev.type === 'done') {
            void window.electron.agent
              .getChanges()
              .then((changes) => onEvent({ ...ev, changes } as ChatEvent));
            return;
          }
          onEvent(ev as ChatEvent);
        },
        (name, args) => window.electron.agent.execTool(name, args),
        {
          signal: combined,
          model: options?.model,
          workspaceRoots: roots.map((r) => r.path),
          workspaceSummary,
          context: options?.context,
          images: options?.images,
          engine: options?.engine,
          multiRole: options?.multiRole,
        },
      );
    } finally {
      this.unsubscribeEvents();
    }
  }

  async getGraphHistory(_threadId: string): Promise<GraphCheckpointSummary[]> {
    if (!this.sessionId) return [];
    await ensureLogin();
    return await getRemoteGraphHistory(this.sessionId);
  }

  async timeTravel(
    _threadId: string,
    checkpointId: string,
    overridePrompt: string | undefined,
    onEvent: (ev: ChatEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const sessionId = await this.ensureSession();
    const roots = await window.electron.workspace.roots();
    if (!roots.length) {
      throw new Error('请先点击「打开文件夹」选择项目');
    }
    await window.electron.agent.resetChanges();

    this.controller = new AbortController();
    const combined = signal
      ? AbortSignal.any([signal, this.controller.signal])
      : this.controller.signal;

    this.subscribeEvents(onEvent);
    try {
      await streamTimeTravelWithTools(
        sessionId,
        checkpointId,
        overridePrompt,
        (ev) => {
          if (ev.type === 'done') {
            void window.electron.agent
              .getChanges()
              .then((changes) => onEvent({ ...ev, changes } as ChatEvent));
            return;
          }
          onEvent(ev as ChatEvent);
        },
        (name, args) => window.electron.agent.execTool(name, args),
        {
          signal: combined,
          model: this.lastModel,
          workspaceRoots: roots.map((r) => r.path),
          multiRole: this.lastMultiRole,
        },
      );
    } finally {
      this.unsubscribeEvents();
    }
  }

  abort(): void {
    this.controller?.abort();
  }

  async pause(): Promise<RunStateInfo> {
    const sessionId = await this.ensureSession();
    return await pauseAgentSession(sessionId);
  }

  async cancel(): Promise<RunStateInfo> {
    const sessionId = await this.ensureSession();
    return await cancelAgentSession(sessionId);
  }

  async getRunState(): Promise<RunStateInfo> {
    if (!this.sessionId) return { state: 'idle', checkpoint: null };
    return await getAgentRunState(this.sessionId);
  }

  async resume(
    onEvent: (ev: ChatEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const sessionId = await this.ensureSession();
    this.controller = new AbortController();
    const combined = signal
      ? AbortSignal.any([signal, this.controller.signal])
      : this.controller.signal;

    this.subscribeEvents(onEvent);
    try {
      await streamChatWithTools(
        sessionId,
        '继续执行之前的任务。',
        (ev) => {
          if (ev.type === 'done') {
            void window.electron.agent
              .getChanges()
              .then((changes) => onEvent({ ...ev, changes } as ChatEvent));
            return;
          }
          onEvent(ev as ChatEvent);
        },
        (name, args) => window.electron.agent.execTool(name, args),
        {
          signal: combined,
          model: undefined,
          workspaceRoots: this.lastRoots,
          workspaceSummary: this.lastSummary,
          context: this.lastContext,
          resume: true,
        },
      );
    } finally {
      this.unsubscribeEvents();
    }
  }
}
