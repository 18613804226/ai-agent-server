import { resolve } from 'path';
import type {
  GitChangeKind,
  GitCommitFile,
  GitCommitFilesResult,
  GitCommitInfo,
  GitFileDiffContent,
  GitLogResult,
} from '../../shared/git.js';
import {
  execGit,
  formatGitError,
  gitShowText,
  hasHeadCommit,
  inside,
  normalize,
  repoRootFor,
  toWorkspacePath,
} from './core.js';

function isValidHash(hash: string): boolean {
  return /^[0-9a-f]{4,40}$/i.test(String(hash ?? '').trim());
}

function commitStatusToKind(status: string): GitChangeKind {
  const ch = status[0] ?? 'M';
  if (ch === 'A' || ch === 'C') return 'added';
  if (ch === 'D') return 'deleted';
  if (ch === 'R') return 'renamed';
  return 'modified';
}

/** 读取最近提交历史 */
export async function gitLog(
  roots: string[],
  limit = 30,
): Promise<GitLogResult> {
  if (!roots.length) {
    return { available: false, commits: [], message: '还没有打开文件夹' };
  }
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) {
    return { available: false, commits: [], message: '当前工作区不是 git 仓库' };
  }
  const hasHead = await hasHeadCommit(repoRoot);
  if (!hasHead) {
    return { available: true, commits: [] };
  }
  const clamped = Math.max(1, Math.min(100, Math.floor(Number(limit) || 30)));
  try {
    const { stdout } = await execGit(
      repoRoot,
      [
        'log',
        '-n',
        String(clamped),
        '--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%ai%x1f%ar%x1f%D',
      ],
      { timeout: 10_000 },
    );

    const commits: GitCommitInfo[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      if (!line) continue;
      const [
        hash = '',
        shortHash = '',
        subject = '',
        author = '',
        date = '',
        relativeDate = '',
        refs = '',
      ] = line.split('\x1f');
      if (!hash) continue;
      commits.push({
        hash,
        shortHash,
        subject,
        author,
        date,
        relativeDate,
        refs: refs.trim() || undefined,
      });
    }
    return { available: true, commits };
  } catch (e: unknown) {
    return {
      available: false,
      commits: [],
      message: formatGitError(e, '读取提交历史失败'),
    };
  }
}

/** 读取某个 commit 修改的文件清单 */
export async function gitCommitFiles(
  roots: string[],
  hash: string,
): Promise<GitCommitFilesResult> {
  const cleanHash = String(hash ?? '').trim();
  if (!isValidHash(cleanHash)) {
    return { ok: false, hash: cleanHash, files: [], message: '无效的提交哈希' };
  }
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) {
    return {
      ok: false,
      hash: cleanHash,
      files: [],
      message: '当前工作区不是 git 仓库',
    };
  }
  try {
    const { stdout } = await execGit(repoRoot, [
      'diff-tree',
      '--no-commit-id',
      '--name-status',
      '-r',
      '--root',
      '-M',
      '-z',
      cleanHash,
    ]);

    const tokens = stdout.split('\0');
    const files: GitCommitFile[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const status = tokens[i];
      if (!status) continue;
      if (status.startsWith('R') || status.startsWith('C')) {
        const origPath = normalize(tokens[i + 1] ?? '');
        const gitPath = normalize(tokens[i + 2] ?? '');
        i += 2;
        if (!gitPath) continue;
        files.push({
          status,
          gitPath,
          path: toWorkspacePath(repoRoot, gitPath, roots),
          origPath: origPath || undefined,
          kind: commitStatusToKind(status),
        });
      } else {
        const gitPath = normalize(tokens[i + 1] ?? '');
        i += 1;
        if (!gitPath) continue;
        files.push({
          status,
          gitPath,
          path: toWorkspacePath(repoRoot, gitPath, roots),
          kind: commitStatusToKind(status),
        });
      }
    }
    return { ok: true, hash: cleanHash, files };
  } catch (e: unknown) {
    return {
      ok: false,
      hash: cleanHash,
      files: [],
      message: formatGitError(e, '读取提交改动文件失败'),
    };
  }
}

/** 读取某个 commit 中指定文件的双侧对比内容（hash^ vs hash） */
export async function gitCommitDiffContent(
  roots: string[],
  input: { hash: string; gitPath: string; origPath?: string },
): Promise<GitFileDiffContent> {
  const hash = String(input.hash ?? '').trim();
  const gitPath = normalize(String(input.gitPath ?? '').trim());
  const origPath = input.origPath
    ? normalize(String(input.origPath).trim())
    : undefined;
  const shortHash = hash.slice(0, 7);

  const empty: GitFileDiffContent = {
    gitPath,
    path: gitPath,
    origPath,
    scope: 'commit',
    commitHash: hash,
    original: '',
    modified: '',
    originalLabel: `${shortHash}^`,
    modifiedLabel: shortHash,
    editable: false,
  };

  if (!isValidHash(hash) || !gitPath) {
    return { ...empty, message: '无效的提交或文件路径' };
  }
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) {
    return { ...empty, message: '当前工作区不是 git 仓库' };
  }
  if (!inside(repoRoot, resolve(repoRoot, gitPath))) {
    return { ...empty, message: `路径越界仓库根目录：${gitPath}` };
  }
  if (origPath && !inside(repoRoot, resolve(repoRoot, origPath))) {
    return { ...empty, message: `原路径越界仓库根目录：${origPath}` };
  }

  const wsPath = toWorkspacePath(repoRoot, gitPath, roots);
  const [left, right] = await Promise.all([
    gitShowText(repoRoot, `${hash}^:${origPath || gitPath}`),
    gitShowText(repoRoot, `${hash}:${gitPath}`),
  ]);

  const originalLabel = left.exists
    ? origPath
      ? `${shortHash}^ (${origPath})`
      : `${shortHash}^ (父提交)`
    : '空（新增文件）';
  const modifiedLabel = right.exists ? shortHash : `${shortHash}（已删除）`;

  if (left.binary || right.binary) {
    return {
      gitPath,
      path: wsPath,
      origPath,
      scope: 'commit',
      commitHash: hash,
      original: '',
      modified: '',
      originalLabel,
      modifiedLabel,
      editable: false,
      message: '二进制文件不支持文本差异预览',
    };
  }
  if (left.tooLarge || right.tooLarge) {
    return {
      gitPath,
      path: wsPath,
      origPath,
      scope: 'commit',
      commitHash: hash,
      original: '',
      modified: '',
      originalLabel,
      modifiedLabel,
      editable: false,
      message: '文件过大（>1MB），不加载文本对比',
    };
  }

  return {
    gitPath,
    path: wsPath,
    origPath,
    scope: 'commit',
    commitHash: hash,
    original: left.text,
    modified: right.text,
    originalLabel,
    modifiedLabel,
    editable: false,
  };
}
