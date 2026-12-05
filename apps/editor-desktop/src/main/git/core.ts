import { execFile } from 'child_process';
import { existsSync, readFileSync, statSync } from 'fs';
import { basename, isAbsolute, relative, resolve, sep } from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export const MAX_PATCH_CHARS = 200_000;
/** 未跟踪文件 / Diff 编辑器单侧内容上限，避免卡住 IPC 与 Monaco */
export const MAX_UNTRACKED_FILE_BYTES = 512 * 1024;
export const MAX_DIFF_FILE_BYTES = 1024 * 1024;

export const GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
};

const repoQueues = new Map<string, Promise<unknown>>();

export function normalize(p: string): string {
  return p.replace(/\\/g, '/');
}

export function inside(root: string, abs: string): boolean {
  const normRoot = resolve(root).replace(/[\\/]+$/, '');
  const normAbs = resolve(abs).replace(/[\\/]+$/, '');
  if (process.platform === 'win32') {
    const r = normRoot.toLowerCase();
    const a = normAbs.toLowerCase();
    return a === r || a.startsWith(r + sep.toLowerCase());
  }
  return normAbs === normRoot || normAbs.startsWith(normRoot + sep);
}

/** 统一封装 utf8 git 命令执行，注入 -C repoRoot、windowsHide 与非交互环境 */
export function execGit(
  repoRoot: string,
  args: string[],
  options: { timeout?: number; maxBuffer?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', ['-C', repoRoot, ...args], {
    encoding: 'utf8',
    timeout: options.timeout ?? 15_000,
    maxBuffer: options.maxBuffer,
    windowsHide: true,
    env: GIT_ENV,
  });
}

/** 统一封装 buffer git 命令执行，供二进制嗅探与大文件保护使用 */
export function execGitBuffer(
  repoRoot: string,
  args: string[],
  options: { timeout?: number; maxBuffer?: number } = {},
): Promise<{ stdout: Buffer; stderr: Buffer }> {
  return execFileAsync('git', ['-C', repoRoot, ...args], {
    encoding: 'buffer',
    timeout: options.timeout ?? 15_000,
    maxBuffer: options.maxBuffer ?? 5 * 1024 * 1024,
    windowsHide: true,
    env: GIT_ENV,
  });
}

/** 对同一仓库的写操作串行排队，避免并发触发 .git/index.lock 冲突 */
export function enqueueRepoOp<T>(
  repoRoot: string,
  fn: () => Promise<T>,
): Promise<T> {
  const key = process.platform === 'win32' ? repoRoot.toLowerCase() : repoRoot;
  const prev = repoQueues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  repoQueues.set(key, settled);
  return next.finally(() => {
    if (repoQueues.get(key) === settled) {
      repoQueues.delete(key);
    }
  });
}

/** git 仓库相对路径 → 规范工作区路径（rootName/rel，与 FileTree 节点路径保持一致） */
export function toWorkspacePath(
  repoRoot: string,
  gitPath: string,
  roots: string[],
): string {
  const abs = resolve(repoRoot, gitPath);
  for (let i = 0; i < roots.length; i++) {
    const root = resolve(roots[i]);
    if (!inside(root, abs)) continue;
    const rel = normalize(relative(root, abs));
    if (!rel || rel.startsWith('..')) return gitPath;
    return `${basename(root)}/${rel}`;
  }
  return gitPath;
}

export function workspacePathToAbs(
  roots: string[],
  workspacePath: string,
): string | null {
  const clean = normalize(String(workspacePath ?? '').trim()).replace(
    /^\/+/,
    '',
  );
  if (!clean || !roots.length) return null;

  const [first, ...rest] = clean.split('/');
  const byName = roots.find((r) => basename(resolve(r)) === first);
  if (byName) {
    const abs = resolve(byName, rest.join('/'));
    if (inside(byName, abs)) return abs;
    return null;
  }

  if (isAbsolute(clean)) {
    const abs = resolve(clean);
    if (roots.some((r) => inside(r, abs))) return abs;
    return null;
  }

  for (const r of roots) {
    const abs = resolve(r, clean);
    if (inside(r, abs) && existsSync(abs)) return abs;
  }
  const abs = resolve(roots[0], clean);
  return inside(roots[0], abs) ? abs : null;
}

export async function repoRootOf(root: string): Promise<string | null> {
  try {
    const { stdout } = await execGit(root, ['rev-parse', '--show-toplevel'], {
      timeout: 10_000,
    });
    const value = stdout.trim();
    return value ? resolve(value) : null;
  } catch {
    return null;
  }
}

export async function repoRootFor(roots: string[]): Promise<string | null> {
  for (const root of roots) {
    const repoRoot = await repoRootOf(root);
    if (repoRoot) return repoRoot;
  }
  return null;
}

export async function hasHeadCommit(repoRoot: string): Promise<boolean> {
  try {
    await execGit(repoRoot, ['rev-parse', '--verify', 'HEAD'], {
      timeout: 5_000,
    });
    return true;
  } catch {
    return false;
  }
}

