import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface RawLspDiagnostic {
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
  severity?: number;
  code?: string | number;
  source?: string;
  message: string;
}

export interface JsonRpcLspClientOptions {
  command: string;
  args: string[];
  cwd: string;
  rootUri: string;
  rootName: string;
  onDiagnostics: (uri: string, diagnostics: RawLspDiagnostic[]) => void;
  onExit: (code: number | null, stderrTail: string) => void;
}

/**
 * 通用 LSP JSON-RPC 2.0 over stdio 客户端。
 * 严格使用 Buffer 按字节解析与构造 `Content-Length` 帧，确保多字节字符（如中文注释/诊断）不产生粘包或截断错误。
 */
export class JsonRpcLspClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly options: JsonRpcLspClientOptions;
  private nextId = 1;
  private rxBuf: Buffer = Buffer.alloc(0);
  private stderrChunks: string[] = [];
  private disposed = false;

  constructor(options: JsonRpcLspClientOptions) {
    this.options = options;
    const isWinCmd =
      process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(options.command);
    this.child = spawn(options.command, options.args, {
      cwd: options.cwd,
      shell: isWinCmd,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.child.stdout.on('data', (chunk: Buffer) => this.handleStdout(chunk));
    this.child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (!text) return;
      this.stderrChunks.push(text);
      if (this.stderrChunks.length > 30) this.stderrChunks.shift();
    });
    this.child.on('error', (err) => {
      this.stderrChunks.push(err.message);
      this.rejectAllPending(err);
    });
    this.child.on('close', (code) => {
      this.rejectAllPending(new Error(`LSP 进程已退出 (${code ?? 'null'})`));
      if (!this.disposed) {
        this.disposed = true;
        this.options.onExit(code, this.stderrChunks.join('').slice(-600).trim());
      }
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  private writeMessage(payload: Record<string, unknown>): void {
    if (this.disposed || this.child.stdin.destroyed) return;
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const header = Buffer.from(
      `Content-Length: ${body.byteLength}\r\n\r\n`,
      'ascii',
    );
    try {
      this.child.stdin.write(Buffer.concat([header, body]));
    } catch {
      /* 管道关闭时忽略 */
    }
  }

  private handleStdout(chunk: Buffer): void {
    this.rxBuf = Buffer.concat([this.rxBuf, chunk]);

    while (true) {
      let sepLen = 4;
      let headerEnd = this.rxBuf.indexOf('\r\n\r\n');
      if (headerEnd === -1) {
        headerEnd = this.rxBuf.indexOf('\n\n');
        sepLen = 2;
      }
      if (headerEnd === -1) break;

      const headerText = this.rxBuf.subarray(0, headerEnd).toString('ascii');
      const match = /Content-Length:\s*(\d+)/i.exec(headerText);
      const bodyStart = headerEnd + sepLen;
      if (!match) {
        // 丢弃畸形头，尝试继续同步下一帧
        this.rxBuf = this.rxBuf.subarray(bodyStart);
        continue;
      }

      const contentLength = Number(match[1]);
      if (!Number.isFinite(contentLength) || contentLength < 0) {
        this.rxBuf = this.rxBuf.subarray(bodyStart);
        continue;
      }

      if (this.rxBuf.length < bodyStart + contentLength) {
        break;
      }

      const bodyBuf = this.rxBuf.subarray(bodyStart, bodyStart + contentLength);
      this.rxBuf = this.rxBuf.subarray(bodyStart + contentLength);

      try {
        const msg = JSON.parse(bodyBuf.toString('utf8')) as Record<
          string,
          unknown
        >;
        this.dispatchMessage(msg);
      } catch {
        /* 忽略非法 JSON 帧 */
      }
    }
  }

  private dispatchMessage(msg: Record<string, unknown>): void {
    const hasId = typeof msg.id === 'number' || typeof msg.id === 'string';
    const method = typeof msg.method === 'string' ? msg.method : undefined;

    // 1. 来自服务端的 RPC 请求：必须回包，否则语言服务器可能挂起
    if (hasId && method) {
      this.handleServerRequest(msg.id as number | string, method, msg.params);
      return;
    }

    // 2. 我们发出的请求的响应
    if (hasId && !method) {
      const id = Number(msg.id);
      const entry = this.pending.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(id);
      if (msg.error && typeof msg.error === 'object') {
        const errMsg =
          String((msg.error as { message?: string }).message ?? 'LSP 请求失败');
        entry.reject(new Error(errMsg));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // 3. 服务端推送的通知
    if (method === 'textDocument/publishDiagnostics' && msg.params) {
      const p = msg.params as {
        uri?: string;
        diagnostics?: RawLspDiagnostic[];
      };
      if (typeof p.uri === 'string' && Array.isArray(p.diagnostics)) {
        this.options.onDiagnostics(p.uri, p.diagnostics);
      }
    }
  }

  private handleServerRequest(
    id: number | string,
    method: string,
    params: unknown,
  ): void {
    let result: unknown = null;
    if (method === 'workspace/configuration') {
      const items = (params as { items?: unknown[] })?.items;
      result = Array.isArray(items) ? items.map(() => ({})) : [{}];
    } else if (method === 'workspace/workspaceFolders') {
      result = this.options.rootUri
        ? [{ uri: this.options.rootUri, name: this.options.rootName }]
        : [];
    }
    this.writeMessage({
      jsonrpc: '2.0',
      id,
      result,
    });
  }

  request<T = unknown>(
    method: string,
    params?: unknown,
    timeoutMs = 10_000,
  ): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new Error('LSP 客户端已关闭'));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP 请求超时: ${method}`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      this.writeMessage({
        jsonrpc: '2.0',
        id,
        method,
        ...(params !== undefined ? { params } : {}),
      });
    });
  }

  notify(method: string, params?: unknown): void {
    this.writeMessage({
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    });
  }

  async initialize(): Promise<void> {
    await this.request(
      'initialize',
      {
        processId: process.pid,
        clientInfo: { name: 'DieTai Editor Desktop', version: '0.1.0' },
        rootUri: this.options.rootUri || null,
        workspaceFolders: this.options.rootUri
          ? [{ uri: this.options.rootUri, name: this.options.rootName }]
          : null,
        capabilities: {
          workspace: {
            workspaceFolders: true,
            configuration: true,
          },
          textDocument: {
            synchronization: {
              dynamicRegistration: false,
              willSave: false,
              willSaveWaitUntil: false,
              didSave: true,
            },
            completion: {
              dynamicRegistration: false,
              completionItem: {
                snippetSupport: true,
                documentationFormat: ['markdown', 'plaintext'],
              },
            },
            hover: {
              dynamicRegistration: false,
              contentFormat: ['markdown', 'plaintext'],
            },
            definition: {
              dynamicRegistration: false,
              linkSupport: false,
            },
            publishDiagnostics: {
              relatedInformation: true,
            },
          },
        },
      },
      15_000,
    );
    this.notify('initialized', {});
  }

  async shutdown(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    try {
      await Promise.race([
        this.request('shutdown', null, 1200).catch(() => {}),
        new Promise((r) => setTimeout(r, 1200)),
      ]);
      this.notify('exit');
    } catch {
      /* 忽略 */
    }
    this.rejectAllPending(new Error('LSP 已关闭'));
    try {
      if (!this.child.killed) this.child.kill();
    } catch {
      /* 忽略 */
    }
  }
}
