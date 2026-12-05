import type {
  GitChangeEntry,
  GitChangeKind,
  GitStashEntry,
} from '../../../../shared/git';

export const STATUS_LABEL: Record<GitChangeKind, string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  untracked: 'U',
  conflicted: '!',
};

export function splitGitPath(gitPath: string): { name: string; dir: string } {
  const idx = gitPath.lastIndexOf('/');
  if (idx < 0) return { name: gitPath, dir: '' };
  return { name: gitPath.slice(idx + 1), dir: gitPath.slice(0, idx) };
}

export type WorktreeGroupScope = 'conflicted' | 'staged' | 'worktree';

export type ConfirmState =
  | { kind: 'discardSingle'; entry: GitChangeEntry }
  | { kind: 'discardAll'; entries: GitChangeEntry[] }
  | { kind: 'undoLastCommit' }
  | { kind: 'stageAllAndCommit'; count: number }
  | { kind: 'dropStash'; stash: GitStashEntry }
  | null;
