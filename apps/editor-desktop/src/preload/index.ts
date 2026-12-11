import { contextBridge, ipcRenderer } from 'electron';
import type { AgentEvent } from '@repo/agent-orchestrator';
import type { AppConfig, ProviderConfig } from '../main/config.js';
import type { McpServerStatus } from '../shared/mcp.js';
import type {
  GitActionResult,
  GitBranchesResult,
  GitCommitFilesResult,
  GitDiffResult,
  GitDiffScope,
  GitFileDiffContent,
  GitFileHeadResult,
  GitGenerateCommitResult,
  GitLogResult,
  GitStashListResult,
  GitStatusResult,
} from '../shared/git.js';
import type {
  DatabaseConfig,
  DatabaseConnectionInput,
} from '../shared/database.js';
import type {
  WorkspaceReplaceOptions,
  WorkspaceReplaceResult,
  WorkspaceSearchOptions,
  WorkspaceSearchResult,
} from '../shared/search.js';
import type {
  FormatDocumentRequest,
  FormatDocumentResult,
  InlineCompleteRequest,
  InlineCompleteResult,
  InlineEditRequest,
  InlineEditResult,
  ProjectRuleSummary,
} from '../shared/inline-edit.js';
import type {
  LspCompletionItem,
  LspDiagnosticsEvent,
  LspHoverResult,
  LspLanguageId,
  LspLocation,
  LspPosition,
  LspServerStatus,
} from '../shared/lsp.js';
import type { GraphCheckpointSummary } from '../shared/langgraph.js';
import type { DatabaseSchema } from '@repo/editor-agent';

interface AgentFileChange {
  path: string;
  kind: string;
  before?: string;
  after?: string;
  from?: string;
}

export interface RunCheckpointInfo {
  id: string;
  query: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  context?: {
    activeFile?: string;
    activeContent?: string;
    selection?: string;
  };
  changes: AgentFileChange[];
  state: string;
  updatedAt: number;
}

export interface RunStateInfo {
  state: string;
  checkpoint: RunCheckpointInfo | null;
}

/**
 * 预加载脚本：暴露最小能力。
 * - 本地模式：workspace + agent 通过 IPC 驱动 Electron 主进程
 * - 云端模式：渲染进程直接用 HTTP/SSE 连后端（后端已开 CORS）
 */
