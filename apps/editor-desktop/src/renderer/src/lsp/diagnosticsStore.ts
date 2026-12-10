import * as monaco from 'monaco-editor';
import type { LspDiagnostic } from '../../../shared/lsp';

export type ProblemSeverity = 'error' | 'warning' | 'info' | 'hint';

export interface ProblemItem {
  id: string;
  path: string;
  line: number;
  column: number;
  severity: ProblemSeverity;
  message: string;
  source?: string;
}

export interface ProblemCounts {
  errors: number;
  warnings: number;
  total: number;
}

type Listener = (items: ProblemItem[], counts: ProblemCounts) => void;

const uriToPath = new Map<string, string>();
const lspDiagnosticsByPath = new Map<string, LspDiagnostic[]>();
const listeners = new Set<Listener>();

let initialized = false;
let cachedItems: ProblemItem[] = [];
let cachedCounts: ProblemCounts = { errors: 0, warnings: 0, total: 0 };

function monacoSeverityToProblem(
  severity: monaco.MarkerSeverity,
): ProblemSeverity {
  switch (severity) {
    case monaco.MarkerSeverity.Error:
      return 'error';
    case monaco.MarkerSeverity.Warning:
      return 'warning';
    case monaco.MarkerSeverity.Hint:
      return 'hint';
    default:
      return 'info';
  }
}

function lspSeverityToProblem(severity?: number): ProblemSeverity {
  switch (severity) {
    case 1:
      return 'error';
    case 2:
      return 'warning';
    case 4:
      return 'hint';
    default:
      return 'info';
  }
}

function severityRank(s: ProblemSeverity): number {
  switch (s) {
    case 'error':
      return 0;
    case 'warning':
      return 1;
    case 'info':
      return 2;
    case 'hint':
      return 3;
  }
}

function pathFromUri(uri: monaco.Uri): string {
  const registered = uriToPath.get(uri.toString());
  if (registered) return registered;
  const rawPath = uri.path.replace(/^\/+/, '');
  return rawPath || uri.toString();
}

function recompute(): void {
  const items: ProblemItem[] = [];

  // 1) Monaco 内置诊断（TS / JS / JSON / CSS / HTML 等），跳过 owner === 'lsp' 避免与外部 LSP 重复
  const markers = monaco.editor.getModelMarkers({});
  for (let i = 0; i < markers.length; i += 1) {
    const m = markers[i];
    if (m.owner === 'lsp') continue;
    const path = pathFromUri(m.resource);
    items.push({
      id: `m:${path}:${m.startLineNumber}:${m.startColumn}:${i}`,
      path,
      line: m.startLineNumber,
      column: m.startColumn,
      severity: monacoSeverityToProblem(m.severity),
      message: m.message,
      source: m.source || m.owner,
    });
  }

  // 2) 外部 LSP（Python / Go / Java）诊断，包含未在当前标签打开的工作区文件
  for (const [path, diagnostics] of lspDiagnosticsByPath.entries()) {
    for (let i = 0; i < diagnostics.length; i += 1) {
      const d = diagnostics[i];
      const line = Math.max(1, d.range.start.line + 1);
      const column = Math.max(1, d.range.start.character + 1);
      items.push({
        id: `lsp:${path}:${line}:${column}:${i}`,
        path,
        line,
        column,
        severity: lspSeverityToProblem(d.severity),
        message: d.message,
        source: d.source || 'lsp',
      });
    }
  }

  items.sort((a, b) => {
    const sr = severityRank(a.severity) - severityRank(b.severity);
    if (sr !== 0) return sr;
    const pr = a.path.localeCompare(b.path);
    if (pr !== 0) return pr;
    return a.line - b.line || a.column - b.column;
  });

  let errors = 0;
  let warnings = 0;
  for (const item of items) {
    if (item.severity === 'error') errors += 1;
    else if (item.severity === 'warning') warnings += 1;
  }

  cachedItems = items;
  cachedCounts = { errors, warnings, total: items.length };

  for (const listener of listeners) {
    listener(cachedItems, cachedCounts);
  }
}

function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;
  monaco.editor.onDidChangeMarkers(() => {
    recompute();
  });
}

/** 登记 Monaco model URI 与工作区相对路径的映射，供诊断列表展示真实路径 */
export function registerDiagnosticModelPath(
  model: monaco.editor.ITextModel,
  path: string,
): () => void {
  ensureInitialized();
  const key = model.uri.toString();
  uriToPath.set(key, path);
  recompute();
  return () => {
    if (uriToPath.get(key) === path) {
      uriToPath.delete(key);
    }
    recompute();
  };
}

/** 同步外部 LSP 返回的文件诊断列表 */
export function updateLspDiagnostics(
  path: string,
  diagnostics: LspDiagnostic[],
): void {
  ensureInitialized();
  if (diagnostics.length === 0) {
    lspDiagnosticsByPath.delete(path);
  } else {
    lspDiagnosticsByPath.set(path, diagnostics);
  }
  recompute();
}

export function clearLspDiagnostics(): void {
  if (lspDiagnosticsByPath.size === 0) return;
  lspDiagnosticsByPath.clear();
  recompute();
}

export function getProblemsSnapshot(): {
  items: ProblemItem[];
  counts: ProblemCounts;
} {
  ensureInitialized();
  return { items: cachedItems, counts: cachedCounts };
}

export function subscribeProblems(listener: Listener): () => void {
  ensureInitialized();
  listeners.add(listener);
  listener(cachedItems, cachedCounts);
  return () => {
    listeners.delete(listener);
  };
}
