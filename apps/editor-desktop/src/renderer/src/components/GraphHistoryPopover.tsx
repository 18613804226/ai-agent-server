import { useCallback, useEffect, useState } from 'react';
import type { GraphCheckpointSummary } from '../mode/types';

interface GraphHistoryPopoverProps {
  sessionId: string;
  streaming: boolean;
  onLoadHistory: () => Promise<GraphCheckpointSummary[]>;
  onTimeTravel: (checkpointId: string, overridePrompt?: string) => void;
  onClose: () => void;
}

const NODE_LABELS: Record<string, string> = {
  start: '起点',
  planner: 'Planner 规划',
  agent_llm: 'Agent 推理',
  human_gate: '人工审批',
  execute_tools: '工具执行',
  verify_node: '自动验证',
  reviewer: 'Reviewer 审查',
  time_travel: '时间旅行分叉',
};

function formatTimeShort(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/** LangGraph 检查点轨迹与时间旅行浮层：查看历史节点状态并从任意节点分叉重跑 */
export function GraphHistoryPopover({
  sessionId,
  streaming,
  onLoadHistory,
  onTimeTravel,
  onClose,
}: GraphHistoryPopoverProps) {
  const [items, setItems] = useState<GraphCheckpointSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [overridePrompt, setOverridePrompt] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const list = await onLoadHistory();
      setItems(Array.isArray(list) ? list : []);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [onLoadHistory, sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const handleFork = () => {
    if (!selectedId || streaming) return;
    const prompt = overridePrompt.trim() || undefined;
    onClose();
    onTimeTravel(selectedId, prompt);
  };

  return (
    <div
      className="graph-history-popover"
      role="dialog"
      aria-label="LangGraph 节点轨迹与时间旅行"
    >
      <div className="graph-history-head">
        <strong>LangGraph 节点轨迹</strong>
        <button
          type="button"
          className="session-history-foot-btn"
          onClick={() => void load()}
          disabled={loading}
        >
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>

      <div className="graph-cp-list">
        {loading && !items.length ? (
          <div className="session-history-empty">加载检查点…</div>
        ) : error ? (
          <div className="session-history-empty">⚠️ {error}</div>
        ) : !items.length ? (
          <div className="session-history-empty">
            当前会话暂无 LangGraph 检查点（发送一轮对话后将自动持久记录）。
          </div>
        ) : (
          items.map((cp) => {
            const active = selectedId === cp.checkpointId;
            return (
              <button
                key={cp.checkpointId}
                type="button"
                className={`graph-cp-item${active ? ' active' : ''}`}
                onClick={() =>
                  setSelectedId(active ? null : cp.checkpointId)
                }
              >
                <div className="graph-cp-top">
                  <span className="graph-cp-step">#{cp.step}</span>
                  <span className="graph-cp-node">
                    {NODE_LABELS[cp.node] || cp.node}
                  </span>
                  <span className="graph-cp-meta">
                    第 {cp.round} 轮 · {cp.messageCount} 条消息
                    {cp.createdAt ? ` · ${formatTimeShort(cp.createdAt)}` : ''}
                  </span>
                </div>
                <div className="graph-cp-summary">{cp.summary}</div>
              </button>
            );
          })
        )}
      </div>

      {selectedId ? (
        <div className="graph-tt-box">
          <input
            type="text"
            className="graph-tt-input"
            value={overridePrompt}
            placeholder="可选：补充或改写该节点之后的指令再分叉…"
            onChange={(e) => setOverridePrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleFork();
              }
            }}
          />
          <button
            type="button"
            className="graph-tt-btn"
            disabled={streaming}
            onClick={handleFork}
          >
            从此步分叉重跑
          </button>
        </div>
      ) : (
        <div className="graph-tt-hint muted small">
          选中任意检查点即可从当时状态分叉重跑（时间旅行）
        </div>
      )}
    </div>
  );
}
