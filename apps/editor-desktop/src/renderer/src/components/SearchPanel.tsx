import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { splitPathParts } from '../diff';
import { cleanIpcError } from '../errors';
import { fileIconKind, fileIconLabel } from '../fileIcons';
import type { WorkspaceNode } from '../mode/types';
import type {
  WorkspaceReplaceOptions,
  WorkspaceReplaceResult,
  WorkspaceSearchFileResult,
  WorkspaceSearchMatch,
  WorkspaceSearchOptions,
  WorkspaceSearchResult,
} from '../../../shared/search';

const FALLBACK_MAX_FILES = 300;
const FALLBACK_MAX_MATCHES = 2000;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compileFallbackRegex(
  opts: WorkspaceSearchOptions,
  global = true,
): RegExp | null {
  if (!opts.query) return null;
  let source = opts.useRegex ? opts.query : escapeRegExp(opts.query);
  if (opts.wholeWord) source = `\\b(?:${source})\\b`;
  const flags = `${global ? 'g' : ''}${opts.caseSensitive ? '' : 'i'}`;
  try {
    return new RegExp(source, flags);
  } catch (e: unknown) {
    throw new Error(
      `正则表达式无效：${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

function parseFilterRegexes(raw?: string): RegExp[] {
  if (!raw?.trim()) return [];
  return raw
    .split(/[,;\n]/)
    .map((t) => t.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, ''))
    .filter(Boolean)
    .map((token) => {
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
      return new RegExp(`${hasSlash ? '^' : '(?:^|/)'}${pattern}$`, 'i');
    });
}

function flattenNodePaths(nodes: WorkspaceNode[]): string[] {
  const paths: string[] = [];
  const walk = (list: WorkspaceNode[]) => {
    for (const n of list) {
      if (n.type === 'file') paths.push(n.path);
      else if (n.children) walk(n.children);
    }
  };
  walk(nodes);
  return paths;
}

function makePreview(rawLine: string, col0: number, matchLen: number) {
  const leadingMatch = rawLine.match(/^[ \t]*/);
  const leadingTrim = leadingMatch ? leadingMatch[0].length : 0;
  const trimmed = rawLine.slice(leadingTrim);
  const relStart = Math.max(0, col0 - leadingTrim);
  const relEnd = Math.min(trimmed.length, relStart + matchLen);
  if (trimmed.length <= 240) {
    return { lineText: trimmed, matchStart: relStart, matchEnd: relEnd };
  }
  const start = Math.max(0, relStart - 60);
  const end = Math.min(trimmed.length, start + 240);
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

/** 未重启 Electron 主进程时的热更新兜底搜索 */
async function fallbackSearchWorkspace(
  nodes: WorkspaceNode[],
  opts: WorkspaceSearchOptions,
): Promise<WorkspaceSearchResult> {
  const startAt = performance.now();
  const regex = compileFallbackRegex(opts, true);
  if (!regex) {
    return {
      files: [],
      totalMatches: 0,
      totalFiles: 0,
      truncated: false,
      durationMs: 0,
    };
  }
  const includes = parseFilterRegexes(opts.include);
  const excludes = parseFilterRegexes(opts.exclude);
  const candidates = flattenNodePaths(nodes).filter((p) => {
    if (excludes.some((r) => r.test(p))) return false;
    if (includes.length > 0 && !includes.some((r) => r.test(p))) return false;
    return true;
  });

  const files: WorkspaceSearchFileResult[] = [];
  let totalMatches = 0;
  let truncated = false;
  let scanned = 0;

  for (const path of candidates) {
    if (scanned >= FALLBACK_MAX_FILES || totalMatches >= FALLBACK_MAX_MATCHES) {
      truncated = true;
      break;
    }
    scanned += 1;
    let content: string;
    try {
      const res = await window.electron.workspace.read(path);
      content = res.content;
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
        const preview = makePreview(rawLine, m.index, m[0].length);
        matches.push({
          line: i + 1,
          column: m.index + 1,
          length: m[0].length,
          lineText: preview.lineText,
          matchStart: preview.matchStart,
          matchEnd: preview.matchEnd,
        });
        totalMatches += 1;
        if (totalMatches >= FALLBACK_MAX_MATCHES) {
          truncated = true;
          break;
        }
      }
      if (truncated) break;
    }
    if (matches.length > 0) files.push({ path, matches });
  }

  return {
    files,
    totalMatches,
    totalFiles: files.length,
    truncated,
    durationMs: Math.max(0, Math.round(performance.now() - startAt)),
  };
}

/** 未重启 Electron 主进程时的热更新兜底替换 */
async function fallbackReplaceWorkspace(
  nodes: WorkspaceNode[],
  opts: WorkspaceReplaceOptions,
): Promise<WorkspaceReplaceResult> {
  const regex = compileFallbackRegex(opts, true);
  if (!regex) return { replacedCount: 0, modifiedPaths: [] };
  const useRegex = Boolean(opts.useRegex);
  const replacement = opts.replacement ?? '';

  if (opts.target) {
    const { path, line, column, length } = opts.target;
    const { content } = await window.electron.workspace.read(path);
    const parts = content.split(/(\r?\n)/);
    const lineIdx = (line - 1) * 2;
    if (lineIdx < 0 || lineIdx >= parts.length) {
      return { replacedCount: 0, modifiedPaths: [] };
    }
    const rawLine = parts[lineIdx];
    const start0 = Math.max(0, column - 1);
    const slice = rawLine.slice(start0, start0 + length);
    const single = compileFallbackRegex(opts, false);
    if (!single || !single.test(slice)) {
      return { replacedCount: 0, modifiedPaths: [] };
    }
    const nextSlice = useRegex ? slice.replace(single, replacement) : replacement;
    parts[lineIdx] =
      rawLine.slice(0, start0) + nextSlice + rawLine.slice(start0 + length);
    await window.electron.workspace.write(path, parts.join(''));
    return { replacedCount: 1, modifiedPaths: [path] };
  }

  const includes = parseFilterRegexes(opts.include);
  const excludes = parseFilterRegexes(opts.exclude);
  const targetPaths =
    opts.paths && opts.paths.length > 0
      ? opts.paths
      : flattenNodePaths(nodes)
          .filter((p) => {
            if (excludes.some((r) => r.test(p))) return false;
            if (includes.length > 0 && !includes.some((r) => r.test(p))) {
              return false;
            }
            return true;
          })
          .slice(0, FALLBACK_MAX_FILES);

  let replacedCount = 0;
  const modifiedPaths: string[] = [];

  for (const path of targetPaths) {
    let content: string;
    try {
      const res = await window.electron.workspace.read(path);
      content = res.content;
    } catch {
      continue;
    }
    const parts = content.split(/(\r?\n)/);
    let fileCount = 0;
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
        fileCount += lineCount;
      }
    }
    if (fileCount > 0) {
      await window.electron.workspace.write(path, parts.join(''));
      replacedCount += fileCount;
      modifiedPaths.push(path);
    }
  }

  return { replacedCount, modifiedPaths };
}

function isMissingSearchIpc(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  return /No handler registered for 'workspace:(?:search|replace)'/i.test(raw);
}

function DefaultFileIcon() {
  return (
    <svg
      className="file-icon"
      viewBox="0 0 16 16"
      width="14"
      height="14"
      aria-hidden="true"
    >
      <path
        d="M4 1.5h5L12.5 5v9.5H4z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path
        d="M9 1.5V5h3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
      />
    </svg>
  );
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      className={`chevron${open ? ' open' : ''}`}
      viewBox="0 0 16 16"
      width="12"
      height="12"
      aria-hidden="true"
    >
      <path
        d="m6 3.5 4.5 4.5L6 12.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M13.5 3.5a6 6 0 1 0 1.7 4.3" />
      <path d="M14.5 2.5v3h-3" />
    </svg>
  );
}

function CollapseAllIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {collapsed ? (
        <>
          <path d="M3 4.5h10M3 11.5h10" />
          <path d="m6 7 2-1.8L10 7M6 9l2 1.8L10 9" />
        </>
      ) : (
        <>
          <path d="M3 3h10M3 13h10" />
          <path d="m6 5.5 2 1.8 2-1.8M6 10.5l2-1.8 2 1.8" />
        </>
      )}
    </svg>
  );
}

function ClearIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 4.5h10M6 4.5V3h4v1.5M5 4.5v8a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-8" />
    </svg>
  );
}

function ReplaceActionIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 5.5h8l-2-2M13.5 10.5h-8l2 2" />
    </svg>
  );
}

interface SearchPanelProps {
  enabled: boolean;
  nodes: WorkspaceNode[];
  focusToken: number;
  initialQuery?: string;
  openReplaceToken: number;
  onOpenMatch: (
    path: string,
    line: number,
    column: number,
    length: number,
  ) => void;
  onFilesModified: (paths: string[]) => Promise<void>;
}

/** 左侧全局搜索与替换面板（Ctrl+Shift+F / Ctrl+Shift+H） */
export function SearchPanel({
  enabled,
  nodes,
  focusToken,
  initialQuery,
  openReplaceToken,
  onOpenMatch,
  onFilesModified,
}: SearchPanelProps) {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [include, setInclude] = useState('');
  const [exclude, setExclude] = useState('');

  const [result, setResult] = useState<WorkspaceSearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [error, setError] = useState('');
  const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>(
    {},
  );
  const [dismissedFiles, setDismissedFiles] = useState<Record<string, boolean>>(
    {},
  );
  const [replaceConfirmOpen, setReplaceConfirmOpen] = useState(false);
  const [replaceSummary, setReplaceSummary] = useState('');

  const searchInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const reqIdRef = useRef(0);
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;

  const searchOpts = useMemo<WorkspaceSearchOptions>(
    () => ({
      query,
      caseSensitive,
      wholeWord,
      useRegex,
      include: filtersOpen || include.trim() ? include : '',
      exclude: filtersOpen || exclude.trim() ? exclude : '',
    }),
    [query, caseSensitive, wholeWord, useRegex, include, exclude, filtersOpen],
  );

  const runSearch = useCallback(
    async (opts: WorkspaceSearchOptions, keepCollapsed = false) => {
      const reqId = ++reqIdRef.current;
      if (!enabled || !opts.query) {
        setResult(null);
        setError('');
        setSearching(false);
        return;
      }
      setSearching(true);
      setError('');
      try {
        let next: WorkspaceSearchResult;
        if (typeof window.electron?.workspace?.search === 'function') {
          try {
            next = await window.electron.workspace.search(opts);
          } catch (e) {
            if (!isMissingSearchIpc(e)) throw e;
            next = await fallbackSearchWorkspace(nodesRef.current, opts);
          }
        } else {
          next = await fallbackSearchWorkspace(nodesRef.current, opts);
        }
        if (reqId !== reqIdRef.current) return;
        setResult(next);
        setDismissedFiles({});
        if (!keepCollapsed) setCollapsedFiles({});
      } catch (e) {
        if (reqId !== reqIdRef.current) return;
        setResult(null);
        setError(cleanIpcError(e).message);
      } finally {
        if (reqId === reqIdRef.current) setSearching(false);
      }
    },
    [enabled],
  );

  // 快捷键聚焦搜索 / 替换栏
  useEffect(() => {
    if (focusToken <= 0) return;
    if (initialQuery && initialQuery.trim()) {
      setQuery(initialQuery);
    }
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
  }, [focusToken, initialQuery]);

  useEffect(() => {
    if (openReplaceToken <= 0) return;
    setReplaceOpen(true);
    requestAnimationFrame(() => {
      if (query.trim()) {
        replaceInputRef.current?.focus();
        replaceInputRef.current?.select();
      } else {
        searchInputRef.current?.focus();
      }
    });
  }, [openReplaceToken, query]);

  // 输入防抖自动搜索
  useEffect(() => {
    setReplaceSummary('');
    if (!enabled || !query) {
      reqIdRef.current += 1;
      setResult(null);
      setError('');
      setSearching(false);
      return;
    }
    const timer = setTimeout(() => {
      void runSearch(searchOpts);
    }, 220);
    return () => clearTimeout(timer);
  }, [enabled, query, searchOpts, runSearch]);

  const visibleFiles = useMemo(
    () => (result?.files ?? []).filter((f) => !dismissedFiles[f.path]),
    [result, dismissedFiles],
  );

  const visibleTotals = useMemo(() => {
    let matches = 0;
    for (const f of visibleFiles) matches += f.matches.length;
    return { files: visibleFiles.length, matches };
  }, [visibleFiles]);

  const allCollapsed =
    visibleFiles.length > 0 &&
    visibleFiles.every((f) => Boolean(collapsedFiles[f.path]));

  const toggleAllCollapsed = () => {
    if (visibleFiles.length === 0) return;
    const nextValue = !allCollapsed;
    const nextMap: Record<string, boolean> = {};
    for (const f of visibleFiles) nextMap[f.path] = nextValue;
    setCollapsedFiles(nextMap);
  };

  const clearAll = () => {
    reqIdRef.current += 1;
    setQuery('');
    setResult(null);
    setError('');
    setReplaceSummary('');
    setDismissedFiles({});
    setCollapsedFiles({});
    searchInputRef.current?.focus();
  };

  const executeReplace = async (
    opts: WorkspaceReplaceOptions,
  ): Promise<WorkspaceReplaceResult> => {
    if (typeof window.electron?.workspace?.replace === 'function') {
      try {
        return await window.electron.workspace.replace(opts);
      } catch (e) {
        if (!isMissingSearchIpc(e)) throw e;
        return fallbackReplaceWorkspace(nodesRef.current, opts);
      }
    }
    return fallbackReplaceWorkspace(nodesRef.current, opts);
  };

  const handleReplaceSingle = async (
    path: string,
    match: WorkspaceSearchMatch,
  ) => {
    if (replacing || !query) return;
    setReplacing(true);
    setError('');
    try {
      const res = await executeReplace({
        ...searchOpts,
        replacement,
        target: {
          path,
          line: match.line,
          column: match.column,
          length: match.length,
        },
      });
      if (res.modifiedPaths.length > 0) {
        await onFilesModified(res.modifiedPaths);
      }
      await runSearch(searchOpts, true);
    } catch (e) {
      setError(cleanIpcError(e).message);
    } finally {
      setReplacing(false);
    }
  };

  const handleReplaceFile = async (path: string) => {
    if (replacing || !query) return;
    setReplacing(true);
    setError('');
    try {
      const res = await executeReplace({
        ...searchOpts,
        replacement,
        paths: [path],
      });
      if (res.modifiedPaths.length > 0) {
        await onFilesModified(res.modifiedPaths);
      }
      setReplaceSummary(`已替换 ${res.replacedCount} 处`);
      await runSearch(searchOpts, true);
    } catch (e) {
      setError(cleanIpcError(e).message);
    } finally {
      setReplacing(false);
    }
  };

  const handleReplaceAllConfirmed = async () => {
    setReplaceConfirmOpen(false);
    if (replacing || !query || visibleFiles.length === 0) return;
    setReplacing(true);
    setError('');
    try {
      const res = await executeReplace({
        ...searchOpts,
        replacement,
        paths: visibleFiles.map((f) => f.path),
      });
      if (res.modifiedPaths.length > 0) {
        await onFilesModified(res.modifiedPaths);
      }
      setReplaceSummary(
        `已在 ${res.modifiedPaths.length} 个文件中替换 ${res.replacedCount} 处`,
      );
      await runSearch(searchOpts, true);
    } catch (e) {
      setError(cleanIpcError(e).message);
    } finally {
      setReplacing(false);
    }
  };

  const toggleFile = (path: string) => {
    setCollapsedFiles((prev) => ({ ...prev, [path]: !prev[path] }));
  };

  return (
    <div className="search-panel">
      <div className="search-panel-head">
        <span className="search-panel-title">搜索</span>
        <div className="search-head-actions">
          <button
            type="button"
            className="icon-btn"
            disabled={!enabled || !query || searching}
            onClick={() => void runSearch(searchOpts, true)}
            title="刷新搜索结果"
            aria-label="刷新搜索结果"
          >
            <RefreshIcon />
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={visibleFiles.length === 0}
            onClick={toggleAllCollapsed}
            title={allCollapsed ? '全部展开' : '全部折叠'}
            aria-label={allCollapsed ? '全部展开' : '全部折叠'}
          >
            <CollapseAllIcon collapsed={allCollapsed} />
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={!query && !result}
            onClick={clearAll}
            title="清空搜索"
            aria-label="清空搜索"
          >
            <ClearIcon />
          </button>
        </div>
      </div>

      <div className="search-controls">
        <div className="search-row">
          <button
            type="button"
            className="search-expand-btn"
            onClick={() => setReplaceOpen((v) => !v)}
            title={replaceOpen ? '收起替换' : '展开替换 (Ctrl+Shift+H)'}
            aria-label={replaceOpen ? '收起替换' : '展开替换'}
            aria-expanded={replaceOpen}
          >
            <ChevronIcon open={replaceOpen} />
          </button>

          <div className="search-input-wrap">
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              disabled={!enabled}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void runSearch(searchOpts, true);
                }
              }}
              placeholder={enabled ? '搜索文本…' : '请先打开文件夹'}
              aria-label="搜索文本"
              spellCheck={false}
            />
            <div className="search-flags">
              <button
                type="button"
                className={`search-flag-btn${caseSensitive ? ' active' : ''}`}
                aria-pressed={caseSensitive}
                onClick={() => setCaseSensitive((v) => !v)}
                title="区分大小写"
              >
                Aa
              </button>
              <button
                type="button"
                className={`search-flag-btn${wholeWord ? ' active' : ''}`}
                aria-pressed={wholeWord}
                onClick={() => setWholeWord((v) => !v)}
                title="全词匹配"
              >
                ab
              </button>
              <button
                type="button"
                className={`search-flag-btn${useRegex ? ' active' : ''}`}
                aria-pressed={useRegex}
                onClick={() => setUseRegex((v) => !v)}
                title="使用正则表达式"
              >
                .*
              </button>
            </div>
          </div>

          <button
            type="button"
            className={`search-filter-toggle${filtersOpen || include || exclude ? ' active' : ''}`}
            onClick={() => setFiltersOpen((v) => !v)}
            title="包含 / 排除文件"
            aria-label="文件筛选"
            aria-expanded={filtersOpen}
          >
            ⋯
          </button>
        </div>

        {replaceOpen ? (
          <div className="search-row search-replace-row">
            <span className="search-expand-spacer" aria-hidden="true" />
            <div className="search-input-wrap">
              <input
                ref={replaceInputRef}
                type="text"
                value={replacement}
                disabled={!enabled}
                onChange={(e) => setReplacement(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && visibleFiles.length > 0 && !replacing) {
                    e.preventDefault();
                    setReplaceConfirmOpen(true);
                  }
                }}
                placeholder="替换为…"
                aria-label="替换为"
                spellCheck={false}
              />
            </div>
            <button
              type="button"
              className="search-replace-all-btn"
              disabled={!enabled || !query || visibleFiles.length === 0 || replacing}
              onClick={() => setReplaceConfirmOpen(true)}
              title="全部替换"
            >
              全部替换
            </button>
          </div>
        ) : null}

        {filtersOpen ? (
          <div className="search-filters">
            <input
              type="text"
              value={include}
              disabled={!enabled}
              onChange={(e) => setInclude(e.target.value)}
              placeholder="包含文件（如 *.ts, src/**）"
              aria-label="包含文件"
              spellCheck={false}
            />
            <input
              type="text"
              value={exclude}
              disabled={!enabled}
              onChange={(e) => setExclude(e.target.value)}
              placeholder="排除文件（如 *.test.ts, dist/**）"
              aria-label="排除文件"
              spellCheck={false}
            />
          </div>
        ) : null}
      </div>

      {error ? (
        <div className="search-error" role="alert">
          {error}
        </div>
      ) : null}

      {result && !error ? (
        <div className="search-summary">
          <span>
            {searching
              ? '正在搜索…'
              : `${visibleTotals.matches} 个结果，分布在 ${visibleTotals.files} 个文件中`}
            {result.truncated ? '（结果已截断）' : ''}
          </span>
          <span className="search-summary-meta">
            {replaceSummary || `${result.durationMs} ms`}
          </span>
        </div>
      ) : searching ? (
        <div className="search-summary">正在搜索…</div>
      ) : replaceSummary ? (
        <div className="search-summary">{replaceSummary}</div>
      ) : null}

      <div className="search-results">
        {!enabled ? (
          <div className="search-empty">请先在资源管理器中打开文件夹</div>
        ) : !query ? (
          <div className="search-empty">
            输入关键词搜索工作区文本
            <span className="search-empty-sub">
              支持大小写、全词、正则与文件过滤（Ctrl+Shift+F）
            </span>
          </div>
        ) : !searching && !error && result && visibleFiles.length === 0 ? (
          <div className="search-empty">未找到匹配内容</div>
        ) : (
          visibleFiles.map((file) => {
            const collapsed = Boolean(collapsedFiles[file.path]);
            const { name, dir } = splitPathParts(file.path);
            const iconKind = fileIconKind(file.path);

            return (
              <div key={file.path} className="search-file">
                <div className="search-file-head" title={file.path}>
                  <button
                    type="button"
                    className="search-file-toggle"
                    onClick={() => toggleFile(file.path)}
                    aria-expanded={!collapsed}
                  >
                    <span className="search-file-chevron">
                      <ChevronIcon open={!collapsed} />
                    </span>
                    {iconKind !== 'default' ? (
                      <span
                        className={`editor-file-icon editor-file-icon-${iconKind}`}
                        aria-hidden="true"
                      >
                        {fileIconLabel(file.path)}
                      </span>
                    ) : (
                      <DefaultFileIcon />
                    )}
                    <span className="search-file-name">{name}</span>
                    {dir ? <span className="search-file-dir">{dir}</span> : null}
                  </button>

                  <div className="search-row-actions">
                    {replaceOpen ? (
                      <button
                        type="button"
                        className="search-mini-btn"
                        disabled={replacing}
                        onClick={() => void handleReplaceFile(file.path)}
                        title="替换此文件中的所有匹配"
                        aria-label={`替换 ${name} 中的所有匹配`}
                      >
                        <ReplaceActionIcon />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="search-mini-btn"
                      onClick={() =>
                        setDismissedFiles((prev) => ({
                          ...prev,
                          [file.path]: true,
                        }))
                      }
                      title="从结果中忽略"
                      aria-label={`忽略 ${name}`}
                    >
                      ×
                    </button>
                  </div>

                  <span className="search-file-count">{file.matches.length}</span>
                </div>

                {!collapsed ? (
                  <div className="search-file-matches">
                    {file.matches.map((match, idx) => {
                      const before = match.lineText.slice(0, match.matchStart);
                      const hit = match.lineText.slice(
                        match.matchStart,
                        match.matchEnd,
                      );
                      const after = match.lineText.slice(match.matchEnd);
                      return (
                        <div
                          key={`${match.line}:${match.column}:${idx}`}
                          className="search-match-row"
                        >
                          <button
                            type="button"
                            className="search-match-btn"
                            onClick={() =>
                              onOpenMatch(
                                file.path,
                                match.line,
                                match.column,
                                match.length,
                              )
                            }
                            title={`${file.path}:${match.line}:${match.column}\n${match.lineText}`}
                          >
                            <span className="search-match-line">
                              {match.line}
                            </span>
                            <span className="search-match-text">
                              {before}
                              {replaceOpen ? (
                                <>
                                  <mark className="search-hl-del">{hit}</mark>
                                  <span className="search-hl-ins">
                                    {replacement}
                                  </span>
                                </>
                              ) : (
                                <mark className="search-hl">{hit}</mark>
                              )}
                              {after}
                            </span>
                          </button>
                          {replaceOpen ? (
                            <button
                              type="button"
                              className="search-mini-btn search-match-replace-btn"
                              disabled={replacing}
                              onClick={() =>
                                void handleReplaceSingle(file.path, match)
                              }
                              title="替换此处"
                              aria-label="替换此处"
                            >
                              <ReplaceActionIcon />
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>

      {replaceConfirmOpen ? (
        <div
          className="modal-backdrop"
          onClick={() => setReplaceConfirmOpen(false)}
        >
          <div className="modal small" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">确认全部替换</div>
            <div className="modal-body">
              <p className="confirm-message">
                将把 <strong>{visibleTotals.files}</strong> 个文件中的{' '}
                <strong>{visibleTotals.matches}</strong> 处「
                <code>{query}</code>」替换为「<code>{replacement}</code>
                」并直接写入磁盘，确定继续吗？
              </p>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="ghost"
                onClick={() => setReplaceConfirmOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="danger-btn"
                onClick={() => void handleReplaceAllConfirmed()}
              >
                全部替换
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
