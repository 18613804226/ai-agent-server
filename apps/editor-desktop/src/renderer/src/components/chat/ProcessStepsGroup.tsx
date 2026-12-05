import { useEffect, useMemo, useState } from 'react';
import { aggregateChanges } from '../../diff';
import { resolveWorkspacePath } from '../../fileIcons';
import type { FileChange } from '../../mode/types';
import {
  extractSql,
  formatStepDuration,
  isFileWriteTool,
  parseToolOutcome,
  splitSystemMetaThought,
  toolBadge,
  toolTarget,
} from './toolMeta';

export type ProcessItem =
  | { type: 'thought'; text: string; durationMs?: number }
  | {
      type: 'tool';
      index: number;
      name: string;
      args: Record<string, unknown>;
      result?: string;
      durationMs?: number;
    }
  | { type: 'note'; text: string };

type ToolProcessItem = Extract<ProcessItem, { type: 'tool' }>;

type DisplayEntry =
  | { type: 'thought'; text: string; durationMs?: number; isLastItem: boolean }
  | { type: 'tool'; item: ToolProcessItem }
  | { type: 'write-group'; items: ToolProcessItem[] }
  | { type: 'note'; text: string };

function StepStatusIcon({ state }: { state: 'running' | 'ok' | 'fail' }) {
  if (state === 'running') {
    return (
      <span className="step-icon running" aria-hidden="true">
        <svg
          className="step-spinner"
          viewBox="0 0 16 16"
          width="12"
          height="12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        >
          <circle cx="8" cy="8" r="5.5" strokeOpacity="0.25" />
          <path d="M8 2.5A5.5 5.5 0 0 1 13.5 8" strokeLinecap="round" />
        </svg>
      </span>
    );
  }
  if (state === 'fail') {
    return (
      <span className="step-icon fail" aria-hidden="true">
        <svg
          viewBox="0 0 16 16"
          width="13"
          height="13"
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
      </span>
    );
  }
  return (
    <span className="step-icon ok" aria-hidden="true">
      <svg
        viewBox="0 0 16 16"
        width="12"
        height="12"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m3.5 8.2 3 3 6-6" />
      </svg>
    </span>
  );
}

function StepThoughtRow({
  text,
  durationMs,
  activeStreaming,
}: {
  text: string;
  durationMs?: number;
  activeStreaming: boolean;
}) {
  const [open, setOpen] = useState(false);
  const dur = formatStepDuration(durationMs);

  return (
    <div className={`step step-thought${activeStreaming ? ' running' : ''}`}>
      <button
        type="button"
        className="step-row"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={open ? '收起推理过程' : '点击查看完整推理过程'}
      >
        <span
          className={`step-icon${activeStreaming ? ' running' : ''}`}
          aria-hidden="true"
        >
          {activeStreaming ? (
            <svg
              className="step-spinner"
              viewBox="0 0 16 16"
              width="12"
              height="12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <circle cx="8" cy="8" r="5.5" strokeOpacity="0.25" />
              <path d="M8 2.5A5.5 5.5 0 0 1 13.5 8" strokeLinecap="round" />
            </svg>
          ) : (
            <svg
              viewBox="0 0 16 16"
              width="12"
              height="12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="8" cy="8" r="5.5" />
              <path d="M8 5.2v3.1l2 1.2" />
            </svg>
          )}
        </span>
        <span className="step-badge think">思考</span>
        <span className="step-target step-target-dim">
          {activeStreaming ? '正在推理…' : '推理过程'}
        </span>
        {dur ? <span className="step-meta">{dur}</span> : null}
      </button>
      {open ? <pre className="step-thought-body">{text}</pre> : null}
    </div>
  );
}

function findMatchingChange(
  rawPath: string,
  changes?: FileChange[],
): FileChange | null {
  if (!changes?.length) return null;
  const clean = rawPath.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (!clean) return null;
  const suffix = `/${clean}`;
  const cleanLower = clean.toLowerCase();
  const suffixLower = `/${cleanLower}`;

  let matched: FileChange | null = null;
  for (const c of changes) {
    const cp = c.path.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    const isHit =
      cp === clean ||
      cp.endsWith(suffix) ||
      cp.toLowerCase() === cleanLower ||
      cp.toLowerCase().endsWith(suffixLower);
    if (!isHit) continue;
    if (!matched) {
      matched = c;
    } else {
      matched = {
        ...c,
        kind:
          matched.kind === 'created' && c.kind === 'modified'
            ? 'created'
            : c.kind,
        before: matched.before !== undefined ? matched.before : c.before,
      };
    }
  }
  return matched;
}

