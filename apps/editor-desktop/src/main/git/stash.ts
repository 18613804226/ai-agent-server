import type {
  GitActionResult,
  GitStashEntry,
  GitStashListResult,
} from '../../shared/git.js';
import {
  enqueueRepoOp,
  execGit,
  formatGitError,
  repoRootFor,
} from './core.js';

function isValidStashRef(ref: string): boolean {
  return /^stash@\{\d+\}$/.test(String(ref ?? '').trim());
}

/** 列出当前仓库所有 Stash 贮藏条目 */
export async function gitStashList(
  roots: string[],
): Promise<GitStashListResult> {
  if (!roots.length) {
    return { available: false, stashes: [], message: '还没有打开文件夹' };
  }
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) {
    return {
      available: false,
      stashes: [],
      message: '当前工作区不是 git 仓库',
    };
  }
  try {
    const { stdout } = await execGit(
      repoRoot,
      ['stash', 'list', '--pretty=format:%gd%x1f%gs%x1f%cr'],
      { timeout: 10_000 },
    );
    const stashes: GitStashEntry[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      if (!line) continue;
      const [ref = '', message = '', relativeDate = ''] = line.split('\x1f');
      const m = ref.match(/^stash@\{(\d+)\}$/);
      if (!m) continue;
      stashes.push({
        ref,
        index: Number(m[1]),
        message,
        relativeDate,
      });
    }
    return { available: true, stashes };
  } catch (e: unknown) {
    return {
      available: false,
      stashes: [],
      message: formatGitError(e, '读取贮藏列表失败'),
    };
  }
}

/** 将当前工作区与暂存区改动保存到 Stash */
export async function gitStashSave(
  roots: string[],
  input?: { message?: string; includeUntracked?: boolean },
): Promise<GitActionResult> {
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { ok: false, message: '当前工作区不是 git 仓库' };
  return enqueueRepoOp(repoRoot, async () => {
    try {
      const args = ['stash', 'push'];
      if (input?.includeUntracked !== false) args.push('-u');
      const msg = String(input?.message ?? '').trim();
      if (msg) args.push('-m', msg);
      const { stdout } = await execGit(repoRoot, args, { timeout: 30_000 });
      if (stdout.includes('No local changes to save')) {
        return { ok: false, message: '没有可贮藏的本地更改' };
      }
      return { ok: true, message: '已将当前更改贮藏' };
    } catch (e: unknown) {
      return { ok: false, message: formatGitError(e, '贮藏失败') };
    }
  });
}

/** 应用或弹出指定的 Stash */
export async function gitStashApply(
  roots: string[],
  input: { ref: string; pop?: boolean },
): Promise<GitActionResult> {
  const ref = String(input.ref ?? '').trim();
  if (!isValidStashRef(ref)) {
    return { ok: false, message: '无效的 Stash 引用' };
  }
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { ok: false, message: '当前工作区不是 git 仓库' };
  return enqueueRepoOp(repoRoot, async () => {
    try {
      const sub = input.pop ? 'pop' : 'apply';
      await execGit(repoRoot, ['stash', sub, ref], { timeout: 30_000 });
      return {
        ok: true,
        message: input.pop ? `已弹出并应用 ${ref}` : `已应用 ${ref}`,
      };
    } catch (e: unknown) {
      return { ok: false, message: formatGitError(e, '应用贮藏失败') };
    }
  });
}

/** 删除指定的 Stash */
export async function gitStashDrop(
  roots: string[],
  ref: string,
): Promise<GitActionResult> {
  const cleanRef = String(ref ?? '').trim();
  if (!isValidStashRef(cleanRef)) {
    return { ok: false, message: '无效的 Stash 引用' };
  }
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { ok: false, message: '当前工作区不是 git 仓库' };
  return enqueueRepoOp(repoRoot, async () => {
    try {
      await execGit(repoRoot, ['stash', 'drop', cleanRef]);
      return { ok: true, message: `已删除 ${cleanRef}` };
    } catch (e: unknown) {
      return { ok: false, message: formatGitError(e, '删除贮藏失败') };
    }
  });
}
