import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from 'react';
import * as monaco from 'monaco-editor';
import type { DatabaseSchema } from '@repo/editor-agent';
import { useTheme } from '../../theme/ThemeContext';

export interface SqlEditorHandle {
  focus(): void;
  getValue(): string;
  getExecutableSql(): string;
  insertText(text: string): void;
  setValue(next: string): void;
}

interface SqlEditorProps {
  value: string;
  schema: DatabaseSchema | null;
  onChange: (value: string) => void;
  onRun: (sql: string) => void;
  onSelectionChange?: (hasSelection: boolean) => void;
}

const SQL_KEYWORDS = [
  'SELECT',
  'FROM',
  'WHERE',
  'ORDER BY',
  'GROUP BY',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'JOIN',
  'LEFT JOIN',
  'INNER JOIN',
  'ON',
  'AS',
  'DISTINCT',
  'AND',
  'OR',
  'NOT',
  'IN',
  'IS NULL',
  'IS NOT NULL',
  'LIKE',
  'BETWEEN',
  'ASC',
  'DESC',
  'COUNT',
  'SUM',
  'AVG',
  'MIN',
  'MAX',
  'INSERT INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE FROM',
  'CREATE TABLE',
  'ALTER TABLE',
  'DROP TABLE',
  'EXPLAIN',
];

/**
 * 基于 Monaco 的 SQL 编辑器：支持语法高亮、表名/列名/关键字补全、Ctrl+Enter 执行与选中片段优先运行。
 */
