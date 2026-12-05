import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import * as monaco from 'monaco-editor';
import type { GitFileDiffContent } from '../../../shared/git';
import { useTheme } from '../theme/ThemeContext';
import { languageFor } from './CodeEditor';

export interface GitDiffEditorHandle {
  save: () => Promise<void>;
  isDirty: () => boolean;
}

interface GitDiffEditorProps {
  diff: GitFileDiffContent;
  busy?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onSave?: (path: string, content: string) => Promise<void>;
  onStage?: (gitPath: string) => void;
  onUnstage?: (gitPath: string, origPath?: string) => void;
  onOpenFile?: (path: string) => void;
}

const SIDE_BY_SIDE_KEY = 'editor_git_diff_side_by_side';
const HIDE_UNCHANGED_KEY = 'editor_git_diff_hide_unchanged';

/**
 * 居中区 Git Monaco DiffEditor：
 * - 支持并排 / 行内切换、折叠未改动代码块、上一处/下一处差异跳转
 * - 对比工作区时右侧可直接编辑并 Ctrl+S 保存写盘
 */
export const GitDiffEditor = forwardRef<GitDiffEditorHandle, GitDiffEditorProps>(
  (
    {
      diff,
      busy = false,
      onDirtyChange,
      onSave,
      onStage,
      onUnstage,
      onOpenFile,
    },
    ref,
  ) => {
    const hostRef = useRef<HTMLDivElement>(null);
    const diffEditorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(
      null,
    );
    const originalModelRef = useRef<monaco.editor.ITextModel | null>(null);
    const modifiedModelRef = useRef<monaco.editor.ITextModel | null>(null);
    const savedModifiedRef = useRef(diff.modified);
    const onSaveRef = useRef(onSave);
    const onDirtyChangeRef = useRef(onDirtyChange);
    const diffRef = useRef(diff);

    onSaveRef.current = onSave;
    onDirtyChangeRef.current = onDirtyChange;
    diffRef.current = diff;

    const { monacoTheme } = useTheme();
    const [dirty, setDirty] = useState(false);
    const [saving, setSaving] = useState(false);
    const [sideBySide, setSideBySide] = useState<boolean>(() => {
      const stored = localStorage.getItem(SIDE_BY_SIDE_KEY);
      return stored === null ? true : stored === 'true';
    });
    const [hideUnchanged, setHideUnchanged] = useState<boolean>(() => {
      const stored = localStorage.getItem(HIDE_UNCHANGED_KEY);
      return stored === null ? true : stored === 'true';
    });

    const save = useCallback(async () => {
      const current = diffRef.current;
      const modifiedModel = modifiedModelRef.current;
      if (
        !current.editable ||
        !modifiedModel ||
        !onSaveRef.current ||
        saving
      ) {
        return;
      }
      const nextValue = modifiedModel.getValue();
      setSaving(true);
      try {
        await onSaveRef.current(current.path, nextValue);
        savedModifiedRef.current = nextValue;
        setDirty(false);
        onDirtyChangeRef.current?.(false);
      } finally {
        setSaving(false);
      }
    }, [saving]);

    useImperativeHandle(
      ref,
      () => ({
        save,
        isDirty: () =>
          Boolean(
            modifiedModelRef.current &&
              modifiedModelRef.current.getValue() !== savedModifiedRef.current,
          ),
      }),
      [save],
    );

    useLayoutEffect(() => {
      monaco.editor.setTheme(monacoTheme);
    }, [monacoTheme]);

    const hasMessage = Boolean(diff.message);

    useEffect(() => {
      if (hasMessage || !hostRef.current) return;

      const lang = languageFor(diff.path);
      const originalModel = monaco.editor.createModel(diff.original, lang);
      const modifiedModel = monaco.editor.createModel(diff.modified, lang);
      originalModelRef.current = originalModel;
      modifiedModelRef.current = modifiedModel;
      savedModifiedRef.current = diff.modified;
      setDirty(false);
      onDirtyChangeRef.current?.(false);

      const diffEditor = monaco.editor.createDiffEditor(hostRef.current, {
        theme: monacoTheme,
        automaticLayout: true,
        renderSideBySide: sideBySide,
        originalEditable: false,
        readOnly: !diff.editable,
        hideUnchangedRegions: { enabled: hideUnchanged },
        fontFamily:
          "'JetBrains Mono', 'Cascadia Code', 'Fira Code', Consolas, 'Microsoft YaHei UI', monospace",
        fontSize: 14,
        lineHeight: 22,
        unicodeHighlight: {
          ambiguousCharacters: false,
          nonBasicASCII: false,
        },
        renderWhitespace: 'selection',
        guides: { indentation: true },
        minimap: { enabled: false },
        scrollbar: {
          vertical: 'auto',
          horizontal: 'auto',
          verticalScrollbarSize: 8,
          horizontalScrollbarSize: 8,
          useShadows: false,
        },
        renderOverviewRuler: true,
        scrollBeyondLastLine: false,
        smoothScrolling: true,
        padding: { top: 8 },
      });
      diffEditorRef.current = diffEditor;
      diffEditor.setModel({
        original: originalModel,
        modified: modifiedModel,
      });

      const sub = modifiedModel.onDidChangeContent(() => {
        const nextDirty = modifiedModel.getValue() !== savedModifiedRef.current;
        setDirty(nextDirty);
        onDirtyChangeRef.current?.(nextDirty);
      });

      const modifiedEditor = diffEditor.getModifiedEditor();
      modifiedEditor.addCommand(
        monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS,
        () => {
          void save();
        },
      );

      return () => {
        sub.dispose();
        diffEditor.setModel(null);
        diffEditor.dispose();
        originalModel.dispose();
        modifiedModel.dispose();
        diffEditorRef.current = null;
        originalModelRef.current = null;
        modifiedModelRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [diff.gitPath, diff.scope, hasMessage]);

    // 同步外部刷新后的原文/工作区内容与只读状态
    useEffect(() => {
      const originalModel = originalModelRef.current;
      const modifiedModel = modifiedModelRef.current;
      const diffEditor = diffEditorRef.current;
      if (diffEditor) {
        diffEditor.updateOptions({ readOnly: !diff.editable });
      }
      if (originalModel && originalModel.getValue() !== diff.original) {
        originalModel.setValue(diff.original);
      }
      if (modifiedModel) {
        const currentVal = modifiedModel.getValue();
        const isCurrentlyDirty = currentVal !== savedModifiedRef.current;
        if (!isCurrentlyDirty) {
          savedModifiedRef.current = diff.modified;
          if (currentVal !== diff.modified) {
            modifiedModel.setValue(diff.modified);
          }
          setDirty(false);
          onDirtyChangeRef.current?.(false);
        } else if (currentVal === diff.modified) {
          savedModifiedRef.current = diff.modified;
          setDirty(false);
          onDirtyChangeRef.current?.(false);
        }
      }
    }, [diff.original, diff.modified, diff.editable]);

    const toggleSideBySide = () => {
      const next = !sideBySide;
      setSideBySide(next);
      localStorage.setItem(SIDE_BY_SIDE_KEY, String(next));
      diffEditorRef.current?.updateOptions({ renderSideBySide: next });
    };

    const toggleHideUnchanged = () => {
      const next = !hideUnchanged;
      setHideUnchanged(next);
      localStorage.setItem(HIDE_UNCHANGED_KEY, String(next));
      diffEditorRef.current?.updateOptions({
        hideUnchangedRegions: { enabled: next },
      });
    };

    const isDeletedOnModified =
      diff.modifiedLabel.includes('已删除');

    return (
      <div className="git-diff-wrap">
        <div className="git-diff-toolbar">
          <div className="git-diff-meta">
            <span
              className="git-diff-path"
              title={
                diff.origPath ? `${diff.origPath} → ${diff.gitPath}` : diff.gitPath
              }
            >
              {diff.origPath ? `${diff.origPath} → ${diff.gitPath}` : diff.gitPath}
            </span>
            <span className="git-diff-sides">
              {diff.originalLabel} ↔ {diff.modifiedLabel}
              {diff.editable ? '（可编辑）' : '（只读）'}
            </span>
          </div>

          <div className="git-diff-actions">
            <button
              type="button"
              className="ghost small"
              disabled={hasMessage}
              title="上一处差异"
              onClick={() => diffEditorRef.current?.goToDiff('previous')}
            >
              ↑ 上一处
            </button>
            <button
              type="button"
              className="ghost small"
              disabled={hasMessage}
              title="下一处差异"
              onClick={() => diffEditorRef.current?.goToDiff('next')}
            >
              ↓ 下一处
            </button>
            <button
              type="button"
              className={`ghost small${sideBySide ? ' active' : ''}`}
              disabled={hasMessage}
              title="切换并排/行内对比"
              onClick={toggleSideBySide}
            >
              {sideBySide ? '并排' : '行内'}
            </button>
            <button
              type="button"
              className={`ghost small${hideUnchanged ? ' active' : ''}`}
              disabled={hasMessage}
              title="折叠/展开未改动代码块"
              onClick={toggleHideUnchanged}
            >
              {hideUnchanged ? '已折叠未改' : '显示全文'}
            </button>

            {diff.editable && dirty ? (
              <button
                type="button"
                className="small git-diff-primary"
                disabled={saving || busy}
                onClick={() => void save()}
              >
                {saving ? '保存中…' : '保存'}
              </button>
            ) : null}

            {diff.scope === 'staged' && onUnstage ? (
              <button
                type="button"
                className="ghost small"
                disabled={busy}
                onClick={() => onUnstage(diff.gitPath, diff.origPath)}
              >
                - 取消暂存
              </button>
            ) : null}

            {(diff.scope === 'worktree' || diff.scope === 'conflicted') &&
            onStage ? (
              <button
                type="button"
                className="small git-diff-primary"
                disabled={busy}
                onClick={() => onStage(diff.gitPath)}
              >
                + 暂存
              </button>
            ) : null}

            {onOpenFile ? (
              <button
                type="button"
                className="ghost small"
                disabled={isDeletedOnModified}
                onClick={() => onOpenFile(diff.path)}
              >
                打开文件
              </button>
            ) : null}
          </div>
        </div>

        {diff.message ? (
          <div className="git-diff-message">{diff.message}</div>
        ) : (
          <div className="git-diff-monaco" ref={hostRef} />
        )}
      </div>
    );
  },
);
