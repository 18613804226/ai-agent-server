import { useCallback, useEffect, useState } from 'react';
import type { GitStashEntry, GitStatusResult } from '../../../../shared/git';

/** 贮藏 (Stashes) 折叠区块及保存贮藏弹窗 */
export function GitStashSection({
  enabled,
  status,
  hasChanges,
  busy,
  runAction,
  onInfo,
  onError,
  onWorktreeChanged,
  onRequestDrop,
}: {
  enabled: boolean;
  status: GitStatusResult | null;
  hasChanges: boolean;
  busy: boolean;
  runAction: (fn: () => Promise<void>) => Promise<void>;
  onInfo: (msg: string) => void;
  onError: (msg: string) => void;
  onWorktreeChanged: (paths?: string[]) => Promise<void>;
  onRequestDrop: (stash: GitStashEntry) => void;
}) {
  const [stashesOpen, setStashesOpen] = useState(false);
  const [stashes, setStashes] = useState<GitStashEntry[]>([]);
  const [stashModalOpen, setStashModalOpen] = useState(false);
  const [stashMessage, setStashMessage] = useState('');
  const [stashIncludeUntracked, setStashIncludeUntracked] = useState(true);

  const loadStashes = useCallback(async () => {
    if (!enabled || !status?.available) {
      setStashes([]);
      return;
    }
    try {
      const res = await window.electron.git.stashList();
      setStashes(res.available ? res.stashes : []);
    } catch {
      setStashes([]);
    }
  }, [enabled, status?.available]);

  useEffect(() => {
    void loadStashes();
  }, [loadStashes, status]);

  useEffect(() => {
    if (!stashModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        setStashModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stashModalOpen, busy]);

  const handleStashSave = () =>
    void runAction(async () => {
      const res = await window.electron.git.stashSave({
        message: stashMessage,
        includeUntracked: stashIncludeUntracked,
      });
      if (!res.ok) {
        onError(res.message || '贮藏失败');
        return;
      }
      setStashModalOpen(false);
      setStashMessage('');
      setStashesOpen(true);
      if (res.message) onInfo(res.message);
      await onWorktreeChanged();
      await loadStashes();
    });

  const handleStashApply = (stash: GitStashEntry, pop: boolean) =>
    void runAction(async () => {
      const res = await window.electron.git.stashApply({
        ref: stash.ref,
        pop,
      });
      if (!res.ok) {
        onError(res.message || '应用贮藏失败');
        return;
      }
      if (res.message) onInfo(res.message);
      await onWorktreeChanged();
      await loadStashes();
    });

  return (
    <>
      <div className="git-group git-section-divider">
        <div className="git-group-header">
          <button
            type="button"
            className="git-group-toggle"
            onClick={() => setStashesOpen((v) => !v)}
            aria-expanded={stashesOpen}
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
              className={stashesOpen ? 'rotated' : ''}
            >
              <path d="m6 4 4 4-4 4" />
            </svg>
            <span>贮藏</span>
            <span className="git-group-count">{stashes.length}</span>
          </button>
          <div className="git-group-actions">
            <button
              type="button"
              className="git-mini-btn"
              title="贮藏当前更改 (Stash)"
              aria-label="贮藏当前更改"
              disabled={busy || !hasChanges}
              onClick={() => {
                setStashMessage('');
                setStashIncludeUntracked(true);
                setStashModalOpen(true);
              }}
            >
              +
            </button>
          </div>
        </div>

        {stashesOpen ? (
          stashes.length === 0 ? (
            <div className="git-section-empty muted small">暂无贮藏记录</div>
          ) : (
            <ul className="git-list">
              {stashes.map((stash) => (
                <li key={stash.ref} className="git-stash-row">
                  <div className="git-stash-main" title={stash.message}>
                    <div className="git-stash-msg">{stash.message}</div>
                    <div className="git-stash-meta">
                      <span>{stash.ref}</span>
                      {stash.relativeDate ? (
                        <span> · {stash.relativeDate}</span>
                      ) : null}
                    </div>
                  </div>
                  <div className="git-row-actions">
                    <button
                      type="button"
                      className="git-mini-btn git-text-btn"
                      title="应用贮藏（保留记录）"
                      disabled={busy}
                      onClick={() => handleStashApply(stash, false)}
                    >
                      应用
                    </button>
                    <button
                      type="button"
                      className="git-mini-btn git-text-btn"
                      title="弹出贮藏（应用并删除记录）"
                      disabled={busy}
                      onClick={() => handleStashApply(stash, true)}
                    >
                      弹出
                    </button>
                    <button
                      type="button"
                      className="git-mini-btn danger"
                      title="删除此贮藏"
                      aria-label={`删除 ${stash.ref}`}
                      disabled={busy}
                      onClick={() => onRequestDrop(stash)}
                    >
                      ×
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )
        ) : null}
      </div>

      {stashModalOpen ? (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!busy) setStashModalOpen(false);
          }}
        >
          <div className="modal small" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">贮藏更改 (Stash)</div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleStashSave();
              }}
            >
              <div className="modal-body">
                <input
                  type="text"
                  className="dialog-input"
                  placeholder="可选说明，留空使用默认描述"
                  value={stashMessage}
                  autoFocus
                  disabled={busy}
                  onChange={(e) => setStashMessage(e.target.value)}
                />
                <label className="git-amend-row" style={{ marginTop: 10 }}>
                  <input
                    type="checkbox"
                    checked={stashIncludeUntracked}
                    disabled={busy}
                    onChange={(e) => setStashIncludeUntracked(e.target.checked)}
                  />
                  <span>包含未跟踪文件 (-u)</span>
                </label>
              </div>
              <div className="modal-actions">
                <button
                  type="button"
                  className="ghost"
                  disabled={busy}
                  onClick={() => setStashModalOpen(false)}
                >
                  取消
                </button>
                <button type="submit" disabled={busy}>
                  {busy ? '贮藏中…' : '确认贮藏'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </>
  );
}