const api = {
  platform: process.platform,
  versions: {
    node: process.versions.node,
    chrome: process.versions.chrome,
    electron: process.versions.electron,
  },
  config: {
    get: (): Promise<AppConfig> => ipcRenderer.invoke('config:get'),
    set: (next: AppConfig): Promise<AppConfig> =>
      ipcRenderer.invoke('config:set', next),
  },
  providers: {
    status: (): Promise<{
      selectedModel: string;
      providers: Array<ProviderConfig & { hasKey: boolean }>;
    }> => ipcRenderer.invoke('providers:status'),
    fetchModels: (provider: ProviderConfig): Promise<string[]> =>
      ipcRenderer.invoke('providers:fetchModels', provider),
  },
  mcp: {
    status: (): Promise<McpServerStatus[]> =>
      ipcRenderer.invoke('mcp:status'),
  },
  workspace: {
    roots: (): Promise<Array<{ name: string; path: string }>> =>
      ipcRenderer.invoke('workspace:roots'),
    open: (): Promise<Array<{ name: string; path: string }>> =>
      ipcRenderer.invoke('workspace:open'),
    openDemo: (): Promise<Array<{ name: string; path: string }>> =>
      ipcRenderer.invoke('workspace:openDemo'),
    remove: (
      path: string,
    ): Promise<Array<{ name: string; path: string }>> =>
      ipcRenderer.invoke('workspace:remove', path),
    root: (): Promise<string | null> => ipcRenderer.invoke('workspace:root'),
    projectRules: (): Promise<ProjectRuleSummary[]> =>
      ipcRenderer.invoke('workspace:projectRules'),
    tree: (): Promise<{ root: string; nodes: unknown[] }> =>
      ipcRenderer.invoke('workspace:tree'),
    read: (path: string): Promise<{ path: string; content: string }> =>
      ipcRenderer.invoke('workspace:read', path),
    fileUrl: (path: string): Promise<{ url: string }> =>
      ipcRenderer.invoke('workspace:fileUrl', path),
    readImage: (
      path: string,
    ): Promise<{ path: string; dataUrl: string; sizeBytes: number; mime: string }> =>
      ipcRenderer.invoke('workspace:readImage', path),
    onChanged: (callback: (payload: { paths: string[] }) => void): (() => void) => {
      const listener = (_event: unknown, payload: unknown) =>
        callback((payload as { paths?: string[] })?.paths ? (payload as { paths: string[] }) : { paths: [] });
      ipcRenderer.on('workspace:changed', listener);
      return () => ipcRenderer.removeListener('workspace:changed', listener);
    },
    write: (path: string, content: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('workspace:write', { path, content }),
    createFile: (path: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('workspace:createFile', path),
    createDir: (path: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('workspace:createDir', path),
    delete: (path: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('workspace:delete', path),
    rename: (from: string, to: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('workspace:rename', { from, to }),
    clear: (): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('workspace:clear'),
    search: (opts: WorkspaceSearchOptions): Promise<WorkspaceSearchResult> =>
      ipcRenderer.invoke('workspace:search', opts),
    replace: (opts: WorkspaceReplaceOptions): Promise<WorkspaceReplaceResult> =>
      ipcRenderer.invoke('workspace:replace', opts),
    format: (req: FormatDocumentRequest): Promise<FormatDocumentResult> =>
      ipcRenderer.invoke('workspace:format', req),
  },
  git: {
    status: (): Promise<GitStatusResult> => ipcRenderer.invoke('git:status'),
    diff: (input: {
      gitPath: string;
      staged?: boolean;
      untracked?: boolean;
    }): Promise<GitDiffResult> => ipcRenderer.invoke('git:diff', input),
    diffContent: (input: {
      gitPath: string;
      origPath?: string;
      scope: GitDiffScope;
    }): Promise<GitFileDiffContent> =>
      ipcRenderer.invoke('git:diffContent', input),
    stage: (paths?: string[]): Promise<GitActionResult> =>
      ipcRenderer.invoke('git:stage', paths),
    unstage: (paths?: string[]): Promise<GitActionResult> =>
      ipcRenderer.invoke('git:unstage', paths),
    discard: (
      entries: Array<{ gitPath: string; untracked?: boolean }>,
    ): Promise<GitActionResult> => ipcRenderer.invoke('git:discard', entries),
    commit: (input: {
      message: string;
      amend?: boolean;
      stageAll?: boolean;
    }): Promise<GitActionResult> => ipcRenderer.invoke('git:commit', input),
    undoLastCommit: (): Promise<GitActionResult> =>
      ipcRenderer.invoke('git:undoLastCommit'),
    branches: (): Promise<GitBranchesResult> =>
      ipcRenderer.invoke('git:branches'),
    checkout: (input: {
      name: string;
      remote?: boolean;
    }): Promise<GitActionResult> => ipcRenderer.invoke('git:checkout', input),
    createBranch: (input: {
      name: string;
      checkout?: boolean;
      startPoint?: string;
    }): Promise<GitActionResult> =>
      ipcRenderer.invoke('git:createBranch', input),
    fetch: (): Promise<GitActionResult> => ipcRenderer.invoke('git:fetch'),
    pull: (): Promise<GitActionResult> => ipcRenderer.invoke('git:pull'),
    push: (): Promise<GitActionResult> => ipcRenderer.invoke('git:push'),
    sync: (): Promise<GitActionResult> => ipcRenderer.invoke('git:sync'),
    generateCommitMessage: (): Promise<GitGenerateCommitResult> =>
      ipcRenderer.invoke('git:generateCommitMessage'),
    fileHead: (path: string): Promise<GitFileHeadResult> =>
      ipcRenderer.invoke('git:fileHead', path),
    log: (limit?: number): Promise<GitLogResult> =>
      ipcRenderer.invoke('git:log', limit),
    commitFiles: (hash: string): Promise<GitCommitFilesResult> =>
      ipcRenderer.invoke('git:commitFiles', hash),
    commitDiffContent: (input: {
      hash: string;
      gitPath: string;
      origPath?: string;
    }): Promise<GitFileDiffContent> =>
      ipcRenderer.invoke('git:commitDiffContent', input),
    stashList: (): Promise<GitStashListResult> =>
      ipcRenderer.invoke('git:stashList'),
    stashSave: (input?: {
      message?: string;
      includeUntracked?: boolean;
    }): Promise<GitActionResult> => ipcRenderer.invoke('git:stashSave', input),
    stashApply: (input: {
      ref: string;
      pop?: boolean;
    }): Promise<GitActionResult> => ipcRenderer.invoke('git:stashApply', input),
    stashDrop: (ref: string): Promise<GitActionResult> =>
      ipcRenderer.invoke('git:stashDrop', ref),
    onChanged: (callback: () => void): (() => void) => {
      const listener = () => callback();
      ipcRenderer.on('git:changed', listener);
      return () => ipcRenderer.removeListener('git:changed', listener);
    },
    contextSummary: (): Promise<{ ok: boolean; summary: string }> =>
      ipcRenderer.invoke('git:contextSummary'),
  },
  terminal: {
    cwd: (): Promise<string> => ipcRenderer.invoke('terminal:cwd'),
    recentOutput: (): Promise<string> =>
      ipcRenderer.invoke('terminal:recentOutput'),
    create: (opts: {
      id: string;
      profile?: string;
      cwd?: string;
      cols?: number;
      rows?: number;
    }): Promise<{
      ok: boolean;
      pid: number;
      backend: 'pty' | 'pipe';
      cwd: string;
      error?: string;
    }> => ipcRenderer.invoke('terminal:create', opts),
    write: (id: string, data: string): void => {
      ipcRenderer.send('terminal:write', { id, data });
    },
    resize: (id: string, cols: number, rows: number): void => {
      ipcRenderer.send('terminal:resize', { id, cols, rows });
    },
    dispose: (id: string): Promise<boolean> =>
      ipcRenderer.invoke('terminal:dispose', id),
    onPtyData: (
      callback: (ev: { id: string; data: string }) => void,
    ): (() => void) => {
      const listener = (_event: unknown, ev: unknown) =>
        callback(ev as { id: string; data: string });
      ipcRenderer.on('terminal:ptyData', listener);
      return () => ipcRenderer.removeListener('terminal:ptyData', listener);
    },
    onPtyExit: (
      callback: (ev: { id: string; code: number | null }) => void,
    ): (() => void) => {
      const listener = (_event: unknown, ev: unknown) =>
        callback(ev as { id: string; code: number | null });
      ipcRenderer.on('terminal:ptyExit', listener);
      return () => ipcRenderer.removeListener('terminal:ptyExit', listener);
    },
    run: (
      command: string,
      cwd?: string,
      profile?: string,
    ): Promise<{ output: string; cwd: string; clear?: boolean }> =>
      ipcRenderer.invoke('terminal:run', { cmd: command, cwd, profile }),
    spawn: (
      command: string,
      cwd?: string,
      profile?: string,
    ): Promise<{ pid: number }> =>
      ipcRenderer.invoke('terminal:spawn', { cmd: command, cwd, profile }),
    kill: (): Promise<boolean> => ipcRenderer.invoke('terminal:kill'),
    onOutput: (
      callback: (ev: {
        type: 'data' | 'clear' | 'cwd' | 'exit';
        data?: string;
        cwd?: string;
        code?: number;
      }) => void,
    ): (() => void) => {
      const listener = (_event: unknown, ev: unknown) =>
        callback(ev as never);
      ipcRenderer.on('terminal:output', listener);
      return () => ipcRenderer.removeListener('terminal:output', listener);
    },
  },
  agent: {
    run: (
      query: string,
      history?: Array<{ role: 'user' | 'assistant'; content: string }>,
      context?: {
        activeFile?: string;
        activeContent?: string;
        selection?: string;
      },
      images?: string[],
      sessionId?: string,
    ): Promise<void> =>
      ipcRenderer.invoke('agent:run', {
        query,
        history,
        context,
        images,
        sessionId,
      }),
    execTool: (
      name: string,
      args: Record<string, unknown>,
    ): Promise<string> =>
      ipcRenderer.invoke('agent:execTool', { name, args }),
    abort: (): Promise<void> => ipcRenderer.invoke('agent:abort'),
    inlineEdit: (req: InlineEditRequest): Promise<InlineEditResult> =>
      ipcRenderer.invoke('agent:inlineEdit', req),
    abortInlineEdit: (): Promise<void> =>
      ipcRenderer.invoke('agent:abortInlineEdit'),
    inlineComplete: (req: InlineCompleteRequest): Promise<InlineCompleteResult> =>
      ipcRenderer.invoke('agent:inlineComplete', req),
    abortInlineComplete: (): Promise<void> =>
      ipcRenderer.invoke('agent:abortInlineComplete'),
    respondApproval: (
      id: string,
      approved: boolean,
    ): Promise<boolean> =>
      ipcRenderer.invoke('agent:respondApproval', { id, approved }),
    respondClarification: (id: string, answer: string): Promise<boolean> =>
      ipcRenderer.invoke('agent:respondClarification', { id, answer }),
    undoAgent: (): Promise<{ restored: string[]; failed: string[] }> =>
      ipcRenderer.invoke('agent:undo'),
    getChanges: (): Promise<AgentFileChange[]> =>
      ipcRenderer.invoke('agent:getChanges'),
    resetChanges: (): Promise<boolean> =>
      ipcRenderer.invoke('agent:resetChanges'),
    getRunState: (): Promise<RunStateInfo> =>
      ipcRenderer.invoke('agent:getRunState'),
    pause: (): Promise<RunStateInfo> => ipcRenderer.invoke('agent:pause'),
    cancel: (): Promise<RunStateInfo> => ipcRenderer.invoke('agent:cancel'),
    resume: (): Promise<RunStateInfo> => ipcRenderer.invoke('agent:resume'),
    graphHistory: (threadId: string): Promise<GraphCheckpointSummary[]> =>
      ipcRenderer.invoke('agent:graphHistory', threadId),
    timeTravel: (payload: {
      threadId: string;
      checkpointId: string;
      overridePrompt?: string;
    }): Promise<void> => ipcRenderer.invoke('agent:timeTravel', payload),
    onEvent: (callback: (ev: AgentEvent) => void): (() => void) => {
      const listener = (_event: unknown, ev: AgentEvent) => callback(ev);
      ipcRenderer.on('agent:event', listener);
      return () => ipcRenderer.removeListener('agent:event', listener);
    },
  },
  chat: {
    getSessions: (): Promise<unknown> =>
      ipcRenderer.invoke('chat:getSessions'),
    saveSessions: (sessions: unknown): Promise<void> =>
      ipcRenderer.invoke('chat:saveSessions', sessions),
  },
  database: {
    list: (): Promise<DatabaseConfig> =>
      ipcRenderer.invoke('database:list'),
    save: (conn: DatabaseConnectionInput): Promise<DatabaseConfig> =>
      ipcRenderer.invoke('database:save', conn),
    delete: (id: string): Promise<DatabaseConfig> =>
      ipcRenderer.invoke('database:delete', id),
    setActive: (id: string): Promise<DatabaseConfig> =>
      ipcRenderer.invoke('database:setActive', id),
    test: (
      conn: DatabaseConnectionInput,
    ): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke('database:test', conn),
    schema: (): Promise<DatabaseSchema> =>
      ipcRenderer.invoke('database:schema'),
    query: (sql: string): Promise<{ rows: unknown[] }> =>
      ipcRenderer.invoke('database:query', sql),
    execute: (sql: string): Promise<{ rowsAffected: number | null }> =>
      ipcRenderer.invoke('database:execute', sql),
    tableRows: (
      name: string,
      limit?: number,
    ): Promise<{ rows: unknown[] }> =>
      ipcRenderer.invoke('database:tableRows', name, limit),
    resetDemo: (): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('database:resetDemo'),
    onChanged: (callback: () => void): (() => void) => {
      const listener = () => callback();
      ipcRenderer.on('database:changed', listener);
      return () => ipcRenderer.removeListener('database:changed', listener);
    },
  },
  browser: {
    create: (url: string): Promise<number> =>
      ipcRenderer.invoke('browser:create', url),
    navigate: (
      id: number,
      url: string,
    ): Promise<{ ok: boolean; url: string }> =>
      ipcRenderer.invoke('browser:navigate', id, url),
    setBounds: (
      id: number,
      bounds: { x: number; y: number; width: number; height: number },
    ): Promise<void> => ipcRenderer.invoke('browser:setBounds', id, bounds),
    close: (id: number): Promise<void> =>
      ipcRenderer.invoke('browser:close', id),
  },
  window: {
    minimize: (): Promise<void> => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: (): Promise<boolean> =>
      ipcRenderer.invoke('window:toggleMaximize'),
    close: (): Promise<void> => ipcRenderer.invoke('window:close'),
    isMaximized: (): Promise<boolean> =>
      ipcRenderer.invoke('window:isMaximized'),
    onMaximizedChange: (
      callback: (maximized: boolean) => void,
    ): (() => void) => {
      const listener = (_event: unknown, maximized: boolean) =>
        callback(maximized);
      ipcRenderer.on('window:maximized', listener);
      return () => ipcRenderer.removeListener('window:maximized', listener);
    },
    onBeforeClose: (callback: () => void): (() => void) => {
      const listener = () => callback();
      ipcRenderer.on('window:beforeClose', listener);
      return () => ipcRenderer.removeListener('window:beforeClose', listener);
    },
    ackBeforeClose: (): void => {
      ipcRenderer.send('window:closeGuardAck');
    },
    confirmClose: (): void => {
      ipcRenderer.send('window:confirmClose');
    },
    cancelClose: (): void => {
      ipcRenderer.send('window:cancelClose');
    },
  },
  lsp: {
    status: (): Promise<LspServerStatus[]> => ipcRenderer.invoke('lsp:status'),
    restart: (languageId: LspLanguageId): Promise<LspServerStatus[]> =>
      ipcRenderer.invoke('lsp:restart', languageId),
    didOpen: (payload: {
      path: string;
      languageId: LspLanguageId;
      text: string;
    }): Promise<void> => ipcRenderer.invoke('lsp:didOpen', payload),
    didChange: (payload: {
      path: string;
      languageId: LspLanguageId;
      text: string;
    }): Promise<void> => ipcRenderer.invoke('lsp:didChange', payload),
    didSave: (payload: { path: string; text?: string }): Promise<void> =>
      ipcRenderer.invoke('lsp:didSave', payload),
    didClose: (path: string): Promise<void> =>
      ipcRenderer.invoke('lsp:didClose', path),
    completion: (payload: {
      path: string;
      languageId: LspLanguageId;
      position: LspPosition;
    }): Promise<LspCompletionItem[]> =>
      ipcRenderer.invoke('lsp:completion', payload),
    hover: (payload: {
      path: string;
      languageId: LspLanguageId;
      position: LspPosition;
    }): Promise<LspHoverResult | null> => ipcRenderer.invoke('lsp:hover', payload),
    definition: (payload: {
      path: string;
      languageId: LspLanguageId;
      position: LspPosition;
    }): Promise<LspLocation[]> => ipcRenderer.invoke('lsp:definition', payload),
    onDiagnostics: (
      callback: (ev: LspDiagnosticsEvent) => void,
    ): (() => void) => {
      const listener = (_event: unknown, ev: LspDiagnosticsEvent) =>
        callback(ev);
      ipcRenderer.on('lsp:diagnostics', listener);
      return () => ipcRenderer.removeListener('lsp:diagnostics', listener);
    },
    onStatusChange: (
      callback: (statuses: LspServerStatus[]) => void,
    ): (() => void) => {
      const listener = (_event: unknown, statuses: LspServerStatus[]) =>
        callback(statuses);
      ipcRenderer.on('lsp:statusChanged', listener);
      return () => ipcRenderer.removeListener('lsp:statusChanged', listener);
    },
  },
  setTheme: (theme: 'light' | 'dark'): void => {
    ipcRenderer.send('theme:set', theme);
  },
};

contextBridge.exposeInMainWorld('electron', api);
