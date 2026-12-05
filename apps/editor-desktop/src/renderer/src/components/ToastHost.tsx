import { useEffect, useState } from 'react';
import type { AppToast } from '../errors';

function ToastCard({
  toast,
  onDismiss,
}: {
  toast: AppToast;
  onDismiss: (id: string) => void;
}) {
  const [detailOpen, setDetailOpen] = useState(false);
  const [paused, setPaused] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (paused || detailOpen) return;
    const timer = setTimeout(() => onDismiss(toast.id), 5000);
    return () => clearTimeout(timer);
  }, [toast.id, paused, detailOpen, onDismiss]);

  const copyDetail = async () => {
    const text = toast.detail || toast.message;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* 剪贴板不可用时忽略 */
    }
  };

  return (
    <div
      className={`toast-item ${toast.kind}`}
      role="status"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div className="toast-main">
        <span className="toast-icon" aria-hidden="true">
          {toast.kind === 'info' ? (
            <svg
              viewBox="0 0 16 16"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="8" cy="8" r="5.8" />
              <path d="M8 7.2v3.6" />
              <path d="M8 5.2h.01" />
            </svg>
          ) : (
            <svg
              viewBox="0 0 16 16"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M8 2.4 14 13H2L8 2.4Z" />
              <path d="M8 6.4v3" />
              <path d="M8 11.3h.01" />
            </svg>
          )}
        </span>
        <span className="toast-msg">{toast.message}</span>
        <div className="toast-actions">
          {toast.detail ? (
            <button
              type="button"
              className="toast-action-btn"
              onClick={() => setDetailOpen((v) => !v)}
            >
              {detailOpen ? '收起' : '详情'}
            </button>
          ) : null}
          <button
            type="button"
            className="toast-close-btn"
            aria-label="关闭提示"
            title="关闭"
            onClick={() => onDismiss(toast.id)}
          >
            ×
          </button>
        </div>
      </div>
      {detailOpen && toast.detail ? (
        <div className="toast-detail-wrap">
          <pre className="toast-detail">{toast.detail}</pre>
          <button
            type="button"
            className="toast-copy-btn"
            onClick={() => void copyDetail()}
          >
            {copied ? '已复制' : '复制详情'}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** 右下角非阻塞浮动提示栈：自动消失、去重、支持查看原始详情 */
export function ToastHost({
  toasts,
  onDismiss,
}: {
  toasts: AppToast[];
  onDismiss: (id: string) => void;
}) {
  if (!toasts.length) return null;
  return (
    <div className="toast-stack" aria-live="polite">
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>
  );
}
