import { existsSync, readFileSync, statSync } from 'fs';
import { relative, resolve } from 'path';
import type {
  GitDiffResult,
  GitDiffScope,
  GitFileDiffContent,
  GitFileHeadResult,
} from '../../shared/git.js';
import {
  MAX_PATCH_CHARS,
  MAX_UNTRACKED_FILE_BYTES,
  execGit,
  formatGitError,
  gitShowText,
  inside,
  normalize,
  readWorktreeText,
  repoRootFor,
  toWorkspacePath,
  validatePaths,
  workspacePathToAbs,
} from './core.js';
import { gitStatus } from './status.js';

function addedFilePatch(repoRoot: string, gitPath: string): string {
  const abs = resolve(repoRoot, gitPath);
  if (!existsSync(abs)) return `（文件不存在：${gitPath}）`;
  try {
    if (statSync(abs).size > MAX_UNTRACKED_FILE_BYTES) {
      return `（文件过大（>512KB），不显示 diff：${gitPath}）`;
    }
  } catch {
    return `（无法读取文件：${gitPath}）`;
  }
  let text: string;
  try {
    text = readFileSync(abs, 'utf8');
  } catch {
    return `（无法读取文件：${gitPath}）`;
  }
  if (text.includes('\0')) return `（二进制文件，无法显示 diff：${gitPath}）`;
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return [
    `diff --git a/${gitPath} b/${gitPath}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${gitPath}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
  ].join('\n');
}

/** 读取单个文件的 diff（staged = 暂存区 vs HEAD；untracked = 全文按新增显示） */
export async function gitDiff(
  roots: string[],
  input: { gitPath: string; staged?: boolean; untracked?: boolean },
): Promise<GitDiffResult> {
  const gitPath = normalize(String(input.gitPath ?? ''));
  if (!gitPath) return { patch: '', message: '缺少文件路径' };
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { patch: '', message: '当前工作区不是 git 仓库' };
  if (input.untracked) {
    const abs = resolve(repoRoot, gitPath);
    if (!roots.some((root) => inside(root, abs))) {
      return { patch: '', message: `路径不在工作区内：${gitPath}` };
    }
    const patch = addedFilePatch(repoRoot, gitPath);
    return {
      patch:
        patch.length > MAX_PATCH_CHARS
          ? `${patch.slice(0, MAX_PATCH_CHARS)}\n…（diff 过长，已截断）`
          : patch,
    };
  }
  try {
    const args = ['diff'];
    if (input.staged) args.push('--cached');
    args.push('--', gitPath);
    const { stdout } = await execGit(repoRoot, args, {
      maxBuffer: 10 * 1024 * 1024,
    });
    const patch =
      stdout.length > MAX_PATCH_CHARS
        ? `${stdout.slice(0, MAX_PATCH_CHARS)}\n…（diff 过长，已截断）`
        : stdout;
    return { patch };
  } catch (e: unknown) {
    return { patch: '', message: formatGitError(e, String(e)) };
  }
}

/** 读取指定 scope 的双侧原文，供 Monaco DiffEditor 对比与就地编辑 */
export async function gitDiffContent(
  roots: string[],
  input: { gitPath: string; origPath?: string; scope: GitDiffScope },
): Promise<GitFileDiffContent> {
  const rawGitPath = normalize(String(input.gitPath ?? ''));
  const scope: GitDiffScope = input.scope ?? 'worktree';
  const emptyBase: GitFileDiffContent = {
    gitPath: rawGitPath,
    path: rawGitPath,
    origPath: input.origPath ? normalize(input.origPath) : undefined,
    scope,
    original: '',
    modified: '',
    originalLabel: '',
    modifiedLabel: '',
    editable: false,
  };

  if (!rawGitPath) return { ...emptyBase, message: '缺少文件路径' };
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { ...emptyBase, message: '当前工作区不是 git 仓库' };

  let gitPath: string;
  let origPath: string | undefined;
  try {
    [gitPath] = validatePaths(repoRoot, roots, [rawGitPath]);
    if (input.origPath) {
      [origPath] = validatePaths(repoRoot, roots, [input.origPath]);
    }
  } catch (e: unknown) {
    return { ...emptyBase, message: formatGitError(e, String(e)) };
  }

  const wsPath = toWorkspacePath(repoRoot, gitPath, roots);
  const abs = resolve(repoRoot, gitPath);

  if (scope === 'staged') {
    const headPath = origPath || gitPath;
    const [left, right] = await Promise.all([
      gitShowText(repoRoot, `HEAD:${headPath}`),
      gitShowText(repoRoot, `:0:${gitPath}`),
    ]);
    const originalLabel = left.exists
      ? origPath
        ? `HEAD (${origPath})`
        : 'HEAD'
      : '空（新增文件）';
    const modifiedLabel = right.exists ? '暂存区 (Index)' : '暂存区（已删除）';

    if (left.binary || right.binary) {
      return {
        gitPath,
        path: wsPath,
        origPath,
        scope,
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
        scope,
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
      scope,
      original: left.text,
      modified: right.text,
      originalLabel,
      modifiedLabel,
      editable: false,
    };
  }

  if (scope === 'conflicted') {
    let left = await gitShowText(repoRoot, `:1:${gitPath}`);
    let originalLabel = 'Base';
    if (!left.exists) {
      left = await gitShowText(repoRoot, `HEAD:${gitPath}`);
      originalLabel = left.exists ? 'HEAD' : '空';
    }
    const right = readWorktreeText(abs);
    const modifiedLabel = right.exists
      ? '工作区（含冲突标记）'
      : '工作区（已删除）';

    if (left.binary || right.binary) {
      return {
        gitPath,
        path: wsPath,
        origPath,
        scope,
        original: '',
        modified: '',
        originalLabel,
        modifiedLabel,
        editable: false,
        message: '二进制冲突文件不支持文本差异预览',
      };
    }
    if (left.tooLarge || right.tooLarge) {
      return {
        gitPath,
        path: wsPath,
        origPath,
        scope,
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
      scope,
      original: left.text,
      modified: right.text,
      originalLabel,
      modifiedLabel,
      editable: right.exists,
    };
  }

  // scope === 'worktree'
  const left = await gitShowText(repoRoot, `:0:${gitPath}`);
  const right = readWorktreeText(abs);
  const originalLabel = left.exists ? '暂存区 / HEAD' : '空（未跟踪文件）';
  const modifiedLabel = right.exists ? '工作区' : '工作区（已删除）';

  if (left.binary || right.binary) {
    return {
      gitPath,
      path: wsPath,
      origPath,
      scope,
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
      scope,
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
    scope,
    original: left.text,
    modified: right.text,
    originalLabel,
    modifiedLabel,
    editable: right.exists,
  };
}

/** 读取某个工作区文件在 HEAD 的原始内容（用于 CodeEditor 左侧 Gutter 变更条对比） */
export async function gitFileHead(
  roots: string[],
  workspacePath: string,
): Promise<GitFileHeadResult> {
  if (!roots.length || !workspacePath) {
    return { available: false, tracked: false };
  }
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) return { available: false, tracked: false };
  const abs = workspacePathToAbs(roots, workspacePath);
  if (!abs || !inside(repoRoot, abs)) {
    return { available: false, tracked: false };
  }
  const gitPath = normalize(relative(repoRoot, abs));
  if (!gitPath || gitPath.startsWith('..')) {
    return { available: false, tracked: false };
  }
  const head = await gitShowText(repoRoot, `HEAD:${gitPath}`);
  if (head.binary || head.tooLarge) {
    return { available: false, tracked: false };
  }
  if (!head.exists) {
    return { available: true, tracked: false };
  }
  return { available: true, tracked: true, content: head.text };
}

/** 汇总当前 Git 分支、工作区文件状态与统一 Diff，供聊天区 `@git` 上下文引用 */
export async function gitContextSummary(
  roots: string[],
): Promise<{ ok: boolean; summary: string }> {
  if (!roots.length) {
    return { ok: false, summary: '尚未打开工作区文件夹。' };
  }
  const repoRoot = await repoRootFor(roots);
  if (!repoRoot) {
    return { ok: false, summary: '当前工作区不是 Git 仓库。' };
  }

  try {
    const [statusRes, stagedRes, unstagedRes] = await Promise.all([
      gitStatus(roots),
      execGit(repoRoot, ['diff', '--cached', '--no-color'], {
        maxBuffer: 5 * 1024 * 1024,
      }).catch(() => ({ stdout: '' })),
      execGit(repoRoot, ['diff', '--no-color'], {
        maxBuffer: 5 * 1024 * 1024,
      }).catch(() => ({ stdout: '' })),
    ]);

    const branchLine = statusRes.branch
      ? `当前分支：${statusRes.branch}${
          statusRes.ahead || statusRes.behind
            ? `（ahead ${statusRes.ahead}, behind ${statusRes.behind}）`
            : ''
        }`
      : '当前分支：（未知）';

    const fileLines = statusRes.entries.slice(0, 80).map((e) => {
      const scopeLabel = e.untracked
        ? '未跟踪'
        : e.staged && e.unstaged
          ? '已暂存 + 工作区'
          : e.staged
            ? '已暂存'
            : '未暂存';
      return `- [${e.kind}] ${e.gitPath}（${scopeLabel}）`;
    });
    if (statusRes.entries.length > 80) {
      fileLines.push(`- …其余 ${statusRes.entries.length - 80} 个文件已省略`);
    }

    const parts: string[] = [branchLine];
    if (fileLines.length) {
      parts.push(`变更文件（${statusRes.entries.length} 个）：\n${fileLines.join('\n')}`);
    } else {
      parts.push('当前工作区干净，没有未提交改动。');
    }

    const MAX_TOTAL_CHARS = 12_000;
    const used = parts.join('\n\n').length;
    let remaining = Math.max(1500, MAX_TOTAL_CHARS - used);

    const stagedText = stagedRes.stdout.trim();
    if (stagedText && remaining > 200) {
      const slice =
        stagedText.length > remaining
          ? `${stagedText.slice(0, remaining)}\n…（暂存区 diff 已截断）`
          : stagedText;
      parts.push(`暂存区 Diff (git diff --cached)：\n${slice}`);
      remaining -= slice.length;
    }

    const unstagedText = unstagedRes.stdout.trim();
    if (unstagedText && remaining > 200) {
      const slice =
        unstagedText.length > remaining
          ? `${unstagedText.slice(0, remaining)}\n…（工作区 diff 已截断）`
          : unstagedText;
      parts.push(`工作区 Diff (git diff)：\n${slice}`);
    }

    return { ok: true, summary: parts.join('\n\n') };
  } catch (e: unknown) {
    return {
      ok: false,
      summary: formatGitError(e, '获取 Git 上下文失败'),
    };
  }
}
