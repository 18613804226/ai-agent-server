export interface InlineEditRequest {
  path: string;
  language: string;
  instruction: string;
  startLine: number;
  endLine: number;
  selectedCode: string;
  prefixContext: string;
  suffixContext: string;
}

export interface InlineEditResult {
  ok: boolean;
  code?: string;
  error?: string;
}

export interface ProjectRuleSummary {
  rootName: string;
  fileName: string;
}

export interface InlineCompleteRequest {
  path: string;
  language: string;
  prefix: string;
  suffix: string;
  line: number;
  column: number;
}

export interface InlineCompleteResult {
  ok: boolean;
  suggestion?: string;
  error?: string;
}

export interface FormatDocumentRequest {
  path: string;
  content: string;
  tabSize?: number;
}

export interface FormatDocumentResult {
  ok: boolean;
  formatted?: string;
  changed?: boolean;
  unsupported?: boolean;
  error?: string;
}
