import type {
  GitActionResult,
  GitBranchInfo,
  GitBranchesResult,
} from '../../shared/git.js';
import {
  currentLocalBranchOf,
  defaultRemoteOf,
  enqueueRepoOp,
  execGit,
  formatGitError,
  formatRemoteError,
  repoRootFor,
  upstreamOf,
} from './core.js';

/** 列出本地与远程分支 */
export async function gitBranches(
  roots: string[],
): Promise<GitBranchesResult> {
  if (!roots.length) {
    return { available: false, branches: [], message: '还没有打开文件夹' };
  }
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) {
    return {
      available: false,
      branches: [],
      message: '当前工作区不是 git 仓库',
    };
  }
  try {
    const { stdout } = await execGit(
      repoRoot,
      [
        'for-each-ref',
        '--sort=-committerdate',
        '--format=%(HEAD)%1f%(refname:short)%1f%(refname)%1f%(upstream:short)%1f%(upstream:track,nobracket)%1f%(subject)',
        'refs/heads',
        'refs/remotes',
      ],
      { timeout: 10_000 },
    );

    const branches: GitBranchInfo[] = [];
    let current: string | undefined;

    for (const rawLine of stdout.split(/\r?\n/)) {
      if (!rawLine) continue;
      const [
        head = '',
        name = '',
        fullRef = '',
        upstream = '',
        track = '',
        subject = '',
      ] = rawLine.split('\x1f');
      if (!name || fullRef.endsWith('/HEAD')) continue;
      const isCurrent = head.trim() === '*';
      const isRemote = fullRef.startsWith('refs/remotes/');
      if (isCurrent) current = name;
      branches.push({
        name,
        current: isCurrent,
        remote: isRemote,
        upstream: upstream || undefined,
        track: track || undefined,
        subject: subject || undefined,
      });
    }

    branches.sort((a, b) => {
      if (a.current !== b.current) return a.current ? -1 : 1;
      if (a.remote !== b.remote) return a.remote ? 1 : -1;
      return 0;
    });

    if (!current) {
      current = (await currentLocalBranchOf(repoRoot)) ?? undefined;
    }

    return { available: true, current, branches };
  } catch (e: unknown) {
    return {
      available: false,
      branches: [],
      message: formatGitError(e, '读取分支列表失败'),
    };
  }
}

/** 切换分支（若选择远程分支，优先切到同名本地分支或创建跟踪分支） */
export async function gitCheckoutBranch(
  roots: string[],
  input: { name: string; remote?: boolean },
): Promise<GitActionResult> {
  const name = String(input.name ?? '').trim();
  if (!name || name.startsWith('-')) {
    return { ok: false, message: '无效的分支名' };
  }
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { ok: false, message: '当前工作区不是 git 仓库' };

  return enqueueRepoOp(repoRoot, async () => {
    try {
      let targetLabel = name;
      if (input.remote) {
        const slash = name.indexOf('/');
        const localName = slash > 0 ? name.slice(slash + 1) : name;
        if (!localName || localName.startsWith('-')) {
          return { ok: false, message: '无效的远程分支名' };
        }
        let localExists = false;
        try {
          await execGit(
            repoRoot,
            ['show-ref', '--verify', '--quiet', `refs/heads/${localName}`],
            { timeout: 5_000 },
          );
          localExists = true;
        } catch {
          localExists = false;
        }

        if (localExists) {
          await execGit(repoRoot, ['checkout', localName], { timeout: 30_000 });
        } else {
          await execGit(repoRoot, ['checkout', '--track', name], {
            timeout: 30_000,
          });
        }
        targetLabel = localName;
      } else {
        await execGit(repoRoot, ['checkout', name], { timeout: 30_000 });
      }
      return { ok: true, message: `已切换到分支 ${targetLabel}` };
    } catch (e: unknown) {
      return { ok: false, message: formatGitError(e, '切换分支失败') };
    }
  });
}

