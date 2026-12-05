import { useCallback, useEffect, useState } from 'react';
import type {
  GitCommitFile,
  GitCommitInfo,
  GitStatusResult,
} from '../../../../shared/git';
import { STATUS_LABEL, splitGitPath } from './shared';

/** 提交历史 (Commits) 折叠区块，支持展开查看单个 commit 的改动文件列表 */
export function GitCommitHistorySection({
  enabled,
  status,
  activeDiffKey,
  onOpenCommitDiff,
  onError,
}: {
  enabled: boolean;
  status: GitStatusResult | null;
  activeDiffKey: string | null;
  onOpenCommitDiff: (hash: string, file: GitCommitFile) => void;
  onError: (msg: string) => void;
}) {
  const [commitsOpen, setCommitsOpen] = useState(false);
  const [commitsLoading, setCommitsLoading] = useState(false);
  const [commits, setCommits] = useState<GitCommitInfo[]>([]);
  const [expandedCommit, setExpandedCommit] = useState<string | null>(null);
  const [commitFilesMap, setCommitFilesMap] = useState<
    Record<string, GitCommitFile[]>
  >({});
  const [commitFilesLoading, setCommitFilesLoading] = useState<string | null>(
    null,
  );

  const loadCommits = useCallback(async () => {
    if (!enabled || !status?.available) {
      setCommits([]);
      return;
    }
    setCommitsLoading(true);
    try {
      const res = await window.electron.git.log(30);
      setCommits(res.available ? res.commits : []);
    } catch {
      setCommits([]);
    } finally {
      setCommitsLoading(false);
    }
  }, [enabled, status?.available]);

  useEffect(() => {
    if (commitsOpen) {
      void loadCommits();
    }
  }, [commitsOpen, loadCommits, status]);

  const toggleCommitExpand = async (hash: string) => {
    if (expandedCommit === hash) {
      setExpandedCommit(null);
      return;
    }
    setExpandedCommit(hash);
    if (commitFilesMap[hash]) return;
    setCommitFilesLoading(hash);
    try {
      const res = await window.electron.git.commitFiles(hash);
      if (res.ok) {
        setCommitFilesMap((prev) => ({ ...prev, [hash]: res.files }));
      } else if (res.message) {
        onError(res.message);
      }
    } catch (e: unknown) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setCommitFilesLoading((curr) => (curr === hash ? null : curr));
    }
  };

  return (
    <div className="git-group git-section-divider">
      <div className="git-group-header">
        <button
          type="button"
          className="git-group-toggle"
          onClick={() => setCommitsOpen((v) => !v)}
          aria-expanded={commitsOpen}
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
            className={commitsOpen ? 'rotated' : ''}
          >
            <path d="m6 4 4 4-4 4" />
          </svg>
          <span>提交历史</span>
        </button>
        <div className="git-group-actions">
          {commitsOpen ? (
            <button
              type="button"
              className="git-mini-btn"
              title="刷新提交历史"
              aria-label="刷新提交历史"
              disabled={commitsLoading}
              onClick={() => {
                setCommitFilesMap({});
                void loadCommits();
              }}
            >
              ↻
            </button>
          ) : null}
        </div>
      </div>

      {commitsOpen ? (
        commitsLoading && commits.length === 0 ? (
          <div className="git-section-empty muted small">读取提交历史中…</div>
        ) : commits.length === 0 ? (
          <div className="git-section-empty muted small">暂无提交记录</div>
        ) : (
          <ul className="git-list">
            {commits.map((commit) => {
              const isExpanded = expandedCommit === commit.hash;
              const files = commitFilesMap[commit.hash];
              const filesBusy = commitFilesLoading === commit.hash;

              return (
                <li key={commit.hash} className="git-commit-item">
                  <button
                    type="button"
                    className={`git-commit-row${isExpanded ? ' expanded' : ''}`}
                    onClick={() => void toggleCommitExpand(commit.hash)}
                    title={`${commit.hash}\n${commit.subject}\n${commit.author} · ${commit.date}`}
                  >
                    <div className="git-commit-top">
                      <span className="git-commit-hash">
                        {commit.shortHash}
                      </span>
                      <span className="git-commit-subject">
                        {commit.subject}
                      </span>
                    </div>
                    <div className="git-commit-meta">
                      <span>
                        {commit.author} · {commit.relativeDate}
                      </span>
                      {commit.refs ? (
                        <span className="git-commit-refs">{commit.refs}</span>
                      ) : null}
                    </div>
                  </button>

                  {isExpanded ? (
                    <div className="git-commit-files">
                      {filesBusy ? (
                        <div className="git-section-empty muted small">
                          加载改动文件中…
                        </div>
                      ) : !files?.length ? (
                        <div className="git-section-empty muted small">
                          无文件改动
                        </div>
                      ) : (
                        <ul className="git-list">
                          {files.map((file) => {
                            const { name, dir } = splitGitPath(file.gitPath);
                            const commitKey = `commit:${commit.hash}:${file.gitPath}`;
                            return (
                              <li
                                key={commitKey}
                                className={`git-row-wrap${
                                  activeDiffKey === commitKey ? ' active' : ''
                                }`}
                              >
                                <button
                                  type="button"
                                  className="git-row"
                                  onClick={() =>
                                    onOpenCommitDiff(commit.hash, file)
                                  }
                                  title={`${file.gitPath}${
                                    file.origPath ? ` ← ${file.origPath}` : ''
                                  }`}
                                >
                                  <span className="git-file-name">{name}</span>
                                  {dir ? (
                                    <span className="git-file-dir">{dir}</span>
                                  ) : null}
                                </button>
                                <span
                                  className={`git-status-badge git-status-${file.kind}`}
                                >
                                  {STATUS_LABEL[file.kind]}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )
      ) : null}
    </div>
  );
}
