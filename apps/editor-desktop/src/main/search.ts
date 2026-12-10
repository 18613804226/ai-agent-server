import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from 'fs';
import { basename, isAbsolute, join, resolve, sep } from 'path';
import type {
  WorkspaceReplaceOptions,
  WorkspaceReplaceResult,
  WorkspaceSearchFileResult,
  WorkspaceSearchMatch,
  WorkspaceSearchOptions,
  WorkspaceSearchResult,
} from '../shared/search.js';

const IGNORE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.turbo',
  'out',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  '.cache',
]);

const MAX_FILE_BYTES = 1_048_576; // 1 MB
const BINARY_SAMPLE_BYTES = 4096;
const DEFAULT_MAX_MATCHES = 2000;
const DEFAULT_MAX_FILES = 500;
const PREVIEW_MAX_LEN = 240;

interface SearchRoot {
  name: string;
  path: string;
}

function normalizeSearchRoots(roots: string[]): SearchRoot[] {
  return roots.map((r) => {
    const abs = resolve(r);
    return { name: basename(abs), path: abs };
  });
}

function isInsideRoot(rootAbs: string, abs: string): boolean {
  const normRoot = process.platform === 'win32' ? rootAbs.toLowerCase() : rootAbs;
  const normAbs = process.platform === 'win32' ? abs.toLowerCase() : abs;
  return normAbs === normRoot || normAbs.startsWith(normRoot + sep);
}

function resolveSearchPath(roots: SearchRoot[], relPath: string): string {
  const normalized = String(relPath ?? '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  if (!normalized) throw new Error('文件路径不能为空');
  const [first, ...rest] = normalized.split('/');
  const byName = roots.find((r) => r.name === first);
  if (byName) {
    const abs = resolve(byName.path, rest.join('/'));
    if (isInsideRoot(byName.path, abs)) return abs;
    throw new Error(`路径越界：${relPath}`);
  }
  if (isAbsolute(normalized)) {
    const abs = resolve(normalized);
    if (roots.some((r) => isInsideRoot(r.path, abs))) return abs;
    throw new Error(`路径越界：${relPath}`);
  }
  for (const r of roots) {
    const abs = resolve(r.path, normalized);
    if (isInsideRoot(r.path, abs) && existsSync(abs)) return abs;
  }
  throw new Error(`文件不存在：${relPath}`);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compileSearchRegex(
  opts: WorkspaceSearchOptions,
  global = true,
): RegExp | null {
  const raw = opts.query ?? '';
  if (!raw) return null;
  let source = opts.useRegex ? raw : escapeRegExp(raw);
  if (opts.wholeWord) {
    source = `\\b(?:${source})\\b`;
  }
  const flags = `${global ? 'g' : ''}${opts.caseSensitive ? '' : 'i'}`;
  try {
    return new RegExp(source, flags);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`正则表达式无效：${msg}`);
  }
}

function parseFilterMatchers(raw?: string): RegExp[] {
  if (!raw || !raw.trim()) return [];
  const tokens = raw
    .split(/[,;\n]/)
    .map((t) => t.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, ''))
    .filter(Boolean);

  return tokens.map((token) => {
    const hasGlob = /[*?]/.test(token);
    const hasSlash = token.includes('/');
    if (!hasGlob && !hasSlash) {
      return new RegExp(escapeRegExp(token), 'i');
    }
    let pattern = '';
    for (let i = 0; i < token.length; i++) {
      const ch = token[i];
      if (ch === '*') {
        if (token[i + 1] === '*') {
          if (token[i + 2] === '/') {
            pattern += '(?:.*/)?';
            i += 2;
          } else {
            pattern += '.*';
            i += 1;
          }
        } else {
          pattern += '[^/]*';
        }
      } else if (ch === '?') {
        pattern += '[^/]';
      } else {
        pattern += escapeRegExp(ch);
      }
    }
    const prefix = hasSlash ? '^' : '(?:^|/)';
    return new RegExp(`${prefix}${pattern}$`, 'i');
  });
}

function matchesPathFilters(
  relPath: string,
  includes: RegExp[],
  excludes: RegExp[],
): boolean {
  if (excludes.some((re) => re.test(relPath))) return false;
  if (includes.length > 0 && !includes.some((re) => re.test(relPath))) {
    return false;
  }
  return true;
}

