import * as monaco from 'monaco-editor';

const DEBOUNCE_AUTO_MS = 650;
const DEBOUNCE_EXPLICIT_MS = 40;
const MAX_CACHE_ENTRIES = 20;

const modelPaths = new Map<string, string>();
const cache = new Map<string, string>();

let enabled = true;
let registered = false;

export function setInlineCompletionEnabled(next: boolean): void {
  enabled = next;
  if (!next && typeof window.electron?.agent?.abortInlineComplete === 'function') {
    void window.electron.agent.abortInlineComplete();
  }
}

export function registerInlineModelPath(
  model: monaco.editor.ITextModel,
  path: string,
): () => void {
  const key = model.uri.toString();
  modelPaths.set(key, path);
  return () => {
    if (modelPaths.get(key) === path) {
      modelPaths.delete(key);
    }
  };
}

function cacheGet(key: string): string | undefined {
  const hit = cache.get(key);
  if (hit === undefined) return undefined;
  // LRU 刷新位置
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function cacheSet(key: string, value: string): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
    else break;
  }
}

function extractContext(
  model: monaco.editor.ITextModel,
  position: monaco.Position,
): { prefix: string; suffix: string; currentLineBefore: string } {
  const startLine = Math.max(1, position.lineNumber - 45);
  const endLine = Math.min(model.getLineCount(), position.lineNumber + 25);

  const prefixRaw = model.getValueInRange({
    startLineNumber: startLine,
    startColumn: 1,
    endLineNumber: position.lineNumber,
    endColumn: position.column,
  });
  const suffixRaw = model.getValueInRange({
    startLineNumber: position.lineNumber,
    startColumn: position.column,
    endLineNumber: endLine,
    endColumn: model.getLineMaxColumn(endLine),
  });

  const currentLineBefore = model.getValueInRange({
    startLineNumber: position.lineNumber,
    startColumn: 1,
    endLineNumber: position.lineNumber,
    endColumn: position.column,
  });

  return {
    prefix: prefixRaw.slice(-2600),
    suffix: suffixRaw.slice(0, 1200),
    currentLineBefore,
  };
}

function shouldTriggerAuto(prefix: string, currentLineBefore: string): boolean {
  if (currentLineBefore.trim().length > 0) return true;
  // 若当前行是刚回车后的缩进行，检查上一行非空文本是否适合续写
  const lines = prefix.split('\n');
  const prevNonEmpty = [...lines]
    .slice(0, -1)
    .reverse()
    .find((l) => l.trim().length > 0);
  if (!prevNonEmpty) return false;
  return /[{(:=>,]$|\/\/\s*\S+/.test(prevNonEmpty.trimEnd());
}

/** 注册全局 AI 幽灵补全 Provider（单例，供编辑器内停顿续写 + Tab 接受） */
export function registerGlobalInlineCompletionProvider(): void {
  if (registered) return;
  registered = true;

  monaco.languages.registerInlineCompletionsProvider('*', {
    async provideInlineCompletions(model, position, context, token) {
      if (!enabled || model.isDisposed()) return { items: [] };
      const agentApi = window.electron?.agent;
      if (!agentApi || typeof agentApi.inlineComplete !== 'function') {
        return { items: [] };
      }
      // 跳过超大文件与纯空文件，避免无意义请求
      if (model.getLineCount() > 4000 || model.getValueLength() === 0) {
        return { items: [] };
      }

      const path = modelPaths.get(model.uri.toString());
      if (!path) return { items: [] };

      const language = model.getLanguageId();
      const { prefix, suffix, currentLineBefore } = extractContext(
        model,
        position,
      );

      if (
        context.triggerKind ===
          monaco.languages.InlineCompletionTriggerKind.Automatic &&
        !shouldTriggerAuto(prefix, currentLineBefore)
      ) {
        return { items: [] };
      }

      const cacheKey = `${path}::${language}::${prefix.slice(-450)}::${suffix.slice(0, 200)}`;
      const cached = cacheGet(cacheKey);
      if (cached !== undefined) {
        if (!cached) return { items: [] };
        return {
          items: [
            {
              insertText: cached,
              range: new monaco.Range(
                position.lineNumber,
                position.column,
                position.lineNumber,
                position.column,
              ),
            },
          ],
        };
      }

      const delay =
        context.triggerKind ===
        monaco.languages.InlineCompletionTriggerKind.Explicit
          ? DEBOUNCE_EXPLICIT_MS
          : DEBOUNCE_AUTO_MS;

      const waitOk = await new Promise<boolean>((resolve) => {
        if (token.isCancellationRequested) {
          resolve(false);
          return;
        }
        const timer = window.setTimeout(() => {
          sub.dispose();
          resolve(!token.isCancellationRequested);
        }, delay);
        const sub = token.onCancellationRequested(() => {
          window.clearTimeout(timer);
          sub.dispose();
          if (typeof agentApi.abortInlineComplete === 'function') {
            void agentApi.abortInlineComplete();
          }
          resolve(false);
        });
      });

      if (!waitOk || token.isCancellationRequested || model.isDisposed()) {
        return { items: [] };
      }

      const cancelSub = token.onCancellationRequested(() => {
        if (typeof agentApi.abortInlineComplete === 'function') {
          void agentApi.abortInlineComplete();
        }
      });

      try {
        const res = await agentApi.inlineComplete({
          path,
          language,
          prefix,
          suffix,
          line: position.lineNumber,
          column: position.column,
        });
        cancelSub.dispose();

        if (token.isCancellationRequested || model.isDisposed()) {
          return { items: [] };
        }
        const suggestion = res.ok ? (res.suggestion ?? '') : '';
        if (!suggestion.trim()) {
          return { items: [] };
        }
        cacheSet(cacheKey, suggestion);
        return {
          items: [
            {
              insertText: suggestion,
              range: new monaco.Range(
                position.lineNumber,
                position.column,
                position.lineNumber,
                position.column,
              ),
            },
          ],
        };
      } catch {
        cancelSub.dispose();
        return { items: [] };
      }
    },
    freeInlineCompletions() {
      /* 无需释放外部资源 */
    },
  });
}
