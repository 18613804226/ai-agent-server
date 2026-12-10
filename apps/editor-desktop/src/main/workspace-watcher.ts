import { existsSync, watch, type FSWatcher } from 'fs';
import { basename, resolve } from 'path';

const IGNORED_SEGMENTS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  'build',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  '.DS_Store',
  'Thumbs.db',
]);

const SELF_WRITE_TTL_MS = 1800;
const DEBOUNCE_MS = 450;

function normalizeAbsKey(absPath: string): string {
  const resolved = resolve(absPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function shouldIgnoreRelPath(relPosix: string): boolean {
  if (!relPosix) return false;
  const segments = relPosix.split('/').filter(Boolean);
  for (const seg of segments) {
    if (IGNORED_SEGMENTS.has(seg)) return true;
  }
  const last = segments[segments.length - 1] ?? '';
  if (last.endsWith('~') || last.endsWith('.tmp') || last.endsWith('.swp')) {
    return true;
  }
  return false;
}

/**
 * 监听工作区根目录的文件系统变更，抑制主进程自身写入引发的回声，
 * 按 450ms 防抖后将归一化相对路径列表广播给渲染进程。
 */
export class WorkspaceWatcher {
  private watchers: FSWatcher[] = [];
  private rootsKey = '';
  private pendingPaths = new Set<string>();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private selfWrites = new Map<string, number>();
  private listener: ((paths: string[]) => void) | null = null;

  setListener(cb: ((paths: string[]) => void) | null): void {
    this.listener = cb;
  }

  /** 记录一次由编辑器主动发起的磁盘写入/删除/重命名，短时间内忽略同一路径的文件监听回调 */
  markSelfWrite(absPath: string): void {
    const now = Date.now();
    if (this.selfWrites.size > 128) {
      for (const [k, exp] of this.selfWrites) {
        if (exp <= now) this.selfWrites.delete(k);
      }
    }
    this.selfWrites.set(normalizeAbsKey(absPath), now + SELF_WRITE_TTL_MS);
  }

  private isSelfWrite(absPath: string): boolean {
    const key = normalizeAbsKey(absPath);
    const exp = this.selfWrites.get(key);
    if (!exp) return false;
    if (exp <= Date.now()) {
      this.selfWrites.delete(key);
      return false;
    }
    return true;
  }

  updateRoots(roots: string[]): void {
    const uniqueRoots = Array.from(
      new Set(roots.map((r) => resolve(r)).filter((r) => existsSync(r))),
    );
    const nextKey = uniqueRoots.join('\0');
    if (nextKey === this.rootsKey) return;
    this.rootsKey = nextKey;

    for (const w of this.watchers) {
      try {
        w.close();
      } catch {
        /* 忽略关闭失败 */
      }
    }
    this.watchers = [];

    const recursive =
      process.platform === 'win32' || process.platform === 'darwin';

    for (const rootAbs of uniqueRoots) {
      const rootName = basename(rootAbs);
      try {
        const watcher = watch(
          rootAbs,
          { recursive, persistent: false },
          (_eventType, filename) => {
            const raw = filename ? String(filename) : '';
            const relPosix = raw
              .replace(/\\/g, '/')
              .replace(/^\.\//, '')
              .replace(/^\/+/, '');
            if (relPosix) {
              if (shouldIgnoreRelPath(relPosix)) return;
              const abs = resolve(rootAbs, relPosix);
              if (this.isSelfWrite(abs)) return;
              this.enqueue(`${rootName}/${relPosix}`);
            } else {
              this.enqueue(rootName);
            }
          },
        );
        watcher.on('error', () => {
          /* 根目录被移除或权限受限时静默忽略 */
        });
        this.watchers.push(watcher);
      } catch {
        /* 部分虚拟文件系统不支持 recursive watch，静默降级 */
      }
    }
  }

  private enqueue(relPath: string): void {
    this.pendingPaths.add(relPath);
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (this.pendingPaths.size === 0) return;
      const paths = Array.from(this.pendingPaths);
      this.pendingPaths.clear();
      this.listener?.(paths);
    }, DEBOUNCE_MS);
  }

  dispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pendingPaths.clear();
    this.selfWrites.clear();
    for (const w of this.watchers) {
      try {
        w.close();
      } catch {
        /* 忽略关闭失败 */
      }
    }
    this.watchers = [];
    this.rootsKey = '';
  }
}

export const workspaceWatcher = new WorkspaceWatcher();
