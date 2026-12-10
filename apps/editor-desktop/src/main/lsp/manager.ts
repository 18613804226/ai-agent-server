import { existsSync, statSync } from 'fs';
import { basename, delimiter, extname, join, relative, resolve, sep } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import {
  DEFAULT_LSP_SERVERS,
  isLspLanguage,
  type LspCompletionItem,
  type LspDiagnosticsEvent,
  type LspHoverResult,
  type LspLanguageId,
  type LspLocation,
  type LspPosition,
  type LspRange,
  type LspServerConfig,
  type LspServerStatus,
} from '../../shared/lsp.js';
import { getConfig } from '../config.js';
import { JsonRpcLspClient, type RawLspDiagnostic } from './client.js';

interface LspPreset {
  languageId: LspLanguageId;
  name: string;
  candidates: Array<{ command: string; args: string[] }>;
  installHint: string;
}

const LSP_PRESETS: Record<LspLanguageId, LspPreset> = {
  python: {
    languageId: 'python',
    name: 'Python (Pyright / Pylsp)',
    candidates: [
      { command: 'pyright-langserver', args: ['--stdio'] },
      { command: 'basedpyright-langserver', args: ['--stdio'] },
      { command: 'pylsp', args: [] },
    ],
    installHint: 'npm i -g pyright  或  pip install python-lsp-server',
  },
  go: {
    languageId: 'go',
    name: 'Go (gopls)',
    candidates: [{ command: 'gopls', args: ['serve'] }],
    installHint: 'go install golang.org/x/tools/gopls@latest',
  },
  java: {
    languageId: 'java',
    name: 'Java (JDT LS)',
    candidates: [{ command: 'jdtls', args: [] }],
    installHint: '安装 Eclipse JDT Language Server (jdtls) 并加入 PATH',
  },
};

function isExecutableFile(p: string): boolean {
  try {
    return existsSync(p) && statSync(p).isFile();
  } catch {
    return false;
  }
}

/** 在绝对路径或系统 PATH 中探测语言服务器可执行文件 */
export function findExecutable(command: string): string | null {
  const clean = command.trim();
  if (!clean) return null;

  const isWin = process.platform === 'win32';
  const winExts = isWin
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM')
        .split(';')
        .map((e) => e.trim())
        .filter(Boolean)
    : [''];

  const hasSep = clean.includes('/') || clean.includes('\\');
  const hasExt = Boolean(extname(clean));

  if (hasSep) {
    if (isExecutableFile(clean)) return clean;
    if (isWin && !hasExt) {
      for (const ext of winExts) {
        const withExt = `${clean}${ext.toLowerCase()}`;
        if (isExecutableFile(withExt)) return withExt;
      }
    }
    return null;
  }

  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(delimiter).filter(Boolean)) {
    const candidate = join(dir, clean);
    if ((!isWin || hasExt) && isExecutableFile(candidate)) {
      return candidate;
    }
    if (isWin) {
      for (const ext of winExts) {
        const withExt = `${candidate}${ext}`;
        if (isExecutableFile(withExt)) return withExt;
      }
      if (isExecutableFile(candidate)) return candidate;
    }
  }

  return null;
}

function isInsideRoot(rootAbs: string, targetAbs: string): boolean {
  if (process.platform === 'win32') {
    const nr = rootAbs.toLowerCase();
    const nt = targetAbs.toLowerCase();
    return nt === nr || nt.startsWith(nr + sep);
  }
  return targetAbs === rootAbs || targetAbs.startsWith(rootAbs + sep);
}

function resolveWorkspaceAbs(roots: string[], wsPath: string): string | null {
  if (!roots.length || !wsPath) return null;
  const clean = wsPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const [first, ...rest] = clean.split('/');
  const named = roots.find((r) => basename(resolve(r)) === first);
  if (named) {
    const rootAbs = resolve(named);
    const abs = resolve(rootAbs, rest.join('/'));
    if (isInsideRoot(rootAbs, abs)) return abs;
    return null;
  }
  for (const r of roots) {
    const rootAbs = resolve(r);
    const abs = resolve(rootAbs, clean);
    if (isInsideRoot(rootAbs, abs) && existsSync(abs)) return abs;
  }
  return resolve(resolve(roots[0]), clean);
}

