import { app, BrowserWindow, dialog, ipcMain, nativeTheme } from 'electron';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { basename, dirname, extname, join, resolve, sep } from 'path';
import { pathToFileURL } from 'url';
import { spawn } from 'child_process';
import {
  buildWorkspaceTree,
  createWorkspaceDirectory,
  decodeProcOutput,
  deleteWorkspacePath,
  execAsync,
  isReadOnlySql,
  loadProjectRules,
  readWorkspaceFile,
  renameWorkspacePath,
  writeWorkspaceFile,
} from '@repo/editor-agent';
import { LocalAgent } from './agent/local-agent.js';
import { runInlineEdit } from './agent/inline-edit.js';
import { runInlineComplete } from './agent/inline-complete.js';
import { formatWorkspaceContent } from './format.js';
import { ensureDemoWorkspace } from './demo-workspace.js';
import { browserManager } from './browser.js';
import { getDatabaseManager } from './database.js';
import { mcpManager } from './mcp.js';
import {
  gitBranches,
  gitCheckoutBranch,
  gitCommit,
  gitCommitDiffContent,
  gitCommitFiles,
  gitContextSummary,
  gitCreateBranch,
  gitDiff,
  gitDiffContent,
  gitDiscard,
  gitFetch,
  gitFileHead,
  gitGenerateCommitMessage,
  gitLog,
  gitPull,
  gitPush,
  gitStage,
  gitStashApply,
  gitStashDrop,
  gitStashList,
  gitStashSave,
  gitStatus,
  gitSync,
  gitUndoLastCommit,
  gitUnstage,
  gitWatcher,
} from './git/index.js';
import type { GitDiffScope } from '../shared/git.js';
import type { DatabaseConnectionInput } from '../shared/database.js';
import type {
  WorkspaceReplaceOptions,
  WorkspaceSearchOptions,
} from '../shared/search.js';
import type {
  FormatDocumentRequest,
  InlineCompleteRequest,
  InlineEditRequest,
} from '../shared/inline-edit.js';
import { replaceInWorkspace, searchWorkspace } from './search.js';
import { workspaceWatcher } from './workspace-watcher.js';
import {
  terminalPtyManager,
  type TerminalCreateOptions,
} from './terminal-pty.js';
import { lspManager } from './lsp/manager.js';
import type { LspLanguageId, LspPosition } from '../shared/lsp.js';
import {
  getConfig,
  setConfig,
  type AppConfig,
  type ProviderConfig,
} from './config.js';

let localAgent: LocalAgent | null = null;
let controller: AbortController | null = null;
let inlineEditController: AbortController | null = null;
let inlineCompleteController: AbortController | null = null;
/** 终端当前目录（切换工作区时重置） */
let terminalCwd: string | null = null;
/** 当前通过 terminal:spawn 启动的进程（用于停止） */
let spawnedChild: ReturnType<typeof spawn> | null = null;
let spawnedPid: number | null = null;

const MAX_RECENT_TERMINAL_CHARS = 8000;
const recentTerminalEntries: string[] = [];
let recentTerminalChars = 0;

function stripAnsiForLog(s: string): string {
  return s
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '');
}

function appendTerminalLog(chunk: string): void {
  const clean = stripAnsiForLog(chunk);
  if (!clean) return;
  recentTerminalEntries.push(clean);
  recentTerminalChars += clean.length;
  while (
    recentTerminalChars > MAX_RECENT_TERMINAL_CHARS &&
    recentTerminalEntries.length > 1
  ) {
    const dropped = recentTerminalEntries.shift()!;
    recentTerminalChars -= dropped.length;
  }
}

function clearTerminalLog(): void {
  recentTerminalEntries.length = 0;
  recentTerminalChars = 0;
}

/** 更新系统主题与窗口底层背景色（避免窗口调整大小时闪烁不一致） */
function applyWindowTheme(theme: 'light' | 'dark'): void {
  const bg = theme === 'light' ? '#ffffff' : '#1e1e1e';
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      win.setBackgroundColor(bg);
    } catch {
      /* 窗口已销毁时忽略 */
    }
  }
  nativeTheme.themeSource = theme;
}

function getAgent(): LocalAgent {
  if (!localAgent) {
    // 首次启动不预置工作区，用户点「打开文件夹」后再创建
    localAgent = new LocalAgent(getConfig().local.workspaceRoots ?? []);
  }
  return localAgent;
}

function rootInfo(): Array<{ name: string; path: string }> {
  return getAgent().roots.map((path) => ({ name: basename(path), path }));
}

function persistRoots(): void {
  const cfg = getConfig();
  setConfig({
    ...cfg,
    local: { ...cfg.local, workspaceRoots: getAgent().roots },
  });
}

