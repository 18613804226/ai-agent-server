import { useEffect, useState } from 'react';
import { diffLines } from '../../diff';
import type {
  PendingApproval,
  PendingClarification,
} from '../../hooks/useAgentRun';
import type { ApprovalPreview } from '../../mode/types';
import { writeTagLabel } from './toolMeta';

function useCountdownSeconds(startedAt: number, timeoutMs: number): number {
  const calc = () =>
    Math.max(0, Math.ceil((startedAt + timeoutMs - Date.now()) / 1000));
  const [leftSec, setLeftSec] = useState(calc);

  useEffect(() => {
    setLeftSec(calc());
    const timer = setInterval(() => {
      setLeftSec(calc());
    }, 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startedAt, timeoutMs]);

  return leftSec;
}

/** 聊天流内联 ask_user 提问卡：选项按钮 + 自定义输入 + 60s 倒计时 */
export function InlineAskUserCard({
  clarification,
  onRespond,
}: {
  clarification: PendingClarification;
  onRespond: (answer: string) => void;
}) {
  const [customInput, setCustomInput] = useState('');
  const leftSec = useCountdownSeconds(
    clarification.startedAt,
    clarification.timeoutMs,
  );
  const urgent = leftSec <= 15;

  return (
    <div className="ask-card" role="region" aria-label="AI 向你提问">
      <div className="ask-card-head">
        <span className="ask-card-badge">
          <svg
            viewBox="0 0 16 16"
            width="13"
            height="13"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="6" />
            <path d="M6.4 6.2a1.7 1.7 0 1 1 2.9 1.2c-.7.6-1.3 1-1.3 1.9" />
            <path d="M8 11.7h.01" />
          </svg>
          AI 向你提问
        </span>
        <span className={`ask-countdown${urgent ? ' urgent' : ''}`}>
          {leftSec}s 后按默认继续
        </span>
      </div>
      <div className="ask-question">{clarification.question}</div>
      {clarification.options.length ? (
        <div className="ask-options">
          {clarification.options.map((option) => (
            <button
              key={option}
              type="button"
              className="ask-option-btn"
              onClick={() => onRespond(option)}
            >
              {option}
            </button>
          ))}
        </div>
      ) : null}
      {clarification.allowCustom ? (
        <form
          className="ask-custom-form"
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = customInput.trim();
            if (!trimmed) return;
            onRespond(trimmed);
            setCustomInput('');
          }}
        >
          <input
            className="dialog-input"
            value={customInput}
            onChange={(e) => setCustomInput(e.target.value)}
            placeholder="输入其他回答…"
            autoFocus
          />
          <button
            type="submit"
            className="ask-submit-btn"
            disabled={!customInput.trim()}
          >
            提交
          </button>
        </form>
      ) : null}
    </div>
  );
}

/** 已完成的 ask_user 独立记录卡：始终显式展示提问与选择结果或超时状态 */
export function AskUserHistoryCard({
  question,
  result,
  timedOut,
}: {
  question: string;
  result?: string;
  timedOut?: boolean;
}) {
  const isTimedOut = Boolean(
    timedOut ||
      (result !== undefined &&
        (!result.trim() ||
          /未响应|超时/.test(result) ||
          /^用户的选择：\s*$/.test(result))),
  );
  const cleanedAnswer = result
    ? result.replace(/^用户的选择：/, '').trim()
    : '';

  return (
    <div
      className={`ask-history-card${isTimedOut ? ' is-timeout' : ''}`}
      role="region"
      aria-label="提问记录"
    >
      <div className="ask-card-head">
        <span className="ask-card-badge">AI 提问</span>
        {result === undefined && !isTimedOut ? (
          <span className="ask-history-status pending">等待回答中…</span>
        ) : isTimedOut ? (
          <span className="ask-history-status timed-out">
            超时，已按默认执行
          </span>
        ) : (
          <span className="ask-history-status answered">
            已选择：{cleanedAnswer || '已提交'}
          </span>
        )}
      </div>
      {question ? <div className="ask-history-question">{question}</div> : null}
    </div>
  );
}

/** 聊天流内联写操作 / 命令确认卡：SQL 预览 + 直接允许/拒绝 + 倒计时 */
export function InlineApprovalCard({
  approval,
  onRespond,
}: {
  approval: PendingApproval;
  onRespond: (approved: boolean) => void;
}) {
  const leftSec = useCountdownSeconds(approval.startedAt, approval.timeoutMs);
  const badge = writeTagLabel(approval.toolName) ?? '确认';
  const sqlArg =
    approval.toolName === 'execute_sql' && typeof approval.args.sql === 'string'
      ? approval.args.sql.trim()
      : null;

  const previews: ApprovalPreview[] = approval.preview?.length
    ? approval.preview
    : [{ kind: 'command', command: JSON.stringify(approval.args, null, 2) }];

  return (
    <div className="inline-approval-card" role="region" aria-label="写操作确认">
      <div className="inline-approval-head">
        <span className="inline-approval-title">
          <span className="step-write-badge">{badge}</span>
          <span className="inline-approval-tool">{approval.toolName}</span>
          <span className="inline-approval-hint">需要你确认执行</span>
        </span>
        <span className={`ask-countdown${leftSec <= 15 ? ' urgent' : ''}`}>
          剩余 {leftSec}s
        </span>
      </div>
      <div className="inline-approval-body">
        {sqlArg ? (
          <pre className="inline-sql-pre">{sqlArg}</pre>
        ) : (
          previews.map((preview, idx) => (
            <div key={idx} className="approval-preview">
              {preview.path ? (
                <div className="approval-path">
                  {preview.kind === 'rename' && preview.from
                    ? `${preview.from} → ${preview.path}`
                    : preview.path}
                </div>
              ) : null}
              {preview.kind === 'command' ? (
                <pre className="inline-sql-pre">{preview.command}</pre>
              ) : (
                <div className="approval-diff">
                  {diffLines(preview.before ?? '', preview.after ?? '').map(
                    (line, lineIndex) => (
                      <div
                        key={lineIndex}
                        className={`diff-line diff-${line.type}`}
                      >
                        <span className="diff-sign">
                          {line.type === 'add'
                            ? '+'
                            : line.type === 'del'
                              ? '-'
                              : ' '}
                        </span>
                        <span className="diff-text">{line.text || ' '}</span>
                      </div>
                    ),
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>
      <div className="inline-approval-actions">
        <button
          type="button"
          className="inline-approve-btn"
          onClick={() => onRespond(true)}
        >
          允许
        </button>
        <button
          type="button"
          className="inline-reject-btn"
          onClick={() => onRespond(false)}
        >
          拒绝
        </button>
      </div>
    </div>
  );
}