function absToWorkspacePath(roots: string[], absPath: string): string | null {
  const target = resolve(absPath);
  for (const r of roots) {
    const rootAbs = resolve(r);
    if (!isInsideRoot(rootAbs, target)) continue;
    const rel = relative(rootAbs, target).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..')) continue;
    return `${basename(rootAbs)}/${rel}`;
  }
  return null;
}

function markdownValueToString(val: unknown): string {
  if (typeof val === 'string') return val;
  if (val && typeof val === 'object') {
    const obj = val as { value?: unknown; language?: unknown };
    if (typeof obj.value === 'string') {
      if (typeof obj.language === 'string' && obj.language) {
        return `\`\`\`${obj.language}\n${obj.value}\n\`\`\``;
      }
      return obj.value;
    }
  }
  return '';
}

interface TrackedDoc {
  path: string;
  uri: string;
  languageId: LspLanguageId;
  version: number;
  text: string;
}

interface ServerRuntime {
  client: JsonRpcLspClient | null;
  state: LspServerStatus['state'];
  command?: string;
  error?: string;
  startingPromise: Promise<JsonRpcLspClient | null> | null;
}

/**
 * 统一管理非 TS 语言（Python / Go / Java）的 LSP 客户端生命周期、文档同步与语义请求。
 * 特性：按需懒启动、缺失语言服务器时静默标记 unavailable 不弹窗报错、自动随工作区切换重置。
 */
export class LspManager {
  private roots: string[] = [];
  private readonly runtimes = new Map<LspLanguageId, ServerRuntime>();
  private readonly docs = new Map<string, TrackedDoc>();
  private readonly uriToPath = new Map<string, string>();
  private readonly diagListeners = new Set<(ev: LspDiagnosticsEvent) => void>();
  private readonly statusListeners = new Set<() => void>();

  onDiagnostics(cb: (ev: LspDiagnosticsEvent) => void): () => void {
    this.diagListeners.add(cb);
    return () => this.diagListeners.delete(cb);
  }

  onStatusChange(cb: () => void): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  private emitDiagnostics(ev: LspDiagnosticsEvent): void {
    for (const cb of this.diagListeners) cb(ev);
  }

  private emitStatusChange(): void {
    for (const cb of this.statusListeners) cb();
  }

  private getServerConfig(languageId: LspLanguageId): LspServerConfig {
    const list = getConfig().lspServers ?? DEFAULT_LSP_SERVERS;
    return (
      list.find((s) => s.languageId === languageId) ??
      DEFAULT_LSP_SERVERS.find((s) => s.languageId === languageId)!
    );
  }

  private resolveLaunchSpec(languageId: LspLanguageId): {
    executable: string | null;
    displayCommand: string;
    args: string[];
  } {
    const preset = LSP_PRESETS[languageId];
    const cfg = this.getServerConfig(languageId);
    const customCmd = cfg.command?.trim();

    if (customCmd) {
      const resolved = findExecutable(customCmd);
      const args = cfg.args?.length ? cfg.args : preset.candidates[0]?.args ?? [];
      return {
        executable: resolved,
        displayCommand: customCmd,
        args,
      };
    }

    for (const cand of preset.candidates) {
      const resolved = findExecutable(cand.command);
      if (resolved) {
        return {
          executable: resolved,
          displayCommand: cand.command,
          args: cfg.args?.length ? cfg.args : cand.args,
        };
      }
    }

    return {
      executable: null,
      displayCommand: preset.candidates[0]?.command ?? '',
      args: [],
    };
  }

  updateRoots(nextRoots: string[]): void {
    const prevKey = this.roots.join('\0');
    const nextKey = nextRoots.join('\0');
    if (prevKey === nextKey) return;
    this.roots = [...nextRoots];
    void this.shutdownAllClients();
  }