function isBinaryFile(absPath: string): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(absPath, 'r');
    const buf = Buffer.allocUnsafe(BINARY_SAMPLE_BYTES);
    const read = readSync(fd, buf, 0, BINARY_SAMPLE_BYTES, 0);
    for (let i = 0; i < read; i++) {
      if (buf[i] === 0) return true;
    }
    return false;
  } catch {
    return true;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* 忽略关闭异常 */
      }
    }
  }
}

function formatLinePreview(
  rawLine: string,
  col0: number,
  matchLen: number,
): { lineText: string; matchStart: number; matchEnd: number } {
  const leadingMatch = rawLine.match(/^[ \t]*/);
  const leadingTrim = leadingMatch ? leadingMatch[0].length : 0;
  const trimmed = rawLine.slice(leadingTrim);
  const relStart = Math.max(0, col0 - leadingTrim);
  const relEnd = Math.min(trimmed.length, relStart + matchLen);

  if (trimmed.length <= PREVIEW_MAX_LEN) {
    return {
      lineText: trimmed,
      matchStart: relStart,
      matchEnd: relEnd,
    };
  }

  const contextBefore = 60;
  const start = Math.max(0, relStart - contextBefore);
  const end = Math.min(trimmed.length, start + PREVIEW_MAX_LEN);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < trimmed.length ? '…' : '';
  const lineText = `${prefix}${trimmed.slice(start, end)}${suffix}`;
  const shift = prefix.length - start;
  return {
    lineText,
    matchStart: Math.max(prefix.length, relStart + shift),
    matchEnd: Math.min(lineText.length - suffix.length, relEnd + shift),
  };
}

function walkWorkspaceFiles(
  roots: SearchRoot[],
  includes: RegExp[],
  excludes: RegExp[],
): Array<{ relPath: string; absPath: string }> {
  const out: Array<{ relPath: string; absPath: string }> = [];

  const visit = (dirAbs: string, relPrefix: string) => {
    let entries;
    try {
      entries = readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORE_DIRS.has(entry.name)) continue;
        const childAbs = join(dirAbs, entry.name);
        const childRel = `${relPrefix}/${entry.name}`;
        visit(childAbs, childRel);
      } else if (entry.isFile()) {
        const relPath = `${relPrefix}/${entry.name}`;
        if (!matchesPathFilters(relPath, includes, excludes)) continue;
        const absPath = join(dirAbs, entry.name);
        out.push({ relPath, absPath });
      }
    }
  };

  for (const root of roots) {
    if (!existsSync(root.path)) continue;
    visit(root.path, root.name);
  }
  return out;
}

/** 在工作区内搜索文本（忽略二进制与大文件） */
export function searchWorkspace(
  rootsInput: string[],
  opts: WorkspaceSearchOptions,
): WorkspaceSearchResult {
  const startAt = performance.now();
  const regex = compileSearchRegex(opts, true);
  if (!regex || !rootsInput.length) {
    return {
      files: [],
      totalMatches: 0,
      totalFiles: 0,
      truncated: false,
      durationMs: Math.max(0, Math.round(performance.now() - startAt)),
    };
  }

  const maxMatches = opts.maxMatches ?? DEFAULT_MAX_MATCHES;
  const maxFiles = opts.maxFiles ?? DEFAULT_MAX_FILES;
  const roots = normalizeSearchRoots(rootsInput);
  const includes = parseFilterMatchers(opts.include);
  const excludes = parseFilterMatchers(opts.exclude);
  const candidates = walkWorkspaceFiles(roots, includes, excludes);

  const files: WorkspaceSearchFileResult[] = [];
  let totalMatches = 0;
  let truncated = false;

  for (const item of candidates) {
    if (files.length >= maxFiles || totalMatches >= maxMatches) {
      truncated = true;
      break;
    }
    let st;
    try {
      st = statSync(item.absPath);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size === 0 || st.size > MAX_FILE_BYTES) continue;
    if (isBinaryFile(item.absPath)) continue;

    let content: string;
    try {
      content = readFileSync(item.absPath, 'utf8');
    } catch {
      continue;
    }

    const lines = content.split('\n');
    const matches: WorkspaceSearchMatch[] = [];

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i].endsWith('\r')
        ? lines[i].slice(0, -1)
        : lines[i];
      regex.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = regex.exec(rawLine)) !== null) {
        if (m[0].length === 0) {
          regex.lastIndex += 1;
          continue;
        }
        const preview = formatLinePreview(rawLine, m.index, m[0].length);
        matches.push({
          line: i + 1,
          column: m.index + 1,
          length: m[0].length,
          lineText: preview.lineText,
          matchStart: preview.matchStart,
          matchEnd: preview.matchEnd,
        });
        totalMatches += 1;
        if (totalMatches >= maxMatches) {
          truncated = true;
          break;
        }
      }
      if (truncated) break;
    }

    if (matches.length > 0) {
      files.push({ path: item.relPath, matches });
    }
  }

  return {
    files,
    totalMatches,
    totalFiles: files.length,
    truncated,
    durationMs: Math.max(0, Math.round(performance.now() - startAt)),
  };
}

