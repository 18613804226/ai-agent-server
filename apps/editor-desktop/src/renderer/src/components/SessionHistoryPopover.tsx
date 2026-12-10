import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChatSession } from './ChatMessage';

interface SessionHistoryPopoverProps {
  sessions: ChatSession[];
  activeId: string;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
  onClearOthers: () => void;
  onClose: () => void;
}

function formatRelativeTime(ts: number): string {
  if (!ts) return '';
  const now = Date.now();
  const diff = Math.max(0, now - ts);
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  const d = new Date(ts);
  const today = new Date(now);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate()
  ) {
    return `今天 ${hh}:${mm}`;
  }
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${month}-${day} ${hh}:${mm}`;
}

/** 聊天区右上角历史会话管理浮层：搜索、按更新时间排序、原地重命名、删除与清理其他会话 */
export function SessionHistoryPopover({
  sessions,
  activeId,
  onSelect,
  onRename,
  onDelete,
  onClearOthers,
  onClose,
}: SessionHistoryPopoverProps) {
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [confirmClearOthers, setConfirmClearOthers] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    requestAnimationFrame(() => searchRef.current?.focus());
  }, []);

  useEffect(() => {
    if (editingId) {
      requestAnimationFrame(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      });
    }
  }, [editingId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (editingId) {
        setEditingId(null);
        return;
      }
      if (confirmClearOthers) {
        setConfirmClearOthers(false);
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [editingId, confirmClearOthers, onClose]);

  const sortedAndFiltered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...sessions].sort(
      (a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0),
    );
    if (!q) return sorted;
    return sorted.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.messages.some((m) => m.content.toLowerCase().includes(q)),
    );
  }, [sessions, query]);

  const startRename = (s: ChatSession) => {
    setEditingId(s.id);
    setDraftTitle(s.title);
    setConfirmClearOthers(false);
  };

  const commitRename = (id: string) => {
    const next = draftTitle.trim();
    if (next) onRename(id, next);
    setEditingId(null);
  };

  return (
    <div
      className="session-history-popover"
      role="dialog"
      aria-label="历史会话管理"
    >
      <div className="session-history-search">
        <input
          ref={searchRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索会话标题或消息内容…"
          aria-label="搜索历史会话"
        />
        {query ? (
          <button
            type="button"
            className="session-history-clear-query"
            onClick={() => setQuery('')}
            title="清空搜索"
          >
            ×
          </button>
        ) : null}
      </div>

      <div className="session-history-list">
        {sortedAndFiltered.length === 0 ? (
          <div className="session-history-empty">没有匹配的历史会话</div>
        ) : (
          sortedAndFiltered.map((s) => {
            const isActive = s.id === activeId;
            const isEditing = editingId === s.id;
            const count = s.messages.length;
            const rel = formatRelativeTime(s.updatedAt || s.createdAt);
            return (
              <div
                key={s.id}
                className={`session-history-item${isActive ? ' active' : ''}`}
              >
                {isEditing ? (
                  <input
                    ref={renameInputRef}
                    type="text"
                    className="session-history-rename-input"
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    onBlur={() => commitRename(s.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitRename(s.id);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        setEditingId(null);
                      }
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="session-history-main"
                    onClick={() => {
                      onSelect(s.id);
                      onClose();
                    }}
                    onDoubleClick={(e) => {
                      e.preventDefault();
                      startRename(s);
                    }}
                    title={`${s.title}（双击重命名）`}
                  >
                    <span className="session-history-title-row">
                      {isActive ? (
                        <span className="session-history-dot" aria-label="当前会话" />
                      ) : null}
                      <span className="session-history-title">{s.title}</span>
                    </span>
                    <span className="session-history-meta">
                      {count} 条消息{rel ? ` · ${rel}` : ''}
                    </span>
                  </button>
                )}

                {!isEditing ? (
                  <div className="session-history-row-actions">
                    <button
                      type="button"
                      className="session-history-icon-btn"
                      title="重命名"
                      aria-label={`重命名 ${s.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        startRename(s);
                      }}
                    >
                      <svg
                        viewBox="0 0 16 16"
                        width="13"
                        height="13"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M11.3 2.7a1.5 1.5 0 0 1 2.1 2.1L5.6 12.6 2.5 13.5l.9-3.1 7.9-7.7Z" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className="session-history-icon-btn danger"
                      title="删除会话"
                      aria-label={`删除 ${s.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDelete(s.id);
                      }}
                    >
                      <svg
                        viewBox="0 0 16 16"
                        width="13"
                        height="13"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M3 4.5h10M6 4.5V3h4v1.5M5 4.5v8.5h6V4.5" />
                      </svg>
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>

      <div className="session-history-foot">
        <span className="session-history-count">共 {sessions.length} 个会话</span>
        {sessions.length > 1 ? (
          confirmClearOthers ? (
            <div className="session-history-confirm">
              <button
                type="button"
                className="session-history-foot-btn danger"
                onClick={() => {
                  onClearOthers();
                  setConfirmClearOthers(false);
                }}
              >
                确认清空 {sessions.length - 1} 个
              </button>
              <button
                type="button"
                className="session-history-foot-btn"
                onClick={() => setConfirmClearOthers(false)}
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="session-history-foot-btn"
              onClick={() => setConfirmClearOthers(true)}
            >
              清空其他
            </button>
          )
        ) : null}
      </div>
    </div>
  );
}
