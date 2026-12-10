export type LspLanguageId = 'python' | 'go' | 'java';

export interface LspServerConfig {
  languageId: LspLanguageId;
  enabled: boolean;
  /** 可选自定义可执行命令；留空时自动在 PATH 中探测 */
  command?: string;
  /** 可选自定义启动参数 */
  args?: string[];
}

export type LspServerState =
  | 'running'
  | 'starting'
  | 'stopped'
  | 'unavailable'
  | 'error';

export interface LspServerStatus {
  languageId: LspLanguageId;
  name: string;
  state: LspServerState;
  command?: string;
  installHint: string;
  error?: string;
  pid?: number;
}

export interface LspPosition {
  /** 0-based line number (LSP specification) */
  line: number;
  /** 0-based UTF-16 character offset (LSP specification) */
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspDiagnostic {
  range: LspRange;
  /** 1 = Error, 2 = Warning, 3 = Information, 4 = Hint */
  severity?: number;
  code?: string | number;
  source?: string;
  message: string;
}

export interface LspDiagnosticsEvent {
  path: string;
  languageId: LspLanguageId;
  diagnostics: LspDiagnostic[];
}

export interface LspCompletionItem {
  label: string;
  kind?: number;
  detail?: string;
  documentation?: string;
  insertText?: string;
  insertTextFormat?: number;
  sortText?: string;
  filterText?: string;
}

export interface LspHoverResult {
  contents: string[];
  range?: LspRange;
}

export interface LspLocation {
  path: string;
  range: LspRange;
}

export const DEFAULT_LSP_SERVERS: LspServerConfig[] = [
  { languageId: 'python', enabled: true, command: '', args: [] },
  { languageId: 'go', enabled: true, command: '', args: [] },
  { languageId: 'java', enabled: true, command: '', args: [] },
];

export function isLspLanguage(lang: string): lang is LspLanguageId {
  return lang === 'python' || lang === 'go' || lang === 'java';
}
