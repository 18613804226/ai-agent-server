import { useState } from 'react';
import type {
  GitChangeEntry,
  GitChangeKind,
  GitDiffScope,
} from '../../../../shared/git';
import {
  STATUS_LABEL,
  splitGitPath,
  type WorktreeGroupScope,
} from './shared';

/** 变更分组列表（合并更改 / 暂存的更改 / 更改） */
export function GitChangesSection({
  statusAvailable,
  conflicted,
  staged,
  unstaged,
  busy,
  activeDiffKey,
  onOpenDiff,
  onOpenFile,
  onStage,
  onUnstage,
  onRequestDiscardSingle,
  onRequestDiscardAll,
}: {
  statusAvailable: boolean;
  conflicted: GitChangeEntry[];
  staged: GitChangeEntry[];
  unstaged: GitChangeEntry[];
  busy: boolean;
  activeDiffKey: string | null;
  onOpenDiff: (entry: GitChangeEntry, scope: GitDiffScope) => void;
  onOpenFile: (path: string) => void;
  onStage: (paths?: string[]) => void;
  onUnstage: (paths?: string[]) => void;
  onRequestDiscardSingle: (entry: GitChangeEntry) => void;
  onRequestDiscardAll: (entries: GitChangeEntry[]) => void;
}) {
  const [collapsed, setCollapsed] = useState<
    Record<WorktreeGroupScope, boolean>
  >({
    conflicted: false,
    staged: false,
    worktree: false,
  });

  const toggleGroup = (scope: WorktreeGroupScope) => {
    setCollapsed((prev) => ({ ...prev, [scope]: !prev[scope] }));
  };

  const groups: Array<{
    scope: WorktreeGroupScope;
    title: string;
    list: GitChangeEntry[];
  }> = [
    { scope: 'conflicted', title: '合并更改', list: conflicted },
    { scope: 'staged', title: '暂存的更改', list: staged },
    { scope: 'worktree', title: '更改', list: unstaged },
  ];

  const isClean =
    statusAvailable &&
    conflicted.length === 0 &&
    staged.length === 0 &&
    unstaged.length === 0;

  return (
    <>
      {isClean ? (
        <div className="git-empty muted small">工作区干净，没有待提交更改</div>
      ) : null}

      {groups.map((group) => {
        if (!group.list.length) return null;
        const isCollapsed = collapsed[group.scope];

        return (
          <div key={group.scope} className="git-group">
            <div className="git-group-header">
              <button
                type="button"
                className="git-group-toggle"
                onClick={() => toggleGroup(group.scope)}
                aria-expanded={!isCollapsed}
              >
                <svg
                  viewBox="0 0 16 16"
                  width="11"
                  height="11"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                  className={isCollapsed ? '' : 'rotated'}
                >
                  <path d="m6 4 4 4-4 4" />
                </svg>
                <span>{group.title}</span>
                <span className="git-group-count">{group.list.length}</span>
              </button>

              <div className="git-group-actions">
                {group.scope === 'worktree' ? (
                  <>
                    <button
                      type="button"
                      className="git-mini-btn danger"
                      title="放弃全部工作区更改"
                      aria-label="放弃全部工作区更改"
                      disabled={busy}
                      onClick={() => onRequestDiscardAll(group.list)}
                    >
                      ↺
                    </button>
                    <button
                      type="button"
                      className="git-mini-btn"
                      title="暂存所有更改"
                      aria-label="暂存所有更改"
                      disabled={busy}
                      onClick={() => onStage(group.list.map((e) => e.gitPath))}
                    >
                      +
                    </button>
                  </>
                ) : group.scope === 'staged' ? (
                  <button
                    type="button"
                    className="git-mini-btn"
                    title="取消暂存所有更改"
                    aria-label="取消暂存所有更改"
                    disabled={busy}
                    onClick={() => onUnstage()}
                  >
                    −
                  </button>
                ) : (
                  <button
                    type="button"
                    className="git-mini-btn"
                    title="全部标记为已解决并暂存"
                    aria-label="全部标记为已解决并暂存"
                    disabled={busy}
                    onClick={() => onStage(group.list.map((e) => e.gitPath))}
                  >
                    +
                  </button>
                )}
              </div>
            </div>

            {!isCollapsed ? (
              <ul className="git-list">
                {group.list.map((entry) => {
                  const rowKey = `${group.scope}:${entry.gitPath}`;
                  const badgeKind: GitChangeKind =
                    group.scope === 'staged'
                      ? (entry.stagedKind ?? 'modified')
                      : group.scope === 'conflicted'
                        ? 'conflicted'
                        : (entry.worktreeKind ?? 'modified');
                  const { name, dir } = splitGitPath(entry.gitPath);
                  const isDeleted = badgeKind === 'deleted';
                  const isActive = activeDiffKey === rowKey;

                  return (
                    <li
                      key={rowKey}
                      className={`git-row-wrap${isActive ? ' active' : ''}`}
                    >
                      <button
                        type="button"
                        className="git-row"
                        onClick={() => onOpenDiff(entry, group.scope)}
                        title={`${entry.gitPath}${
                          entry.origPath ? ` ← ${entry.origPath}` : ''
                        }`}
                      >
                        <span className="git-file-name">{name}</span>
                        {dir ? <span className="git-file-dir">{dir}</span> : null}
                      </button>

                      <div className="git-row-actions">
                        {!isDeleted ? (
                          <button
                            type="button"
                            className="git-mini-btn"
                            title="打开文件"
                            aria-label={`打开 ${entry.gitPath}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenFile(entry.path);
                            }}
                          >
                            ↗
                          </button>
                        ) : null}

                        {group.scope === 'worktree' ? (
                          <>
                            <button
                              type="button"
                              className="git-mini-btn danger"
                              title={
                                entry.untracked
                                  ? '删除未跟踪文件（移入回收站）'
                                  : '放弃更改'
                              }
                              aria-label={`放弃 ${entry.gitPath}`}
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                onRequestDiscardSingle(entry);
                              }}
                            >
                              ↺
                            </button>
                            <button
                              type="button"
                              className="git-mini-btn"
                              title="暂存更改"
                              aria-label={`暂存 ${entry.gitPath}`}
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                onStage([entry.gitPath]);
                              }}
                            >
                              +
                            </button>
                          </>
                        ) : group.scope === 'staged' ? (
                          <button
                            type="button"
                            className="git-mini-btn"
                            title="取消暂存"
                            aria-label={`取消暂存 ${entry.gitPath}`}
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation();
                              onUnstage(
                                entry.origPath
                                  ? [entry.gitPath, entry.origPath]
                                  : [entry.gitPath],
                              );
                            }}
                          >
                            −
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="git-mini-btn"
                            title="暂存（标记冲突已解决）"
                            aria-label={`暂存 ${entry.gitPath}`}
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation();
                              onStage([entry.gitPath]);
                            }}
                          >
                            +
                          </button>
                        )}
                      </div>

                      <span
                        className={`git-status-badge git-status-${badgeKind}`}
                        title={badgeKind}
                      >
                        {STATUS_LABEL[badgeKind]}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        );
      })}
    </>
  );
}
