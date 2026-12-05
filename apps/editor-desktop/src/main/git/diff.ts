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