/** 创建分支（默认立即切换） */
export async function gitCreateBranch(
  roots: string[],
  input: { name: string; checkout?: boolean; startPoint?: string },
): Promise<GitActionResult> {
  const name = String(input.name ?? '').trim();
  if (!name || name.startsWith('-')) {
    return { ok: false, message: '请输入有效的分支名' };
  }
  const startPoint = input.startPoint ? String(input.startPoint).trim() : '';
  if (startPoint.startsWith('-')) {
    return { ok: false, message: '无效的起点引用' };
  }
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { ok: false, message: '当前工作区不是 git 仓库' };

  return enqueueRepoOp(repoRoot, async () => {
    try {
      await execGit(repoRoot, ['check-ref-format', '--branch', name], {
        timeout: 5_000,
      });
    } catch {
      return {
        ok: false,
        message: '分支名不合法，请避免空格或特殊字符',
      };
    }

    try {
      const checkout = input.checkout !== false;
      const args = checkout
        ? ['checkout', '-b', name]
        : ['branch', name];
      if (startPoint) args.push(startPoint);
      await execGit(repoRoot, args, { timeout: 30_000 });
      return {
        ok: true,
        message: checkout ? `已创建并切换到分支 ${name}` : `已创建分支 ${name}`,
      };
    } catch (e: unknown) {
      return { ok: false, message: formatGitError(e, '创建分支失败') };
    }
  });
}

/** 抓取所有远程分支更新并清理已删除远程分支引用 */
export async function gitFetch(roots: string[]): Promise<GitActionResult> {
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { ok: false, message: '当前工作区不是 git 仓库' };
  return enqueueRepoOp(repoRoot, async () => {
    const remote = await defaultRemoteOf(repoRoot);
    if (!remote) return { ok: false, message: '当前仓库未配置远程仓库' };
    try {
      await execGit(repoRoot, ['fetch', '--all', '--prune'], {
        timeout: 60_000,
      });
      return { ok: true, message: '已完成 Fetch' };
    } catch (e: unknown) {
      return { ok: false, message: formatRemoteError(e, 'Fetch 失败') };
    }
  });
}

/** 拉取当前上游分支更新 */
export async function gitPull(roots: string[]): Promise<GitActionResult> {
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { ok: false, message: '当前工作区不是 git 仓库' };
  return enqueueRepoOp(repoRoot, async () => {
    const upstream = await upstreamOf(repoRoot);
    if (!upstream) {
      return {
        ok: false,
        message: '当前分支未关联远程上游分支，请先推送发布或设置上游分支',
      };
    }
    try {
      await execGit(repoRoot, ['pull'], { timeout: 60_000 });
      return { ok: true, message: '拉取完成' };
    } catch (e: unknown) {
      return { ok: false, message: formatRemoteError(e, 'Pull 失败') };
    }
  });
}

async function pushOrPublish(repoRoot: string): Promise<GitActionResult> {
  const upstream = await upstreamOf(repoRoot);
  if (upstream) {
    try {
      await execGit(repoRoot, ['push'], { timeout: 60_000 });
      return { ok: true, message: '已推送到远端' };
    } catch (e: unknown) {
      return { ok: false, message: formatRemoteError(e, 'Push 失败') };
    }
  }

  const branch = await currentLocalBranchOf(repoRoot);
  if (!branch) {
    return { ok: false, message: '处于游离 HEAD 状态，无法推送分支' };
  }
  const remote = await defaultRemoteOf(repoRoot);
  if (!remote) {
    return { ok: false, message: '当前仓库未配置远程仓库' };
  }
  try {
    await execGit(repoRoot, ['push', '-u', remote, branch], {
      timeout: 60_000,
    });
    return { ok: true, message: `已发布分支 ${branch} 到 ${remote}` };
  } catch (e: unknown) {
    return { ok: false, message: formatRemoteError(e, '发布分支失败') };
  }
}

/** 推送到远程（未关联上游时自动 push -u 发布当前分支） */
export async function gitPush(roots: string[]): Promise<GitActionResult> {
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { ok: false, message: '当前工作区不是 git 仓库' };
  return enqueueRepoOp(repoRoot, () => pushOrPublish(repoRoot));
}

/** 同步远程（已关联上游时先 pull 再 push；未关联时直接发布当前分支） */
export async function gitSync(roots: string[]): Promise<GitActionResult> {
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { ok: false, message: '当前工作区不是 git 仓库' };
  return enqueueRepoOp(repoRoot, async () => {
    const upstream = await upstreamOf(repoRoot);
    if (!upstream) {
      return pushOrPublish(repoRoot);
    }
    try {
      await execGit(repoRoot, ['pull'], { timeout: 60_000 });
    } catch (e: unknown) {
      return { ok: false, message: formatRemoteError(e, '同步拉取失败') };
    }
    try {
      await execGit(repoRoot, ['push'], { timeout: 60_000 });
      return { ok: true, message: '同步完成' };
    } catch (e: unknown) {
      return { ok: false, message: formatRemoteError(e, '同步推送失败') };
    }
  });
}