  reloadConfig(): void {
    void this.shutdownAllClients();
  }

  getStatuses(): LspServerStatus[] {
    return (Object.keys(LSP_PRESETS) as LspLanguageId[]).map((languageId) => {
      const preset = LSP_PRESETS[languageId];
      const cfg = this.getServerConfig(languageId);
      const rt = this.runtimes.get(languageId);

      if (!cfg.enabled) {
        return {
          languageId,
          name: preset.name,
          state: 'stopped',
          installHint: preset.installHint,
        };
      }

      if (rt && (rt.state === 'running' || rt.state === 'starting' || rt.state === 'error')) {
        return {
          languageId,
          name: preset.name,
          state: rt.state,
          command: rt.command,
          installHint: preset.installHint,
          error: rt.error,
          pid: rt.client?.pid,
        };
      }

      const spec = this.resolveLaunchSpec(languageId);
      return {
        languageId,
        name: preset.name,
        state: spec.executable ? 'stopped' : 'unavailable',
        command: spec.executable ? spec.displayCommand : undefined,
        installHint: preset.installHint,
      };
    });
  }

  async restart(languageId: LspLanguageId): Promise<LspServerStatus[]> {
    const existing = this.runtimes.get(languageId);
    if (existing?.client) {
      await existing.client.shutdown();
    }
    this.runtimes.delete(languageId);
    this.emitStatusChange();

    const hasOpenDocs = Array.from(this.docs.values()).some(
      (d) => d.languageId === languageId,
    );
    if (hasOpenDocs) {
      await this.ensureClient(languageId);
    }
    return this.getStatuses();
  }

  private async ensureClient(
    languageId: LspLanguageId,
  ): Promise<JsonRpcLspClient | null> {
    if (!this.roots.length) return null;
    const cfg = this.getServerConfig(languageId);
    if (!cfg.enabled) return null;

    const current = this.runtimes.get(languageId);
    if (current?.client && current.state === 'running') {
      return current.client;
    }
    if (current?.startingPromise) {
      return current.startingPromise;
    }

    const spec = this.resolveLaunchSpec(languageId);
    if (!spec.executable) {
      this.runtimes.set(languageId, {
        client: null,
        state: 'unavailable',
        startingPromise: null,
      });
      this.emitStatusChange();
      return null;
    }

    const rt: ServerRuntime = {
      client: null,
      state: 'starting',
      command: spec.displayCommand,
      startingPromise: null,
    };
    this.runtimes.set(languageId, rt);
    this.emitStatusChange();

    const primaryRoot = resolve(this.roots[0]);
    const rootUri = pathToFileURL(primaryRoot).href;
    const rootName = basename(primaryRoot);

    rt.startingPromise = (async () => {
      let client: JsonRpcLspClient | null = null;
      try {
        client = new JsonRpcLspClient({
          command: spec.executable!,
          args: spec.args,
          cwd: primaryRoot,
          rootUri,
          rootName,
          onDiagnostics: (uri, rawDiags) =>
            this.handleDiagnostics(languageId, uri, rawDiags),
          onExit: (code, stderrTail) => {
            if (this.runtimes.get(languageId) !== rt) return;
            rt.client = null;
            rt.startingPromise = null;
            rt.state = code === 0 ? 'stopped' : 'error';
            if (code !== 0) {
              rt.error = stderrTail || `进程异常退出 (${code ?? 'null'})`;
            }
            this.emitStatusChange();
          },
        });
        await client.initialize();
        if (this.runtimes.get(languageId) !== rt) {
          await client.shutdown();
          return null;
        }
        rt.client = client;
        rt.state = 'running';
        rt.error = undefined;
        rt.startingPromise = null;
        this.emitStatusChange();

        // 重放该语言已打开的文档
        for (const doc of this.docs.values()) {
          if (doc.languageId !== languageId) continue;
          client.notify('textDocument/didOpen', {
            textDocument: {
              uri: doc.uri,
              languageId: doc.languageId,
              version: doc.version,
              text: doc.text,
            },
          });
        }
        return client;
      } catch (err: unknown) {
        if (client) {
          await client.shutdown().catch(() => {});
        }
        if (this.runtimes.get(languageId) === rt) {
          rt.client = null;
          rt.startingPromise = null;
          rt.state = 'error';
          rt.error = err instanceof Error ? err.message : String(err);
          this.emitStatusChange();
        }
        return null;
      }
    })();

    return rt.startingPromise;
  }

