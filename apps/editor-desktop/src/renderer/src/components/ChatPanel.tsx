import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { ChatMessage, formatElapsed, type ChatMsg } from './ChatMessage';
import { ChatPromptRail } from './ChatPromptRail';
import { InlineApprovalCard, InlineAskUserCard } from './chat/InlineCards';
import { Composer } from './Composer';
import { GraphHistoryPopover } from './GraphHistoryPopover';
import { SessionHistoryPopover } from './SessionHistoryPopover';
import { TodoPanel } from './TodoPanel';
import type { ProjectRuleSummary } from '../../../shared/inline-edit';
import {
  aggregateChanges,
  changeLabel,
  changeRatioBlocks,
  changeTitle,
  splitPathParts,
} from '../diff';
import type { RunCheckpointInfo } from '../electron';
import type {
  PendingApproval,
  PendingClarification,
} from '../hooks/useAgentRun';
import type {
  AgentMode,
  AppConfig,
  FileChange,
  TodoItem,
} from '../mode/types';
import type { ChatSession } from './ChatMessage';

/**
 * 右侧聊天区：标题、消息流、改动列表、输入区、状态栏。
 * 只负责展示与转发，状态和 agent 逻辑由父组件提供。
 */
export function ChatPanel({
  mode,
  sessionId,
  sessions,
  activeId,
  onCreateSession,
  onSelectSession,
  onDeleteSession,
  onRenameSession,
  onClearOtherSessions,
  messages,
  streaming,
  elapsedMs,
  changes,
  todos,
  activeDiff,
  runState,
  checkpoint,
  input,
  setInput,
  images,
  setImages,
  mentionFiles,
  projectRules = [],
  config,
  currentModel,
  modelGroups,
  modelOptions,
  chatRef,
  inputRef,
  onSend,
  onStop,
  onPause,
  onResume,
  onCancel,
  onUndo,
  onLoadGraphHistory,
  onTimeTravel,
  onSelectDiff,
  onModelChange,
  onToggleApproval,
  onOpenFile,
  onOpenBrowser,
  pendingApproval,
  pendingClarification,
  onRespondApproval,
  onRespondClarification,
  onApplyDiff,
  onRevertChanges,
  onSaveChanges,
  onApplyPending,
  onRevertPending,
}: {
  mode: AgentMode;
  sessionId: string;
  onOpenBrowser?: (url: string) => void;
  onApplyDiff: (path: string, content: string) => void;
  onRevertChanges?: (changes: FileChange[]) => void;
  onSaveChanges: () => void;
  onApplyPending?: (changes: FileChange[]) => void;
  onRevertPending?: (changes: FileChange[]) => void;
  sessions: ChatSession[];
  activeId: string;
  onCreateSession: () => void;
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onRenameSession: (id: string, title: string) => void;
  onClearOtherSessions: () => void;
  messages: ChatMsg[];
  streaming: boolean;
  elapsedMs: number;
  changes: FileChange[];
  todos: TodoItem[];
  activeDiff: FileChange | null;
  runState: string;
  checkpoint: RunCheckpointInfo | null;
  input: string;
  setInput: (v: string | ((prev: string) => string)) => void;
  images: string[];
  setImages: (v: string[] | ((prev: string[]) => string[])) => void;
  mentionFiles: string[];
  projectRules?: ProjectRuleSummary[];
  config: AppConfig | null;
  currentModel: string;
  modelGroups: { provider: string; models: { id: string; label: string }[] }[];
  modelOptions: { id: string; label: string }[];
  chatRef: RefObject<HTMLDivElement | null>;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onSend: () => void;
  onStop: () => void;
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
  onUndo: () => void;
  onLoadGraphHistory?: () => Promise<import('../mode/types').GraphCheckpointSummary[]>;
  onTimeTravel?: (checkpointId: string, overridePrompt?: string) => void;
  onSelectDiff: (c: FileChange, list?: FileChange[]) => void;
  onModelChange: (id: string) => void;
  onToggleApproval: () => void;
  onOpenFile?: (path: string, fallbackDiff?: FileChange) => void;
  pendingApproval?: PendingApproval | null;
  pendingClarification?: PendingClarification | null;
  onRespondApproval?: (approved: boolean) => void;
  onRespondClarification?: (answer: string) => void;
}) {
  const stickToBottomRef = useRef(true);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [graphHistoryOpen, setGraphHistoryOpen] = useState(false);
  const historyWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!historyOpen && !graphHistoryOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        historyWrapRef.current &&
        !historyWrapRef.current.contains(e.target as Node)
      ) {
        setHistoryOpen(false);
        setGraphHistoryOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [historyOpen, graphHistoryOpen]);

  /** 用户手动滚动后，离开底部就中断自动贴底 */
  const onScroll = () => {
    const el = chatRef.current;
    if (!el) return;
    stickToBottomRef.current =
      el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  // 用 layout effect + 直接设置 scrollTop，避免绘制后跳动
  useLayoutEffect(() => {
    if (stickToBottomRef.current) {
      const el = chatRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }
  }, [messages, changes, pendingApproval, pendingClarification, chatRef]);

  // 切换会话时回到底部
  useEffect(() => {
    stickToBottomRef.current = true;
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight });
  }, [sessionId]);

  const aggregatedChanges = useMemo(
    () => aggregateChanges(changes),
    [changes],
  );
  const aggregatedList = useMemo(
    () => aggregatedChanges.map((item) => item.change),
    [aggregatedChanges],
  );
  const totalAdded = aggregatedChanges.reduce((sum, s) => sum + s.added, 0);
  const totalDeleted = aggregatedChanges.reduce((sum, s) => sum + s.deleted, 0);

  return (
    <section className="chat">
      <div className="chat-header">
        <span className="chat-header-title">AI 助手</span>
        <div className="session-tabs">
          {sessions.map((s) => (
            <div
              key={s.id}
              className={`session-tab${s.id === activeId ? ' active' : ''}`}
            >
              <button
                type="button"
                className="session-tab-label"
                title={s.title}
                onClick={() => onSelectSession(s.id)}
              >
                {s.title}
              </button>
              <button
                type="button"
                className="session-tab-close"
                title="删除任务"
                onClick={() => onDeleteSession(s.id)}
              >
                ×
              </button>
            </div>
          ))}
          <button
            type="button"
            className="session-tab-new"
            title="新建任务"
            onClick={onCreateSession}
          >
            +
          </button>
        </div>
        <div className="chat-header-actions" ref={historyWrapRef}>
          {config?.agentEngine === 'langgraph' &&
          onTimeTravel &&
          onLoadGraphHistory ? (
            <button
              type="button"
              className={`icon-btn${graphHistoryOpen ? ' active' : ''}`}
              title="LangGraph 检查点轨迹与时间旅行"
              aria-label="LangGraph 时间旅行"
              aria-expanded={graphHistoryOpen}
              onClick={() => {
                setHistoryOpen(false);
                setGraphHistoryOpen((v) => !v);
              }}
            >
              <svg
                viewBox="0 0 16 16"
                width="15"
                height="15"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="3.5" cy="8" r="1.5" />
                <circle cx="12.5" cy="4" r="1.5" />
                <circle cx="12.5" cy="12" r="1.5" />
                <path d="M5 7.5 11 4.5M5 8.5l6 3" />
              </svg>
            </button>
          ) : null}
          <button
            type="button"
            className={`icon-btn${historyOpen ? ' active' : ''}`}
            title={`历史会话 (${sessions.length})`}
            aria-label="历史会话"
            aria-expanded={historyOpen}
            onClick={() => {
              setGraphHistoryOpen(false);
              setHistoryOpen((v) => !v);
            }}
          >
            <svg
              viewBox="0 0 16 16"
              width="15"
              height="15"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="8" cy="8" r="5.5" />
              <path d="M8 5v3.2l2.1 1.4" />
            </svg>
          </button>
          {historyOpen ? (
            <SessionHistoryPopover
              sessions={sessions}
              activeId={activeId}
              onSelect={onSelectSession}
              onRename={onRenameSession}
              onDelete={onDeleteSession}
              onClearOthers={onClearOtherSessions}
              onClose={() => setHistoryOpen(false)}
            />
          ) : null}
          {graphHistoryOpen && onTimeTravel && onLoadGraphHistory ? (
            <GraphHistoryPopover
              sessionId={sessionId}
              streaming={streaming}
              onLoadHistory={onLoadGraphHistory}
              onTimeTravel={onTimeTravel}
              onClose={() => setGraphHistoryOpen(false)}
            />
          ) : null}
        </div>
      </div>
      <div className="chat-body-wrap">
        <div className="chat-body" ref={chatRef} onScroll={onScroll}>
        {todos.length ? <TodoPanel todos={todos} /> : null}
        {messages.length === 0 && (
          <div className="muted chat-hint">
            试试：帮我看下工作区里有哪些文件 / 读一下 xxx 文件
          </div>
        )}
        {messages.map((m, i) => (
          <ChatMessage
            key={m.id}
            msg={m}
            streaming={streaming}
            isLatest={i === messages.length - 1}
            hasPendingClarification={Boolean(pendingClarification)}
            workspaceFiles={mentionFiles}
            activeDiff={activeDiff}
            onOpenFile={onOpenFile}
            onOpenBrowser={onOpenBrowser}
            onSelectDiff={onSelectDiff}
            onApplyDiff={onApplyDiff}
            onRevertChanges={onRevertChanges}
            onSaveChanges={onSaveChanges}
            onApplyPending={onApplyPending}
            onRevertPending={onRevertPending}
          />
        ))}
        {pendingApproval && onRespondApproval ? (
          <InlineApprovalCard
            approval={pendingApproval}
            onRespond={onRespondApproval}
          />
        ) : null}
        {pendingClarification && onRespondClarification ? (
          <InlineAskUserCard
            clarification={pendingClarification}
            onRespond={onRespondClarification}
          />
        ) : null}
        {streaming ? (
          <div className="generating">
            <span className="gen-dots">
              <span className="gen-dot" />
              <span className="gen-dot" />
              <span className="gen-dot" />
            </span>
            生成中
            <span className="generating-timer">
              ⏱ {formatElapsed(elapsedMs)}
            </span>
          </div>
        ) : null}
        {aggregatedChanges.length > 0 && (
          <div className="changes">
            <div className="changes-title">
              <span>
                {aggregatedChanges.length} 个文件 ·{' '}
                <span className="changes-added">+{totalAdded}</span>{' '}
                <span className="changes-deleted">-{totalDeleted}</span>
              </span>
              <button
                type="button"
                className="changes-undo"
                onClick={onUndo}
              >
                撤销本轮
              </button>
            </div>
            <ul className="changes-list">
              {aggregatedChanges.map(({ change: c, added, deleted }, i) => {
                const { name, dir } = splitPathParts(c.path);
                const blocks = changeRatioBlocks(added, deleted);
                return (
                  <li key={`${c.kind}-${c.path}-${i}`}>
                    <button
                      type="button"
                      className={`changes-row ${
                        activeDiff?.path === c.path && activeDiff?.kind === c.kind
                          ? 'active'
                          : ''
                      }`}
                      onClick={() => onSelectDiff(c, aggregatedList)}
                      title={c.path}
                    >
                      <span
                        className={`badge badge-${c.kind}`}
                        title={changeTitle(c.kind)}
                      >
                        {changeLabel(c.kind)}
                      </span>
                      <span className="change-path-wrap">
                        <span className="change-file-name">{name}</span>
                        {dir ? (
                          <span className="change-file-dir">{dir}</span>
                        ) : null}
                      </span>
                      <span className="changes-stats">
                        {added > 0 || c.kind === 'created' ? (
                          <span className="changes-added">+{added}</span>
                        ) : null}
                        {deleted > 0 || c.kind === 'deleted' ? (
                          <span className="changes-deleted">-{deleted}</span>
                        ) : null}
                      </span>
                      <span
                        className="change-bar"
                        aria-hidden="true"
                        title={`+${added} -${deleted}`}
                      >
                        {blocks.map((kind, bi) => (
                          <span key={bi} className={`change-bar-seg ${kind}`} />
                        ))}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        </div>
        <ChatPromptRail containerRef={chatRef} messages={messages} />
      </div>
      <div className="composer-wrap">
        {runState === 'paused' && checkpoint ? (
          <div className="resume-banner">
            <span className="resume-text">
              任务已暂停：{checkpoint.query.slice(0, 60)}
            </span>
            <button type="button" onClick={onResume}>
              继续
            </button>
            <button type="button" className="ghost" onClick={onCancel}>
              放弃
            </button>
          </div>
        ) : null}
        <Composer
          input={input}
          setInput={setInput}
          images={images}
          setImages={setImages}
          streaming={streaming}
          onSend={onSend}
          onStop={onStop}
          onPause={onPause}
          mentionFiles={mentionFiles}
          projectRules={projectRules}
          config={config}
          mode={mode}
          currentModel={currentModel}
          modelGroups={modelGroups}
          modelOptions={modelOptions}
          onModelChange={onModelChange}
          onToggleApproval={onToggleApproval}
          inputRef={inputRef}
        />
      </div>
    </section>
  );
}
