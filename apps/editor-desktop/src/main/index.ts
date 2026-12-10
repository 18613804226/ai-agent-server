import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeTheme,
  screen,
  shell,
} from 'electron';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'fs';
import { dirname, join } from 'path';
import { registerIpc } from './ipc.js';
import { gitWatcher } from './git/index.js';
import { workspaceWatcher } from './workspace-watcher.js';
import { terminalPtyManager } from './terminal-pty.js';
import { lspManager } from './lsp/manager.js';
import { ensureDemoWorkspace } from './demo-workspace.js';
import { loadEnv } from './env.js';
import { getConfig, setConfig } from './config.js';

// 必须在 registerIpc / getConfig 之前加载，provider 的 key 从 env 读取
loadEnv();

const isDev = Boolean(process.env.ELECTRON_RENDERER_URL);

/**
 * 窗口/任务栏图标：把 icon.png（Windows 建议 icon.ico）放到 resources/ 即可。
 * 打包后的应用图标由 electron-builder 的 build.icon 决定。
 */
function resolveIcon(): string | undefined {
  const dirs = [
    join(__dirname, '../../resources'),
    join(process.cwd(), 'resources'),
    process.resourcesPath,
    join(process.resourcesPath, 'resources'),
  ];
  // 优先约定名，其次 resources 下任意 .ico / .png
  for (const dir of dirs) {
    for (const name of ['icon.ico', 'icon.png']) {
      const p = join(dir, name);
      if (existsSync(p)) return p;
    }
  }
  for (const dir of dirs) {
    try {
      const file = readdirSync(dir).find((n) => /\.(ico|png)$/i.test(n));
      if (file) return join(dir, file);
    } catch {
      /* 目录不存在 */
    }
  }
  return undefined;
}

interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

const DEFAULT_WINDOW_STATE: WindowState = { width: 1360, height: 860 };

function windowStatePath(): string {
  return join(app.getPath('userData'), 'window-state.json');
}

function isRectVisibleOnAnyDisplay(
  x: number,
  y: number,
  width: number,
  height: number,
): boolean {
  try {
    return screen.getAllDisplays().some((d) => {
      const area = d.workArea;
      const overlapW = Math.min(x + width, area.x + area.width) - Math.max(x, area.x);
      const overlapH = Math.min(y + height, area.y + area.height) - Math.max(y, area.y);
      return overlapW >= 120 && overlapH >= 80;
    });
  } catch {
    return false;
  }
}

function loadWindowState(): WindowState {
  try {
    const p = windowStatePath();
    if (!existsSync(p)) return DEFAULT_WINDOW_STATE;
    const raw = JSON.parse(readFileSync(p, 'utf8')) as Partial<WindowState>;
    const width = Math.max(800, Number(raw.width) || DEFAULT_WINDOW_STATE.width);
    const height = Math.max(
      560,
      Number(raw.height) || DEFAULT_WINDOW_STATE.height,
    );
    const hasPos =
      typeof raw.x === 'number' &&
      typeof raw.y === 'number' &&
      Number.isFinite(raw.x) &&
      Number.isFinite(raw.y) &&
      isRectVisibleOnAnyDisplay(raw.x, raw.y, width, height);
    return {
      ...(hasPos ? { x: raw.x, y: raw.y } : {}),
      width,
      height,
      maximized: Boolean(raw.maximized),
    };
  } catch {
    return DEFAULT_WINDOW_STATE;
  }
}

function saveWindowState(state: WindowState): void {
  try {
    const p = windowStatePath();
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify(state, null, 2), 'utf8');
  } catch {
    /* 忽略窗口状态持久化失败 */
  }
}

interface CloseGuardController {
  forceClosing: boolean;
  pending: boolean;
  fallbackTimer: ReturnType<typeof setTimeout> | null;
}

const closeGuards = new WeakMap<BrowserWindow, CloseGuardController>();
let closeGuardIpcRegistered = false;

function ensureCloseGuardIpc(): void {
  if (closeGuardIpcRegistered) return;
  closeGuardIpcRegistered = true;

  ipcMain.on('window:closeGuardAck', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const guard = win ? closeGuards.get(win) : undefined;
    if (!guard) return;
    if (guard.fallbackTimer) {
      clearTimeout(guard.fallbackTimer);
      guard.fallbackTimer = null;
    }
  });

  ipcMain.on('window:cancelClose', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const guard = win ? closeGuards.get(win) : undefined;
    if (!guard) return;
    if (guard.fallbackTimer) {
      clearTimeout(guard.fallbackTimer);
      guard.fallbackTimer = null;
    }
    guard.pending = false;
  });

  ipcMain.on('window:confirmClose', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const guard = win ? closeGuards.get(win) : undefined;
    if (!win || win.isDestroyed()) return;
    if (guard) {
      if (guard.fallbackTimer) {
        clearTimeout(guard.fallbackTimer);
        guard.fallbackTimer = null;
      }
      guard.pending = false;
      guard.forceClosing = true;
    }
    win.close();
  });
}

