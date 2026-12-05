import { resolve } from 'path';
import type {
  GitChangeEntry,
  GitChangeKind,
  GitStatusResult,
} from '../../shared/git.js';
import {
  execGit,
  formatGitError,
  inside,
  normalize,
  repoRootFor,
  toWorkspacePath,
} from './core.js';

function isConflictPair(index: string, worktree: string): boolean {
  return ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(
    `${index}${worktree}`,
  );
}

function kindOf(index: string, worktree: string): GitChangeKind {
  if (index === '?' && worktree === '?') return 'untracked';
  if (isConflictPair(index, worktree)) return 'conflicted';
  if (index === 'R' || worktree === 'R') return 'renamed';
  if (index === 'A' || index === 'C') return 'added';
  if (index === 'D' || worktree === 'D') return 'deleted';
  return 'modified';
}

function stagedKindOf(
  index: string,
): Exclude<GitChangeKind, 'untracked' | 'conflicted'> {
  if (index === 'R') return 'renamed';
  if (index === 'A' || index === 'C') return 'added';
  if (index === 'D') return 'deleted';
  return 'modified';
}

function worktreeKindOf(
  worktree: string,
  untracked: boolean,
): Exclude<GitChangeKind, 'added' | 'conflicted'> {
  if (untracked) return 'untracked';
  if (worktree === 'D') return 'deleted';
  if (worktree === 'R') return 'renamed';
  return 'modified';
}

/** 读取工作区 git 状态（主工作区所在的仓库） */
export async function gitStatus(roots: string[]): Promise<GitStatusResult> {
  if (!roots.length) {
    return { available: false, entries: [], message: '还没有打开文件夹' };
  }
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) {
    return { available: false, entries: [], message: '当前工作区不是 git 仓库' };
  }
  try {
    const [status, branchRes, headLogRes, upstreamRes, revListRes, remoteRes] =
      await Promise.all([
        execGit(repoRoot, ['status', '--porcelain=v1', '-z', '-uall']),
        execGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'], {
          timeout: 10_000,
        }).catch(() =>
          execGit(repoRoot, ['symbolic-ref', '--short', 'HEAD'], {
            timeout: 10_000,
          }).catch(() => ({ stdout: '' })),
        ),
        execGit(repoRoot, ['log', '-1', '--pretty=%s'], { timeout: 10_000 })
          .then((r) => ({ hasHead: true, subject: r.stdout.trim() }))
          .catch(() => ({ hasHead: false, subject: '' })),
        execGit(repoRoot, ['rev-parse', '--abbrev-ref', '@{upstream}'], {
          timeout: 10_000,
        }).catch(() => ({ stdout: '' })),
        execGit(
          repoRoot,
          ['rev-list', '--left-right', '--count', '@{upstream}...HEAD'],
          { timeout: 10_000 },
        ).catch(() => ({ stdout: '' })),
        execGit(repoRoot, ['remote'], { timeout: 10_000 }).catch(() => ({
          stdout: '',
        })),
      ]);

    const chunks = status.stdout.split('\0');
    const entries: GitChangeEntry[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      if (!chunk) continue;
      // 格式：XY PATH；重命名/复制时下一个 chunk 是原路径
      const index = chunk[0] ?? ' ';
      const worktree = chunk[1] ?? ' ';
      const gitPath = normalize(chunk.slice(3));
      if (!gitPath) continue;
      let origPath: string | undefined;
      if (
        index === 'R' ||
        index === 'C' ||
        worktree === 'R' ||
        worktree === 'C'
      ) {
        origPath = normalize(chunks[++i] ?? '');
      }
      // 工作区可能只是仓库的一个子目录：面板只展示 roots 内的文件
      const abs = resolve(repoRoot, gitPath);
      if (!roots.some((root) => inside(root, abs))) continue;

      const conflicted = isConflictPair(index, worktree);
      const untracked = index === '?' && worktree === '?';
      const staged = !conflicted && !untracked && index !== ' ' && index !== '!';
      const unstaged =
        !conflicted && (untracked || (worktree !== ' ' && worktree !== '!'));

      entries.push({
        gitPath,
        path: toWorkspacePath(repoRoot, gitPath, roots),
        origPath: origPath || undefined,
        index,
        worktree,
        staged,
        unstaged,
        untracked,
        conflicted,
        kind: kindOf(index, worktree),
        stagedKind: staged ? stagedKindOf(index) : undefined,
        worktreeKind: unstaged ? worktreeKindOf(worktree, untracked) : undefined,
      });
    }

    let branch = branchRes.stdout.trim();
    let detached = false;
    if (branch === 'HEAD') {
      detached = true;
      const sha = await execGit(repoRoot, ['rev-parse', '--short', 'HEAD'], {
        timeout: 5_000,
      })
        .then((r) => r.stdout.trim())
        .catch(() => '');
      branch = sha ? `detached@${sha}` : 'HEAD detached';
    }

    let ahead: number | undefined;
    let behind: number | undefined;
    const revParts = revListRes.stdout.trim().split(/\s+/);
    if (revParts.length === 2) {
      const b = Number(revParts[0]);
      const a = Number(revParts[1]);
      if (Number.isFinite(b) && Number.isFinite(a)) {
        behind = b;
        ahead = a;
      }
    }

    return {
      available: true,
      repoRoot: normalize(repoRoot),
      branch: branch || undefined,
      detached,
      hasRemote: Boolean(remoteRes.stdout.trim()),
      upstream: upstreamRes.stdout.trim() || undefined,
      ahead,
      behind,
      hasHead: headLogRes.hasHead,
      lastCommitSubject: headLogRes.subject || undefined,
      entries,
    };
  } catch (e: unknown) {
    return {
      available: false,
      entries: [],
      message: formatGitError(e, String(e)),
    };
  }
}
