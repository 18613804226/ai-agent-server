import { memo, useMemo, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  aggregateChanges,
  changeLabel,
  changeRatioBlocks,
  changeTitle,
  splitPathParts,
} from '../diff';
import {
  fileIconKind,
  fileIconLabel,
  matchUniquePath,
  normalizeFileCandidate,
  resolveWorkspacePath,
} from '../fileIcons';
import type { FileChange } from '../mode/types';
import { ImageLightbox } from './ImageLightbox';
import { AskUserHistoryCard } from './chat/InlineCards';
import {
  ProcessStepsGroup,
  type ProcessItem,
} from './chat/ProcessStepsGroup';
import { splitSystemMetaThought } from './chat/toolMeta';

/** 一个聊天任务（会话） */
export interface ChatSession {
  id: string;
  title: string;
  messages: ChatMsg[];
  input: string;
  images: string[];
  createdAt: number;
  updatedAt: number;
}

export interface ChatMsg {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** 用户本轮附带的图片（仅当前轮展示，不带入历史） */
  images?: string[];
  thought?: string;
  /** 按到达顺序排列的事件流（content / tool_call / tool_result 交错）；历史消息没有 */
  events?: ChatEventItem[];
  /** 本轮消耗的总 token 数（含输入） */
  tokens?: number;
  /** 本轮生成的 token 数（completion），用于计算真实生成速度 */
  completionTokens?: number;
  /** 本轮耗时（毫秒） */
  durationMs?: number;
  /** 本轮修改的文件（用于消息末尾预览/对比） */
  changes?: FileChange[];
}

export type ChatEventItem =
  | {
      type: 'thought';
      content: string;
      startedAt?: number;
      durationMs?: number;
    }
  | { type: 'content'; content: string }
  | {
      type: 'tool_call';
      name: string;
      args: Record<string, unknown>;
      index: number;
      result?: string;
      startedAt?: number;
      durationMs?: number;
      timedOut?: boolean;
    };

/** 渲染块：由事件流还原出的「段落 / 思考 / 工具 / 图片」序列 */
type MessageBlock =
  | { type: 'thought'; text: string; durationMs?: number }
  | { type: 'content'; text: string }
  | { type: 'images'; urls: string[] }
  | {
      type: 'tool';
      index: number;
      name: string;
      args: Record<string, unknown>;
      result?: string;
      durationMs?: number;
      timedOut?: boolean;
    };

/** 生成耗时格式化：<60s 显示 X.Xs，否则显示 m:ss */
export function formatElapsed(ms: number): string {
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  const remainder = Math.floor(sec % 60);
  return `${min}:${remainder.toString().padStart(2, '0')}`;
}

/**
 * 显示前兜底清洗：/agent 链路和历史消息不走服务端的 APP 清洗器，
 * 这里至少要认全 CRLF、全角空格 / NBSP 伪空行、行尾空白。
 * 桌面端用 Markdown 渲染，段落分隔要保留一个空行，不能压成单换行。
 */
function collapseBlankLines(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+\n/g, '\n')
    .replace(/(?:\n[^\S\n]*){3,}/g, '\n\n')
    .trim();
}

/**
 * 把事件流按到达顺序还原成渲染块：相邻 content / thought 合并，工具块保持原位。
 * 没有 events 的历史消息（断点续跑）退回 thought + content 两段。
 */
function buildMessageBlocks(msg: ChatMsg): MessageBlock[] {
  let blocks: MessageBlock[];
  if (msg.events?.length) {
    blocks = [];
    for (const ev of msg.events) {
      if (ev.type === 'content') {
        const last = blocks[blocks.length - 1];
        if (last?.type === 'content') last.text += ev.content;
        else blocks.push({ type: 'content', text: ev.content });
      } else if (ev.type === 'thought') {
        const last = blocks[blocks.length - 1];
        if (last?.type === 'thought') {
          last.text += ev.content;
          if (ev.durationMs != null) last.durationMs = ev.durationMs;
        } else {
          blocks.push({
            type: 'thought',
            text: ev.content,
            durationMs: ev.durationMs,
          });
        }
      } else if (ev.type === 'tool_call') {
        blocks.push({
          type: 'tool',
          index: ev.index,
          name: ev.name,
          args: ev.args,
          result: ev.result,
          durationMs: ev.durationMs,
          timedOut: ev.timedOut,
        });
      }
    }
  } else {
    blocks = [];
    if (msg.thought) blocks.push({ type: 'thought', text: msg.thought });
    if (msg.content) blocks.push({ type: 'content', text: msg.content });
  }
  // 用户本轮附带的图片显示在文本之后
  if (msg.images?.length) blocks.push({ type: 'images', urls: msg.images });
  return blocks;
}