function createWindow(): void {
  ensureCloseGuardIpc();
  const icon = resolveIcon();
  const initialState = loadWindowState();
  let lastNormalBounds: { x?: number; y?: number; width: number; height: number } = {
    ...(typeof initialState.x === 'number' && typeof initialState.y === 'number'
      ? { x: initialState.x, y: initialState.y }
      : {}),
    width: initialState.width,
    height: initialState.height,
  };
  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  const win = new BrowserWindow({
    ...(typeof initialState.x === 'number' && typeof initialState.y === 'number'
      ? { x: initialState.x, y: initialState.y }
      : {}),
    width: initialState.width,
    height: initialState.height,
    minWidth: 800,
    minHeight: 560,
    show: false,
    // 窗口底色跟随系统明暗，避免渲染页面加载前闪一下白屏
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1e1e' : '#ffffff',
    title: 'DieTai Editor Desktop',
    ...(icon ? { icon } : {}),
    // Windows / Linux 隐藏原生标题栏，窗口控制按钮由顶栏组件绘制
    ...(process.platform !== 'darwin'
      ? {
          titleBarStyle: 'hidden' as const,
        }
      : {}),
    webPreferences: {
      // electron-vite 在 "type": "module" 下产出 ESM 预加载脚本（.mjs）
      preload: join(__dirname, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // ESM 预加载脚本需要关闭 sandbox
      sandbox: false,
      // 内置浏览器面板用 <webview>
      webviewTag: true,
    },
  });

  const captureAndSaveBounds = (immediate = false) => {
    if (win.isDestroyed()) return;
    const maximized = win.isMaximized();
    if (!maximized && !win.isMinimized()) {
      const b = win.getBounds();
      lastNormalBounds = {
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
      };
    }
    const nextState: WindowState = { ...lastNormalBounds, maximized };
    if (immediate) {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      saveWindowState(nextState);
      return;
    }
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveWindowState(nextState);
    }, 300);
  };

  win.on('ready-to-show', () => {
    if (initialState.maximized) win.maximize();
    win.show();
  });

  const sendMaximized = (maximized: boolean) => {
    if (!win.isDestroyed()) {
      win.webContents.send('window:maximized', maximized);
    }
  };
  win.on('maximize', () => {
    sendMaximized(true);
    captureAndSaveBounds();
  });
  win.on('unmaximize', () => {
    sendMaximized(false);
    captureAndSaveBounds();
  });
  const guard: CloseGuardController = {
    forceClosing: false,
    pending: false,
    fallbackTimer: null,
  };
  closeGuards.set(win, guard);

  win.on('resize', () => captureAndSaveBounds());
  win.on('move', () => captureAndSaveBounds());
  win.on('close', (event) => {
    captureAndSaveBounds(true);
    if (
      guard.forceClosing ||
      win.webContents.isDestroyed() ||
      win.webContents.isCrashed()
    ) {
      return;
    }
    event.preventDefault();
    if (guard.pending) {
      if (!win.isDestroyed()) win.focus();
      return;
    }
    guard.pending = true;
    guard.fallbackTimer = setTimeout(() => {
      guard.fallbackTimer = null;
      guard.pending = false;
      guard.forceClosing = true;
      if (!win.isDestroyed()) win.close();
    }, 1200);
    guard.fallbackTimer.unref?.();
    win.webContents.send('window:beforeClose');
  });
  win.on('closed', () => {
    if (guard.fallbackTimer) {
      clearTimeout(guard.fallbackTimer);
      guard.fallbackTimer = null;
    }
  });

  // 外链用系统浏览器打开，不在应用内跳转
  win.webContents.setWindowOpenHandler((details) => {
    void shell.openExternal(details.url);
    return { action: 'deny' };
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
    win.webContents.openDevTools({ mode: 'detach' });
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

app.whenReady().then(() => {
  // 去掉 Electron 默认的英文菜单栏：它由系统绘制，配色不跟随应用主题
  Menu.setApplicationMenu(null);
  const demoDir = ensureDemoWorkspace();
  // 首次启动（尚未配置任何工作区）时，默认打开内置演示文件夹
  const cfg = getConfig();
  if (!cfg.local.workspaceRoots || cfg.local.workspaceRoots.length === 0) {
    setConfig({ ...cfg, local: { ...cfg.local, workspaceRoots: [demoDir] } });
  }
  registerIpc();
  createWindow();
  // 内置浏览器（<webview>）调试：开发模式自动打开 DevTools，并打印加载失败
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') return;
    contents.on('did-fail-load', (_e, code, desc, url) => {
      console.error('[webview] 加载失败:', url, code, desc);
    });
    contents.on('console-message', (_e, _level, message) => {
      console.log('[webview]', message);
    });
    if (isDev) contents.openDevTools({ mode: 'detach' });
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  gitWatcher.dispose();
  workspaceWatcher.dispose();
  terminalPtyManager.disposeAll();
  lspManager.disposeAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
