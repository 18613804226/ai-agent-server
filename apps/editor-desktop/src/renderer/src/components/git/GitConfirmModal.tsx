import { useEffect } from 'react';
import type { GitChangeEntry, GitStashEntry } from '../../../../shared/git';
import type { ConfirmState } from './shared';

/** 危险/批量 Git 操作二次确认弹窗 */
export function GitConfirmModal({
  confirm,
  busy,
  lastCommitSubject,
  onClose,
  onDiscard,
  onUndoLastCommit,
  onStageAllAndCommit,
  onDropStash,
}: {
  confirm: NonNullable<ConfirmState>;
  busy: boolean;
  lastCommitSubject?: string;
  onClose: () => void;
  onDiscard: (entries: GitChangeEntry[]) => void;
  onUndoLastCommit: () => void;
  onStageAllAndCommit: () => void;
  onDropStash: (stash: GitStashEntry) => void;
}) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div className="modal small" onClick={(e) => e.stopPropagation()}>
        {confirm.kind === 'discardSingle' ? (
          <>
            <div className="modal-title">
              {confirm.entry.untracked ? '删除未跟踪文件？' : '放弃更改？'}
            </div>
            <div className="modal-body">
              <p className="confirm-message">
                {confirm.entry.untracked
                  ? `确定将未跟踪文件“${confirm.entry.gitPath}”移入回收站吗？`
                  : `确定放弃对“${confirm.entry.gitPath}”的未暂存更改并恢复到暂存区/HEAD 状态吗？此操作不可撤销。`}
              </p>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="ghost"
                disabled={busy}
                onClick={onClose}
              >
                取消
              </button>
              <button
                type="button"
                className="danger-btn"
                disabled={busy}
                onClick={() => onDiscard([confirm.entry])}
              >
                {confirm.entry.untracked ? '移入回收站' : '放弃更改'}
              </button>
            </div>
          </>
        ) : null}

        {confirm.kind === 'discardAll' ? (
          <>
            <div className="modal-title">放弃全部工作区更改？</div>
            <div className="modal-body">
              <p className="confirm-message">
                确定放弃全部 {confirm.entries.length}{' '}
                项未暂存更改吗？已跟踪文件会恢复原状，未跟踪文件将被移入回收站。
              </p>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="ghost"
                disabled={busy}
                onClick={onClose}
              >
                取消
              </button>
              <button
                type="button"
                className="danger-btn"
                disabled={busy}
                onClick={() => onDiscard(confirm.entries)}
              >
                全部放弃
              </button>
            </div>
          </>
        ) : null}

        {confirm.kind === 'undoLastCommit' ? (
          <>
            <div className="modal-title">撤销上次提交？</div>
            <div className="modal-body">
              <p className="confirm-message">
                将执行软回滚，撤销最近一次提交并把改动保留在暂存区。
                {lastCommitSubject ? `\n上次提交：“${lastCommitSubject}”` : ''}
              </p>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="ghost"
                disabled={busy}
                onClick={onClose}
              >
                取消
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onUndoLastCommit}
              >
                撤销提交
              </button>
            </div>
          </>
        ) : null}

        {confirm.kind === 'stageAllAndCommit' ? (
          <>
            <div className="modal-title">暂存并提交全部更改？</div>
            <div className="modal-body">
              <p className="confirm-message">
                当前没有已暂存的更改。是否自动暂存全部 {confirm.count}{' '}
                项工作区更改并立即提交？
              </p>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="ghost"
                disabled={busy}
                onClick={onClose}
              >
                取消
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onStageAllAndCommit}
              >
                暂存全部并提交
              </button>
            </div>
          </>
        ) : null}

        {confirm.kind === 'dropStash' ? (
          <>
            <div className="modal-title">删除贮藏？</div>
            <div className="modal-body">
              <p className="confirm-message">
                确定删除 {confirm.stash.ref}（{confirm.stash.message}
                ）吗？此操作不可撤销。
              </p>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="ghost"
                disabled={busy}
                onClick={onClose}
              >
                取消
              </button>
              <button
                type="button"
                className="danger-btn"
                disabled={busy}
                onClick={() => onDropStash(confirm.stash)}
              >
                删除贮藏
              </button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