const TOOL_ERROR_PREFIX_RE = /^(?:文件不存在：|工具执行出错：|路径不存在：|源文件不存在：|二进制文件，无法读取：|拒绝：)/;

function normalizeChangePath(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

/** 从本轮事件流里收集成功触达过的文件路径，辅助匹配与同名消歧 */
function collectToolFilePaths(events?: ChatEventItem[]): string[] {
  if (!events?.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (val: unknown) => {
    if (typeof val !== 'string') return;
    const clean = val.trim();
    if (!clean) return;
    const key = normalizeChangePath(clean).toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };

  for (const ev of events) {
    if (ev.type !== 'tool_call') continue;
    if (ev.result && TOOL_ERROR_PREFIX_RE.test(ev.result.trim())) continue;
    if (
      ev.name === 'read_file' ||
      ev.name === 'write_file' ||
      ev.name === 'edit_file'
    ) {
      push(ev.args?.path);
    } else if (ev.name === 'apply_patch') {
      const edits = Array.isArray(ev.args?.edits) ? ev.args.edits : [];
      for (const edit of edits) {
        if (edit && typeof edit === 'object') {
          push((edit as Record<string, unknown>).path);
        }
      }
    } else if (ev.name === 'move_file') {
      push(ev.args?.to);
    }
  }
  return out;
}

/** 在合并后的本轮改动里查找匹配条目（精确 → 唯一后缀，优先区分大小写） */
function matchFileChange(
  raw: string,
  latestChanges: FileChange[],
): FileChange | null {
  const clean = normalizeFileCandidate(raw);
  if (!clean || !latestChanges.length) return null;
  const suffix = `/${clean}`;
  const cleanLower = clean.toLowerCase();
  const suffixLower = `/${cleanLower}`;

  const exact: FileChange[] = [];
  const suf: FileChange[] = [];
  const exactCi: FileChange[] = [];
  const sufCi: FileChange[] = [];

  for (const c of latestChanges) {
    const cp = normalizeChangePath(c.path);
    if (!cp) continue;
    if (cp === clean) exact.push(c);
    else if (cp.endsWith(suffix)) suf.push(c);
    else {
      const cpLower = cp.toLowerCase();
      if (cpLower === cleanLower) exactCi.push(c);
      else if (cpLower.endsWith(suffixLower)) sufCi.push(c);
    }
  }

  if (exact.length === 1) return exact[0];
  if (suf.length === 1) return suf[0];
  if (exactCi.length === 1) return exactCi[0];
  if (sufCi.length === 1) return sufCi[0];
  return null;
}

function FileChip({
  label,
  iconPath,
  title,
  onClick,
}: {
  label: string;
  iconPath: string;
  title: string;
  onClick: () => void;
}) {
  const iconKind = fileIconKind(iconPath);
  return (
    <button
      type="button"
      className="md-file-chip"
      title={title}
      onClick={onClick}
    >
      {iconKind !== 'default' ? (
        <span
          className={`editor-file-icon editor-file-icon-${iconKind}`}
          aria-hidden="true"
        >
          {fileIconLabel(iconPath)}
        </span>
      ) : null}
      <span>{label}</span>
    </button>
  );
}

function renderMarkdownBlock(
  text: string,
  key: string,
  onOpenBrowser?: (url: string) => void,
  onOpenFile?: (path: string, fallbackDiff?: FileChange) => void,
  onSelectDiff?: (c: FileChange, list?: FileChange[]) => void,
  workspaceFiles: string[] = [],
  latestChanges: FileChange[] = [],
  toolFilePaths: string[] = [],
  preferredPaths: string[] = [],
) {
  return (
    <div key={key} className="content markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                // 本机地址：点击用内置浏览器打开，避免把主窗口导航走
                if (
                  href &&
                  onOpenBrowser &&
                  /^https?:\/\/(localhost|127\.0\.0\.1)/.test(href)
                ) {
                  e.preventDefault();
                  onOpenBrowser(href);
                }
              }}
            >
              {children}
            </a>
          ),
          code: ({ className, children, ...props }) => {
            const raw =
              typeof children === 'string'
                ? children
                : Array.isArray(children) &&
                    children.every((c) => typeof c === 'string')
                  ? children.join('')
                  : null;
            if (raw !== null && !className && !raw.includes('\n')) {
              const label = raw.trim();
              const matchedChange = matchFileChange(raw, latestChanges);
              if (matchedChange) {
                if (
                  (matchedChange.pending || matchedChange.kind === 'deleted') &&
                  onSelectDiff
                ) {
                  return (
                    <FileChip
                      label={label}
                      iconPath={matchedChange.path}
                      title={
                        matchedChange.pending
                          ? `查看待确认改动：${matchedChange.path}`
                          : `查看已删除改动：${matchedChange.path}`
                      }
                      onClick={() => onSelectDiff(matchedChange, latestChanges)}
                    />
                  );
                }
                const livePath = resolveWorkspacePath(
                  matchedChange.path,
                  workspaceFiles,
                  preferredPaths,
                );
                const targetPath = livePath ?? matchedChange.path;
                const hasSnapshot =
                  matchedChange.after !== undefined ||
                  matchedChange.before !== undefined;
                if (onOpenFile) {
                  return (
                    <FileChip
                      label={label}
                      iconPath={targetPath}
                      title={`打开 ${targetPath}`}
                      onClick={() =>
                        onOpenFile(
                          targetPath,
                          hasSnapshot ? matchedChange : undefined,
                        )
                      }
                    />
                  );
                }
                if (onSelectDiff && hasSnapshot) {
                  return (
                    <FileChip
                      label={label}
                      iconPath={matchedChange.path}
                      title={`查看改动：${matchedChange.path}`}
                      onClick={() => onSelectDiff(matchedChange, latestChanges)}
                    />
                  );
                }
              } else {
                const livePath = resolveWorkspacePath(
                  raw,
                  workspaceFiles,
                  preferredPaths,
                );
                if (livePath && onOpenFile) {
                  return (
                    <FileChip
                      label={label}
                      iconPath={livePath}
                      title={`打开 ${livePath}`}
                      onClick={() => onOpenFile(livePath)}
                    />
                  );
                }
                const toolPath = matchUniquePath(raw, toolFilePaths);
                if (toolPath && onOpenFile) {
                  return (
                    <FileChip
                      label={label}
                      iconPath={toolPath}
                      title={`打开 ${toolPath}`}
                      onClick={() => onOpenFile(toolPath)}
                    />
                  );
                }
              }
            }
            return (
              <code className={className} {...props}>
                {children}
              </code>
            );
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

/** 单条消息：把思考与工具调用合并为可折叠过程组，仅保留最终结论在组外 */
export const ChatMessage = memo(function ChatMessage({
  msg,
  streaming,
  isLatest = false,
  hasPendingClarification = false,
  workspaceFiles = [],
  activeDiff,
  onOpenFile,
  onOpenBrowser,
  onSelectDiff,
  onApplyDiff,
  onRevertChanges,
  onSaveChanges: _onSaveChanges,
  onApplyPending,
  onRevertPending,
}: {
  msg: ChatMsg;
  streaming: boolean;
  /** 是否为当前正在生成的最后一条消息 */
  isLatest?: boolean;
  /** 当前是否存在激活中的内联提问卡（用于避免重复展示占位条目） */
  hasPendingClarification?: boolean;
  /** 工作区全部文件列表（用于识别总结里的可点击文件 chip） */
  workspaceFiles?: string[];
  activeDiff?: FileChange | null;
  onOpenFile?: (path: string, fallbackDiff?: FileChange) => void;
  onOpenBrowser?: (url: string) => void;
  onSelectDiff?: (c: FileChange, list?: FileChange[]) => void;
  onApplyDiff?: (path: string, content: string) => void;
  onRevertChanges?: (changes: FileChange[]) => void;
  onSaveChanges?: () => void;
  /** 批量确认 pending 改动（原子写入 + 失败回滚） */
  onApplyPending?: (changes: FileChange[]) => void;
  /** 批量放弃 pending 改动（不写盘） */
  onRevertPending?: (changes: FileChange[]) => void;
}) {
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  /** 改动文件列表默认折叠，点标题前的箭头展开 */
  const [changesOpen, setChangesOpen] = useState(false);
  const blocks = useMemo(() => buildMessageBlocks(msg), [msg]);
  /** 四项统计（总量 / 生成 / 耗时 / 速度）全部到齐，复制按钮才出现 */
  const statsReady =
    msg.role === 'assistant' &&
    !streaming &&
    msg.tokens != null &&
    msg.completionTokens != null &&
    msg.durationMs != null &&
    msg.durationMs > 0;

  const copyMessage = async () => {
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // 剪贴板不可用时忽略
    }
  };

  const copyButton = (
    <button
      type="button"
      className={`message-copy${copied ? ' copied' : ''}`}
      title={copied ? '已复制' : '复制消息'}
      aria-label={copied ? '已复制' : '复制消息'}
      onClick={copyMessage}
    >
      {copied ? (
        '✓'
      ) : (
        <svg
          viewBox="0 0 16 16"
          width="13"
          height="13"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
          <path d="M10.5 5.5v-2a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3.5v5A1.5 1.5 0 0 0 4 10h1.5" />
        </svg>
      )}
    </button>
  );
  const aggregatedChanges = useMemo(
    () => aggregateChanges(msg.changes),
    [msg.changes],
  );
  const latestChanges = useMemo(
    () => aggregatedChanges.map((item) => item.change),
    [aggregatedChanges],
  );
  const pendingChanges = useMemo(
    () => latestChanges.filter((c) => c.pending),
    [latestChanges],
  );
  const totalAdded = useMemo(
    () => aggregatedChanges.reduce((sum, item) => sum + item.added, 0),
    [aggregatedChanges],
  );
  const totalDeleted = useMemo(
    () => aggregatedChanges.reduce((sum, item) => sum + item.deleted, 0),
    [aggregatedChanges],
  );
  const toolFilePaths = useMemo(
    () => collectToolFilePaths(msg.events),
    [msg.events],
  );
  const preferredPaths = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const p of [
      ...latestChanges.map((c) => c.path),
      ...toolFilePaths,
    ]) {
      const key = normalizeChangePath(p).toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(p);
    }
    return out;
  }, [latestChanges, toolFilePaths]);

  const runMetaNotes = useMemo(() => {
    const out: string[] = [];
    for (const b of blocks) {
      if (b.type !== 'thought') continue;
      const { meta } = splitSystemMetaThought(collapseBlankLines(b.text));
      if (meta && !out.includes(meta)) out.push(meta);
    }
    return out;
  }, [blocks]);

  const renderedBlocks = useMemo(() => {
    const elements: ReactNode[] = [];
    if (msg.role === 'user') {
      blocks.forEach((block, i) => {
        if (block.type === 'content') {
          const text = collapseBlankLines(block.text);
          if (text) {
            elements.push(
              renderMarkdownBlock(
                text,
                `u-${i}`,
                onOpenBrowser,
                onOpenFile,
                onSelectDiff,
                workspaceFiles,
                latestChanges,
                toolFilePaths,
                preferredPaths,
              ),
            );
          }
        } else if (block.type === 'images') {
          elements.push(
            <div key={`u-img-${i}`} className="message-images">
              {block.urls.map((url, j) => (
                <img
                  key={j}
                  src={url}
                  alt={`图片 ${j + 1}`}
                  className="message-image"
                  style={{ cursor: 'zoom-in' }}
                  onClick={() => setPreviewIndex(j)}
                />
              ))}
            </div>,
          );
        }
      });
      return elements;
    }

    // 找到最后一个思考/工具调用索引：之前的归为「过程」，之后的归为「最终结论」
    let lastProcessIdx = -1;
    for (let i = 0; i < blocks.length; i++) {
      const blk = blocks[i];
      if (blk.type === 'tool') {
        lastProcessIdx = i;
      } else if (blk.type === 'thought') {
        const { rest } = splitSystemMetaThought(collapseBlankLines(blk.text));
        if (rest) lastProcessIdx = i;
      }
    }

    const hasFinalContent = blocks
      .slice(lastProcessIdx + 1)
      .some((b) => b.type === 'content' && collapseBlankLines(b.text).length > 0);

    let stepBucket: ProcessItem[] = [];
    let attachedChanges = false;
    const flushSteps = (
      key: string,
      activeStreaming: boolean,
      attachSummaryMeta: boolean,
    ) => {
      if (!stepBucket.length) return;
      const useMeta = attachSummaryMeta && !attachedChanges;
      if (useMeta) attachedChanges = true;
      elements.push(
        <ProcessStepsGroup
          key={key}
          items={stepBucket}
          activeStreaming={activeStreaming}
          changes={useMeta ? msg.changes : undefined}
          totalDurationMs={useMeta ? msg.durationMs : undefined}
          workspaceFiles={workspaceFiles}
          onOpenFile={onOpenFile}
          onSelectDiff={onSelectDiff}
        />,
      );
      stepBucket = [];
    };

    for (let i = 0; i <= lastProcessIdx; i++) {
      const b = blocks[i];
      if (b.type === 'tool' && b.name === 'ask_user') {
        flushSteps(`steps-before-${i}`, false, false);
        if (
          b.result === undefined &&
          !b.timedOut &&
          hasPendingClarification &&
          streaming &&
          isLatest
        ) {
          continue;
        }
        elements.push(
          <AskUserHistoryCard
            key={`ask-${b.index}-${i}`}
            question={String(b.args?.question ?? '')}
            result={b.result}
            timedOut={b.timedOut}
          />,
        );
      } else if (b.type === 'thought') {
        const { rest } = splitSystemMetaThought(collapseBlankLines(b.text));
        if (rest) {
          stepBucket.push({
            type: 'thought',
            text: rest,
            durationMs: b.durationMs,
          });
        }
      } else if (b.type === 'tool') {
        stepBucket.push({
          type: 'tool',
          index: b.index,
          name: b.name,
          args: b.args,
          result: b.result,
          durationMs: b.durationMs,
        });
      } else if (b.type === 'content') {
        const text = collapseBlankLines(b.text);
        if (text) stepBucket.push({ type: 'note', text });
      }
    }
    flushSteps(
      'steps-tail',
      streaming && isLatest && !hasFinalContent && !hasPendingClarification,
      true,
    );

    for (let i = lastProcessIdx + 1; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.type === 'content') {
        const text = collapseBlankLines(b.text);
        if (text) {
          elements.push(
            renderMarkdownBlock(
              text,
              `out-${i}`,
              onOpenBrowser,
              onOpenFile,
              onSelectDiff,
              workspaceFiles,
              latestChanges,
              toolFilePaths,
              preferredPaths,
            ),
          );
        }
      } else if (b.type === 'images') {
        elements.push(
          <div key={`img-${i}`} className="message-images">
            {b.urls.map((url, j) => (
              <img
                key={j}
                src={url}
                alt={`图片 ${j + 1}`}
                className="message-image"
                style={{ cursor: 'zoom-in' }}
                onClick={() => setPreviewIndex(j)}
              />
            ))}
          </div>,
        );
      }
    }

    return elements;
  }, [
    blocks,
    msg.role,
    msg.changes,
    msg.durationMs,
    streaming,
    isLatest,
    hasPendingClarification,
    onOpenBrowser,
    onOpenFile,
    onSelectDiff,
    workspaceFiles,
    latestChanges,
    toolFilePaths,
    preferredPaths,
  ]);

  return (
    <div className={`msg msg-${msg.role}`} data-msg-id={msg.id}>
      {msg.role === 'assistant' && runMetaNotes.length ? (
        <div className="msg-meta msg-meta-top msg-run-meta">
          {runMetaNotes.join(' · ')}
        </div>
      ) : null}
      {renderedBlocks}
      {msg.role === 'assistant' && msg.tokens != null && !streaming ? (
        <div className="msg-meta msg-meta-bottom">
          <span className="msg-stats">
            {msg.tokens} tokens
            {msg.completionTokens != null
              ? ` · 生成 ${msg.completionTokens}`
              : ''}
            {msg.durationMs != null && msg.durationMs > 0
              ? ` · 耗时 ${formatElapsed(msg.durationMs)}`
              : ''}
            {msg.durationMs && msg.durationMs > 0
              ? ` · ${(
                  ((msg.completionTokens ?? msg.tokens) ?? 0) /
                  (msg.durationMs / 1000)
                ).toFixed(0)} tokens/s`
              : ''}
          </span>
          {statsReady ? copyButton : null}
        </div>
      ) : null}
      {aggregatedChanges.length ? (
        <div className="message-changes">
          <div className="message-changes-title">
            <button
              type="button"
              className={`message-changes-toggle${changesOpen ? ' open' : ''}`}
              onClick={() => setChangesOpen((v) => !v)}
              aria-expanded={changesOpen}
              aria-label={changesOpen ? '收起改动列表' : '展开改动列表'}
              title={changesOpen ? '收起改动列表' : '展开改动列表'}
            >
              <svg
                viewBox="0 0 16 16"
                width="12"
                height="12"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d="m6 4 4 4-4 4" />
              </svg>
            </button>
            <button
              type="button"
              className="message-changes-summary"
              onClick={() => setChangesOpen((v) => !v)}
              aria-expanded={changesOpen}
              title={changesOpen ? '收起改动列表' : '展开改动列表'}
            >
              <span>
                {pendingChanges.length
                  ? `${pendingChanges.length} 个文件待确认`
                  : `${aggregatedChanges.length} 个文件`}
              </span>
              <span className="message-changes-totals">
                <span className="changes-added">+{totalAdded}</span>
                <span className="changes-deleted">-{totalDeleted}</span>
              </span>
            </button>
            <div className="message-changes-actions">
              {pendingChanges.length ? (
                <>
                  <button
                    type="button"
                    className="message-changes-save"
                    onClick={() =>
                      onApplyPending
                        ? onApplyPending(pendingChanges)
                        : pendingChanges.forEach((c) =>
                            onApplyDiff?.(c.path, c.after ?? ''),
                          )
                    }
                    title="确认并将全部待确认改动写入磁盘"
                  >
                    确认写入
                  </button>
                  <button
                    type="button"
                    className="message-changes-revert"
                    onClick={() =>
                      onRevertPending
                        ? onRevertPending(pendingChanges)
                        : pendingChanges.forEach((c) =>
                            onApplyDiff?.(c.path, c.before ?? ''),
                          )
                    }
                    title="放弃全部待确认改动"
                  >
                    全部放弃
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="message-changes-revert"
                  onClick={() =>
                    onRevertChanges
                      ? onRevertChanges(latestChanges)
                      : latestChanges.forEach((c) =>
                          onApplyDiff?.(c.path, c.before ?? ''),
                        )
                  }
                  title="回滚本轮全部改动"
                >
                  全部回滚
                </button>
              )}
            </div>
          </div>
          {changesOpen ? (
            <ul className="message-changes-list">
              {aggregatedChanges.map(({ change: c, added, deleted }, i) => {
                const { name, dir } = splitPathParts(c.path);
                const blocks = changeRatioBlocks(added, deleted);
                const isActive =
                  activeDiff?.path === c.path && activeDiff?.kind === c.kind;
                const revertTip = c.pending
                  ? '放弃此文件改动'
                  : c.kind === 'created'
                    ? '删除此文件'
                    : c.kind === 'deleted'
                      ? '恢复此文件'
                      : '还原此文件';
                return (
                  <li key={`${c.kind}-${c.path}-${i}`}>
                    <div
                      className={`message-change-row${isActive ? ' active' : ''}`}
                      role="button"
                      tabIndex={0}
                      title={`点击查看差异：${c.path}`}
                      onClick={() => onSelectDiff?.(c, latestChanges)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectDiff?.(c, latestChanges);
                        }
                      }}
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
                      {c.pending ? (
                        <span className="message-changes-pending">待确认</span>
                      ) : null}
                      <span className="message-change-stats">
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
                      <button
                        type="button"
                        className="change-row-revert"
                        title={revertTip}
                        aria-label={revertTip}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (c.pending) {
                            if (onRevertPending) onRevertPending([c]);
                            else onApplyDiff?.(c.path, c.before ?? '');
                          } else if (onRevertChanges) {
                            onRevertChanges([c]);
                          } else {
                            onApplyDiff?.(c.path, c.before ?? '');
                          }
                        }}
                      >
                        <svg
                          viewBox="0 0 16 16"
                          width="12"
                          height="12"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M3.5 6.5H10a3.5 3.5 0 1 1 0 7H6.5" />
                          <path d="M6 4 3.5 6.5 6 9" />
                        </svg>
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : null}
      {previewIndex !== null && msg.images?.length ? (
        <ImageLightbox
          images={msg.images}
          index={previewIndex}
          onClose={() => setPreviewIndex(null)}
          onNavigate={setPreviewIndex}
        />
      ) : null}
    </div>
  );
});
