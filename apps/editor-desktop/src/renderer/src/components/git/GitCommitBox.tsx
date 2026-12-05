import type { RefObject } from 'react';

/** 提交输入框、AI 生成按钮、Amend 开关及提交/提示状态区 */
export function GitCommitBox({
  commitInputRef,
  message,
  amend,
  busy,
  generatingAi,
  canAmend,
  hasChanges,
  conflictCount,
  stagedCount,
  unstagedCount,
  branchLabel,
  infoMessage,
  actionError,
  onMessageChange,
  onToggleAmend,
  onCommit,
  onGenerateAi,
  onClearInfo,
  onClearError,
}: {
  commitInputRef: RefObject<HTMLTextAreaElement | null>;
  message: string;
  amend: boolean;
  busy: boolean;
  generatingAi: boolean;
  canAmend: boolean;
  hasChanges: boolean;
  conflictCount: number;
  stagedCount: number;
  unstagedCount: number;
  branchLabel?: string;
  infoMessage: string;
  actionError: string;
  onMessageChange: (value: string) => void;
  onToggleAmend: (checked: boolean) => void;
  onCommit: () => void;
  onGenerateAi: () => void;
  onClearInfo: () => void;
  onClearError: () => void;
}) {
  const commitButtonLabel = amend
    ? '修改上次提交'
    : stagedCount > 0
      ? `提交 (${stagedCount})`
      : '提交';

  const commitDisabled =
    busy ||
    generatingAi ||
    conflictCount > 0 ||
    (!amend && stagedCount === 0 && unstagedCount === 0);

  return (
    <div className="git-commit-box">
      <div className="git-commit-input-wrap">
        <textarea
          ref={commitInputRef}
          className="git-commit-input"
          rows={2}
          value={message}
          disabled={busy}
          placeholder={
            amend
              ? '修改上次提交信息 (Ctrl+Enter)'
              : `消息 (Ctrl+Enter 提交到 "${branchLabel ?? '当前分支'}")`
          }
          onChange={(e) => onMessageChange(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              onCommit();
            }
          }}
        />
        <button
          type="button"
          className={`git-ai-btn${generatingAi ? ' loading' : ''}`}
          title="AI 生成提交信息（优先基于暂存区，无暂存时基于工作区改动）"
          aria-label="AI 生成提交信息"
          disabled={busy || generatingAi || !hasChanges}
          onClick={onGenerateAi}
        >
          <svg
            viewBox="0 0 16 16"
            width="13"
            height="13"
            fill="currentColor"
            aria-hidden
          >
            <path d="M8 1.2 9.4 5.1 13.3 6.5 9.4 7.9 8 11.8 6.6 7.9 2.7 6.5 6.6 5.1 8 1.2ZM12.8 10.2l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8ZM3.3 10.4l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5.5-1.3Z" />
          </svg>
        </button>
      </div>

      <label className="git-amend-row">
        <input
          type="checkbox"
          checked={amend}
          disabled={!canAmend || busy}
          onChange={(e) => onToggleAmend(e.target.checked)}
        />
        <span>修改上次提交 (Amend)</span>
      </label>

      <button
        type="button"
        className="git-commit-btn"
        disabled={commitDisabled}
        onClick={onCommit}
      >
        {busy ? '处理中…' : generatingAi ? 'AI 生成中…' : commitButtonLabel}
      </button>

      {conflictCount > 0 ? (
        <div className="git-warning-banner">
          存在 {conflictCount} 个合并冲突，请解决并暂存后再提交
        </div>
      ) : null}

      {infoMessage ? (
        <div className="git-info-banner">
          <span>{infoMessage}</span>
          <button
            type="button"
            className="git-error-close"
            aria-label="关闭通知"
            onClick={onClearInfo}
          >
            ×
          </button>
        </div>
      ) : null}

      {actionError ? (
        <div className="git-error-banner">
          <span>{actionError}</span>
          <button
            type="button"
            className="git-error-close"
            aria-label="关闭提示"
            onClick={onClearError}
          >
            ×
          </button>
        </div>
      ) : null}
    </div>
  );
}
