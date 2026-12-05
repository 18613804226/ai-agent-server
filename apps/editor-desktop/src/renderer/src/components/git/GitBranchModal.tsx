import { useEffect, useState } from 'react';
import type { GitBranchInfo } from '../../../../shared/git';

/** 切换分支与创建新分支弹窗 */
export function GitBranchModal({
  busy,
  runAction,
  onClose,
  onSuccess,
}: {
  busy: boolean;
  runAction: (fn: () => Promise<void>) => Promise<void>;
  onClose: () => void;
  onSuccess: (infoMessage?: string) => Promise<void>;
}) {
  const [branchesLoading, setBranchesLoading] = useState(true);
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [branchFilter, setBranchFilter] = useState('');
  const [newBranchName, setNewBranchName] = useState('');
  const [branchError, setBranchError] = useState('');

  useEffect(() => {
    let cancelled = false;
    void window.electron.git
      .branches()
      .then((res) => {
        if (cancelled) return;
        if (!res.available) {
          setBranchError(res.message || '无法获取分支列表');
          setBranches([]);
        } else {
          setBranches(res.branches);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setBranchError(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => {
        if (!cancelled) setBranchesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  const handleCheckoutBranch = (branch: GitBranchInfo) => {
    if (branch.current || busy) return;
    setBranchError('');
    void runAction(async () => {
      const res = await window.electron.git.checkout({
        name: branch.name,
        remote: branch.remote,
      });
      if (!res.ok) {
        setBranchError(res.message || '切换分支失败');
        return;
      }
      await onSuccess(res.message);
    });
  };

  const handleCreateBranch = () => {
    const name = newBranchName.trim();
    if (!name || busy) {
      if (!name) setBranchError('请输入新分支名');
      return;
    }
    setBranchError('');
    void runAction(async () => {
      const res = await window.electron.git.createBranch({
        name,
        checkout: true,
      });
      if (!res.ok) {
        setBranchError(res.message || '创建分支失败');
        return;
      }
      setNewBranchName('');
      await onSuccess(res.message);
    });
  };

  const filterLower = branchFilter.trim().toLowerCase();
  const filteredBranches = filterLower
    ? branches.filter((b) => b.name.toLowerCase().includes(filterLower))
    : branches;
  const localBranches = filteredBranches.filter((b) => !b.remote);
  const remoteBranches = filteredBranches.filter((b) => b.remote);

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="modal git-branch-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-title">
          <span>切换或新建分支</span>
          <button
            type="button"
            className="modal-close"
            aria-label="关闭"
            disabled={busy}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="modal-body git-branch-modal-body">
          <input
            type="text"
            className="dialog-input git-branch-search"
            placeholder="搜索分支…"
            value={branchFilter}
            autoFocus
            onChange={(e) => setBranchFilter(e.target.value)}
          />

          <form
            className="git-branch-create"
            onSubmit={(e) => {
              e.preventDefault();
              handleCreateBranch();
            }}
          >
            <input
              type="text"
              className="dialog-input"
              placeholder="新分支名，如 feat/login"
              value={newBranchName}
              disabled={busy}
              onChange={(e) => {
                setNewBranchName(e.target.value);
                if (branchError) setBranchError('');
              }}
            />
            <button type="submit" disabled={busy || !newBranchName.trim()}>
              创建并切换
            </button>
          </form>

          {branchError ? (
            <div className="modal-error">⚠️ {branchError}</div>
          ) : null}

          <div className="git-branch-list-scroll">
            {branchesLoading ? (
              <div className="muted small">读取分支中…</div>
            ) : filteredBranches.length === 0 ? (
              <div className="muted small">没有匹配的分支</div>
            ) : (
              <>
                {localBranches.length ? (
                  <div className="git-branch-section">
                    <div className="git-branch-section-title">本地分支</div>
                    {localBranches.map((b) => (
                      <button
                        key={`local:${b.name}`}
                        type="button"
                        className={`git-branch-item${b.current ? ' current' : ''}`}
                        disabled={b.current || busy}
                        onClick={() => handleCheckoutBranch(b)}
                      >
                        <span className="git-branch-item-name">
                          {b.current ? '✓ ' : ''}
                          {b.name}
                        </span>
                        <span className="git-branch-item-meta">
                          {b.track || b.upstream || b.subject || ''}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : null}

                {remoteBranches.length ? (
                  <div className="git-branch-section">
                    <div className="git-branch-section-title">远程分支</div>
                    {remoteBranches.map((b) => (
                      <button
                        key={`remote:${b.name}`}
                        type="button"
                        className="git-branch-item"
                        disabled={busy}
                        onClick={() => handleCheckoutBranch(b)}
                      >
                        <span className="git-branch-item-name">{b.name}</span>
                        <span className="git-branch-item-meta">
                          {b.subject || '远程跟踪'}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