function isInsideWorkspaceRoot(root: string, abs: string): boolean {
  const normRoot = process.platform === 'win32' ? root.toLowerCase() : root;
  const normAbs = process.platform === 'win32' ? abs.toLowerCase() : abs;
  return normAbs === normRoot || normAbs.startsWith(normRoot + sep);
}

const IMAGE_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
};
const MAX_IMAGE_PREVIEW_BYTES = 20 * 1024 * 1024;

/** 把工作区相对路径解析成允许访问的绝对路径 */
function resolveWorkspaceAbsPath(roots: string[], relPath: string): string {
  if (!roots.length) throw new Error('请先打开文件夹');
  const normalized = String(relPath ?? '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  if (!normalized) throw new Error('文件路径不能为空');
  const [first, ...rest] = normalized.split('/');
  const namedRoot = roots.find((r) => basename(resolve(r)) === first);
  if (namedRoot) {
    const rootAbs = resolve(namedRoot);
    const abs = resolve(rootAbs, rest.join('/'));
    if (isInsideWorkspaceRoot(rootAbs, abs)) return abs;
    throw new Error(`路径越界：${relPath}`);
  }
  for (const r of roots) {
    const rootAbs = resolve(r);
    const abs = resolve(rootAbs, normalized);
    if (isInsideWorkspaceRoot(rootAbs, abs) && existsSync(abs)) return abs;
  }
  const primaryAbs = resolve(roots[0]);
  const fallback = resolve(primaryAbs, normalized);
  if (isInsideWorkspaceRoot(primaryAbs, fallback)) return fallback;
  throw new Error(`路径越界：${relPath}`);
}

export function registerIpc(): void {
  ipcMain.on('theme:set', (_event, theme: 'light' | 'dark') => {
    if (theme === 'light' || theme === 'dark') {
      applyWindowTheme(theme);
    }
  });

  ipcMain.handle('window:minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });

  ipcMain.handle('window:toggleMaximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return false;
    if (win.isMaximized()) {
      win.unmaximize();
      return false;
    }
    win.maximize();
    return true;
  });

  ipcMain.handle('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });

  ipcMain.handle('window:isMaximized', (event) => {
    return BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false;
  });

  ipcMain.handle('config:get', () => getConfig());

  ipcMain.handle('config:set', (_event, next: AppConfig) => {
    const saved = setConfig(next);
    // 配置变了，丢弃旧编排器，下次对话用新 key/baseURL 重建
    getAgent().reloadConfig();
    // MCP 配置可能变了：重连服务并重建工具列表
    void mcpManager.reload();
    lspManager.reloadConfig();
    return saved;
  });

  ipcMain.handle('mcp:status', () => mcpManager.status());

  ipcMain.handle('providers:status', () => {
    const cfg = getConfig();
    return {
      selectedModel: cfg.selectedModel,
      providers: cfg.providers.map((p) => ({
        id: p.id,
        name: p.name,
        apiKeyEnv: p.apiKeyEnv,
        hasKey:
          p.requiresKey === false ||
          Boolean(p.apiKey?.trim()) ||
          Boolean(process.env[p.apiKeyEnv]),
        models: p.models,
      })),
    };
  });

  ipcMain.handle(
    'providers:fetchModels',
    async (_event, provider: ProviderConfig) => {
      const apiKey =
        provider.apiKey?.trim() || process.env[provider.apiKeyEnv] || '';
      if (!apiKey) {
        throw new Error('请填写 API Key 或配置对应环境变量');
      }
      const res = await fetch(
        `${provider.baseUrl.replace(/\/+$/, '')}/models`,
        { headers: { Authorization: `Bearer ${apiKey}` } },
      );
      if (!res.ok) {
        throw new Error(`获取模型失败：HTTP ${res.status}`);
      }
      const data = (await res.json()) as { data?: Array<{ id: string }> };
      return (data.data || []).map((m) => m.id);
    },
  );

  ipcMain.handle('workspace:roots', () => rootInfo());
  ipcMain.handle('workspace:root', () => getAgent().root);
  ipcMain.handle('workspace:projectRules', () =>
    loadProjectRules(getAgent().roots).map((r) => ({
      rootName: r.rootName,
      fileName: r.fileName,
    })),
  );

  ipcMain.handle('workspace:open', async () => {
    const win = BrowserWindow.getFocusedWindow();
    const options: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'multiSelections'],
    };
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths.length) return rootInfo();
    for (const dir of result.filePaths) {
      getAgent().addWorkspace(dir);
    }
    persistRoots();
    terminalCwd = null;
    void gitWatcher.updateRoots(getAgent().roots);
    workspaceWatcher.updateRoots(getAgent().roots);
    lspManager.updateRoots(getAgent().roots);
    return rootInfo();
  });

  ipcMain.handle('workspace:remove', (_event, path: string) => {
    getAgent().removeWorkspace(path);
    persistRoots();
    terminalCwd = null;
    void gitWatcher.updateRoots(getAgent().roots);
    workspaceWatcher.updateRoots(getAgent().roots);
    lspManager.updateRoots(getAgent().roots);
    return rootInfo();
  });

  // 打开内置演示文件夹（userData/demo-workspace），不弹系统对话框
  ipcMain.handle('workspace:openDemo', () => {
    const dir = ensureDemoWorkspace();
    getAgent().addWorkspace(dir);
    persistRoots();
    terminalCwd = null;
    void gitWatcher.updateRoots(getAgent().roots);
    workspaceWatcher.updateRoots(getAgent().roots);
    lspManager.updateRoots(getAgent().roots);
    return rootInfo();
  });

  ipcMain.handle('workspace:tree', () => {
    const roots = getAgent().roots;
    if (!roots.length) return { root: '', nodes: [] };
    return { root: roots[0], nodes: buildWorkspaceTree(roots) };
  });

  ipcMain.handle('workspace:read', (_event, path: string) => {
    const roots = getAgent().roots;
    if (!roots.length) throw new Error('请先打开文件夹');
    return { path, content: readWorkspaceFile(roots, path) };
  });

  ipcMain.handle('workspace:fileUrl', (_event, path: string) => {
    const roots = getAgent().roots;
    const abs = resolveWorkspaceAbsPath(roots, path);
    if (!existsSync(abs)) throw new Error(`文件不存在：${path}`);
    return { url: pathToFileURL(abs).href };
  });

  ipcMain.handle('workspace:readImage', (_event, path: string) => {
    const roots = getAgent().roots;
    const abs = resolveWorkspaceAbsPath(roots, path);
    if (!existsSync(abs)) throw new Error(`文件不存在：${path}`);
    const stat = statSync(abs);
    if (!stat.isFile()) throw new Error(`不是文件：${path}`);
    if (stat.size > MAX_IMAGE_PREVIEW_BYTES) {
      throw new Error(
        `图片过大（${(stat.size / (1024 * 1024)).toFixed(1)} MB），仅支持预览 20 MB 以内的图片`,
      );
    }
    const ext = extname(abs).toLowerCase();
    const mime = IMAGE_MIME_TYPES[ext] ?? 'application/octet-stream';
    const base64 = readFileSync(abs).toString('base64');
    return {
      path,
      dataUrl: `data:${mime};base64,${base64}`,
      sizeBytes: stat.size,
      mime,
    };
  });

  ipcMain.handle(
    'workspace:write',
    (_event, payload: { path: string; content: string }) => {
      const roots = getAgent().roots;
      if (!roots.length) throw new Error('请先打开文件夹');
      workspaceWatcher.markSelfWrite(
        resolveWorkspaceAbsPath(roots, payload.path),
      );
      writeWorkspaceFile(roots, payload.path, payload.content);
      gitWatcher.trigger();
      return { ok: true };
    },
  );

  ipcMain.handle('workspace:createFile', (_event, path: string) => {
    const roots = getAgent().roots;
    if (!roots.length) throw new Error('请先打开文件夹');
    workspaceWatcher.markSelfWrite(resolveWorkspaceAbsPath(roots, path));
    writeWorkspaceFile(roots, path, '');
    gitWatcher.trigger();
    return { ok: true };
  });

  ipcMain.handle('workspace:createDir', (_event, path: string) => {
    const roots = getAgent().roots;
    if (!roots.length) throw new Error('请先打开文件夹');
    workspaceWatcher.markSelfWrite(resolveWorkspaceAbsPath(roots, path));
    createWorkspaceDirectory(roots, path);
    gitWatcher.trigger();
    return { ok: true };
  });

  ipcMain.handle('workspace:delete', (_event, path: string) => {
    const roots = getAgent().roots;
    if (!roots.length) throw new Error('请先打开文件夹');
    workspaceWatcher.markSelfWrite(resolveWorkspaceAbsPath(roots, path));
    deleteWorkspacePath(roots, path);
    gitWatcher.trigger();
    return { ok: true };
  });

  ipcMain.handle(
    'workspace:rename',
    (_event, payload: { from: string; to: string }) => {
      const roots = getAgent().roots;
      if (!roots.length) throw new Error('请先打开文件夹');
      workspaceWatcher.markSelfWrite(
        resolveWorkspaceAbsPath(roots, payload.from),
      );
      workspaceWatcher.markSelfWrite(
        resolveWorkspaceAbsPath(roots, payload.to),
      );
      renameWorkspacePath(roots, payload.from, payload.to);
      gitWatcher.trigger();
      return { ok: true };
    },
  );

  ipcMain.handle('workspace:clear', () => {
    getAgent().clearWorkspace();
    persistRoots();
    terminalCwd = null;
    void gitWatcher.updateRoots([]);
    workspaceWatcher.updateRoots([]);
    lspManager.updateRoots([]);
    return { ok: true };
  });

  ipcMain.handle(
    'workspace:search',
    (_event, opts: WorkspaceSearchOptions) => {
      return searchWorkspace(getAgent().roots, opts);
    },
  );

  ipcMain.handle(
    'workspace:replace',
    (_event, opts: WorkspaceReplaceOptions) => {
      const roots = getAgent().roots;
      const res = replaceInWorkspace(roots, opts);
      for (const p of res.modifiedPaths) {
        try {
          workspaceWatcher.markSelfWrite(resolveWorkspaceAbsPath(roots, p));
        } catch {
          /* 忽略路径解析失败 */
        }
      }
      if (res.modifiedPaths.length > 0) gitWatcher.trigger();
      return res;
    },
  );

  ipcMain.handle(
    'workspace:format',
    async (_event, req: FormatDocumentRequest) => {
      const roots = getAgent().roots;
      let targetPath = req.path || 'untitled.txt';
      if (roots.length > 0 && req.path) {
        try {
          targetPath = resolveWorkspaceAbsPath(roots, req.path);
        } catch {
          /* 非工作区路径时退化为相对路径 */
        }
      }
      return formatWorkspaceContent(targetPath, req);
    },
  );

  workspaceWatcher.setListener((paths) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('workspace:changed', { paths });
    }
  });
  workspaceWatcher.updateRoots(getAgent().roots);

  gitWatcher.onChange(() => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('git:changed');
    }
  });
  void gitWatcher.updateRoots(getAgent().roots);

  ipcMain.handle('git:status', () => gitStatus(getAgent().roots));
  ipcMain.handle('git:contextSummary', () =>
    gitContextSummary(getAgent().roots),
  );

  ipcMain.handle(
    'git:diff',
    (
      _event,
      input: { gitPath: string; staged?: boolean; untracked?: boolean },
    ) => gitDiff(getAgent().roots, input),
  );

  ipcMain.handle(
    'git:diffContent',
    (
      _event,
      input: { gitPath: string; origPath?: string; scope: GitDiffScope },
    ) => gitDiffContent(getAgent().roots, input),
  );

  ipcMain.handle('git:stage', (_event, paths?: string[]) =>
    gitStage(getAgent().roots, paths),
  );

  ipcMain.handle('git:unstage', (_event, paths?: string[]) =>
    gitUnstage(getAgent().roots, paths),
  );

  ipcMain.handle(
    'git:discard',
    (_event, entries: Array<{ gitPath: string; untracked?: boolean }>) =>
      gitDiscard(getAgent().roots, entries),
  );

  ipcMain.handle(
    'git:commit',
    (
      _event,
      input: { message: string; amend?: boolean; stageAll?: boolean },
    ) => gitCommit(getAgent().roots, input),
  );

  ipcMain.handle('git:undoLastCommit', () =>
    gitUndoLastCommit(getAgent().roots),
  );

  ipcMain.handle('git:branches', () => gitBranches(getAgent().roots));

  ipcMain.handle(
    'git:checkout',
    (_event, input: { name: string; remote?: boolean }) =>
      gitCheckoutBranch(getAgent().roots, input),
  );

  ipcMain.handle(
    'git:createBranch',
    (
      _event,
      input: { name: string; checkout?: boolean; startPoint?: string },
    ) => gitCreateBranch(getAgent().roots, input),
  );

  ipcMain.handle('git:fetch', () => gitFetch(getAgent().roots));

  ipcMain.handle('git:pull', () => gitPull(getAgent().roots));

  ipcMain.handle('git:push', () => gitPush(getAgent().roots));

  ipcMain.handle('git:sync', () => gitSync(getAgent().roots));

  ipcMain.handle('git:generateCommitMessage', () =>
    gitGenerateCommitMessage(getAgent().roots),
  );

  ipcMain.handle('git:fileHead', (_event, path: string) =>
    gitFileHead(getAgent().roots, path),
  );

  ipcMain.handle('git:log', (_event, limit?: number) =>
    gitLog(getAgent().roots, limit),
  );

  ipcMain.handle('git:commitFiles', (_event, hash: string) =>
    gitCommitFiles(getAgent().roots, hash),
  );

  ipcMain.handle(
    'git:commitDiffContent',
    (_event, input: { hash: string; gitPath: string; origPath?: string }) =>
      gitCommitDiffContent(getAgent().roots, input),
  );

  ipcMain.handle('git:stashList', () => gitStashList(getAgent().roots));

  ipcMain.handle(
    'git:stashSave',
    (_event, input?: { message?: string; includeUntracked?: boolean }) =>
      gitStashSave(getAgent().roots, input),
  );

  ipcMain.handle(
    'git:stashApply',
    (_event, input: { ref: string; pop?: boolean }) =>
      gitStashApply(getAgent().roots, input),
  );

  ipcMain.handle('git:stashDrop', (_event, ref: string) =>
    gitStashDrop(getAgent().roots, ref),
  );

  ipcMain.handle('terminal:cwd', () => terminalCwd || getAgent().root || '');
  ipcMain.handle('terminal:recentOutput', () =>
    recentTerminalEntries.join('').slice(-MAX_RECENT_TERMINAL_CHARS).trim(),
  );

  terminalPtyManager.onData((id, data) => {
    appendTerminalLog(data);
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('terminal:ptyData', { id, data });
      }
    }
  });

  terminalPtyManager.onExit((id, code) => {
    appendTerminalLog(`\n[终端退出: ${code ?? 'null'}]\n`);
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('terminal:ptyExit', { id, code });
      }
    }
    gitWatcher.trigger();
  });

  ipcMain.handle(
    'terminal:create',
    (_event, opts: TerminalCreateOptions) => {
      const fallbackCwd =
        opts.cwd || terminalCwd || getAgent().root || process.cwd();
      return terminalPtyManager.create({ ...opts, cwd: fallbackCwd });
    },
  );

  ipcMain.on(
    'terminal:write',
    (_event, payload: { id: string; data: string }) => {
      const id = String(payload?.id ?? '');
      const data = String(payload?.data ?? '');
      if (!id || !data) return;
      terminalPtyManager.write(id, data);
      if (data.includes('\r') || data.includes('\n')) {
        gitWatcher.trigger();
      }
    },
  );

  ipcMain.on(
    'terminal:resize',
    (_event, payload: { id: string; cols: number; rows: number }) => {
      const id = String(payload?.id ?? '');
      if (!id) return;
      terminalPtyManager.resize(
        id,
        Number(payload?.cols) || 80,
        Number(payload?.rows) || 24,
      );
    },
  );

  ipcMain.handle('terminal:dispose', (_event, id: string) =>
    terminalPtyManager.dispose(String(id ?? '')),
  );

  ipcMain.handle(
    'terminal:run',
    async (
      _event,
      payload: { cmd: string; cwd?: string; profile?: string },
    ) => {
      const root = getAgent().root;
      if (!root) throw new Error('请先打开文件夹');
      // 每个终端标签自带 cwd；未传时回退到全局最后目录
      const cwd = payload.cwd || terminalCwd || root;
      const cmd = String(payload.cmd ?? '').trim();
      if (!cmd) return { output: '', cwd };
      if (cmd === 'clear' || cmd === 'cls') {
        clearTerminalLog();
        return { output: '', cwd, clear: true };
      }
      if (cmd === 'cd' || cmd.startsWith('cd ')) {
        const arg =
          cmd.slice(2).trim().replace(/^["']|["']$/g, '') || root;
        const target = resolve(cwd, arg);
        const roots = getAgent().roots;
        if (!roots.some((r) => target === r || target.startsWith(r))) {
          return { output: '拒绝：不能离开工作区', cwd };
        }
        return { output: '', cwd: target };
      }
      appendTerminalLog(`\n$ ${cmd}\n`);
      // 根据终端类型选择 shell 执行
      const profile = payload.profile || 'cmd';
      let execCmd = cmd;
      if (profile === 'powershell') {
        execCmd = `powershell.exe -NoProfile -Command "${cmd.replace(/"/g, '\\"')}"`;
      } else if (profile === 'gitbash') {
        execCmd = `bash.exe -c "${cmd.replace(/"/g, '\\"')}"`;
      }
      try {
        const { stdout, stderr } = await execAsync(execCmd, {
          cwd,
          timeout: 60000,
          maxBuffer: 2 * 1024 * 1024,
          windowsHide: true,
          encoding: 'buffer',
        });
        const output = decodeProcOutput(stdout, stderr);
        if (output) appendTerminalLog(output);
        return {
          output,
          cwd,
        };
      } catch (e: any) {
        const output = `${decodeProcOutput(e.stdout, e.stderr)}${e.message || ''}`;
        if (output) appendTerminalLog(output);
        return {
          output,
          cwd,
        };
      } finally {
        gitWatcher.trigger();
      }
    },
  );

  // 交互式终端：spawn 长进程，实时推送输出（dev server 等）
  ipcMain.handle(
    'terminal:spawn',
    (
      event,
      payload: { cmd: string; cwd?: string; profile?: string },
    ) => {
      const root = getAgent().root;
      if (!root) throw new Error('请先打开文件夹');
      const cwd = payload.cwd || terminalCwd || root;
      const cmd = String(payload.cmd ?? '').trim();
      if (!cmd) return { pid: 0 };
      if (cmd === 'clear' || cmd === 'cls') {
        clearTerminalLog();
        if (!event.sender.isDestroyed())
          event.sender.send('terminal:output', { type: 'clear' });
        return { pid: 0 };
      }
      if (cmd === 'cd' || cmd.startsWith('cd ')) {
        const arg = cmd.slice(2).trim().replace(/^["']|["']$/g, '') || root;
        const target = resolve(cwd, arg);
        // 终端面板允许切换到任意本地目录（用户手动操作）；AI 工具仍受工作区限制
        if (!existsSync(target)) {
          if (!event.sender.isDestroyed())
            event.sender.send('terminal:output', {
              type: 'data',
              data: `目录不存在：${target}`,
            });
          return { pid: 0 };
        }
        terminalCwd = target;
        if (!event.sender.isDestroyed())
          event.sender.send('terminal:output', { type: 'cwd', cwd: target });
        return { pid: 0 };
      }
      appendTerminalLog(`\n$ ${cmd}\n`);
      const profile = payload.profile || 'cmd';
      let shell: string;
      let args: string[];
      if (profile === 'powershell') {
        shell = 'powershell.exe';
        args = ['-NoProfile', '-Command', cmd];
      } else if (profile === 'gitbash') {
        shell = 'bash.exe';
        args = ['-c', cmd];
      } else {
        shell = 'cmd.exe';
        args = ['/c', cmd];
      }
      const child = spawn(shell, args, { cwd, windowsHide: true });
      const send = (data: string) => {
        appendTerminalLog(data);
        if (!event.sender.isDestroyed())
          event.sender.send('terminal:output', { type: 'data', data });
      };
      child.stdout?.on('data', (buf: Buffer) => send(decodeProcOutput(buf)));
      child.stderr?.on('data', (buf: Buffer) => send(decodeProcOutput(buf)));
      child.on('close', (code) => {
        if (spawnedChild === child) {
          spawnedChild = null;
          spawnedPid = null;
        }
        appendTerminalLog(`\n[exit code: ${code ?? 'null'}]\n`);
        if (!event.sender.isDestroyed())
          event.sender.send('terminal:output', { type: 'exit', code });
        gitWatcher.trigger();
      });
      spawnedChild = child;
      spawnedPid = child.pid ?? null;
      return { pid: child.pid };
    },
  );

  // 停止进程（Windows 用 taskkill /T 杀整个进程树，否则 node 子进程会残留）
  ipcMain.handle('terminal:kill', async () => {
    const pid = spawnedPid;
    if (!pid) return false;
    spawnedChild = null;
    spawnedPid = null;
    try {
      await execAsync(`taskkill /pid ${pid} /T /F`, { windowsHide: true });
    } catch {
      // 进程可能已退出
    }
    return true;
  });

  ipcMain.handle(
    'agent:run',
    async (
      event,
      payload: {
        query: string;
        history?: Array<{ role: 'user' | 'assistant'; content: string }>;
        context?: {
          activeFile?: string;
          activeContent?: string;
          selection?: string;
        };
        images?: string[];
        sessionId?: string;
      },
    ) => {
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;
    const agent = getAgent();
    // 审批请求也走同一个 agent:event 通道
    agent.setEventSink((ev) => {
      if (!event.sender.isDestroyed()) event.sender.send('agent:event', ev);
    });
    try {
      for await (const ev of agent.run(
        payload.query,
        signal,
        payload.history,
        payload.context,
        payload.images,
        payload.sessionId,
      )) {
        if (event.sender.isDestroyed()) break;
        event.sender.send('agent:event', ev);
      }
    } catch (err: any) {
      if (!event.sender.isDestroyed()) {
        event.sender.send('agent:event', {
          type: 'error',
          content: err?.message || String(err),
        });
      }
    } finally {
      agent.setEventSink(null);
      if (controller?.signal === signal) controller = null;
      gitWatcher.trigger();
    }
    },
  );

  ipcMain.handle(
    'agent:graphHistory',
    async (_event, threadId: string) => {
      return await getAgent().getGraphHistory(threadId);
    },
  );

  ipcMain.handle(
    'agent:timeTravel',
    async (
      event,
      payload: {
        threadId: string;
        checkpointId: string;
        overridePrompt?: string;
      },
    ) => {
      controller?.abort();
      controller = new AbortController();
      const signal = controller.signal;
      const agent = getAgent();
      agent.setEventSink((ev) => {
        if (!event.sender.isDestroyed()) event.sender.send('agent:event', ev);
      });
      try {
        for await (const ev of agent.replayFromCheckpoint(
          payload.threadId,
          payload.checkpointId,
          payload.overridePrompt,
          signal,
        )) {
          if (event.sender.isDestroyed()) break;
          event.sender.send('agent:event', ev);
        }
      } catch (err: any) {
        if (!event.sender.isDestroyed()) {
          event.sender.send('agent:event', {
            type: 'error',
            content: err?.message || String(err),
          });
        }
      } finally {
        agent.setEventSink(null);
        if (controller?.signal === signal) controller = null;
        gitWatcher.trigger();
      }
    },
  );

  ipcMain.handle(
    'agent:execTool',
    async (event, payload: { name: string; args: Record<string, unknown> }) => {
      const agent = getAgent();
      agent.setEventSink((ev) => {
        if (!event.sender.isDestroyed()) event.sender.send('agent:event', ev);
      });
      try {
        return await agent.execTool(payload.name, payload.args ?? {});
      } finally {
        agent.setEventSink(null);
        gitWatcher.trigger();
      }
    },
  );

  ipcMain.handle('agent:abort', () => {
    controller?.abort();
  });

  ipcMain.handle(
    'agent:inlineEdit',
    async (_event, payload: InlineEditRequest) => {
      inlineEditController?.abort();
      const ctrl = new AbortController();
      inlineEditController = ctrl;
      try {
        return await runInlineEdit(getAgent().roots, payload, ctrl.signal);
      } finally {
        if (inlineEditController === ctrl) inlineEditController = null;
      }
    },
  );

  ipcMain.handle('agent:abortInlineEdit', () => {
    inlineEditController?.abort();
    inlineEditController = null;
  });

  ipcMain.handle(
    'agent:inlineComplete',
    async (_event, payload: InlineCompleteRequest) => {
      inlineCompleteController?.abort();
      const ctrl = new AbortController();
      inlineCompleteController = ctrl;
      try {
        return await runInlineComplete(getAgent().roots, payload, ctrl.signal);
      } finally {
        if (inlineCompleteController === ctrl) inlineCompleteController = null;
      }
    },
  );

  ipcMain.handle('agent:abortInlineComplete', () => {
    inlineCompleteController?.abort();
    inlineCompleteController = null;
  });

  ipcMain.handle(
    'agent:respondApproval',
    (_event, payload: { id: string; approved: boolean }) => {
      getAgent().respondApproval(payload.id, payload.approved);
      return true;
    },
  );

  ipcMain.handle(
    'agent:respondClarification',
    (_event, payload: { id: string; answer: string }) => {
      getAgent().respondClarification(payload.id, payload.answer);
      return true;
    },
  );

  ipcMain.handle('agent:undo', () => {
    const res = getAgent().undoLastRun();
    gitWatcher.trigger();
    return res;
  });

  ipcMain.handle('agent:getChanges', () => getAgent().getChanges());

  ipcMain.handle('agent:resetChanges', () => {
    getAgent().resetChanges();
    return true;
  });

  ipcMain.handle('agent:getRunState', () => getAgent().getState());

  ipcMain.handle('agent:pause', () => getAgent().pause());

  ipcMain.handle('agent:cancel', () => getAgent().cancel());

  ipcMain.handle('agent:resume', async (event) => {
    const agent = getAgent();
    agent.setEventSink((ev) => {
      if (!event.sender.isDestroyed()) event.sender.send('agent:event', ev);
    });
    try {
      for await (const ev of agent.resume()) {
        if (event.sender.isDestroyed()) break;
        event.sender.send('agent:event', ev);
      }
    } finally {
      agent.setEventSink(null);
    }
    return agent.getState();
  });

  // 内置浏览器
  ipcMain.handle('browser:create', (_event, url: string) =>
    browserManager.create(url, getAgent().roots),
  );
  ipcMain.handle('browser:navigate', (_event, id: number, url: string) =>
    browserManager.navigate(id, url, getAgent().roots),
  );
  ipcMain.handle(
    'browser:setBounds',
    (
      _event,
      id: number,
      bounds: { x: number; y: number; width: number; height: number },
    ) => browserManager.setBounds(id, bounds),
  );
  ipcMain.handle('browser:close', (_event, id: number) =>
    browserManager.close(id),
  );

  // 数据库连接与查询（密码不出主进程）
  // 写操作完成后广播，让渲染层（含 AI 工具执行的 execute_sql）实时刷新
  getDatabaseManager().onChange(() => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('database:changed');
    }
  });
  ipcMain.handle('database:list', () => getDatabaseManager().listConfig());
  ipcMain.handle('database:save', (_event, conn: DatabaseConnectionInput) =>
    getDatabaseManager().saveConnection(conn),
  );
  ipcMain.handle('database:delete', (_event, id: string) =>
    getDatabaseManager().deleteConnection(id),
  );
  ipcMain.handle('database:setActive', (_event, id: string) =>
    getDatabaseManager().setActive(id),
  );
  ipcMain.handle('database:test', (_event, conn: DatabaseConnectionInput) =>
    getDatabaseManager().testConnection(conn),
  );
  ipcMain.handle('database:schema', () => getDatabaseManager().schema());
  ipcMain.handle('database:query', async (_event, sql: string) => {
    const text = String(sql ?? '');
    if (!isReadOnlySql(text)) {
      throw new Error('database:query 只允许只读 SQL，写操作请使用「执行写 SQL」');
    }
    const rows = await getDatabaseManager().queryReadOnly(text);
    return { rows };
  });
  ipcMain.handle('database:tableRows', async (_event, name: string, limit = 200) => {
    const rows = await getDatabaseManager().tableRows(
      String(name ?? ''),
      Number(limit) || 200,
    );
    return { rows };
  });
  ipcMain.handle('database:execute', async (_event, sql: string) => {
    const result = await getDatabaseManager().execute(String(sql ?? ''));
    return { rowsAffected: result.rowsAffected ?? null };
  });
  ipcMain.handle('database:resetDemo', async () => {
    await getDatabaseManager().resetDemo();
    return { ok: true };
  });

  // 聊天会话持久化：写入 userData/chat-sessions.json
  ipcMain.handle('chat:getSessions', () => {
    const file = join(app.getPath('userData'), 'chat-sessions.json');
    if (!existsSync(file)) return null;
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  });

  ipcMain.handle('chat:saveSessions', (_event, sessions: unknown) => {
    const file = join(app.getPath('userData'), 'chat-sessions.json');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(sessions), 'utf8');
  });

  // 非 TS 语言智能（LSP）
  lspManager.updateRoots(getAgent().roots);
  lspManager.onDiagnostics((ev) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('lsp:diagnostics', ev);
    }
  });
  lspManager.onStatusChange(() => {
    const statuses = lspManager.getStatuses();
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('lsp:statusChanged', statuses);
    }
  });

  ipcMain.handle('lsp:status', () => lspManager.getStatuses());
  ipcMain.handle('lsp:restart', (_event, languageId: LspLanguageId) =>
    lspManager.restart(languageId),
  );
  ipcMain.handle(
    'lsp:didOpen',
    (
      _event,
      payload: { path: string; languageId: LspLanguageId; text: string },
    ) => lspManager.didOpen(payload.path, payload.languageId, payload.text),
  );
  ipcMain.handle(
    'lsp:didChange',
    (
      _event,
      payload: { path: string; languageId: LspLanguageId; text: string },
    ) => lspManager.didChange(payload.path, payload.languageId, payload.text),
  );
  ipcMain.handle(
    'lsp:didSave',
    (_event, payload: { path: string; text?: string }) => {
      lspManager.didSave(payload.path, payload.text);
    },
  );
  ipcMain.handle('lsp:didClose', (_event, path: string) => {
    lspManager.didClose(path);
  });
  ipcMain.handle(
    'lsp:completion',
    (
      _event,
      payload: {
        path: string;
        languageId: LspLanguageId;
        position: LspPosition;
      },
    ) => lspManager.completion(payload.path, payload.languageId, payload.position),
  );
  ipcMain.handle(
    'lsp:hover',
    (
      _event,
      payload: {
        path: string;
        languageId: LspLanguageId;
        position: LspPosition;
      },
    ) => lspManager.hover(payload.path, payload.languageId, payload.position),
  );
  ipcMain.handle(
    'lsp:definition',
    (
      _event,
      payload: {
        path: string;
        languageId: LspLanguageId;
        position: LspPosition;
      },
    ) => lspManager.definition(payload.path, payload.languageId, payload.position),
  );

  // 启动时按配置连接 MCP Server（连接完成后 LocalAgent 会重建工具列表）
  void mcpManager.reload();
}
