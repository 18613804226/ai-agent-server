import * as monaco from 'monaco-editor';
import {
  isLspLanguage,
  type LspDiagnostic,
  type LspDiagnosticsEvent,
  type LspLanguageId,
  type LspRange,
} from '../../../shared/lsp';
import { updateLspDiagnostics } from './diagnosticsStore';

type OpenLocationHandler = (
  path: string,
  line: number,
  column: number,
) => void;

const LSP_LANGUAGES: readonly LspLanguageId[] = ['python', 'go', 'java'];

const attachedByUri = new Map<
  string,
  { model: monaco.editor.ITextModel; path: string; languageId: LspLanguageId }
>();
const modelByPath = new Map<string, monaco.editor.ITextModel>();
const diagnosticsCache = new Map<string, LspDiagnostic[]>();
const changeTimers = new Map<string, ReturnType<typeof setTimeout>>();

let initialized = false;
let openLocationHandler: OpenLocationHandler | null = null;

function toMonacoRange(r: LspRange): monaco.IRange {
  return {
    startLineNumber: Math.max(1, r.start.line + 1),
    startColumn: Math.max(1, r.start.character + 1),
    endLineNumber: Math.max(1, r.end.line + 1),
    endColumn: Math.max(1, r.end.character + 1),
  };
}

function toMarkerSeverity(severity?: number): monaco.MarkerSeverity {
  switch (severity) {
    case 1:
      return monaco.MarkerSeverity.Error;
    case 2:
      return monaco.MarkerSeverity.Warning;
    case 3:
      return monaco.MarkerSeverity.Info;
    case 4:
      return monaco.MarkerSeverity.Hint;
    default:
      return monaco.MarkerSeverity.Warning;
  }
}

function toCompletionKind(kind?: number): monaco.languages.CompletionItemKind {
  const K = monaco.languages.CompletionItemKind;
  switch (kind) {
    case 2:
      return K.Method;
    case 3:
      return K.Function;
    case 4:
      return K.Constructor;
    case 5:
      return K.Field;
    case 6:
      return K.Variable;
    case 7:
      return K.Class;
    case 8:
      return K.Interface;
    case 9:
      return K.Module;
    case 10:
      return K.Property;
    case 11:
      return K.Unit;
    case 12:
      return K.Value;
    case 13:
      return K.Enum;
    case 14:
      return K.Keyword;
    case 15:
      return K.Snippet;
    case 16:
      return K.Color;
    case 17:
      return K.File;
    case 18:
      return K.Reference;
    case 19:
      return K.Folder;
    case 20:
      return K.EnumMember;
    case 21:
      return K.Constant;
    case 22:
      return K.Struct;
    case 23:
      return K.Event;
    case 24:
      return K.Operator;
    case 25:
      return K.TypeParameter;
    default:
      return K.Text;
  }
}

function applyDiagnosticsToModel(
  model: monaco.editor.ITextModel,
  diagnostics: LspDiagnostic[],
): void {
  const markers: monaco.editor.IMarkerData[] = diagnostics.map((d) => ({
    ...toMonacoRange(d.range),
    message: d.source ? `[${d.source}] ${d.message}` : d.message,
    severity: toMarkerSeverity(d.severity),
    code: d.code != null ? String(d.code) : undefined,
  }));
  monaco.editor.setModelMarkers(model, 'lsp', markers);
}

