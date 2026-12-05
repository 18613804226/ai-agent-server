export type GitChangeKind =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'untracked'
  | 'conflicted';

export type GitDiffScope = 'staged' | 'worktree' | 'conflicted' | 'commit';

/** Git 变更条目：路径同时给出仓库相对路径（git 命令用）与工作区路径（打开文件用） */
export interface GitChangeEntry {
  /** 仓库根目录相对路径 */
  gitPath: string;
  /** 工作区路径：rootName/rel */
  path: string;
  /** 重命名前的仓库相对路径 */
  origPath?: string;
  /** porcelain 的索引状态位 */
  index: string;
  /** porcelain 的工作区状态位 */
  worktree: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
  kind: GitChangeKind;
  stagedKind?: Exclude<GitChangeKind, 'untracked' | 'conflicted'>;
  worktreeKind?: Exclude<GitChangeKind, 'added' | 'conflicted'>;
}

export interface GitStatusResult {
  available: boolean;
  repoRoot?: string;
  branch?: string;
  detached?: boolean;
  hasRemote?: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
  hasHead?: boolean;
  lastCommitSubject?: string;
  entries: GitChangeEntry[];
  message?: string;
}

export interface GitDiffResult {
  patch: string;
  message?: string;
}

export interface GitFileDiffContent {
  gitPath: string;
  path: string;
  origPath?: string;
  scope: GitDiffScope;
  commitHash?: string;
  original: string;
  modified: string;
  originalLabel: string;
  modifiedLabel: string;
  editable: boolean;
  message?: string;
}

export interface GitActionResult {
  ok: boolean;
  message?: string;
}

export interface GitBranchInfo {
  name: string;
  current: boolean;
  remote: boolean;
  upstream?: string;
  track?: string;
  subject?: string;
}

export interface GitBranchesResult {
  available: boolean;
  current?: string;
  branches: GitBranchInfo[];
  message?: string;
}

export interface GitGenerateCommitResult {
  ok: boolean;
  commitMessage?: string;
  source?: 'staged' | 'worktree';
  message?: string;
}

export interface GitFileHeadResult {
  available: boolean;
  tracked: boolean;
  content?: string;
}

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string;
  relativeDate: string;
  refs?: string;
}

export interface GitLogResult {
  available: boolean;
  commits: GitCommitInfo[];
  message?: string;
}

export interface GitCommitFile {
  status: string;
  gitPath: string;
  path: string;
  origPath?: string;
  kind: GitChangeKind;
}

export interface GitCommitFilesResult {
  ok: boolean;
  hash: string;
  files: GitCommitFile[];
  message?: string;
}

export interface GitStashEntry {
  ref: string;
  index: number;
  message: string;
  relativeDate: string;
}

export interface GitStashListResult {
  available: boolean;
  stashes: GitStashEntry[];
  message?: string;
}
