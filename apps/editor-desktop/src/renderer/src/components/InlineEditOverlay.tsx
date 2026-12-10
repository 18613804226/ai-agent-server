import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { diffLines } from '../diff';

export interface InlineEditTarget {
  path: string;
  language: string;
  startLine: number;
  endLine: number;
  isInsert: boolean;
  originalCode: string;
  prefixContext: string;
  suffixContext: string;
  top: number;
}

interface InlineEditOverlayProps {
  target: InlineEditTarget;
  onAccept: (generatedCode: string) => void;
  onCancel: () => void;
}

const QUICK_SUGGESTIONS = [
  '优化代码结构',
  '添加清晰注释',
  '修复潜在问题',
  '补充类型定义',
];

/**
 * 编辑器内浮层（Ctrl+K）：输入改写/生成指令，调用模型生成并在行内预览 Diff 后一键接受或拒绝。
 */
export function InlineEditOverlay({
  target,
  onAccept,
  onCancel,
}: InlineEditOverlayProps) {
  const [instruction, setInstruction] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [generatedCode, setGeneratedCode] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setInstruction('');
    setLoading(false);
    setError('');
    setGeneratedCode(null);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [target]);

  const handleClose = useCallback(() => {
    if (loading && typeof window.electron?.agent?.abortInlineEdit === 'function') {
      void window.electron.agent.abortInlineEdit();
    }
    onCancel();
  }, [loading, onCancel]);

  const runGenerate = useCallback(
    async (promptOverride?: string) => {
      const prompt = (promptOverride ?? instruction).trim();
      if (!prompt || loading) return;
      if (typeof window.electron?.agent?.inlineEdit !== 'function') {
        setError('行内编辑接口尚未就绪，请重启应用以加载主进程更新。');
        return;
      }
      setLoading(true);
      setError('');
      try {
        const res = await window.electron.agent.inlineEdit({
          path: target.path,
          language: target.language,
          instruction: prompt,
          startLine: target.startLine,
          endLine: target.endLine,
          selectedCode: target.originalCode,
          prefixContext: target.prefixContext,
          suffixContext: target.suffixContext,
        });
        if (!res.ok) {
          if (res.error !== '已取消') {
            setError(res.error || '生成失败');
          }
          return;
        }
        setGeneratedCode(res.code ?? '');
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [instruction, loading, target],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleClose();
      } else if (
        (e.ctrlKey || e.metaKey) &&
        e.key === 'Enter' &&
        generatedCode !== null &&
        !loading
      ) {
        e.preventDefault();
        e.stopPropagation();
        onAccept(generatedCode);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [handleClose, generatedCode, loading, onAccept]);

  const diffRows = useMemo(() => {
    if (generatedCode === null) return [];
    return diffLines(target.originalCode, generatedCode);
  }, [target.originalCode, generatedCode]);

  const diffStats = useMemo(() => {
    let added = 0;
    let deleted = 0;
    for (const row of diffRows) {
      if (row.type === 'add') added++;
      else if (row.type === 'del') deleted++;
    }
    return { added, deleted };
  }, [diffRows]);

  const rangeLabel = target.isInsert
    ? `第 ${target.startLine} 行插入`
    : target.startLine === target.endLine
      ? `第 ${target.startLine} 行`
      : `第 ${target.startLine}–${target.endLine} 行`;

  return (
    <div
      className="inline-edit-box"
      style={{ top: target.top }}
      role="dialog"
      aria-label="AI 行内编辑"
    >
      <div className="inline-edit-head">
        <span className="inline-edit-title">
          <span className="inline-edit-badge">Ctrl+K</span>
          <span>AI 行内编辑 · {rangeLabel}</span>
        </span>
        <button
          type="button"
          className="inline-edit-close"
          onClick={handleClose}
          title="关闭 (Esc)"
          aria-label="关闭行内编辑"
        >
          ×
        </button>
      </div>

      <div className="inline-edit-input-wrap">
        <textarea
          ref={inputRef}
          className="inline-edit-input"
          rows={2}
          value={instruction}
          disabled={loading}
          placeholder={
            target.isInsert
              ? '描述要生成的代码…（Enter 生成，Shift+Enter 换行）'
              : '描述对选中代码的修改…（Enter 生成，Shift+Enter 换行）'
          }
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
              e.preventDefault();
              void runGenerate();
            }
          }}
        />
        {!loading && generatedCode === null ? (
          <div className="inline-edit-suggestions">
            {QUICK_SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                className="inline-edit-chip"
                onClick={() => {
                  setInstruction(s);
                  requestAnimationFrame(() => inputRef.current?.focus());
                }}
              >
                {s}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {error ? <div className="inline-edit-error">{error}</div> : null}

      {loading ? (
        <div className="inline-edit-loading">
          <span className="inline-edit-spinner" aria-hidden="true" />
          <span>正在生成行内修改…</span>
          <button
            type="button"
            className="inline-edit-btn"
            onClick={() => {
              if (typeof window.electron?.agent?.abortInlineEdit === 'function') {
                void window.electron.agent.abortInlineEdit();
              }
              setLoading(false);
            }}
          >
            取消
          </button>
        </div>
      ) : null}

      {generatedCode !== null && !loading ? (
        <div className="inline-edit-preview">
          <div className="inline-edit-preview-head">
            <span>改动预览</span>
            <span className="inline-edit-stats">
              <span className="changes-added">+{diffStats.added}</span>{' '}
              <span className="changes-deleted">-{diffStats.deleted}</span>
            </span>
          </div>
          <div className="inline-edit-diff">
            {diffRows.length ? (
              diffRows.map((row, idx) => (
                <div
                  key={idx}
                  className={`inline-edit-diff-line ${row.type}`}
                >
                  <span className="inline-edit-diff-sign">
                    {row.type === 'add' ? '+' : row.type === 'del' ? '−' : ' '}
                  </span>
                  <span className="inline-edit-diff-text">
                    {row.text || ' '}
                  </span>
                </div>
              ))
            ) : (
              <div className="inline-edit-diff-empty">（生成结果与原代码一致）</div>
            )}
          </div>
        </div>
      ) : null}

      <div className="inline-edit-foot">
        <span className="inline-edit-hint">
          {generatedCode !== null && !loading
            ? 'Ctrl+Enter 接受 · Esc 拒绝'
            : 'Enter 生成 · Esc 关闭'}
        </span>
        <div className="inline-edit-actions">
          {generatedCode !== null && !loading ? (
            <>
              <button
                type="button"
                className="inline-edit-btn"
                onClick={handleClose}
              >
                拒绝
              </button>
              <button
                type="button"
                className="inline-edit-btn"
                onClick={() => void runGenerate()}
                disabled={!instruction.trim()}
              >
                重新生成
              </button>
              <button
                type="button"
                className="inline-edit-btn primary"
                onClick={() => onAccept(generatedCode)}
              >
                接受修改
              </button>
            </>
          ) : (
            <button
              type="button"
              className="inline-edit-btn primary"
              onClick={() => void runGenerate()}
              disabled={loading || !instruction.trim()}
            >
              {loading ? '生成中…' : '生成'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