function StepToolRow({
  item,
  workspaceFiles = [],
  changes,
  onOpenFile,
  onSelectDiff,
}: {
  item: ToolProcessItem;
  workspaceFiles?: string[];
  changes?: FileChange[];
  onOpenFile?: (path: string, fallbackDiff?: FileChange) => void;
  onSelectDiff?: (c: FileChange) => void;
}) {
  const [open, setOpen] = useState(false);
  const outcome = parseToolOutcome(item.name, item.result);
  const badge = toolBadge(item.name);
  const target = toolTarget(item.name, item.args);
  const sqlPreview =
    item.name === 'execute_sql' ? extractSql(item.name, item.args) : null;
  const dur = formatStepDuration(item.durationMs);
  const hasArgs = Object.keys(item.args ?? {}).length > 0;
  const rawFilePath =
    typeof item.args?.path === 'string' &&
    item.name !== 'list_dir' &&
    item.name !== 'delete_file'
      ? item.args.path.trim()
      : '';
  const matchedChange = rawFilePath
    ? findMatchingChange(rawFilePath, changes)
    : null;
  const resolvedPath = rawFilePath
    ? resolveWorkspacePath(
        rawFilePath,
        workspaceFiles,
        matchedChange ? [matchedChange.path] : undefined,
      )
    : null;
  const isPendingOrDeleted = Boolean(
    matchedChange && (matchedChange.pending || matchedChange.kind === 'deleted'),
  );
  const fallbackDiff =
    matchedChange &&
    (matchedChange.after !== undefined || matchedChange.before !== undefined)
      ? matchedChange
      : undefined;

  return (
    <div className={`step ${outcome.state}`}>
      <button
        type="button"
        className="step-row"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={`${item.name}: ${target}`}
      >
        <StepStatusIcon state={outcome.state} />
        <span className={`step-badge ${badge.kind}`}>{badge.label}</span>
        <span className="step-target">{target}</span>
        {outcome.state === 'fail' ? (
          <span className="step-meta fail">{outcome.failMeta ?? '失败'}</span>
        ) : outcome.state === 'running' ? (
          <span className="step-meta">执行中</span>
        ) : dur ? (
          <span className="step-meta">{dur}</span>
        ) : null}
      </button>
      {sqlPreview ? (
        <pre className="step-sql-preview">{sqlPreview}</pre>
      ) : null}
      {open ? (
        <div className="step-detail">
          <div className="step-detail-head">
            <span className="step-detail-tool">{item.name}</span>
            {isPendingOrDeleted && matchedChange && onSelectDiff ? (
              <button
                type="button"
                className="step-open-file-btn"
                onClick={() => onSelectDiff(matchedChange)}
              >
                查看改动
              </button>
            ) : resolvedPath && onOpenFile ? (
              <button
                type="button"
                className="step-open-file-btn"
                onClick={() => onOpenFile(resolvedPath, fallbackDiff)}
              >
                打开文件
              </button>
            ) : matchedChange && onOpenFile ? (
              <button
                type="button"
                className="step-open-file-btn"
                onClick={() => onOpenFile(matchedChange.path, fallbackDiff)}
              >
                打开文件
              </button>
            ) : rawFilePath && outcome.state !== 'fail' && onOpenFile ? (
              <button
                type="button"
                className="step-open-file-btn"
                onClick={() => onOpenFile(rawFilePath)}
              >
                打开文件
              </button>
            ) : null}
          </div>
          {hasArgs ? (
            <div className="step-detail-block">
              <div className="step-detail-label">参数</div>
              <pre>{JSON.stringify(item.args, null, 2)}</pre>
            </div>
          ) : null}
          {item.result !== undefined ? (
            <div className="step-detail-block">
              <div className="step-detail-label">结果</div>
              <pre>{item.result || '（无输出）'}</pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function WriteGroupRow({
  items,
  workspaceFiles = [],
  changes,
  onOpenFile,
  onSelectDiff,
}: {
  items: ToolProcessItem[];
  workspaceFiles?: string[];
  changes?: FileChange[];
  onOpenFile?: (path: string, fallbackDiff?: FileChange) => void;
  onSelectDiff?: (c: FileChange) => void;
}) {
  const [open, setOpen] = useState(false);
  const outcomes = items.map((item) => parseToolOutcome(item.name, item.result));
  const runningCount = outcomes.filter((o) => o.state === 'running').length;
  const failCount = outcomes.filter((o) => o.state === 'fail').length;
  const groupState: 'running' | 'fail' | 'ok' =
    runningCount > 0 ? 'running' : failCount > 0 ? 'fail' : 'ok';
  const totalMs = items.reduce((sum, item) => sum + (item.durationMs ?? 0), 0);
  const dur = formatStepDuration(totalMs);

  return (
    <div className={`step step-write-group ${groupState}`}>
      <button
        type="button"
        className="step-row"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={items
          .map((item) => `${item.name}: ${toolTarget(item.name, item.args)}`)
          .join('\n')}
      >
        <StepStatusIcon state={groupState} />
        <span className="step-badge write">写入</span>
        <span className="step-target">
          {items.length} 个文件
          <span className="step-group-caret">{open ? ' ▾' : ' ▸'}</span>
        </span>
        {failCount > 0 ? (
          <span className="step-meta fail">{failCount} 项失败</span>
        ) : runningCount > 0 ? (
          <span className="step-meta">执行中</span>
        ) : dur ? (
          <span className="step-meta">{dur}</span>
        ) : null}
      </button>
      {open ? (
        <div className="step-write-group-body">
          {items.map((item, idx) => (
            <StepToolRow
              key={`wg-${item.index}-${idx}`}
              item={item}
              workspaceFiles={workspaceFiles}
              changes={changes}
              onOpenFile={onOpenFile}
              onSelectDiff={onSelectDiff}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** 折叠式过程步骤组：运行中展开，完成后自动收起，仅保留最终结论在组外 */
export function ProcessStepsGroup({
  items,
  activeStreaming,
  changes,
  totalDurationMs,
  workspaceFiles = [],
  onOpenFile,
  onSelectDiff,
}: {
  items: ProcessItem[];
  activeStreaming: boolean;
  changes?: FileChange[];
  totalDurationMs?: number;
  workspaceFiles?: string[];
  onOpenFile?: (path: string, fallbackDiff?: FileChange) => void;
  onSelectDiff?: (c: FileChange) => void;
}) {
  const [collapsed, setCollapsed] = useState(!activeStreaming);

  useEffect(() => {
    setCollapsed(!activeStreaming);
  }, [activeStreaming]);

  const { systemMetaNotes, displayEntries, toolItems } = useMemo(() => {
    const metaNotes: string[] = [];
    const normalized: ProcessItem[] = [];

    for (const item of items) {
      if (item.type === 'thought') {
        const { meta, rest } = splitSystemMetaThought(item.text);
        if (meta) metaNotes.push(meta);
        if (!rest) continue;
        const prev = normalized[normalized.length - 1];
        if (prev?.type === 'thought') {
          prev.text = `${prev.text}\n\n${rest}`;
          if (item.durationMs != null) {
            prev.durationMs = (prev.durationMs ?? 0) + item.durationMs;
          }
        } else {
          normalized.push({ ...item, text: rest });
        }
      } else {
        normalized.push(item);
      }
    }

    const entries: DisplayEntry[] = [];
    let pendingWrites: ToolProcessItem[] = [];
    const flushWrites = () => {
      if (!pendingWrites.length) return;
      if (pendingWrites.length === 1) {
        entries.push({ type: 'tool', item: pendingWrites[0] });
      } else {
        entries.push({ type: 'write-group', items: pendingWrites });
      }
      pendingWrites = [];
    };

    normalized.forEach((item, idx) => {
      if (item.type === 'tool' && isFileWriteTool(item.name)) {
        pendingWrites.push(item);
        return;
      }
      flushWrites();
      if (item.type === 'thought') {
        entries.push({
          type: 'thought',
          text: item.text,
          durationMs: item.durationMs,
          isLastItem: idx === normalized.length - 1,
        });
      } else if (item.type === 'tool') {
        entries.push({ type: 'tool', item });
      } else {
        entries.push({ type: 'note', text: item.text });
      }
    });
    flushWrites();

    const tools = normalized.filter(
      (item): item is ToolProcessItem => item.type === 'tool',
    );
    return { systemMetaNotes: metaNotes, displayEntries: entries, toolItems: tools };
  }, [items]);

  // 仅包含系统元信息（无实际工具或推理步骤）时不渲染空步骤组
  if (!displayEntries.length) return null;

  const failCount = toolItems.filter(
    (t) => parseToolOutcome(t.name, t.result).state === 'fail',
  ).length;
  const summedStepMs = items.reduce(
    (sum, item) =>
      item.type === 'note' ? sum : sum + (item.durationMs ?? 0),
    0,
  );
  const resolvedMs =
    summedStepMs > 0 ? summedStepMs : (totalDurationMs ?? 0);
  const durLabel = formatStepDuration(resolvedMs);

  const changeParts: string[] = [];
  const netChanges = aggregateChanges(changes);
  if (netChanges.length) {
    const created = netChanges.filter((x) => x.change.kind === 'created').length;
    const modified = netChanges.filter(
      (x) => x.change.kind === 'modified' || x.change.kind === 'renamed',
    ).length;
    const deleted = netChanges.filter((x) => x.change.kind === 'deleted').length;
    if (created > 0) changeParts.push(`新增 ${created} 个文件`);
    if (modified > 0) changeParts.push(`修改 ${modified} 个文件`);
    if (deleted > 0) changeParts.push(`删除 ${deleted} 个文件`);
  }

  const lastEntry = displayEntries[displayEntries.length - 1];
  const runningLabel =
    lastEntry?.type === 'tool'
      ? `正在执行 ${toolTarget(lastEntry.item.name, lastEntry.item.args)}`
      : lastEntry?.type === 'write-group'
        ? `正在写入 ${lastEntry.items.length} 个文件`
        : lastEntry?.type === 'thought'
          ? '正在思考…'
          : '处理中…';

  let headerText: string;
  if (activeStreaming) {
    headerText =
      toolItems.length > 0
        ? `执行中 · 第 ${toolItems.length} 步 · ${runningLabel}`
        : runningLabel;
  } else if (toolItems.length > 0) {
    const segs = [`已执行 ${toolItems.length} 个步骤`, ...changeParts];
    if (failCount > 0) segs.push(`${failCount} 项失败`);
    if (durLabel) segs.push(`用时 ${durLabel}`);
    headerText = segs.join(' · ');
  } else {
    headerText = durLabel ? `已思考 · 用时 ${durLabel}` : '已思考';
  }

  const baseTip = collapsed ? '展开执行过程' : '收起执行过程';
  const headTooltip = systemMetaNotes.length
    ? `${baseTip}（${systemMetaNotes.join(' · ')}）`
    : baseTip;

  const headState: 'running' | 'fail' | 'ok' = activeStreaming
    ? 'running'
    : failCount > 0
      ? 'fail'
      : 'ok';

  return (
    <div className={`steps${collapsed ? ' collapsed' : ''}`}>
      <button
        type="button"
        className="steps-head"
        onClick={() => setCollapsed((v) => !v)}
        aria-expanded={!collapsed}
        title={headTooltip}
      >
        <span className={`steps-head-icon ${headState}`} aria-hidden="true">
          {headState === 'running' ? (
            <svg
              className="step-spinner"
              viewBox="0 0 16 16"
              width="13"
              height="13"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <circle cx="8" cy="8" r="5.5" strokeOpacity="0.25" />
              <path d="M8 2.5A5.5 5.5 0 0 1 13.5 8" strokeLinecap="round" />
            </svg>
          ) : headState === 'fail' ? (
            <svg
              viewBox="0 0 16 16"
              width="13"
              height="13"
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
          ) : (
            <svg
              viewBox="0 0 16 16"
              width="13"
              height="13"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="m3.5 8.2 3 3 6-6" />
            </svg>
          )}
        </span>
        <span className="steps-title">{headerText}</span>
        <span className={`steps-chevron${!collapsed ? ' open' : ''}`}>
          <svg
            viewBox="0 0 16 16"
            width="12"
            height="12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m6 4 4 4-4 4" />
          </svg>
        </span>
      </button>
      {!collapsed ? (
        <div className="steps-body">
          {displayEntries.map((entry, idx) => {
            if (entry.type === 'thought') {
              return (
                <StepThoughtRow
                  key={`thought-${idx}`}
                  text={entry.text}
                  durationMs={entry.durationMs}
                  activeStreaming={activeStreaming && entry.isLastItem}
                />
              );
            }
            if (entry.type === 'write-group') {
              return (
                <WriteGroupRow
                  key={`wg-${entry.items[0].index}-${idx}`}
                  items={entry.items}
                  workspaceFiles={workspaceFiles}
                  changes={changes}
                  onOpenFile={onOpenFile}
                  onSelectDiff={onSelectDiff}
                />
              );
            }
            if (entry.type === 'tool') {
              return (
                <StepToolRow
                  key={`tool-${entry.item.index}-${idx}`}
                  item={entry.item}
                  workspaceFiles={workspaceFiles}
                  changes={changes}
                  onOpenFile={onOpenFile}
                  onSelectDiff={onSelectDiff}
                />
              );
            }
            return (
              <div key={`note-${idx}`} className="step-note">
                <div className="step-note-text">{entry.text}</div>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