export const SqlEditor = forwardRef<SqlEditorHandle, SqlEditorProps>(
  function SqlEditor(
    { value, schema, onChange, onRun, onSelectionChange },
    ref,
  ) {
    const { monacoTheme } = useTheme();
    const hostRef = useRef<HTMLDivElement>(null);
    const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
    const modelRef = useRef<monaco.editor.ITextModel | null>(null);
    const schemaRef = useRef<DatabaseSchema | null>(schema);
    schemaRef.current = schema;

    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const onRunRef = useRef(onRun);
    onRunRef.current = onRun;
    const onSelectionChangeRef = useRef(onSelectionChange);
    onSelectionChangeRef.current = onSelectionChange;
    const syncingFromPropRef = useRef(false);

    useLayoutEffect(() => {
      monaco.editor.setTheme(monacoTheme);
    }, [monacoTheme]);

    useEffect(() => {
      const host = hostRef.current;
      if (!host) return;

      const model = monaco.editor.createModel(value, 'sql');
      modelRef.current = model;

      const editor = monaco.editor.create(host, {
        model,
        theme: monacoTheme,
        automaticLayout: true,
        minimap: { enabled: false },
        lineNumbers: 'on',
        lineNumbersMinChars: 3,
        scrollBeyondLastLine: false,
        fontFamily:
          "'Cascadia Code', 'JetBrains Mono', 'Fira Code', Consolas, 'Courier New', monospace",
        fontSize: 13,
        lineHeight: 20,
        padding: { top: 8, bottom: 8 },
        unicodeHighlight: {
          ambiguousCharacters: false,
          nonBasicASCII: false,
        },
        overviewRulerLanes: 0,
        renderLineHighlight: 'line',
        wordWrap: 'on',
        folding: false,
        glyphMargin: false,
        scrollbar: {
          vertical: 'auto',
          horizontal: 'auto',
          verticalScrollbarSize: 8,
          horizontalScrollbarSize: 8,
          useShadows: false,
        },
      });
      editorRef.current = editor;

      const getExecutable = () => {
        const currentModel = editor.getModel();
        if (!currentModel) return '';
        const sel = editor.getSelection();
        const selected = sel ? currentModel.getValueInRange(sel).trim() : '';
        return selected || currentModel.getValue();
      };

      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
        onRunRef.current(getExecutable());
      });

      const contentSub = editor.onDidChangeModelContent(() => {
        if (syncingFromPropRef.current) return;
        onChangeRef.current(editor.getValue());
      });

      const selectionSub = editor.onDidChangeCursorSelection(() => {
        const currentModel = editor.getModel();
        const sel = editor.getSelection();
        const hasSelection = Boolean(
          currentModel && sel && currentModel.getValueInRange(sel).trim(),
        );
        onSelectionChangeRef.current?.(hasSelection);
      });

      const completionSub = monaco.languages.registerCompletionItemProvider(
        'sql',
        {
          triggerCharacters: ['.', ' '],
          provideCompletionItems(targetModel, position) {
            // 只对当前 SQL 编辑器实例提供 schema 补全，避免污染其他标签
            if (targetModel !== modelRef.current) {
              return { suggestions: [] };
            }
            const word = targetModel.getWordUntilPosition(position);
            const range: monaco.IRange = {
              startLineNumber: position.lineNumber,
              endLineNumber: position.lineNumber,
              startColumn: word.startColumn,
              endColumn: word.endColumn,
            };
            const tables = schemaRef.current?.tables ?? [];
            const suggestions: monaco.languages.CompletionItem[] = [];

            for (const t of tables) {
              suggestions.push({
                label: t.name,
                kind: monaco.languages.CompletionItemKind.Struct,
                insertText: t.name,
                detail:
                  typeof t.rowCount === 'number'
                    ? `${t.columns.length} 列 · ${t.rowCount} 行`
                    : `${t.columns.length} 列`,
                sortText: `0_${t.name}`,
                range,
              });
              for (const c of t.columns) {
                const tags = [
                  `${t.name} · ${c.type}`,
                  c.primaryKey ? 'PK' : '',
                  c.foreignKey
                    ? `FK→${c.foreignKey.table}.${c.foreignKey.column}`
                    : '',
                ]
                  .filter(Boolean)
                  .join(' · ');
                suggestions.push({
                  label: c.name,
                  kind: monaco.languages.CompletionItemKind.Field,
                  insertText: c.name,
                  detail: tags,
                  sortText: `1_${c.name}_${t.name}`,
                  range,
                });
              }
            }

            for (const kw of SQL_KEYWORDS) {
              suggestions.push({
                label: kw,
                kind: monaco.languages.CompletionItemKind.Keyword,
                insertText: kw,
                sortText: `2_${kw}`,
                range,
              });
            }

            return { suggestions };
          },
        },
      );

      return () => {
        completionSub.dispose();
        contentSub.dispose();
        selectionSub.dispose();
        editor.dispose();
        model.dispose();
        editorRef.current = null;
        modelRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      const model = modelRef.current;
      if (!model || model.getValue() === value) return;
      syncingFromPropRef.current = true;
      try {
        model.setValue(value);
      } finally {
        syncingFromPropRef.current = false;
      }
      onSelectionChangeRef.current?.(false);
    }, [value]);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => editorRef.current?.focus(),
        getValue: () => editorRef.current?.getValue() ?? '',
        getExecutableSql: () => {
          const editor = editorRef.current;
          const model = editor?.getModel();
          if (!editor || !model) return '';
          const sel = editor.getSelection();
          const selected = sel ? model.getValueInRange(sel).trim() : '';
          return selected || model.getValue();
        },
        setValue: (next: string) => {
          const model = modelRef.current;
          if (!model) return;
          if (model.getValue() !== next) {
            model.setValue(next);
          }
          editorRef.current?.focus();
        },
        insertText: (text: string) => {
          const editor = editorRef.current;
          if (!editor) return;
          const selection =
            editor.getSelection() ?? new monaco.Range(1, 1, 1, 1);
          editor.executeEdits('db-insert-col', [
            { range: selection, text, forceMoveMarkers: true },
          ]);
          editor.focus();
        },
      }),
      [],
    );

    return <div ref={hostRef} className="db-monaco-host" />;
  },
);
