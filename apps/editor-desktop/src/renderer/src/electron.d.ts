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
        tree(): Promise<{ root: string; nodes: unknown[] }>;
        read(path: string): Promise<{ path: string; content: string }>;
        fileUrl(path: string): Promise<{ url: string }>;
        write(path: string, content: string): Promise<{ ok: boolean }>;
        createFile(path: string): Promise<{ ok: boolean }>;
        createDir(path: string): Promise<{ ok: boolean }>;
        delete(path: string): Promise<{ ok: boolean }>;
        rename(from: string, to: string): Promise<{ ok: boolean }>;
        clear(): Promise<{ ok: boolean }>;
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
      };
      terminal: {
        cwd(): Promise<string>;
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
        ): Promise<void>;
        execTool(
          name: string,
          args: Record<string, unknown>,
        ): Promise<string>;
        abort(): Promise<void>;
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
    };
  }
}