  private handleDiagnostics(
    languageId: LspLanguageId,
    uri: string,
    rawDiags: RawLspDiagnostic[],
  ): void {
    let wsPath = this.uriToPath.get(uri) ?? null;
    if (!wsPath && uri.startsWith('file://')) {
      try {
        wsPath = absToWorkspacePath(this.roots, fileURLToPath(uri));
      } catch {
        wsPath = null;
      }
    }
    if (!wsPath) return;

    this.emitDiagnostics({
      path: wsPath,
      languageId,
      diagnostics: rawDiags.map((d) => ({
        range: d.range,
        severity: d.severity,
        code: d.code,
        source: d.source,
        message: d.message,
      })),
    });
  }

  private resolveDoc(
    wsPath: string,
    languageId: LspLanguageId,
  ): { uri: string } | null {
    const abs = resolveWorkspaceAbs(this.roots, wsPath);
    if (!abs) return null;
    const uri = pathToFileURL(abs).href;
    this.uriToPath.set(uri, wsPath);
    return { uri };
  }

  async didOpen(
    wsPath: string,
    languageId: LspLanguageId,
    text: string,
  ): Promise<void> {
    if (!isLspLanguage(languageId)) return;
    const resolved = this.resolveDoc(wsPath, languageId);
    if (!resolved) return;

    const prev = this.docs.get(wsPath);
    if (prev && prev.uri === resolved.uri) {
      await this.didChange(wsPath, languageId, text);
      return;
    }

    const doc: TrackedDoc = {
      path: wsPath,
      uri: resolved.uri,
      languageId,
      version: 1,
      text,
    };
    this.docs.set(wsPath, doc);

    const client = await this.ensureClient(languageId);
    if (!client) return;
    client.notify('textDocument/didOpen', {
      textDocument: {
        uri: doc.uri,
        languageId: doc.languageId,
        version: doc.version,
        text: doc.text,
      },
    });
  }

  async didChange(
    wsPath: string,
    languageId: LspLanguageId,
    text: string,
  ): Promise<void> {
    if (!isLspLanguage(languageId)) return;
    const doc = this.docs.get(wsPath);
    if (!doc) {
      await this.didOpen(wsPath, languageId, text);
      return;
    }
    doc.version += 1;
    doc.text = text;
    const rt = this.runtimes.get(languageId);
    if (!rt?.client || rt.state !== 'running') return;
    rt.client.notify('textDocument/didChange', {
      textDocument: { uri: doc.uri, version: doc.version },
      contentChanges: [{ text }],
    });
  }

  didSave(wsPath: string, text?: string): void {
    const doc = this.docs.get(wsPath);
    if (!doc) return;
    if (typeof text === 'string') doc.text = text;
    const rt = this.runtimes.get(doc.languageId);
    if (!rt?.client || rt.state !== 'running') return;
    rt.client.notify('textDocument/didSave', {
      textDocument: { uri: doc.uri },
      ...(typeof text === 'string' ? { text } : {}),
    });
  }

  didClose(wsPath: string): void {
    const doc = this.docs.get(wsPath);
    if (!doc) return;
    this.docs.delete(wsPath);
    const rt = this.runtimes.get(doc.languageId);
    if (rt?.client && rt.state === 'running') {
      rt.client.notify('textDocument/didClose', {
        textDocument: { uri: doc.uri },
      });
    }
  }

