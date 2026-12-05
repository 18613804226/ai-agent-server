import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as monaco from 'monaco-editor';
import {
  changeLabel,
  changeTitle,
  countDiffLines,
  splitPathParts,
} from '../diff';
import type { FileChange } from '../mode/types';
import { useTheme } from '../theme/ThemeContext';
import { languageFor } from './CodeEditor';

const AI_DIFF_SIDE_BY_SIDE_KEY = 'editor_ai_diff_side_by_side';
const AI_DIFF_WORD_WRAP_KEY = 'editor_ai_diff_word_wrap';
const AI_DIFF_HIDE_UNCHANGED_KEY = 'editor_ai_diff_hide_unchanged';
const LARGE_FILE_LINES = 2000;

type ViewMode = 'single-created' | 'single-deleted' | 'diff' | 'message';

function resolveViewMode(change: FileChange): ViewMode {
  if (change.kind === 'created') return 'single-created';
  if (change.kind === 'deleted') {
    return change.before !== undefined ? 'single-deleted' : 'message';
  }
  if (change.kind === 'renamed') {
    if (
      change.before !== undefined &&
      change.after !== undefined &&
      change.before !== change.after
    ) {
      return 'diff';
    }
    return 'message';
  }
  return 'diff';
}

function countLines(text?: string): number {
  if (!text) return 0;
  return text.split('\n').length;
}

/**
 * AI 改动预览器（Monaco）：
 * - 新增文件：只读单栏 Monaco（行号 + 语法高亮，无 @@ 与块复选框）
 * - 修改文件：Monaco DiffEditor（默认合并行内，支持并排、折叠未改行、F7 跳差异）
 * - 删除 / 重命名：有文本时只读展示原文或差异，无文本时展示摘要
 * - 顶部栏按文件真实状态显示操作，并支持 Alt+↑/↓ 快速切换本轮改动文件
 */
