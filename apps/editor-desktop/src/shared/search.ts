/** 工作区全局搜索与替换的共享 IPC 类型 */

export interface WorkspaceSearchOptions {
  query: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  useRegex?: boolean;
  include?: string;
  exclude?: string;
  maxMatches?: number;
  maxFiles?: number;
}

export interface WorkspaceSearchMatch {
  /** 1-based 行号 */
  line: number;
  /** 1-based 列号 */
  column: number;
  /** 匹配文本长度 */
  length: number;
  /** 裁剪后的单行预览文本 */
  lineText: string;
  /** lineText 中匹配起点索引（0-based） */
  matchStart: number;
  /** lineText 中匹配终点索引（0-based，不含） */
  matchEnd: number;
}

export interface WorkspaceSearchFileResult {
  /** 工作区相对路径（带 rootName/ 前缀） */
  path: string;
  matches: WorkspaceSearchMatch[];
}

export interface WorkspaceSearchResult {
  files: WorkspaceSearchFileResult[];
  totalMatches: number;
  totalFiles: number;
  truncated: boolean;
  durationMs: number;
}

export interface WorkspaceReplaceTarget {
  path: string;
  line: number;
  column: number;
  length: number;
}

export interface WorkspaceReplaceOptions extends WorkspaceSearchOptions {
  replacement: string;
  /** 仅替换指定文件列表（可选） */
  paths?: string[];
  /** 仅替换单处命中（可选） */
  target?: WorkspaceReplaceTarget;
}

export interface WorkspaceReplaceResult {
  replacedCount: number;
  modifiedPaths: string[];
}