  async completion(
    wsPath: string,
    languageId: LspLanguageId,
    position: LspPosition,
  ): Promise<LspCompletionItem[]> {
    const doc = this.docs.get(wsPath);
    const rt = this.runtimes.get(languageId);
    if (!doc || !rt?.client || rt.state !== 'running') return [];
    try {
      const res = await rt.client.request<
        | Array<Record<string, unknown>>
        | { items?: Array<Record<string, unknown>> }
        | null
      >('textDocument/completion', {
        textDocument: { uri: doc.uri },
        position,
      });
      const rawItems = Array.isArray(res)
        ? res
        : Array.isArray(res?.items)
          ? res.items
          : [];
      return rawItems.slice(0, 100).map((item) => ({
        label: String(item.label ?? ''),
        kind: typeof item.kind === 'number' ? item.kind : undefined,
        detail: typeof item.detail === 'string' ? item.detail : undefined,
        documentation: markdownValueToString(item.documentation) || undefined,
        insertText:
          typeof item.insertText === 'string' ? item.insertText : undefined,
        insertTextFormat:
          typeof item.insertTextFormat === 'number'
            ? item.insertTextFormat
            : undefined,
        sortText: typeof item.sortText === 'string' ? item.sortText : undefined,
        filterText:
          typeof item.filterText === 'string' ? item.filterText : undefined,
      }));
    } catch {
      return [];
    }
  }

  async hover(
    wsPath: string,
    languageId: LspLanguageId,
    position: LspPosition,
  ): Promise<LspHoverResult | null> {
    const doc = this.docs.get(wsPath);
    const rt = this.runtimes.get(languageId);
    if (!doc || !rt?.client || rt.state !== 'running') return null;
    try {
      const res = await rt.client.request<{
        contents?: unknown;
        range?: LspRange;
      } | null>('textDocument/hover', {
        textDocument: { uri: doc.uri },
        position,
      });
      if (!res?.contents) return null;
      const raw = res.contents;
      const contents = Array.isArray(raw)
        ? raw.map(markdownValueToString).filter(Boolean)
        : [markdownValueToString(raw)].filter(Boolean);
      if (!contents.length) return null;
      return { contents, range: res.range };
    } catch {
      return null;
    }
  }

  async definition(
    wsPath: string,
    languageId: LspLanguageId,
    position: LspPosition,
  ): Promise<LspLocation[]> {
    const doc = this.docs.get(wsPath);
    const rt = this.runtimes.get(languageId);
    if (!doc || !rt?.client || rt.state !== 'running') return [];
    try {
      const res = await rt.client.request<unknown>('textDocument/definition', {
        textDocument: { uri: doc.uri },
        position,
      });
      if (!res) return [];
      const arr = Array.isArray(res) ? res : [res];
      const out: LspLocation[] = [];
      for (const item of arr) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const uri =
          typeof obj.uri === 'string'
            ? obj.uri
            : typeof obj.targetUri === 'string'
              ? obj.targetUri
              : '';
        const range = (obj.range ??
          obj.targetSelectionRange ??
          obj.targetRange) as LspRange | undefined;
        if (!uri || !range) continue;
        let path = this.uriToPath.get(uri) ?? null;
        if (!path && uri.startsWith('file://')) {
          try {
            path = absToWorkspacePath(this.roots, fileURLToPath(uri));
          } catch {
            path = null;
          }
        }
        if (path) out.push({ path, range });
      }
      return out;
    } catch {
      return [];
    }
  }

  private async shutdownAllClients(): Promise<void> {
    const clients = Array.from(this.runtimes.values())
      .map((rt) => rt.client)
      .filter((c): c is JsonRpcLspClient => Boolean(c));
    this.runtimes.clear();
    this.emitStatusChange();
    await Promise.all(clients.map((c) => c.shutdown().catch(() => {})));
  }

  disposeAll(): void {
    const clients = Array.from(this.runtimes.values())
      .map((rt) => rt.client)
      .filter((c): c is JsonRpcLspClient => Boolean(c));
    this.runtimes.clear();
    this.docs.clear();
    this.uriToPath.clear();
    for (const c of clients) {
      void c.shutdown().catch(() => {});
    }
  }
}

export const lspManager = new LspManager();
