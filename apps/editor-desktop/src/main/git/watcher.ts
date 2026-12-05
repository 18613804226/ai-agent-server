import { watch, type FSWatcher } from 'fs';
import { resolve } from 'path';
import { execGit, repoRootFor } from './core.js';

/** 监听 .git 目录变更（HEAD / index / refs）并向主进程广播防抖刷新信号 */
export class GitWatcher {
  private watcher: FSWatcher | null = null;
  private watchedGitDir: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  trigger(delayMs = 380): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      for (const listener of this.listeners) {
        try {
          listener();
        } catch {
          // 忽略单个监听异常，避免影响其他窗口
        }
      }
    }, delayMs);
    this.timer.unref?.();
  }

  async updateRoots(roots: string[]): Promise<void> {
    if (!roots.length) {
      this.closeWatcher();
      return;
    }
    const repoRoot = await repoRootFor(roots);
    if (!repoRoot) {
      this.closeWatcher();
      return;
    }
    let gitDir: string;
    try {
      const { stdout } = await execGit(
        repoRoot,
        ['rev-parse', '--git-dir'],
        { timeout: 5_000 },
      );
      const raw = stdout.trim();
      if (!raw) {
        this.closeWatcher();
        return;
      }
      gitDir = resolve(repoRoot, raw);
    } catch {
      this.closeWatcher();
      return;
    }

    if (this.watchedGitDir === gitDir && this.watcher) return;
    this.closeWatcher();
    this.watchedGitDir = gitDir;

    try {
      this.watcher = watch(
        gitDir,
        {
          recursive:
            process.platform === 'win32' || process.platform === 'darwin',
        },
        (_event, filename) => {
          const name = String(filename ?? '');
          if (name.endsWith('.lock') || name.includes('FETCH_HEAD.lock')) return;
          this.trigger();
        },
      );
      this.watcher.on('error', () => {
        this.closeWatcher();
      });
    } catch {
      // 超出系统文件监听配额时降级为手动/事件刷新，不阻断启动
      this.watchedGitDir = null;
    }
  }

  private closeWatcher(): void {
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        /* ignore */
      }
      this.watcher = null;
    }
    this.watchedGitDir = null;
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.closeWatcher();
    this.listeners.clear();
  }
}

export const gitWatcher = new GitWatcher();
