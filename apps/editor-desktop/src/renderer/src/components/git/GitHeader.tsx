import type { GitStatusResult } from '../../../../shared/git';

/** 源代码管理顶部工具栏 + 当前分支与同步状态栏 */
export function GitHeader({
  enabled,
  status,
  loading,
  busy,
  branchLabel,
  syncBadge,
  onFetch,
  onPull,
  onPush,
  onSync,
  onUndoLastCommit,
  onRefresh,
  onOpenBranchModal,
}: {
  enabled: boolean;
  status: GitStatusResult | null;
  loading: boolean;
  busy: boolean;
  branchLabel?: string;
  syncBadge: string;
  onFetch: () => void;
  onPull: () => void;
  onPush: () => void;
  onSync: () => void;
  onUndoLastCommit: () => void;
  onRefresh: () => void;
  onOpenBranchModal: () => void;
}) {
  return (
    <>
      <div className="git-panel-header">
        <div className="git-panel-title-wrap">
          <span className="git-panel-title">源代码管理</span>
        </div>
        <div className="git-panel-header-actions">
          <button
            type="button"
            className="icon-btn"
            title="抓取远程更新 (Fetch)"
            aria-label="抓取远程更新"
            disabled={!enabled || !status?.available || !status?.hasRemote || busy}
            onClick={onFetch}
          >
            <svg
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M8 2.5v7.5M5 7l3 3 3-3" />
              <path d="M3 12.5h10" />
            </svg>
          </button>
          <button
            type="button"
            className="icon-btn"
            title={
              status?.upstream
                ? `拉取 (${status.upstream})`
                : '当前分支未关联远程上游分支'
            }
            aria-label="拉取更改"
            disabled={
              !enabled ||
              !status?.available ||
              !status?.hasRemote ||
              !status?.upstream ||
              busy
            }
            onClick={onPull}
          >
            <svg
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M8 2v9.5M4.5 8 8 11.5 11.5 8" />
            </svg>
          </button>
          <button
            type="button"
            className="icon-btn"
            title={
              status?.upstream ? '推送更改到远程 (Push)' : '发布当前分支到远程'
            }
            aria-label="推送更改"
            disabled={
              !enabled ||
              !status?.available ||
              !status?.hasRemote ||
              Boolean(status?.detached) ||
              busy
            }
            onClick={onPush}
          >
            <svg
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M8 14V4.5M4.5 8 8 4.5 11.5 8" />
            </svg>
          </button>
          <button
            type="button"
            className="icon-btn"
            title="撤销上次提交（保留更改到暂存区）"
            aria-label="撤销上次提交"
            disabled={!enabled || !status?.available || !status?.hasHead || busy}
            onClick={onUndoLastCommit}
          >
            <svg
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M4.5 5.5H10a3.5 3.5 0 1 1 0 7H6.5" />
              <path d="M6.5 3 4 5.5 6.5 8" />
            </svg>
          </button>
          <button
            type="button"
            className="icon-btn"
            title="刷新 Git 状态"
            aria-label="刷新 Git 状态"
            disabled={!enabled || loading || busy}
            onClick={onRefresh}
          >
            <svg
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M13.5 3.5a6 6 0 1 0 1.7 4.3" />
              <path d="M14.5 2.5v3h-3" />
            </svg>
          </button>
        </div>
      </div>

      {enabled && status?.available ? (
        <div className="git-branch-bar">
          <button
            type="button"
            className="git-branch-trigger"
            title={
              status.upstream
                ? `${status.repoRoot ?? ''}\n上游：${status.upstream}\n点击切换或新建分支`
                : `${status.repoRoot ?? ''}\n点击切换或新建分支`
            }
            disabled={busy}
            onClick={onOpenBranchModal}
          >
            <svg
              viewBox="0 0 16 16"
              width="12"
              height="12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <circle cx="4.5" cy="3.5" r="1.5" />
              <circle cx="4.5" cy="12.5" r="1.5" />
              <circle cx="11.5" cy="5.5" r="1.5" />
              <path d="M4.5 5v6M11.5 7A3.5 3.5 0 0 1 8 10.5H6" />
            </svg>
            <span className="git-branch-name">{branchLabel}</span>
            <span className="git-branch-caret" aria-hidden>
              ▾
            </span>
          </button>

          {status.hasRemote && !status.detached ? (
            !status.upstream ? (
              <button
                type="button"
                className="git-sync-btn publish"
                title="发布当前分支到远程仓库"
                disabled={busy}
                onClick={onPush}
              >
                发布分支 ↑
              </button>
            ) : (
              <button
                type="button"
                className={`git-sync-btn${syncBadge ? ' has-pending' : ''}`}
                title={`同步分支（先 Pull 后 Push，上游：${status.upstream}）`}
                disabled={busy}
                onClick={onSync}
              >
                <span>同步</span>
                {syncBadge ? (
                  <span className="git-sync-badge">{syncBadge}</span>
                ) : null}
              </button>
            )
          ) : !status.hasRemote ? (
            <span className="git-no-remote" title="当前仓库未配置远程仓库">
              仅本地
            </span>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
