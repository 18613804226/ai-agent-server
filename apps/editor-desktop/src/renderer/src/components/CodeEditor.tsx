import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import * as monaco from 'monaco-editor';
import { useTheme } from '../theme/ThemeContext';
import { useEditorSettings } from '../settings/EditorSettingsContext';
import { diffLines } from '../diff';
import { isBrowserPreviewableFile } from '../fileIcons';
import { computeGutterChanges } from '../gitGutter';
import type { FileEdit } from '../mode/types';
import {
  attachModelToLsp,
  notifyLspChange,
} from '../lsp/monacoLsp';
import {
  registerGlobalInlineCompletionProvider,
  registerInlineModelPath,
  setInlineCompletionEnabled,
} from '../lsp/inlineCompletion';
import { registerDiagnosticModelPath } from '../lsp/diagnosticsStore';
import {
  InlineEditOverlay,
  type InlineEditTarget,
} from './InlineEditOverlay';

export interface FormatActionResult {
  changed: boolean;
  content?: string;
  error?: string;
}

export interface CodeEditorHandle {
  applyStreamingEdit: (edit: FileEdit) => Promise<void>;
  focus: () => void;
  getValue: () => string;
  getSelection: () => string;
  openInlineEdit: () => void;
  formatDocument: () => Promise<FormatActionResult>;
  revealLine: (line: number, column?: number) => void;
}

export interface EditorStatusInfo {
  line: number;
  column: number;
  language: string;
  insertSpaces: boolean;
  tabSize: number;
}

export interface EditorRevealTarget {
  line: number;
  column: number;
  length: number;
  seq: number;
}

interface CodeEditorProps {
  path: string;
  value: string;
  gitHeadContent?: string | null;
  revealTarget?: EditorRevealTarget | null;
  onChange?: (value: string) => void;
  onAskAI?: (path: string, selection?: string) => void;
  onOpenInBrowser?: (path: string) => void;
  onStatusChange?: (status: EditorStatusInfo) => void;
  onOpenSymbolPicker?: () => void;
  onNotifyError?: (message: string) => void;
}

export function languageFor(path: string): string {
  const name = path.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  // 无扩展名或 Dockerfile.* 变体
  if (name === 'dockerfile' || name.startsWith('dockerfile.')) return 'dockerfile';
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
    case 'tsx':
      return 'typescript';
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'jsx':
      return 'javascript';
    case 'json':
    case 'jsonc':
      return 'json';
    case 'md':
    case 'mdx':
      return 'markdown';
    case 'css':
      return 'css';
    case 'scss':
      return 'scss';
    case 'less':
      return 'less';
    case 'html':
    case 'htm':
    case 'vue':
    case 'svelte':
      return 'html';
    case 'py':
    case 'pyw':
    case 'pyi':
      return 'python';
    case 'java':
      return 'java';
    case 'go':
      return 'go';
    case 'c':
    case 'h':
      return 'c';
    case 'cpp':
    case 'cc':
    case 'cxx':
    case 'hpp':
    case 'hh':
    case 'hxx':
      return 'cpp';
    case 'cs':
      return 'csharp';
    case 'php':
      return 'php';
    case 'rb':
      return 'ruby';
    case 'rs':
      return 'rust';
    case 'swift':
      return 'swift';
    case 'kt':
    case 'kts':
      return 'kotlin';
    case 'scala':
      return 'scala';
    case 'sh':
    case 'bash':
    case 'zsh':
      return 'shell';
    case 'sql':
      return 'sql';
    case 'yaml':
    case 'yml':
      return 'yaml';
    case 'xml':
      return 'xml';
    case 'lua':
      return 'lua';
    case 'pl':
    case 'pm':
      return 'perl';
    case 'r':
      return 'r';
    case 'ps1':
    case 'psm1':
      return 'powershell';
    case 'bat':
    case 'cmd':
      return 'bat';
    case 'ini':
    case 'cfg':
    case 'conf':
    case 'toml':
      return 'ini';
    case 'graphql':
    case 'gql':
      return 'graphql';
    case 'proto':
      return 'protobuf';
    case 'dart':
      return 'dart';
    case 'ex':
    case 'exs':
      return 'elixir';
    case 'clj':
    case 'cljs':
      return 'clojure';
    case 'fs':
    case 'fsx':
      return 'fsharp';
    default:
      return 'plaintext';
  }
}