function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;

  for (const lang of LSP_LANGUAGES) {
    monaco.languages.registerCompletionItemProvider(lang, {
      triggerCharacters: ['.', ':', '(', '@'],
      async provideCompletionItems(model, position) {
        const entry = attachedByUri.get(model.uri.toString());
        const lsp = window.electron?.lsp;
        if (!entry || !lsp || typeof lsp.completion !== 'function') {
          return { suggestions: [] };
        }
        const word = model.getWordUntilPosition(position);
        const range: monaco.IRange = {
          startLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endLineNumber: position.lineNumber,
          endColumn: word.endColumn,
        };
        try {
          const items = await lsp.completion({
            path: entry.path,
            languageId: entry.languageId,
            position: {
              line: position.lineNumber - 1,
              character: position.column - 1,
            },
          });
          return {
            suggestions: items.map((item) => ({
              label: item.label,
              kind: toCompletionKind(item.kind),
              detail: item.detail,
              documentation: item.documentation
                ? { value: item.documentation }
                : undefined,
              insertText: item.insertText ?? item.label,
              insertTextRules:
                item.insertTextFormat === 2
                  ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
                  : undefined,
              sortText: item.sortText,
              filterText: item.filterText,
              range,
            })),
          };
        } catch {
          return { suggestions: [] };
        }
      },
    });

    monaco.languages.registerHoverProvider(lang, {
      async provideHover(model, position) {
        const entry = attachedByUri.get(model.uri.toString());
        const lsp = window.electron?.lsp;
        if (!entry || !lsp || typeof lsp.hover !== 'function') return null;
        try {
          const res = await lsp.hover({
            path: entry.path,
            languageId: entry.languageId,
            position: {
              line: position.lineNumber - 1,
              character: position.column - 1,
            },
          });
          if (!res?.contents?.length) return null;
          return {
            contents: res.contents.map((v) => ({ value: v })),
            ...(res.range ? { range: toMonacoRange(res.range) } : {}),
          };
        } catch {
          return null;
        }
      },
    });

    monaco.languages.registerDefinitionProvider(lang, {
      async provideDefinition(model, position) {
        const entry = attachedByUri.get(model.uri.toString());
        const lsp = window.electron?.lsp;
        if (!entry || !lsp || typeof lsp.definition !== 'function') {
          return [];
        }
        try {
          const locs = await lsp.definition({
            path: entry.path,
            languageId: entry.languageId,
            position: {
              line: position.lineNumber - 1,
              character: position.column - 1,
            },
          });
          return locs.map((loc) => {
            const cleanTarget = loc.path.replace(/\\/g, '/').replace(/^\/+/, '');
            const cleanCurrent = entry.path
              .replace(/\\/g, '/')
              .replace(/^\/+/, '');
            const uri =
              cleanTarget === cleanCurrent
                ? model.uri
                : monaco.Uri.from({
                    scheme: 'workspace',
                    path: `/${cleanTarget}`,
                  });
            return {
              uri,
              range: toMonacoRange(loc.range),
            };
          });
        } catch {
          return [];
        }
      },
    });
  }

  monaco.editor.registerEditorOpener({
    openCodeEditor(_source, resource, selectionOrPosition) {
      if (resource.scheme !== 'workspace' || !openLocationHandler) {
        return false;
      }
      const relPath = resource.path.replace(/^\/+/, '');
      if (!relPath) return false;
      let line = 1;
      let column = 1;
      if (selectionOrPosition) {
        if ('startLineNumber' in selectionOrPosition) {
          line = selectionOrPosition.startLineNumber;
          column = selectionOrPosition.startColumn;
        } else if ('lineNumber' in selectionOrPosition) {
          line = selectionOrPosition.lineNumber;
          column = selectionOrPosition.column;
        }
      }
      openLocationHandler(relPath, line, column);
      return true;
    },
  });

  if (typeof window.electron?.lsp?.onDiagnostics === 'function') {
    window.electron.lsp.onDiagnostics((ev: LspDiagnosticsEvent) => {
      diagnosticsCache.set(ev.path, ev.diagnostics);
      updateLspDiagnostics(ev.path, ev.diagnostics);
      const model = modelByPath.get(ev.path);
      if (model && !model.isDisposed()) {
        applyDiagnosticsToModel(model, ev.diagnostics);
      }
    });
  }
}

export function setLspOpenLocationHandler(
  handler: OpenLocationHandler | null,
): void {
  ensureInitialized();
  openLocationHandler = handler;
}

export function attachModelToLsp(
  model: monaco.editor.ITextModel,
  path: string,
  languageId: string,
): () => void {
  if (!isLspLanguage(languageId)) return () => {};
  ensureInitialized();

  const uriKey = model.uri.toString();
  attachedByUri.set(uriKey, { model, path, languageId });
  modelByPath.set(path, model);

  const cached = diagnosticsCache.get(path);
  if (cached) {
    applyDiagnosticsToModel(model, cached);
  }

  const lsp = window.electron?.lsp;
  if (lsp && typeof lsp.didOpen === 'function') {
    void lsp.didOpen({ path, languageId, text: model.getValue() });
  }

  return () => {
    const timer = changeTimers.get(path);
    if (timer) {
      clearTimeout(timer);
      changeTimers.delete(path);
    }
    attachedByUri.delete(uriKey);
    if (modelByPath.get(path) === model) {
      modelByPath.delete(path);
    }
    if (!model.isDisposed()) {
      monaco.editor.setModelMarkers(model, 'lsp', []);
    }
    if (lsp && typeof lsp.didClose === 'function') {
      void lsp.didClose(path);
    }
  };
}

export function notifyLspChange(
  path: string,
  languageId: string,
  content: string,
): void {
  if (!isLspLanguage(languageId)) return;
  const lsp = window.electron?.lsp;
  if (!lsp || typeof lsp.didChange !== 'function') return;

  const prev = changeTimers.get(path);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    changeTimers.delete(path);
    void lsp.didChange({ path, languageId, text: content });
  }, 250);
  changeTimers.set(path, timer);
}

export function notifyLspSave(path: string, content?: string): void {
  const lsp = window.electron?.lsp;
  if (!lsp || typeof lsp.didSave !== 'function') return;
  const timer = changeTimers.get(path);
  if (timer) {
    clearTimeout(timer);
    changeTimers.delete(path);
  }
  void lsp.didSave({ path, text: content });
}