function replaceInSingleFile(
  absPath: string,
  regex: RegExp,
  useRegex: boolean,
  replacement: string,
): number {
  let content: string;
  try {
    const st = statSync(absPath);
    if (!st.isFile() || st.size === 0 || st.size > MAX_FILE_BYTES) return 0;
    if (isBinaryFile(absPath)) return 0;
    content = readFileSync(absPath, 'utf8');
  } catch {
    return 0;
  }

  // 按换行符切分并保留原始 CRLF/LF 分隔符
  const parts = content.split(/(\r?\n)/);
  let replacedCount = 0;

  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i];
    if (!line) continue;
    regex.lastIndex = 0;
    let lineCount = 0;
    const nextLine = line.replace(regex, (...args) => {
      const fullMatch = args[0] as string;
      if (fullMatch.length === 0) return fullMatch;
      lineCount += 1;
      if (!useRegex) return replacement;
      const single = new RegExp(regex.source, regex.flags.replace('g', ''));
      return fullMatch.replace(single, replacement);
    });
    if (lineCount > 0) {
      parts[i] = nextLine;
      replacedCount += lineCount;
    }
  }

  if (replacedCount > 0) {
    writeFileSync(absPath, parts.join(''), 'utf8');
  }
  return replacedCount;
}

/** 在工作区内替换（支持单条命中、指定文件集合或全工作区） */
export function replaceInWorkspace(
  rootsInput: string[],
  opts: WorkspaceReplaceOptions,
): WorkspaceReplaceResult {
  const regex = compileSearchRegex(opts, true);
  if (!regex || !rootsInput.length) {
    return { replacedCount: 0, modifiedPaths: [] };
  }

  const roots = normalizeSearchRoots(rootsInput);
  const useRegex = Boolean(opts.useRegex);
  const replacement = opts.replacement ?? '';

  if (opts.target) {
    const { path: relPath, line, column, length } = opts.target;
    const absPath = resolveSearchPath(roots, relPath);
    const st = statSync(absPath);
    if (!st.isFile() || st.size > MAX_FILE_BYTES || isBinaryFile(absPath)) {
      return { replacedCount: 0, modifiedPaths: [] };
    }
    const content = readFileSync(absPath, 'utf8');
    const parts = content.split(/(\r?\n)/);
    const lineIdx = (line - 1) * 2;
    if (lineIdx < 0 || lineIdx >= parts.length) {
      return { replacedCount: 0, modifiedPaths: [] };
    }
    const rawLine = parts[lineIdx];
    const start0 = Math.max(0, column - 1);
    const slice = rawLine.slice(start0, start0 + length);
    const singleRegex = compileSearchRegex(opts, false);
    if (!singleRegex || !singleRegex.test(slice)) {
      return { replacedCount: 0, modifiedPaths: [] };
    }
    const replacedSlice = useRegex
      ? slice.replace(singleRegex, replacement)
      : replacement;
    parts[lineIdx] =
      rawLine.slice(0, start0) + replacedSlice + rawLine.slice(start0 + length);
    writeFileSync(absPath, parts.join(''), 'utf8');
    return { replacedCount: 1, modifiedPaths: [relPath] };
  }

  const targets: Array<{ relPath: string; absPath: string }> =
    opts.paths && opts.paths.length > 0
      ? opts.paths.map((relPath) => ({
          relPath,
          absPath: resolveSearchPath(roots, relPath),
        }))
      : walkWorkspaceFiles(
          roots,
          parseFilterMatchers(opts.include),
          parseFilterMatchers(opts.exclude),
        );

  let replacedCount = 0;
  const modifiedPaths: string[] = [];

  for (const item of targets) {
    const count = replaceInSingleFile(
      item.absPath,
      regex,
      useRegex,
      replacement,
    );
    if (count > 0) {
      replacedCount += count;
      modifiedPaths.push(item.relPath);
    }
  }

  return { replacedCount, modifiedPaths };
}
