import { execAsync, decodeProcOutput } from '@repo/editor-agent';
import { spawn, type ChildProcess } from 'child_process';
import { existsSync } from 'fs';
import { createRequire } from 'module';

export interface TerminalCreateOptions {
  id: string;
  profile?: string;
  cwd?: string;
  cols?: number;
  rows?: number;
}

export interface TerminalCreateResult {
  ok: boolean;
  pid: number;
  backend: 'pty' | 'pipe';
  cwd: string;
  error?: string;
}

interface IPtyLike {
  pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(cb: (data: string) => void): { dispose(): void } | void;
  onExit(cb: (ev: { exitCode: number; signal?: number }) => void): { dispose(): void } | void;
}

interface NodePtyModule {
  spawn(
    file: string,
    args: string[] | string,
    options: {
      name?: string;
      cols?: number;
      rows?: number;
      cwd?: string;
      env?: Record<string, string | undefined>;
      useConpty?: boolean;
    },
  ): IPtyLike;
}

type PtySession =
  | { kind: 'pty'; pty: IPtyLike; cwd: string }
  | { kind: 'pipe'; child: ChildProcess; cwd: string };

const req = createRequire(import.meta.url);
let cachedNodePty: NodePtyModule | null | undefined;

function getNodePty(): NodePtyModule | null {
  if (cachedNodePty !== undefined) return cachedNodePty;
  try {
    cachedNodePty = req('node-pty') as NodePtyModule;
  } catch {
    cachedNodePty = null;
  }
  return cachedNodePty;
}

function resolveShell(profile?: string): { file: string; args: string[] } {
  if (process.platform !== 'win32') {
    return {
      file: process.env.SHELL || '/bin/bash',
      args: ['-i'],
    };
  }

  if (profile === 'cmd') {
    return {
      file: process.env.COMSPEC || 'cmd.exe',
      args: [],
    };
  }

  if (profile === 'gitbash') {
    const candidates = [
      'C:\\Program Files\\Git\\bin\\bash.exe',
      'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
    ];
    const found = candidates.find((p) => existsSync(p)) ?? 'bash.exe';
    return {
      file: found,
      args: ['--login', '-i'],
    };
  }

  return {
    file: 'powershell.exe',
    args: ['-NoLogo'],
  };
}

/**
 * 主进程交互式终端会话管理器：
 * 优先使用 node-pty (ConPTY/PTY) 提供完整交互式 CLI 与 ANSI 能力；
 * 若原生模块加载或启动失败，自动降级为 child_process 持久管道会话。
 */
export class TerminalPtyManager {
  private readonly sessions = new Map<string, PtySession>();
  private readonly dataListeners = new Set<(id: string, data: string) => void>();
  private readonly exitListeners = new Set<(id: string, code: number | null) => void>();

  onData(cb: (id: string, data: string) => void): () => void {
    this.dataListeners.add(cb);
    return () => this.dataListeners.delete(cb);
  }

  onExit(cb: (id: string, code: number | null) => void): () => void {
    this.exitListeners.add(cb);
    return () => this.exitListeners.delete(cb);
  }

  private emitData(id: string, data: string): void {
    for (const cb of this.dataListeners) cb(id, data);
  }

  private emitExit(id: string, code: number | null): void {
    for (const cb of this.exitListeners) cb(id, code);
  }

