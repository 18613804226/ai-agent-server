import { spawn } from 'child_process';
import { shell } from 'electron';
import { existsSync, rmSync } from 'fs';
import { resolve } from 'path';
import type { GitActionResult } from '../../shared/git.js';
import {
  GIT_ENV,
  enqueueRepoOp,
  execGit,
  formatGitError,
  hasHeadCommit,
  repoRootFor,
  scopedRootPaths,
  validatePaths,
} from './core.js';

/** 暂存指定路径；未传 paths 时暂存当前工作区内的全部更改 */
export async function gitStage(
  roots: string[],
  paths?: string[],
): Promise<GitActionResult> {
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { ok: false, message: '当前工作区不是 git 仓库' };
  return enqueueRepoOp(repoRoot, async () => {
    try {
      const targets =
        paths && paths.length
          ? validatePaths(repoRoot, roots, paths)
          : scopedRootPaths(repoRoot, roots);
      await execGit(repoRoot, ['add', '-A', '--', ...targets], {
        timeout: 30_000,
      });
      return { ok: true };
    } catch (e: unknown) {
      return { ok: false, message: formatGitError(e, '暂存失败') };
    }
  });
}

/** 取消暂存指定路径；未传 paths 时取消暂存当前工作区内的全部文件 */
export async function gitUnstage(
  roots: string[],
  paths?: string[],
): Promise<GitActionResult> {
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { ok: false, message: '当前工作区不是 git 仓库' };
  return enqueueRepoOp(repoRoot, async () => {
    try {
      const targets =
        paths && paths.length
          ? validatePaths(repoRoot, roots, paths)
          : scopedRootPaths(repoRoot, roots);
      const hasHead = await hasHeadCommit(repoRoot);
      if (hasHead) {
        const args =
          targets.length === 1 && targets[0] === '.'
            ? ['reset', '-q', 'HEAD']
            : ['reset', '-q', 'HEAD', '--', ...targets];
        await execGit(repoRoot, args, { timeout: 30_000 });
      } else {
        await execGit(
          repoRoot,
          ['rm', '--cached', '-r', '--ignore-unmatch', '--', ...targets],
          { timeout: 30_000 },
        );
      }
      return { ok: true };
    } catch (e: unknown) {
      return { ok: false, message: formatGitError(e, '取消暂存失败') };
    }
  });
}

async function deleteUntrackedTarget(abs: string): Promise<void> {
  if (!existsSync(abs)) return;
  try {
    await shell.trashItem(abs);
  } catch {
    rmSync(abs, { recursive: true, force: true });
  }
}

/** 放弃工作区修改：已跟踪文件 checkout 恢复，未跟踪文件移入回收站 */
export async function gitDiscard(
  roots: string[],
  entries: Array<{ gitPath: string; untracked?: boolean }>,
): Promise<GitActionResult> {
  if (!entries.length) return { ok: true };
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { ok: false, message: '当前工作区不是 git 仓库' };
  return enqueueRepoOp(repoRoot, async () => {
    try {
      const validated = entries.map((entry) => ({
        gitPath: validatePaths(repoRoot, roots, [entry.gitPath])[0],
        untracked: Boolean(entry.untracked),
      }));
      const tracked = validated
        .filter((e) => !e.untracked)
        .map((e) => e.gitPath);
      const untracked = validated
        .filter((e) => e.untracked)
        .map((e) => e.gitPath);

      if (tracked.length) {
        await execGit(repoRoot, ['checkout', '--', ...tracked], {
          timeout: 30_000,
        });
      }
      for (const rel of untracked) {
        await deleteUntrackedTarget(resolve(repoRoot, rel));
      }
      return { ok: true };
    } catch (e: unknown) {
      return { ok: false, message: formatGitError(e, '放弃更改失败') };
    }
  });
}

function runCommitWithStdin(
  repoRoot: string,
  args: string[],
  message: string,
): Promise<GitActionResult> {
  return new Promise((resolvePromise) => {
    const child = spawn('git', ['-C', repoRoot, ...args], {
      windowsHide: true,
      env: GIT_ENV,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      resolvePromise({ ok: false, message: 'git commit 超时' });
    }, 30_000);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ ok: false, message: err.message });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolvePromise({ ok: true });
      } else {
        resolvePromise({
          ok: false,
          message:
            stderr.trim() || stdout.trim() || `提交失败（退出码 ${code}）`,
        });
      }
    });

    child.stdin?.end(`${message}\n`, 'utf8');
  });
}

/** 提交暂存区（可选先暂存全部或 --amend 修改上次提交） */
export async function gitCommit(
  roots: string[],
  input: { message: string; amend?: boolean; stageAll?: boolean },
): Promise<GitActionResult> {
  const message = String(input.message ?? '').trim();
  if (!message) return { ok: false, message: '请输入提交信息' };
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { ok: false, message: '当前工作区不是 git 仓库' };

  return enqueueRepoOp(repoRoot, async () => {
    try {
      if (input.stageAll) {
        const targets = scopedRootPaths(repoRoot, roots);
        await execGit(repoRoot, ['add', '-A', '--', ...targets], {
          timeout: 30_000,
        });
      }
      if (input.amend) {
        const hasHead = await hasHeadCommit(repoRoot);
        if (!hasHead) {
          return { ok: false, message: '尚无提交记录，无法修改上次提交' };
        }
      }
      const args = ['commit'];
      if (input.amend) args.push('--amend');
      args.push('-F', '-');
      return await runCommitWithStdin(repoRoot, args, message);
    } catch (e: unknown) {
      return { ok: false, message: formatGitError(e, '提交失败') };
    }
  });
}

/** 软回滚最近一次提交（保留改动到暂存区），并返回被撤销的提交信息 */
export async function gitUndoLastCommit(
  roots: string[],
): Promise<GitActionResult> {
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { ok: false, message: '当前工作区不是 git 仓库' };
  return enqueueRepoOp(repoRoot, async () => {
    try {
      const hasHead = await hasHeadCommit(repoRoot);
      if (!hasHead) {
        return { ok: false, message: '尚无提交记录可撤销' };
      }
      const logRes = await execGit(repoRoot, ['log', '-1', '--pretty=%B'], {
        timeout: 10_000,
      });
      const undoneMessage = logRes.stdout.trimEnd();

      let hasParent = false;
      try {
        await execGit(repoRoot, ['rev-parse', '--verify', 'HEAD~1'], {
          timeout: 10_000,
        });
        hasParent = true;
      } catch {
        hasParent = false;
      }

      if (hasParent) {
        await execGit(repoRoot, ['reset', '--soft', 'HEAD~1']);
      } else {
        await execGit(repoRoot, ['update-ref', '-d', 'HEAD']);
      }
      return { ok: true, message: undoneMessage };
    } catch (e: unknown) {
      return { ok: false, message: formatGitError(e, '撤销提交失败') };
    }
  });
}