/** 统一换行符，避免 Windows \r\n 文件与 AI 生成的 \n 内容做 diff 时全部不匹配 */
const normalizeEol = (s: string): string => s.replace(/\r\n/g, '\n');

/**
 * Monaco Editor + Cline 风格流式编辑动画。
 *
 * 设计要点：
 * - streamingRef 在动画期间阻止 value effect 覆盖编辑器内容
 * - 插入行时带 \n，删除行时整行（含换行符）一起删，避免行拼接/空行残留
 * - 动画结束用 setValue(after) 兜底，保证最终内容与工具写入结果完全一致
 * - 并发编辑通过 promise 队列串行化
 */
export const CodeEditor = forwardRef<CodeEditorHandle, CodeEditorProps>(
  (
    {
      path,
      value,
      gitHeadContent = null,
      revealTarget = null,
      onChange,
      onAskAI,
      onOpenInBrowser,
      onStatusChange,
      onOpenSymbolPicker,
      onNotifyError,
    },
    ref,
  ) => {
    const host = useRef<HTMLDivElement>(null);
    const wrapRef = useRef<HTMLDivElement>(null);
    const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
    const modelRef = useRef<monaco.editor.ITextModel | null>(null);
    const onChangeRef = useRef(onChange);
    const onAskAIRef = useRef(onAskAI);
    const onOpenInBrowserRef = useRef(onOpenInBrowser);
    const onStatusChangeRef = useRef(onStatusChange);
    const onOpenSymbolPickerRef = useRef(onOpenSymbolPicker);
    const onNotifyErrorRef = useRef(onNotifyError);
    const valueRef = useRef(value);
    const gitHeadRef = useRef<string | null>(gitHeadContent);
    const revealTargetRef = useRef(revealTarget);
    const gutterDecorationsRef = useRef<string[]>([]);
    const gutterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const inlineDecorationsRef = useRef<string[]>([]);
    const openInlineEditRef = useRef<() => void>(() => {});
    const formatDocumentRef = useRef<() => Promise<FormatActionResult>>(
      async () => ({ changed: false }),
    );
    const streamingRef = useRef(false);
    /** 流式编辑队列：保证多个 file_edit 串行执行，不互相覆盖 */
    const queueRef = useRef<Promise<void>>(Promise.resolve());
    const [streaming, setStreaming] = useState(false);
    const [inlineSession, setInlineSession] = useState<{
      target: InlineEditTarget;
      range: monaco.Range;
    } | null>(null);
    const { monacoTheme } = useTheme();
    const { settings } = useEditorSettings();
    const settingsRef = useRef(settings);
    settingsRef.current = settings;

    onChangeRef.current = onChange;
    onAskAIRef.current = onAskAI;
    onOpenInBrowserRef.current = onOpenInBrowser;
    onStatusChangeRef.current = onStatusChange;
    onOpenSymbolPickerRef.current = onOpenSymbolPicker;
    onNotifyErrorRef.current = onNotifyError;

    formatDocumentRef.current = async (): Promise<FormatActionResult> => {
      const editor = editorRef.current;
      const model = modelRef.current;
      if (!editor || !model || model.isDisposed()) {
        return { changed: false };
      }
      const current = model.getValue();
      const formatIpc = window.electron?.workspace?.format;
      if (typeof formatIpc === 'function') {
        try {
          const res = await formatIpc({
            path,
            content: current,
            tabSize: settingsRef.current.tabSize,
          });
          if (res.ok && typeof res.formatted === 'string') {
            if (!res.changed || res.formatted === current) {
              return { changed: false, content: current };
            }
            const pos = editor.getPosition();
            model.pushEditOperations(
              [],
              [{ range: model.getFullModelRange(), text: res.formatted }],
              () => null,
            );
            if (pos && !model.isDisposed()) {
              const lineNumber = Math.min(
                pos.lineNumber,
                model.getLineCount(),
              );
              const column = Math.min(
                pos.column,
                model.getLineMaxColumn(lineNumber),
              );
              editor.setPosition({ lineNumber, column });
            }
            return { changed: true, content: res.formatted };
          }
          if (!res.unsupported && res.error) {
            onNotifyErrorRef.current?.(`格式化失败：${res.error}`);
            return { changed: false, error: res.error };
          }
        } catch (e: unknown) {
          const msg = e instanceof Error ? e.message : String(e);
          onNotifyErrorRef.current?.(`格式化失败：${msg}`);
          return { changed: false, error: msg };
        }
      }

      const action = editor.getAction('editor.action.formatDocument');
      if (action) {
        await action.run();
      }
      const after = model.isDisposed() ? current : model.getValue();
      return { changed: after !== current, content: after };
    };
    valueRef.current = value;
    gitHeadRef.current = gitHeadContent;
    revealTargetRef.current = revealTarget;

    const applyRevealTarget = (
      editor: monaco.editor.IStandaloneCodeEditor,
      model: monaco.editor.ITextModel,
      target: EditorRevealTarget,
    ) => {
      const lineCount = model.getLineCount();
      const line = Math.max(1, Math.min(target.line, lineCount));
      const maxCol = model.getLineMaxColumn(line);
      const col = Math.max(1, Math.min(target.column, maxCol));
      const endCol = Math.max(
        col,
        Math.min(col + Math.max(0, target.length), maxCol),
      );
      editor.revealLineInCenter(line);
      editor.setSelection(new monaco.Range(line, col, line, endCol));
      editor.focus();
    };

    const applyGutterDecorations = () => {
      const editor = editorRef.current;
      const model = modelRef.current;
      if (!editor || !model || streamingRef.current) return;
      const head = gitHeadRef.current;
      if (head == null) {
        if (gutterDecorationsRef.current.length) {
          gutterDecorationsRef.current = editor.deltaDecorations(
            gutterDecorationsRef.current,
            [],
          );
        }
        return;
      }

      const changes = computeGutterChanges(head, model.getValue());
      const next: monaco.editor.IModelDeltaDecoration[] = changes.map((c) => {
        if (c.kind === 'added') {
          return {
            range: new monaco.Range(c.startLine, 1, c.endLine, 1),
            options: {
              isWholeLine: true,
              linesDecorationsClassName: 'git-gutter-added',
              overviewRuler: {
                color: '#3fb950',
                position: monaco.editor.OverviewRulerLane.Left,
              },
            },
          };
        }
        if (c.kind === 'modified') {
          return {
            range: new monaco.Range(c.startLine, 1, c.endLine, 1),
            options: {
              isWholeLine: true,
              linesDecorationsClassName: 'git-gutter-modified',
              overviewRuler: {
                color: '#58a6ff',
                position: monaco.editor.OverviewRulerLane.Left,
              },
            },
          };
        }
        return {
          range: new monaco.Range(c.startLine, 1, c.endLine, 1),
          options: {
            isWholeLine: true,
            linesDecorationsClassName: 'git-gutter-deleted',
            overviewRuler: {
              color: '#f85149',
              position: monaco.editor.OverviewRulerLane.Left,
            },
          },
        };
      });

      gutterDecorationsRef.current = editor.deltaDecorations(
        gutterDecorationsRef.current,
        next,
      );
    };

    const scheduleGutterUpdate = () => {
      if (gutterTimerRef.current) clearTimeout(gutterTimerRef.current);
      gutterTimerRef.current = setTimeout(() => {
        gutterTimerRef.current = null;
        applyGutterDecorations();
      }, 200);
    };

    // 与 ThemeProvider 同在 layout effect 批次里执行，浏览器绘制前完成换肤；
    // 只换配色、不重建编辑器（会丢光标、选区与撤销栈）
    useLayoutEffect(() => {
      monaco.editor.setTheme(monacoTheme);
    }, [monacoTheme]);

    const clearInlineEditDecorations = () => {
      const editor = editorRef.current;
      if (editor && inlineDecorationsRef.current.length) {
        inlineDecorationsRef.current = editor.deltaDecorations(
          inlineDecorationsRef.current,
          [],
        );
      }
      inlineDecorationsRef.current = [];
    };

    openInlineEditRef.current = () => {
      const editor = editorRef.current;
      const model = modelRef.current;
      if (!editor || !model || streamingRef.current) return;

      const selection = editor.getSelection();
      let startLine = 1;
      let endLine = 1;
      let range: monaco.Range;
      let originalCode = '';
      let isInsert = true;

      if (selection && !selection.isEmpty()) {
        startLine = selection.startLineNumber;
        endLine =
          selection.endColumn === 1 &&
          selection.endLineNumber > selection.startLineNumber
            ? selection.endLineNumber - 1
            : selection.endLineNumber;
        range = new monaco.Range(
          startLine,
          1,
          endLine,
          model.getLineMaxColumn(endLine),
        );
        originalCode = model.getValueInRange(range);
        isInsert = false;
      } else {
        const pos = editor.getPosition() ?? { lineNumber: 1, column: 1 };
        startLine = pos.lineNumber;
        endLine = pos.lineNumber;
        range = new monaco.Range(
          pos.lineNumber,
          pos.column,
          pos.lineNumber,
          pos.column,
        );
        originalCode = '';
        isInsert = true;
      }

      const totalLines = model.getLineCount();
      const prefixStart = Math.max(1, startLine - 80);
      const prefixRaw =
        startLine > 1
          ? model.getValueInRange(
              new monaco.Range(
                prefixStart,
                1,
                startLine - 1,
                model.getLineMaxColumn(startLine - 1),
              ),
            )
          : '';
      const prefixContext =
        prefixRaw.length > 4000 ? prefixRaw.slice(-4000) : prefixRaw;

      const suffixEnd = Math.min(totalLines, endLine + 80);
      const suffixRaw =
        endLine < totalLines
          ? model.getValueInRange(
              new monaco.Range(
                endLine + 1,
                1,
                suffixEnd,
                model.getLineMaxColumn(suffixEnd),
              ),
            )
          : '';
      const suffixContext =
        suffixRaw.length > 4000 ? suffixRaw.slice(0, 4000) : suffixRaw;

      const visiblePos = editor.getScrolledVisiblePosition({
        lineNumber: startLine,
        column: 1,
      });
      const hostHeight = wrapRef.current?.clientHeight ?? 480;
      const desiredTop = visiblePos ? visiblePos.top + visiblePos.height + 6 : 24;
      const top = Math.max(12, Math.min(desiredTop, Math.max(12, hostHeight - 300)));

      inlineDecorationsRef.current = editor.deltaDecorations(
        inlineDecorationsRef.current,
        [
          {
            range: new monaco.Range(startLine, 1, endLine, 1),
            options: {
              isWholeLine: true,
              className: 'inline-edit-target-line',
            },
          },
        ],
      );

      setInlineSession({
        target: {
          path,
          language: model.getLanguageId(),
          startLine,
          endLine,
          isInsert,
          originalCode,
          prefixContext,
          suffixContext,
          top,
        },
        range,
      });
    };

    const handleAcceptInlineEdit = (generatedCode: string) => {
      const editor = editorRef.current;
      const session = inlineSession;
      clearInlineEditDecorations();
      setInlineSession(null);
      if (editor && session) {
        editor.pushUndoStop();
        editor.executeEdits('inline-ai', [
          {
            range: session.range,
            text: generatedCode,
            forceMoveMarkers: true,
          },
        ]);
        editor.pushUndoStop();
        editor.focus();
      }
    };

    const handleCancelInlineEdit = () => {
      clearInlineEditDecorations();
      setInlineSession(null);
      editorRef.current?.focus();
    };

    useEffect(() => {
      if (!host.current) return;

      const model = monaco.editor.createModel(value, languageFor(path));
      model.updateOptions({ tabSize: settingsRef.current.tabSize });
      modelRef.current = model;
      const langId = model.getLanguageId();
      const detachLsp = attachModelToLsp(model, path, langId);
      const curSettings = settingsRef.current;
      registerGlobalInlineCompletionProvider();
      setInlineCompletionEnabled(curSettings.inlineCompletion);
      const detachInlinePath = registerInlineModelPath(model, path);
      const detachDiagPath = registerDiagnosticModelPath(model, path);
      const editor = monaco.editor.create(host.current, {
        model,
        theme: monacoTheme,
        automaticLayout: true,
        fontFamily:
          "'JetBrains Mono', 'Cascadia Code', 'Fira Code', Consolas, 'Microsoft YaHei UI', monospace",
        fontSize: curSettings.fontSize,
        lineHeight: Math.round(curSettings.fontSize * 1.55),
        minimap: { enabled: curSettings.minimap },
        inlineSuggest: { enabled: curSettings.inlineCompletion },
        scrollbar: {
          vertical: 'auto',
          horizontal: 'auto',
          verticalScrollbarSize: 8,
          horizontalScrollbarSize: 8,
          useShadows: false,
        },
        wordWrap: curSettings.wordWrap,
        unicodeHighlight: {
          ambiguousCharacters: false,
          nonBasicASCII: false,
        },
        renderWhitespace: 'selection',
        guides: { indentation: true },
        scrollBeyondLastLine: false,
        smoothScrolling: true,
        padding: { top: 12 },
        lineNumbers: curSettings.lineNumbers,
        folding: true,
        renderLineHighlight: 'all',
        glyphMargin: false,
        contextmenu: true,
      });
      editorRef.current = editor;

      const emitStatus = () => {
        const pos = editor.getPosition();
        const opts = model.getOptions();
        onStatusChangeRef.current?.({
          line: pos?.lineNumber ?? 1,
          column: pos?.column ?? 1,
          language: model.getLanguageId(),
          insertSpaces: opts.insertSpaces,
          tabSize: opts.tabSize,
        });
      };

      emitStatus();
      const cursorSub = editor.onDidChangeCursorPosition(emitStatus);
      const optionsSub = model.onDidChangeOptions(emitStatus);

      editor.onDidChangeModelContent(() => {
        // 动画期间不向外报变更，避免父组件刷新覆盖
        if (streamingRef.current) return;
        const nextVal = model.getValue();
        onChangeRef.current?.(nextVal);
        notifyLspChange(path, langId, nextVal);
        scheduleGutterUpdate();
      });

      applyGutterDecorations();
      if (revealTargetRef.current) {
        applyRevealTarget(editor, model, revealTargetRef.current);
      }

      editor.addAction({
        id: 'editor.gotoSymbol',
        label: '转到文件中的符号 (Ctrl+Shift+O)',
        keybindings: [
          monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyO,
        ],
        contextMenuGroupId: 'navigation',
        contextMenuOrder: 1.3,
        run: () => {
          onOpenSymbolPickerRef.current?.();
        },
      });

      editor.addAction({
        id: 'editor.inlineAI',
        label: 'AI 行内编辑 (Ctrl+K)',
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK],
        contextMenuGroupId: 'navigation',
        contextMenuOrder: 1.4,
        run: () => {
          openInlineEditRef.current();
        },
      });

      editor.addAction({
        id: 'editor.formatDocumentCustom',
        label: '格式化文档 (Shift+Alt+F)',
        keybindings: [
          monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF,
        ],
        contextMenuGroupId: '1_modification',
        contextMenuOrder: 1.5,
        run: () => {
          void formatDocumentRef.current();
        },
      });

      editor.addAction({
        id: 'editor.askAI',
        label: '问 AI',
        contextMenuGroupId: 'navigation',
        contextMenuOrder: 1.5,
        run: (instance) => {
          const selection = instance.getSelection();
          const selectedText =
            selection && !selection.isEmpty()
              ? instance.getModel()?.getValueInRange(selection)
              : undefined;
          onAskAIRef.current?.(path, selectedText);
        },
      });

      if (isBrowserPreviewableFile(path)) {
        editor.addAction({
          id: 'editor.openInBrowser',
          label: '在内置浏览器中打开',
          contextMenuGroupId: 'navigation',
          contextMenuOrder: 1.6,
          run: () => {
            onOpenInBrowserRef.current?.(path);
          },
        });
      }

      return () => {
        detachLsp();
        detachInlinePath();
        detachDiagPath();
        cursorSub.dispose();
        optionsSub.dispose();
        if (gutterTimerRef.current) {
          clearTimeout(gutterTimerRef.current);
          gutterTimerRef.current = null;
        }
        gutterDecorationsRef.current = [];
        inlineDecorationsRef.current = [];
        setInlineSession(null);
        if (typeof window.electron?.agent?.abortInlineEdit === 'function') {
          void window.electron.agent.abortInlineEdit();
        }
        if (typeof window.electron?.agent?.abortInlineComplete === 'function') {
          void window.electron.agent.abortInlineComplete();
        }
        editor.dispose();
        model.dispose();
      };
      // 只在切换文件时重建编辑器；内容更新走下面的 value effect
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [path]);

    useEffect(() => {
      if (!revealTarget) return;
      const editor = editorRef.current;
      const model = modelRef.current;
      if (!editor || !model) return;
      applyRevealTarget(editor, model, revealTarget);
    }, [revealTarget]);

    useEffect(() => {
      setInlineCompletionEnabled(settings.inlineCompletion);
      editorRef.current?.updateOptions({
        fontSize: settings.fontSize,
        lineHeight: Math.round(settings.fontSize * 1.55),
        wordWrap: settings.wordWrap,
        minimap: { enabled: settings.minimap },
        lineNumbers: settings.lineNumbers,
        inlineSuggest: { enabled: settings.inlineCompletion },
      });
      modelRef.current?.updateOptions({ tabSize: settings.tabSize });
    }, [settings]);

    /**
     * 同步外部 value 到编辑器。动画期间跳过，避免被覆盖。
     */
    useEffect(() => {
      if (streamingRef.current) return;
      const model = modelRef.current;
      if (!model) return;
      if (model.getValue() !== value) {
        model.setValue(value);
        scheduleGutterUpdate();
      }
    }, [value]);

    useEffect(() => {
      applyGutterDecorations();
    }, [gitHeadContent]);

    /**
     * 单次流式编辑：先显示 before，再按 diff 顺序逐行增删。
     */
    const runStreamingEdit = async (edit: FileEdit): Promise<void> => {
      const editor = editorRef.current;
      const model = modelRef.current;
      if (!editor || !model) {
        console.warn('[CodeEditor] applyStreamingEdit: editor/model not ready');
        return;
      }

      // before 未提供时读当前编辑器内容（工具还没执行，编辑器里是旧内容）
      const before = normalizeEol(edit.before ?? model.getValue());

      // 计算 after：
      // - write_file / apply_patch(content)：直接给完整 after
      // - edit_file / apply_patch(old/new)：根据 old_string/new_string 替换
      //   （与工具实现一致：split + join，全部替换）
      let after = edit.after;
      if (after === undefined && edit.old_string !== undefined) {
        after = before.split(edit.old_string).join(edit.new_string ?? '');
      }
      if (after === undefined) after = '';
      after = normalizeEol(after);

      console.log('[CodeEditor] streaming edit start', {
        path: edit.path,
        kind: edit.kind,
        beforeLines: before.split('\n').length,
        afterLines: after.split('\n').length,
      });

      // 先显示 before 内容
      if (model.getValue() !== before) {
        model.setValue(before);
      }
      editor.revealLineNearTop(1);

      // 标记动画开始（在任何 model 修改之前设置，防止触发 onChange）
      streamingRef.current = true;
      setStreaming(true);
      const addedDecorations: string[] = [];

      try {
        const diffs = diffLines(before, after);
        const changeCount = diffs.filter((d) => d.type !== 'same').length;
        // 大 diff 进一步加快节奏，保证修改近乎实时呈现
        const stepDelay = changeCount > 60 ? 12 : changeCount > 30 ? 20 : 35;
        const delHoldMs = Math.min(100, stepDelay * 2);

        let lineNo = 1;

        for (const line of diffs) {
          if (line.type === 'same') {
            lineNo++;
            continue;
          }

          await new Promise((r) => setTimeout(r, stepDelay));

          const lineCount = model.getLineCount();

          if (line.type === 'del') {
            if (lineNo > lineCount) break;
            const content = model.getLineContent(lineNo);
            // 先加红色装饰，让用户看到要删的行
            const delDeps = editor.deltaDecorations(
              [],
              [
                {
                  range: new monaco.Range(lineNo, 1, lineNo, content.length + 1),
                  options: {
                    isWholeLine: true,
                    className: 'streaming-del',
                    marginClassName: 'streaming-del-margin',
                  },
                },
              ],
            );
            // 让用户看到红色高亮
            await new Promise((r) => setTimeout(r, delHoldMs));
            // 整行删除（含换行符），避免留下空行导致后续行号错位
            let delRange: monaco.Range;
            if (lineNo < lineCount) {
              // 非末行：删到下一行开头（覆盖换行符）
              delRange = new monaco.Range(lineNo, 1, lineNo + 1, 1);
            } else if (lineNo > 1) {
              // 末行：连前一个换行符一起删
              const prevLen = model.getLineContent(lineNo - 1).length;
              delRange = new monaco.Range(
                lineNo - 1,
                prevLen + 1,
                lineNo,
                content.length + 1,
              );
            } else {
              // 只有一行：清空内容
              delRange = new monaco.Range(lineNo, 1, lineNo, content.length + 1);
            }
            model.applyEdits([
              { range: delRange, text: '', forceMoveMarkers: true },
            ]);
            editor.deltaDecorations(delDeps, []);
            editor.revealLine(lineNo);
            // 删除后 lineNo 不变，下一行变成当前行
          } else if (line.type === 'add') {
            // 插入新行：带换行符，避免与现有行拼接
            if (lineNo <= lineCount) {
              model.applyEdits([
                {
                  range: new monaco.Range(lineNo, 1, lineNo, 1),
                  text: line.text + '\n',
                  forceMoveMarkers: true,
                },
              ]);
            } else {
              // 末尾追加：前导换行符
              const lastLen = model.getLineContent(lineCount).length;
              model.applyEdits([
                {
                  range: new monaco.Range(
                    lineCount,
                    lastLen + 1,
                    lineCount,
                    lastLen + 1,
                  ),
                  text: '\n' + line.text,
                  forceMoveMarkers: true,
                },
              ]);
            }
            // 绿色装饰
            const addDeps = editor.deltaDecorations(
              [],
              [
                {
                  range: new monaco.Range(lineNo, 1, lineNo, 1),
                  options: {
                    isWholeLine: true,
                    className: 'streaming-add',
                    marginClassName: 'streaming-add-margin',
                  },
                },
              ],
            );
            addedDecorations.push(...addDeps);
            editor.revealLine(lineNo);
            lineNo++;
          }
        }

        // 兜底：确保最终内容与 after 完全一致（修正尾部换行等细微差异）
        if (model.getValue() !== after) {
          model.setValue(after);
        }

        // 高亮短暂保留后清除，避免动画拖尾
        await new Promise((r) => setTimeout(r, 200));
        editor.deltaDecorations(addedDecorations, []);
        console.log('[CodeEditor] streaming edit done');
      } catch (e) {
        console.error('[CodeEditor] 流式编辑出错', e);
      } finally {
        streamingRef.current = false;
        setStreaming(false);
        applyGutterDecorations();
      }
    };

    /**
     * 对外暴露的流式编辑入口：把编辑任务串到队列里顺序执行，
     * 避免多个 file_edit 并发时互相覆盖模型内容。
     */
    const applyStreamingEdit = async (edit: FileEdit): Promise<void> => {
      const next = queueRef.current.then(() => runStreamingEdit(edit));
      queueRef.current = next.catch(() => {});
      return next;
    };

    useImperativeHandle(
      ref,
      () => ({
        applyStreamingEdit,
        focus: () => editorRef.current?.focus(),
        getValue: () => modelRef.current?.getValue() ?? '',
        getSelection: () => {
          const editor = editorRef.current;
          const model = modelRef.current;
          const selection = editor?.getSelection();
          if (!editor || !model || !selection) return '';
          return model.getValueInRange(selection);
        },
        openInlineEdit: () => openInlineEditRef.current(),
        formatDocument: () => formatDocumentRef.current(),
        revealLine: (line: number, column = 1) => {
          const editor = editorRef.current;
          const model = modelRef.current;
          if (!editor || !model || model.isDisposed()) return;
          const lineNumber = Math.max(1, Math.min(line, model.getLineCount()));
          const col = Math.max(
            1,
            Math.min(column, model.getLineMaxColumn(lineNumber)),
          );
          editor.setPosition({ lineNumber, column: col });
          editor.revealPositionInCenter(
            { lineNumber, column: col },
            monaco.editor.ScrollType.Smooth,
          );
          editor.focus();
        },
      }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [applyStreamingEdit],
    );

    return (
      <div className="code-editor-wrap" ref={wrapRef}>
        <div
          className="code-editor"
          ref={host}
          data-streaming={streaming || undefined}
        />
        {inlineSession ? (
          <InlineEditOverlay
            target={inlineSession.target}
            onAccept={handleAcceptInlineEdit}
            onCancel={handleCancelInlineEdit}
          />
        ) : null}
      </div>
    );
  },
);