  create(opts: TerminalCreateOptions): TerminalCreateResult {
    const id = String(opts.id ?? '').trim();
    if (!id) {
      return {
        ok: false,
        pid: 0,
        backend: 'pipe',
        cwd: process.cwd(),
        error: '缺少终端会话 ID',
      };
    }

    if (this.sessions.has(id)) {
      this.dispose(id);
    }

    const cwd =
      opts.cwd && existsSync(opts.cwd) ? opts.cwd : process.cwd();
    const cols = Math.max(10, Math.floor(opts.cols ?? 80));
    const rows = Math.max(4, Math.floor(opts.rows ?? 24));
    const { file, args } = resolveShell(opts.profile);
    const env: Record<string, string | undefined> = {
      ...process.env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
    };

    const ptyMod = getNodePty();
    if (ptyMod) {
      try {
        const pty = ptyMod.spawn(file, args, {
          name: 'xterm-256color',
          cols,
          rows,
          cwd,
          env,
          useConpty: process.platform === 'win32',
        });
        const session: PtySession = { kind: 'pty', pty, cwd };
        this.sessions.set(id, session);

        pty.onData((data) => {
          if (this.sessions.get(id) !== session) return;
          this.emitData(id, data);
        });
        pty.onExit(({ exitCode }) => {
          if (this.sessions.get(id) !== session) return;
          this.sessions.delete(id);
          this.emitExit(id, exitCode ?? null);
        });

        return { ok: true, pid: pty.pid, backend: 'pty', cwd };
      } catch (err: unknown) {
        // node-pty 启动失败时自动降级到 pipe 模式，下面继续处理
        console.warn('[terminal-pty] node-pty failed, fallback to pipe:', err);
      }
    }

    try {
      const child = spawn(file, args, {
        cwd,
        env: env as NodeJS.ProcessEnv,
        windowsHide: true,
        stdio: 'pipe',
      });
      const session: PtySession = { kind: 'pipe', child, cwd };
      this.sessions.set(id, session);

      const forward = (buf: Buffer) => {
        if (this.sessions.get(id) !== session) return;
        const text = decodeProcOutput(buf).replace(/\r?\n/g, '\r\n');
        if (text) this.emitData(id, text);
      };
      child.stdout?.on('data', forward);
      child.stderr?.on('data', forward);
      child.on('error', (err) => {
        if (this.sessions.get(id) !== session) return;
        this.emitData(id, `\r\n[终端启动失败: ${err.message}]\r\n`);
      });
      child.on('close', (code) => {
        if (this.sessions.get(id) !== session) return;
        this.sessions.delete(id);
        this.emitExit(id, code);
      });

      this.emitData(
        id,
        '\x1b[33m[已切换至兼容管道模式，部分全屏交互指令可能受限]\x1b[0m\r\n',
      );
      return {
        ok: Boolean(child.pid),
        pid: child.pid ?? 0,
        backend: 'pipe',
        cwd,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        pid: 0,
        backend: 'pipe',
        cwd,
        error: message,
      };
    }
  }

  write(id: string, data: string): void {
    const session = this.sessions.get(id);
    if (!session || !data) return;
    if (session.kind === 'pty') {
      try {
        session.pty.write(data);
      } catch {
        /* 进程已退出时忽略 */
      }
      return;
    }

    const child = session.child;
    if (data === '\x03') {
      if (child.pid) {
        if (process.platform === 'win32') {
          void execAsync(`taskkill /pid ${child.pid} /T /F`, {
            windowsHide: true,
          }).catch(() => {});
        } else {
          try {
            child.kill('SIGINT');
          } catch {
            /* 忽略 */
          }
        }
      }
      return;
    }

    if (child.stdin && !child.stdin.destroyed) {
      try {
        child.stdin.write(data.replace(/\r/g, '\n'));
      } catch {
        /* 忽略 */
      }
    }
  }

  resize(id: string, cols: number, rows: number): void {
    const session = this.sessions.get(id);
    if (!session || session.kind !== 'pty') return;
    const safeCols = Math.max(10, Math.floor(cols));
    const safeRows = Math.max(4, Math.floor(rows));
    try {
      session.pty.resize(safeCols, safeRows);
    } catch {
      /* 进程已退出或尺寸无效时忽略 */
    }
  }

  dispose(id: string): boolean {
    const session = this.sessions.get(id);
    if (!session) return false;
    this.sessions.delete(id);
    if (session.kind === 'pty') {
      try {
        session.pty.kill();
      } catch {
        /* 忽略 */
      }
      return true;
    }
    const pid = session.child.pid;
    if (pid && process.platform === 'win32') {
      void execAsync(`taskkill /pid ${pid} /T /F`, {
        windowsHide: true,
      }).catch(() => {});
    } else {
      try {
        session.child.kill();
      } catch {
        /* 忽略 */
      }
    }
    return true;
  }

  disposeAll(): void {
    for (const id of [...this.sessions.keys()]) {
      this.dispose(id);
    }
  }
}

export const terminalPtyManager = new TerminalPtyManager();
