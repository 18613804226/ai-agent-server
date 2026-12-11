import type {
  AppConfig,
  ChatEvent,
  DatabaseConfig,
  DatabaseConnectionInput,
  McpServerStatus,
  ProviderConfig,
  ProviderStatus,
} from './mode/types';
import type { DatabaseSchema } from '@repo/editor-agent';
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
} from '../../shared/git';
import type {
  WorkspaceReplaceOptions,
  WorkspaceReplaceResult,
  WorkspaceSearchOptions,
  WorkspaceSearchResult,
} from '../../shared/search';
import type {
  FormatDocumentRequest,
  FormatDocumentResult,
  InlineCompleteRequest,
  InlineCompleteResult,
  InlineEditRequest,
  InlineEditResult,
  ProjectRuleSummary,
} from '../../shared/inline-edit';
import type {
  LspCompletionItem,
  LspDiagnosticsEvent,
  LspHoverResult,
  LspLanguageId,
  LspLocation,
  LspPosition,
  LspServerStatus,
} from '../../shared/lsp';
import type { GraphCheckpointSummary } from '../../shared/langgraph';

export {};

export interface RunCheckpointInfo {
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
}

export interface RunStateInfo {
  state: string;
  checkpoint: RunCheckpointInfo | null;
}

declare global {
  interface Window {
    electron: {
      platform?: string;
      setTheme(theme: 'light' | 'dark'): void;
      versions: { node: string; chrome: string; electron: string };
      window?: {
        minimize(): Promise<void>;
        toggleMaximize(): Promise<boolean>;
        close(): Promise<void>;
        isMaximized(): Promise<boolean>;
        onMaximizedChange(cb: (maximized: boolean) => void): () => void;
        onBeforeClose(cb: () => void): () => void;
        ackBeforeClose(): void;
        confirmClose(): void;
        cancelClose(): void;
      };
      config: {
        get(): Promise<AppConfig>;
        set(next: AppConfig): Promise<AppConfig>;
      };
      providers: {
        status(): Promise<{
          selectedModel: string;
          providers: ProviderStatus[];
        }>;
        fetchModels(provider: ProviderConfig): Promise<string[]>;
      };
      mcp: {
        status(): Promise<McpServerStatus[]>;
      };
      workspace: {
        roots(): Promise<Array<{ name: string; path: string }>>;
        open(): Promise<Array<{ name: string; path: string }>>;
        openDemo(): Promise<Array<{ name: string; path: string }>>;
        remove(
          path: string,
        ): Promise<Array<{ name: string; path: string }>>;
        root(): Promise<string | null>;
        projectRules(): Promise<ProjectRuleSummary[]>;
        tree(): Promise<{ root: string; nodes: unknown[] }>;
        read(path: string): Promise<{ path: string; content: string }>;
        fileUrl(path: string): Promise<{ url: string }>;
        readImage(path: string): Promise<{
          path: string;
          dataUrl: string;
          sizeBytes: number;
          mime: string;
        }>;
        onChanged(cb: (payload: { paths: string[] }) => void): () => void;
        write(path: string, content: string): Promise<{ ok: boolean }>;
        createFile(path: string): Promise<{ ok: boolean }>;
        createDir(path: string): Promise<{ ok: boolean }>;
        delete(path: string): Promise<{ ok: boolean }>;
        rename(from: string, to: string): Promise<{ ok: boolean }>;
        clear(): Promise<{ ok: boolean }>;
        search(opts: WorkspaceSearchOptions): Promise<WorkspaceSearchResult>;
        replace(opts: WorkspaceReplaceOptions): Promise<WorkspaceReplaceResult>;
        format(req: FormatDocumentRequest): Promise<FormatDocumentResult>;
      };
      git: {
        status(): Promise<GitStatusResult>;
        diff(input: {
          gitPath: string;
          staged?: boolean;
          untracked?: boolean;
        }): Promise<GitDiffResult>;
        diffContent(input: {
          gitPath: string;
          origPath?: string;
          scope: GitDiffScope;
        }): Promise<GitFileDiffContent>;
        stage(paths?: string[]): Promise<GitActionResult>;
        unstage(paths?: string[]): Promise<GitActionResult>;
        discard(
          entries: Array<{ gitPath: string; untracked?: boolean }>,
        ): Promise<GitActionResult>;
        commit(input: {
          message: string;
          amend?: boolean;
          stageAll?: boolean;
        }): Promise<GitActionResult>;
        undoLastCommit(): Promise<GitActionResult>;
        branches(): Promise<GitBranchesResult>;
        checkout(input: {
          name: string;
          remote?: boolean;
        }): Promise<GitActionResult>;
        createBranch(input: {
          name: string;
          checkout?: boolean;
          startPoint?: string;
        }): Promise<GitActionResult>;
        fetch(): Promise<GitActionResult>;
        pull(): Promise<GitActionResult>;
        push(): Promise<GitActionResult>;
        sync(): Promise<GitActionResult>;
        generateCommitMessage(): Promise<GitGenerateCommitResult>;
        fileHead(path: string): Promise<GitFileHeadResult>;
        log(limit?: number): Promise<GitLogResult>;
        commitFiles(hash: string): Promise<GitCommitFilesResult>;
        commitDiffContent(input: {
          hash: string;
          gitPath: string;
          origPath?: string;
        }): Promise<GitFileDiffContent>;
        stashList(): Promise<GitStashListResult>;
        stashSave(input?: {
          message?: string;
          includeUntracked?: boolean;
        }): Promise<GitActionResult>;
        stashApply(input: {
          ref: string;
          pop?: boolean;
        }): Promise<GitActionResult>;
        stashDrop(ref: string): Promise<GitActionResult>;
        onChanged(cb: () => void): () => void;
        contextSummary(): Promise<{ ok: boolean; summary: string }>;
      };
      terminal: {
        cwd(): Promise<string>;
        recentOutput(): Promise<string>;
        create(opts: {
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
        }>;
        write(id: string, data: string): void;
        resize(id: string, cols: number, rows: number): void;
        dispose(id: string): Promise<boolean>;
        onPtyData(cb: (ev: { id: string; data: string }) => void): () => void;
        onPtyExit(
          cb: (ev: { id: string; code: number | null }) => void,
        ): () => void;
        run(
          command: string,
          cwd?: string,
          profile?: string,
        ): Promise<{ output: string; cwd: string; clear?: boolean }>;
        spawn(
          command: string,
          cwd?: string,
          profile?: string,
        ): Promise<{ pid: number }>;
        kill(): Promise<boolean>;
        onOutput(
          cb: (ev: {
            type: 'data' | 'clear' | 'cwd' | 'exit';
            data?: string;
            cwd?: string;
            code?: number;
          }) => void,
        ): () => void;
      };
      agent: {
        run(
          query: string,
          history?: Array<{ role: 'user' | 'assistant'; content: string }>,
          context?: {
            activeFile?: string;
            activeContent?: string;
            selection?: string;
          },
          images?: string[],
          sessionId?: string,
        ): Promise<void>;
        execTool(
          name: string,
          args: Record<string, unknown>,
        ): Promise<string>;
        abort(): Promise<void>;
        inlineEdit(req: InlineEditRequest): Promise<InlineEditResult>;
        abortInlineEdit(): Promise<void>;
        inlineComplete(req: InlineCompleteRequest): Promise<InlineCompleteResult>;
        abortInlineComplete(): Promise<void>;
        respondApproval(id: string, approved: boolean): Promise<boolean>;
        respondClarification(id: string, answer: string): Promise<boolean>;
        undoAgent(): Promise<{ restored: string[]; failed: string[] }>;
        getChanges(): Promise<
          Array<{
            path: string;
            kind: 'created' | 'modified' | 'deleted' | 'renamed';
            before?: string;
            after?: string;
            from?: string;
          }>
        >;
        resetChanges(): Promise<boolean>;
        getRunState(): Promise<RunStateInfo>;
        pause(): Promise<RunStateInfo>;
        cancel(): Promise<RunStateInfo>;
        resume(): Promise<RunStateInfo>;
        graphHistory?(threadId: string): Promise<GraphCheckpointSummary[]>;
        timeTravel?(payload: {
          threadId: string;
          checkpointId: string;
          overridePrompt?: string;
        }): Promise<void>;
        onEvent(cb: (ev: ChatEvent) => void): () => void;
      };
      chat: {
        getSessions(): Promise<unknown>;
        saveSessions(sessions: unknown): Promise<void>;
      };
      database: {
        list(): Promise<DatabaseConfig>;
        save(conn: DatabaseConnectionInput): Promise<DatabaseConfig>;
        delete(id: string): Promise<DatabaseConfig>;
        setActive(id: string): Promise<DatabaseConfig>;
        test(
          conn: DatabaseConnectionInput,
        ): Promise<{ ok: boolean; message: string }>;
        schema(): Promise<DatabaseSchema>;
        query(sql: string): Promise<{ rows: unknown[] }>;
        execute(sql: string): Promise<{ rowsAffected: number | null }>;
        tableRows(
          name: string,
          limit?: number,
        ): Promise<{ rows: unknown[] }>;
        resetDemo(): Promise<{ ok: boolean }>;
        onChanged(cb: () => void): () => void;
      };
      browser: {
        create(url: string): Promise<number>;
        navigate(
          id: number,
          url: string,
        ): Promise<{ ok: boolean; url: string }>;
        setBounds(
          id: number,
          bounds: { x: number; y: number; width: number; height: number },
        ): Promise<void>;
        close(id: number): Promise<void>;
      };
      lsp?: {
        status(): Promise<LspServerStatus[]>;
        restart(languageId: LspLanguageId): Promise<LspServerStatus[]>;
        didOpen(payload: {
          path: string;
          languageId: LspLanguageId;
          text: string;
        }): Promise<void>;
        didChange(payload: {
          path: string;
          languageId: LspLanguageId;
          text: string;
        }): Promise<void>;
        didSave(payload: { path: string; text?: string }): Promise<void>;
        didClose(path: string): Promise<void>;
        completion(payload: {
          path: string;
          languageId: LspLanguageId;
          position: LspPosition;
        }): Promise<LspCompletionItem[]>;
        hover(payload: {
          path: string;
          languageId: LspLanguageId;
          position: LspPosition;
        }): Promise<LspHoverResult | null>;
        definition(payload: {
          path: string;
          languageId: LspLanguageId;
          position: LspPosition;
        }): Promise<LspLocation[]>;
        onDiagnostics(cb: (ev: LspDiagnosticsEvent) => void): () => void;
        onStatusChange(cb: (statuses: LspServerStatus[]) => void): () => void;
      };
    };
  }
}