export function DiffView({
  change,
  changesList = [],
  onSelectChange,
  onApply,
  onRevert,
  onOpenFile,
}: {
  change: FileChange;
  changesList?: FileChange[];
  onSelectChange?: (change: FileChange) => void;
  onApply?: (content: string) => void;
  onRevert?: (change: FileChange) => void;
  onOpenFile?: (path: string) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const codeEditorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(
    null,
  );
  const diffEditorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(
    null,
  );
  const singleModelRef = useRef<monaco.editor.ITextModel | null>(null);
  const origModelRef = useRef<monaco.editor.ITextModel | null>(null);
  const modModelRef = useRef<monaco.editor.ITextModel | null>(null);

  const { monacoTheme } = useTheme();
  const [sideBySide, setSideBySide] = useState<boolean>(
    () => localStorage.getItem(AI_DIFF_SIDE_BY_SIDE_KEY) === 'true',
  );
  const [wordWrap, setWordWrap] = useState<boolean>(
    () => localStorage.getItem(AI_DIFF_WORD_WRAP_KEY) === 'true',
  );
  const [hideUnchanged, setHideUnchanged] = useState<boolean>(() => {
    const stored = localStorage.getItem(AI_DIFF_HIDE_UNCHANGED_KEY);
    return stored === null ? true : stored === 'true';
  });
  const [expandedPath, setExpandedPath] = useState<string | null>(null);

  const beforeText = change.before ?? '';
  const afterText = change.after ?? '';
  const viewMode = resolveViewMode(change);

  const maxLines = Math.max(countLines(change.before), countLines(change.after));
  const isLargeFile = maxLines > LARGE_FILE_LINES && viewMode !== 'message';
  const showLargeContent = !isLargeFile || expandedPath === change.path;

  const { name, dir } = splitPathParts(change.path);
  const { added, deleted } = useMemo(
    () => countDiffLines(change.before, change.after, change.kind),
    [change.before, change.after, change.kind],
  );

  const currentIndex = changesList.findIndex(
    (c) => c.path === change.path && c.kind === change.kind,
  );
  const hasSwitcher = changesList.length > 1 && Boolean(onSelectChange);

  const stepFile = (delta: -1 | 1) => {
    if (!hasSwitcher || !onSelectChange) return;
    const base = currentIndex >= 0 ? currentIndex : 0;
    const nextIdx =
      (base + delta + changesList.length) % changesList.length;
    onSelectChange(changesList[nextIdx]);
  };

  useLayoutEffect(() => {
    monaco.editor.setTheme(monacoTheme);
  }, [monacoTheme]);

  // 键盘快捷键：Alt+↑/↓ 切换文件，F7 / Shift+F7 跳转差异
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('.modal-backdrop')) return;
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.key === 'ArrowUp' && hasSwitcher) {
          e.preventDefault();
          stepFile(-1);
          return;
        }
        if (e.key === 'ArrowDown' && hasSwitcher) {
          e.preventDefault();
          stepFile(1);
          return;
        }
      }
      if (e.key === 'F7' && viewMode === 'diff' && diffEditorRef.current) {
        e.preventDefault();
        diffEditorRef.current.goToDiff(e.shiftKey ? 'previous' : 'next');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // 挂载并管理 Monaco 单栏或对比编辑器实例
  useEffect(() => {
    if (!showLargeContent || viewMode === 'message' || !hostRef.current) {
      return;
    }

    const lang = languageFor(change.path);
    const commonFont =
      "'JetBrains Mono', 'Cascadia Code', Consolas, 'Microsoft YaHei UI', monospace";

    if (viewMode === 'single-created' || viewMode === 'single-deleted') {
      const text =
        viewMode === 'single-created' ? afterText : beforeText;
      const model = monaco.editor.createModel(text, lang);
      singleModelRef.current = model;

      const editor = monaco.editor.create(hostRef.current, {
        model,
        theme: monacoTheme,
        readOnly: true,
        automaticLayout: true,
        minimap: { enabled: false },
        scrollbar: {
          vertical: 'auto',
          horizontal: 'auto',
          verticalScrollbarSize: 8,
          horizontalScrollbarSize: 8,
          useShadows: false,
        },
        fontFamily: commonFont,
        fontSize: 13,
        lineHeight: 20,
        wordWrap: wordWrap ? 'on' : 'off',
        unicodeHighlight: {
          ambiguousCharacters: false,
          nonBasicASCII: false,
        },
        renderWhitespace: 'selection',
        guides: { indentation: true },
        scrollBeyondLastLine: false,
        smoothScrolling: true,
        padding: { top: 8 },
      });
      codeEditorRef.current = editor;

      return () => {
        editor.setModel(null);
        editor.dispose();
        model.dispose();
        codeEditorRef.current = null;
        singleModelRef.current = null;
      };
    }

    const originalModel = monaco.editor.createModel(beforeText, lang);
    const modifiedModel = monaco.editor.createModel(afterText, lang);
    origModelRef.current = originalModel;
    modModelRef.current = modifiedModel;

    const diffEditor = monaco.editor.createDiffEditor(hostRef.current, {
      theme: monacoTheme,
      readOnly: true,
      originalEditable: false,
      automaticLayout: true,
      renderSideBySide: sideBySide,
      hideUnchangedRegions: {
        enabled: hideUnchanged,
        contextLineCount: 3,
      },
      wordWrap: wordWrap ? 'on' : 'off',
      minimap: { enabled: false },
      scrollbar: {
        vertical: 'auto',
        horizontal: 'auto',
        verticalScrollbarSize: 8,
        horizontalScrollbarSize: 8,
        useShadows: false,
      },
      renderOverviewRuler: true,
      fontFamily: commonFont,
      fontSize: 13,
      lineHeight: 20,
      unicodeHighlight: {
        ambiguousCharacters: false,
        nonBasicASCII: false,
      },
      renderWhitespace: 'selection',
      guides: { indentation: true },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      padding: { top: 8 },
    });
    diffEditorRef.current = diffEditor;
    diffEditor.setModel({
      original: originalModel,
      modified: modifiedModel,
    });

    return () => {
      diffEditor.setModel(null);
      diffEditor.dispose();
      originalModel.dispose();
      modifiedModel.dispose();
      diffEditorRef.current = null;
      origModelRef.current = null;
      modModelRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [change.path, viewMode, showLargeContent]);

  // 内容刷新时原位更新模型文本
  useEffect(() => {
    if (viewMode === 'single-created') {
      const m = singleModelRef.current;
      if (m && m.getValue() !== afterText) m.setValue(afterText);
    } else if (viewMode === 'single-deleted') {
      const m = singleModelRef.current;
      if (m && m.getValue() !== beforeText) m.setValue(beforeText);
    } else if (viewMode === 'diff') {
      const om = origModelRef.current;
      const mm = modModelRef.current;
      if (om && om.getValue() !== beforeText) om.setValue(beforeText);
      if (mm && mm.getValue() !== afterText) mm.setValue(afterText);
    }
  }, [beforeText, afterText, viewMode]);

  // 动态更新视图选项（无需重建编辑器）
  useEffect(() => {
    codeEditorRef.current?.updateOptions({
      wordWrap: wordWrap ? 'on' : 'off',
    });
    diffEditorRef.current?.updateOptions({
      renderSideBySide: sideBySide,
      wordWrap: wordWrap ? 'on' : 'off',
      hideUnchangedRegions: {
        enabled: hideUnchanged,
        contextLineCount: 3,
      },
    });
  }, [sideBySide, wordWrap, hideUnchanged]);

  const toggleSideBySide = () => {
    const next = !sideBySide;
    setSideBySide(next);
    localStorage.setItem(AI_DIFF_SIDE_BY_SIDE_KEY, String(next));
  };

  const toggleHideUnchanged = () => {
    const next = !hideUnchanged;
    setHideUnchanged(next);
    localStorage.setItem(AI_DIFF_HIDE_UNCHANGED_KEY, String(next));
  };

  const toggleWordWrap = () => {
    const next = !wordWrap;
    setWordWrap(next);
    localStorage.setItem(AI_DIFF_WORD_WRAP_KEY, String(next));
  };

  const revertActionLabel = change.pending
    ? '放弃改动'
    : change.kind === 'created'
      ? '删除此文件'
      : change.kind === 'deleted'
        ? '恢复此文件'
        : '还原此文件';
  const revertDanger = change.pending || change.kind === 'created';

  return (
    <div className="diff-view">
      <div className="diff-toolbar">
        <div className="diff-toolbar-left">
          <span
            className={`badge badge-${change.kind}`}
            title={changeTitle(change.kind)}
          >
            {changeLabel(change.kind)}
          </span>
          <div className="diff-path-group" title={change.path}>
            <span className="diff-file-name">{name}</span>
            {dir ? <span className="diff-file-dir">{dir}</span> : null}
          </div>
          {change.kind === 'created' ? (
            <span className="diff-kind-pill created">
              新增文件 · {added} 行
            </span>
          ) : change.kind === 'deleted' ? (
            <span className="diff-kind-pill deleted">
              已删除 · {deleted} 行
            </span>
          ) : (
            <span className="diff-stats">
              <span className="changes-added">+{added}</span>
              <span className="changes-deleted">-{deleted}</span>
            </span>
          )}
          {change.pending ? (
            <span className="message-changes-pending">待确认</span>
          ) : null}
          {hasSwitcher ? (
            <div className="diff-file-nav" aria-label="切换改动文件">
              <button
                type="button"
                className="diff-tool-btn"
                title="上一个文件 (Alt+↑)"
                aria-label="上一个文件"
                onClick={() => stepFile(-1)}
              >
                ‹
              </button>
              <span className="diff-file-nav-count">
                {(currentIndex >= 0 ? currentIndex : 0) + 1}/{changesList.length}
              </span>
              <button
                type="button"
                className="diff-tool-btn"
                title="下一个文件 (Alt+↓)"
                aria-label="下一个文件"
                onClick={() => stepFile(1)}
              >
                ›
              </button>
            </div>
          ) : null}
        </div>

        <div className="diff-toolbar-right">
          {viewMode === 'diff' && showLargeContent ? (
            <>
              <button
                type="button"
                className="diff-tool-btn"
                title="上一处差异 (Shift+F7)"
                onClick={() => diffEditorRef.current?.goToDiff('previous')}
              >
                ↑
              </button>
              <button
                type="button"
                className="diff-tool-btn"
                title="下一处差异 (F7)"
                onClick={() => diffEditorRef.current?.goToDiff('next')}
              >
                ↓
              </button>
              <button
                type="button"
                className={`diff-tool-btn${sideBySide ? ' active' : ''}`}
                title="切换并排/合并视图"
                onClick={toggleSideBySide}
              >
                {sideBySide ? '并排' : '合并'}
              </button>
              <button
                type="button"
                className={`diff-tool-btn${hideUnchanged ? ' active' : ''}`}
                title="折叠/显示未改动上下文"
                onClick={toggleHideUnchanged}
              >
                {hideUnchanged ? '已折叠未改' : '显示全文'}
              </button>
            </>
          ) : null}
          {viewMode !== 'message' && showLargeContent ? (
            <button
              type="button"
              className={`diff-tool-btn${wordWrap ? ' active' : ''}`}
              title="切换自动换行"
              onClick={toggleWordWrap}
            >
              自动换行
            </button>
          ) : null}
          {!change.pending && onOpenFile && change.kind !== 'deleted' ? (
            <button
              type="button"
              className="diff-tool-btn"
              title={`在编辑器中打开 ${change.path}`}
              onClick={() => onOpenFile(change.path)}
            >
              打开文件
            </button>
          ) : null}
          {change.pending && onApply ? (
            <button
              type="button"
              className="diff-tool-btn primary"
              onClick={() => onApply(afterText)}
            >
              {change.kind === 'deleted' ? '确认删除' : '确认写入'}
            </button>
          ) : null}
          {onRevert ? (
            <button
              type="button"
              className={`diff-tool-btn${revertDanger ? ' danger' : ''}`}
              onClick={() => onRevert(change)}
            >
              {revertActionLabel}
            </button>
          ) : null}
        </div>
      </div>

      {viewMode === 'message' ? (
        <div className="diff-empty">
          {change.kind === 'renamed'
            ? `已重命名：${change.from ?? ''} → ${change.path}`
            : `已删除：${change.path}`}
        </div>
      ) : !showLargeContent ? (
        <div className="diff-large-guard">
          <div className="diff-large-title">
            文件较大（共 {maxLines} 行），已默认折叠以保持界面流畅
          </div>
          <button
            type="button"
            className="diff-tool-btn primary"
            onClick={() => setExpandedPath(change.path)}
          >
            点击展开查看
          </button>
        </div>
      ) : (
        <div className="diff-monaco" ref={hostRef} />
      )}
    </div>
  );
}