export async function upstreamOf(repoRoot: string): Promise<string | null> {
  try {
    const { stdout } = await execGit(
      repoRoot,
      ['rev-parse', '--abbrev-ref', '@{upstream}'],
      { timeout: 5_000 },
    );
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export async function defaultRemoteOf(
  repoRoot: string,
): Promise<string | null> {
  try {
    const { stdout } = await execGit(repoRoot, ['remote'], { timeout: 5_000 });
    const list = stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!list.length) return null;
    return list.includes('origin') ? 'origin' : list[0];
  } catch {
    return null;
  }
}

export async function currentLocalBranchOf(
  repoRoot: string,
): Promise<string | null> {
  try {
    const { stdout } = await execGit(
      repoRoot,
      ['rev-parse', '--abbrev-ref', 'HEAD'],
      { timeout: 5_000 },
    );
    const branch = stdout.trim();
    if (!branch || branch === 'HEAD') return null;
    return branch;
  } catch {
    try {
      const { stdout } = await execGit(
        repoRoot,
        ['symbolic-ref', '--short', 'HEAD'],
        { timeout: 5_000 },
      );
      return stdout.trim() || null;
    } catch {
      return null;
    }
  }
}

/** 校验来自 IPC 的路径必须位于仓库内且属于已打开的工作区 roots */
export function validatePaths(
  repoRoot: string,
  roots: string[],
  paths: string[],
): string[] {
  const result: string[] = [];
  for (const raw of paths) {
    const clean = normalize(String(raw ?? '').trim());
    if (!clean) throw new Error('路径不能为空');
    const abs = resolve(repoRoot, clean);
    if (!inside(repoRoot, abs)) {
      throw new Error(`路径越界仓库根目录：${clean}`);
    }
    if (!roots.some((r) => inside(r, abs))) {
      throw new Error(`路径不在当前工作区内：${clean}`);
    }
    const rel = normalize(relative(repoRoot, abs));
    if (!rel || rel.startsWith('..')) {
      throw new Error(`非法仓库路径：${clean}`);
    }
    result.push(rel);
  }
  return result;
}

/** 将打开的工作区根目录映射为仓库内 pathspec，防止子目录工作区误操作同仓库其他目录 */
export function scopedRootPaths(repoRoot: string, roots: string[]): string[] {
  const specs: string[] = [];
  for (const root of roots) {
    const absRoot = resolve(root);
    if (inside(absRoot, repoRoot)) {
      return ['.'];
    }
    if (!inside(repoRoot, absRoot)) continue;
    const rel = normalize(relative(repoRoot, absRoot));
    if (!rel || rel === '.') return ['.'];
    specs.push(rel);
  }
  return specs.length ? [...new Set(specs)] : ['.'];
}

export function formatGitError(err: unknown, fallback: string): string {
  const e = err as {
    stderr?: string | Buffer;
    stdout?: string | Buffer;
    message?: string;
  };
  const stderr =
    typeof e?.stderr === 'string'
      ? e.stderr
      : Buffer.isBuffer(e?.stderr)
        ? e.stderr.toString('utf8')
        : '';
  const stdout =
    typeof e?.stdout === 'string'
      ? e.stdout
      : Buffer.isBuffer(e?.stdout)
        ? e.stdout.toString('utf8')
        : '';
  return stderr.trim() || stdout.trim() || e?.message || fallback;
}

const AUTH_ERR_RE =
  /Authentication failed|Permission denied|could not read Username|terminal prompts disabled|Host key verification failed/i;

export function formatRemoteError(err: unknown, fallback: string): string {
  const msg = formatGitError(err, fallback);
  if (AUTH_ERR_RE.test(msg)) {
    return `${msg}\n提示：后台操作已禁用交互式凭据输入，请配置 SSH Key / Git 凭据助手，或在内置终端手动执行。`;
  }
  return msg;
}

export interface TextReadResult {
  exists: boolean;
  text: string;
  binary: boolean;
  tooLarge: boolean;
}

export async function gitShowText(
  repoRoot: string,
  spec: string,
): Promise<TextReadResult> {
  try {
    const { stdout } = await execGitBuffer(repoRoot, ['show', spec]);
    if (stdout.length > MAX_DIFF_FILE_BYTES) {
      return { exists: true, text: '', binary: false, tooLarge: true };
    }
    if (stdout.subarray(0, 8192).includes(0)) {
      return { exists: true, text: '', binary: true, tooLarge: false };
    }
    return {
      exists: true,
      text: stdout.toString('utf8'),
      binary: false,
      tooLarge: false,
    };
  } catch (err: unknown) {
    const msg = formatGitError(err, '');
    if (msg.includes('maxBuffer')) {
      return { exists: true, text: '', binary: false, tooLarge: true };
    }
    return { exists: false, text: '', binary: false, tooLarge: false };
  }
}

export function readWorktreeText(abs: string): TextReadResult {
  if (!existsSync(abs)) {
    return { exists: false, text: '', binary: false, tooLarge: false };
  }
  try {
    const stat = statSync(abs);
    if (!stat.isFile()) {
      return { exists: false, text: '', binary: false, tooLarge: false };
    }
    if (stat.size > MAX_DIFF_FILE_BYTES) {
      return { exists: true, text: '', binary: false, tooLarge: true };
    }
    const buf = readFileSync(abs);
    if (buf.subarray(0, 8192).includes(0)) {
      return { exists: true, text: '', binary: true, tooLarge: false };
    }
    return {
      exists: true,
      text: buf.toString('utf8'),
      binary: false,
      tooLarge: false,
    };
  } catch {
    return { exists: false, text: '', binary: false, tooLarge: false };
  }
}
