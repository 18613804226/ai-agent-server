import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal as XTerm, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import { useTheme, type Theme } from '../theme/ThemeContext';

interface TerminalTabState {
  id: string;
  name: string;
  profile: string;
  cwd: string;
  seq: number;
  alive: boolean;
  exited: boolean;
  exitCode: number | null;
  backend: 'pty' | 'pipe' | null;
}

const TERMINAL_PROFILES = [
  { id: 'powershell', name: 'PowerShell', tag: 'ps1' },
  { id: 'cmd', name: 'Command Prompt', tag: 'cmd' },
  { id: 'gitbash', name: 'Git Bash', tag: 'sh' },
] as const;

const XTERM_FONT_FAMILY =
  "'JetBrains Mono', 'Cascadia Code', 'Fira Code', Consolas, 'Microsoft YaHei UI', monospace";

function buildXtermTheme(base: Theme): ITheme {
  const cs = getComputedStyle(document.documentElement);
  const bg =
    cs.getPropertyValue('--bg-terminal').trim() ||
    (base === 'light' ? '#f7f8fa' : '#101114');
  const fg =
    cs.getPropertyValue('--text').trim() ||
    (base === 'light' ? '#1f2937' : '#e8eaf0');
  const accent = cs.getPropertyValue('--accent').trim() || '#75a7ff';
  const selection =
    cs.getPropertyValue('--selection-bg').trim() ||
    (base === 'light' ? 'rgba(47, 111, 219, 0.24)' : 'rgba(117, 167, 255, 0.32)');

  if (base === 'light') {
    return {
      background: bg,
      foreground: fg,
      cursor: accent,
      cursorAccent: bg,
      selectionBackground: selection,
      black: '#1f2328',
      red: '#cf222e',
      green: '#1a7f37',
      yellow: '#9a6700',
      blue: '#0969da',
      magenta: '#8250df',
      cyan: '#1b7c83',
      white: '#6e7781',
      brightBlack: '#57606a',
      brightRed: '#a40e26',
      brightGreen: '#116329',
      brightYellow: '#7d4e00',
      brightBlue: '#0550ae',
      brightMagenta: '#6639ba',
      brightCyan: '#136067',
      brightWhite: '#24292f',
    };
  }

  return {
    background: bg,
    foreground: fg,
    cursor: accent,
    cursorAccent: bg,
    selectionBackground: selection,
    black: '#282c34',
    red: '#f87171',
    green: '#4ec9b0',
    yellow: '#e5c07b',
    blue: '#61afef',
    magenta: '#c678dd',
    cyan: '#56b6c2',
    white: '#d0d7de',
    brightBlack: '#6e7681',
    brightRed: '#fca5a5',
    brightGreen: '#7ee787',
    brightYellow: '#f2cc60',
    brightBlue: '#79c0ff',
    brightMagenta: '#d2a8ff',
    brightCyan: '#76e3ea',
    brightWhite: '#ffffff',
  };
}

/** 渲染终端类型的紧凑矢量图标 */
function renderProfileIcon(profile: string) {
  if (profile === 'cmd') {
    return (
      <svg
        viewBox="0 0 16 16"
        width="13"
        height="13"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="2" y="3" width="12" height="10" rx="2" />
        <path d="M5 7l2 1.5L5 10" />
        <path d="M8.5 10h2.5" />
      </svg>
    );
  }
  if (profile === 'gitbash') {
    return (
      <svg
        viewBox="0 0 16 16"
        width="13"
        height="13"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M8 2.5v11" />
        <path d="M10.8 4.8c0-1-1.2-1.6-2.8-1.6s-2.8.7-2.8 1.8c0 2.3 5.8 1.5 5.8 4 0 1.2-1.3 2-3 2s-3-.8-3-2" />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 16 16"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.5 4.5 7 8l-3.5 3.5" />
      <path d="M8 11.5h4.5" />
    </svg>
  );
}

interface XtermPaneProps {
  tabId: string;
  profile: string;
  initialCwd: string;
  sessionSeq: number;
  active: boolean;
  height?: number;
  theme: Theme;
  skinKey: string;
  onOpenBrowser?: (url: string) => void;
  onReady: (
    tabId: string,
    info: { cwd: string; backend: 'pty' | 'pipe'; ok: boolean },
  ) => void;
  onExit: (tabId: string, code: number | null) => void;
  registerActions: (
    tabId: string,
    actions: { clear: () => void; focus: () => void } | null,
  ) => void;
}

function XtermPane({
  tabId,
  profile,
  initialCwd,
  sessionSeq,
  active,
  height,
  theme,
  skinKey,
  onOpenBrowser,
  onReady,
  onExit,
  registerActions,
}: XtermPaneProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const activeRef = useRef(active);
  const themeRef = useRef(theme);
  const onOpenBrowserRef = useRef(onOpenBrowser);
  const onReadyRef = useRef(onReady);
  const onExitRef = useRef(onExit);
  const registerActionsRef = useRef(registerActions);

  activeRef.current = active;
  themeRef.current = theme;
  onOpenBrowserRef.current = onOpenBrowser;
  onReadyRef.current = onReady;
  onExitRef.current = onExit;
  registerActionsRef.current = registerActions;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const term = new XTerm({
      cursorBlink: true,
      fontFamily: XTERM_FONT_FAMILY,
      fontSize: 13,
      lineHeight: 1.35,
      scrollback: 5000,
      allowProposedApi: true,
      theme: buildXtermTheme(themeRef.current),
    });
    const fitAddon = new FitAddon();
    const webLinksAddon = new WebLinksAddon((_event, uri) => {
      if (/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(uri)) {
        onOpenBrowserRef.current?.(uri);
      } else {
        window.open(uri, '_blank', 'noopener,noreferrer');
      }
    });
    term.loadAddon(fitAddon);
    term.loadAddon(webLinksAddon);
    term.open(host);

    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      // 让全局编辑器快捷键继续冒泡给 App.tsx
      if (mod && e.key === '`') return false;
      if (mod && e.key === ',') return false;
      if (mod && !e.shiftKey && key === 'b') return false;
      if (mod && !e.shiftKey && key === 'p') return false;
      if (
        mod &&
        e.shiftKey &&
        (key === 'p' || key === 'f' || key === 'h' || key === 'e' || key === 'g')
      ) {
        return false;
      }

      // 有选区时 Ctrl+C 复制；无选区时发送真实 ^C 中断信号
      if (mod && !e.shiftKey && key === 'c') {
        if (term.hasSelection()) {
          void navigator.clipboard?.writeText(term.getSelection());
          term.clearSelection();
          return false;
        }
        return true;
      }

      if (mod && e.shiftKey && key === 'c') {
        if (term.hasSelection()) {
          void navigator.clipboard?.writeText(term.getSelection());
          term.clearSelection();
        }
        return false;
      }

      // Ctrl+V / Ctrl+Shift+V 走剪贴板粘贴
      if (mod && key === 'v') {
        void navigator.clipboard?.readText().then((txt) => {
          if (txt) term.paste(txt);
        });
        return false;
      }

      return true;
    });

    termRef.current = term;
    fitRef.current = fitAddon;
    registerActionsRef.current(tabId, {
      clear: () => term.clear(),
      focus: () => term.focus(),
    });

    const termApi = window.electron?.terminal;
    const dataSub = term.onData((data) => {
      termApi?.write?.(tabId, data);
    });

    const offPtyData =
      typeof termApi?.onPtyData === 'function'
        ? termApi.onPtyData((ev) => {
            if (ev.id === tabId) term.write(ev.data);
          })
        : undefined;

    const offPtyExit =
      typeof termApi?.onPtyExit === 'function'
        ? termApi.onPtyExit((ev) => {
            if (ev.id !== tabId) return;
            term.writeln(
              `\r\n\x1b[90m[进程已退出，退出码: ${ev.code ?? 'null'}]\x1b[0m`,
            );
            onExitRef.current(tabId, ev.code);
          })
        : undefined;

    let rafId: number | null = null;
    const syncFit = () => {
      if (!hostRef.current || hostRef.current.clientWidth <= 0 || hostRef.current.clientHeight <= 0) {
        return;
      }
      try {
        fitAddon.fit();
        termApi?.resize?.(tabId, term.cols, term.rows);
      } catch {
        /* 面板隐藏或尺寸暂不可用时忽略 */
      }
    };

    const observer = new ResizeObserver(() => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        syncFit();
      });
    });
    observer.observe(host);

    let disposed = false;
    syncFit();

    if (typeof termApi?.create !== 'function') {
      term.writeln(
        '\x1b[33m交互式终端接口尚未就绪，请重启应用以加载主进程更新。\x1b[0m',
      );
      onReadyRef.current(tabId, { cwd: initialCwd, backend: 'pipe', ok: false });
    } else {
      void termApi
        .create({
          id: tabId,
          profile,
          cwd: initialCwd || undefined,
          cols: term.cols || 80,
          rows: term.rows || 24,
        })
        .then((res) => {
          if (disposed) return;
          if (!res.ok && res.error) {
            term.writeln(`\x1b[31m[终端启动失败: ${res.error}]\x1b[0m`);
          }
          onReadyRef.current(tabId, {
            cwd: res.cwd,
            backend: res.backend,
            ok: res.ok,
          });
          syncFit();
          if (activeRef.current) term.focus();
        })
        .catch((err: unknown) => {
          if (disposed) return;
          const msg = err instanceof Error ? err.message : String(err);
          term.writeln(`\x1b[31m[终端初始化异常: ${msg}]\x1b[0m`);
          onExitRef.current(tabId, null);
        });
    }

    return () => {
      disposed = true;
      registerActionsRef.current(tabId, null);
      if (rafId !== null) cancelAnimationFrame(rafId);
      observer.disconnect();
      offPtyData?.();
      offPtyExit?.();
      dataSub.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      if (typeof termApi?.dispose === 'function') {
        void termApi.dispose(tabId);
      }
    };
    // 仅在 tabId 或重启序号 sessionSeq 变化时重建 PTY 会话与 xterm 实例
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, sessionSeq]);

  // 皮肤或明暗主题切换时即时同步终端调色板
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.theme = buildXtermTheme(theme);
  }, [theme, skinKey]);

  // 切换标签页或拖拽调整终端高度后重新 fit 并聚焦
  useEffect(() => {
    if (!active) return;
    const id = requestAnimationFrame(() => {
      const host = hostRef.current;
      const term = termRef.current;
      const fit = fitRef.current;
      if (!host || !term || !fit) return;
      if (host.clientWidth > 0 && host.clientHeight > 0) {
        try {
          fit.fit();
          window.electron?.terminal?.resize?.(tabId, term.cols, term.rows);
        } catch {
          /* 忽略 */
        }
      }
      term.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [active, height, tabId]);

  return (
    <div
      ref={hostRef}
      className={`xterm-pane${active ? '' : ' hidden'}`}
    />
  );
}

/** 真实交互式终端：多标签 ConPTY / node-pty + xterm.js + 管道自动降级 */
export function Terminal({
  onClose,
  height,
  onOpenBrowser,
}: {
  onClose: () => void;
  height?: number;
  onOpenBrowser?: (url: string) => void;
}) {
  const { theme, skinId } = useTheme();
  const [terminals, setTerminals] = useState<TerminalTabState[]>([
    {
      id: 'default',
      name: 'PowerShell',
      profile: 'powershell',
      cwd: '',
      seq: 0,
      alive: false,
      exited: false,
      exitCode: null,
      backend: null,
    },
  ]);
  const [activeId, setActiveId] = useState('default');
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const addWrapRef = useRef<HTMLDivElement>(null);
  const actionsMapRef = useRef(
    new Map<string, { clear: () => void; focus: () => void }>(),
  );

  const active = terminals.find((t) => t.id === activeId) ?? terminals[0];
  const activeProfileName =
    TERMINAL_PROFILES.find((p) => p.id === active.profile)?.name ?? '终端';

  // 点击外部或按 Escape 关闭新建终端下拉菜单
  useEffect(() => {
    if (!showProfileMenu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (
        addWrapRef.current &&
        !addWrapRef.current.contains(e.target as Node)
      ) {
        setShowProfileMenu(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowProfileMenu(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [showProfileMenu]);

  const registerActions = useCallback(
    (
      tabId: string,
      actions: { clear: () => void; focus: () => void } | null,
    ) => {
      if (actions) actionsMapRef.current.set(tabId, actions);
      else actionsMapRef.current.delete(tabId);
    },
    [],
  );

  const handlePaneReady = useCallback(
    (
      tabId: string,
      info: { cwd: string; backend: 'pty' | 'pipe'; ok: boolean },
    ) => {
      setTerminals((prev) =>
        prev.map((t) =>
          t.id === tabId
            ? {
                ...t,
                cwd: info.cwd || t.cwd,
                backend: info.backend,
                alive: info.ok,
                exited: !info.ok,
                exitCode: info.ok ? null : -1,
              }
            : t,
        ),
      );
    },
    [],
  );

  const handlePaneExit = useCallback((tabId: string, code: number | null) => {
    setTerminals((prev) =>
      prev.map((t) =>
        t.id === tabId
          ? { ...t, alive: false, exited: true, exitCode: code }
          : t,
      ),
    );
  }, []);

  const addTerminal = (profile: string) => {
    const p = TERMINAL_PROFILES.find((x) => x.id === profile);
    const id = crypto.randomUUID();
    setTerminals((prev) => [
      ...prev,
      {
        id,
        name: p?.name ?? '终端',
        profile,
        cwd: active.cwd,
        seq: 0,
        alive: false,
        exited: false,
        exitCode: null,
        backend: null,
      },
    ]);
    setActiveId(id);
  };

  const closeTerminal = (id: string) => {
    setTerminals((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.filter((t) => t.id !== id);
      if (activeId === id) setActiveId(next[0].id);
      return next;
    });
  };

  const restartTerminal = (id: string) => {
    setTerminals((prev) =>
      prev.map((t) =>
        t.id === id
          ? {
              ...t,
              seq: t.seq + 1,
              alive: false,
              exited: false,
              exitCode: null,
            }
          : t,
      ),
    );
  };

  const canCloseTabs = terminals.length > 1;

  return (
    <div
      className="terminal"
      style={height ? { height, flex: 'none' } : undefined}
    >
      <div className="terminal-header">
        <div className="terminal-header-left">
          <div className="terminal-title">
            <svg
              className="terminal-icon"
              viewBox="0 0 16 16"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="2" y="2.5" width="12" height="11" rx="2" />
              <path d="M4.8 6.5 7 8.5l-2.2 2" />
              <path d="M8.5 10.5h3" />
            </svg>
            <span>终端</span>
          </div>
          <span className="terminal-header-divider" aria-hidden="true" />
          <div className="terminal-tabs">
            {terminals.map((t) => (
              <div
                key={t.id}
                className={`terminal-tab${t.id === active.id ? ' active' : ''}${t.alive ? ' running' : ''}${t.exited ? ' exited' : ''}${canCloseTabs ? ' closable' : ''}`}
              >
                <button
                  type="button"
                  className="terminal-tab-label"
                  title={
                    t.exited
                      ? `${t.name}（已退出${t.exitCode != null ? `: ${t.exitCode}` : ''}）`
                      : t.cwd || t.name
                  }
                  onClick={() => setActiveId(t.id)}
                >
                  <span className="terminal-tab-icon">
                    {renderProfileIcon(t.profile)}
                  </span>
                  <span className="terminal-tab-name">{t.name}</span>
                  {t.exited ? (
                    <span className="terminal-tab-exited" title="进程已退出">
                      已退出
                    </span>
                  ) : null}
                </button>
                {canCloseTabs ? (
                  <button
                    type="button"
                    className="terminal-tab-close"
                    title="关闭标签页"
                    aria-label={`关闭 ${t.name}`}
                    onClick={() => closeTerminal(t.id)}
                  >
                    <svg
                      viewBox="0 0 16 16"
                      width="11"
                      height="11"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      aria-hidden="true"
                    >
                      <path d="m4 4 8 8m0-8-8 8" />
                    </svg>
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </div>
        <div className="terminal-actions">
          {active.backend ? (
            <span
              className={`terminal-mode-badge${active.backend === 'pipe' ? ' fallback' : ''}`}
              title={
                active.backend === 'pty'
                  ? '真 PTY 交互会话（支持方向键、进度条与全屏 CLI）'
                  : '兼容管道模式（node-pty 不可用时自动降级）'
              }
            >
              {active.backend === 'pty' ? 'PTY' : '兼容'}
            </span>
          ) : null}
          {active.exited ? (
            <button
              type="button"
              className="terminal-restart-btn"
              title="重新启动终端进程"
              onClick={() => restartTerminal(active.id)}
            >
              重启
            </button>
          ) : null}
          <div className="terminal-add-wrap" ref={addWrapRef}>
            <div className="terminal-split-btn">
              <button
                type="button"
                className="terminal-action-btn terminal-split-main"
                title={`新建 ${activeProfileName}`}
                aria-label={`新建 ${activeProfileName}`}
                onClick={() => {
                  addTerminal(active.profile);
                  setShowProfileMenu(false);
                }}
              >
                <svg
                  viewBox="0 0 16 16"
                  width="15"
                  height="15"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M8 3.5v9M3.5 8h9" />
                </svg>
              </button>
              <button
                type="button"
                className="terminal-action-btn terminal-split-caret"
                title="选择终端类型"
                aria-label="选择终端类型"
                aria-expanded={showProfileMenu}
                onClick={() => setShowProfileMenu((v) => !v)}
              >
                <svg
                  viewBox="0 0 16 16"
                  width="12"
                  height="12"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m4.5 6 3.5 3.5L11.5 6" />
                </svg>
              </button>
            </div>
            {showProfileMenu ? (
              <div className="terminal-profile-menu" role="menu">
                <div className="terminal-profile-menu-title">新建终端</div>
                {TERMINAL_PROFILES.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      addTerminal(p.id);
                      setShowProfileMenu(false);
                    }}
                  >
                    {renderProfileIcon(p.id)}
                    <span>{p.name}</span>
                    <span className="terminal-profile-tag">{p.tag}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className="terminal-action-btn"
            title="清屏"
            aria-label="清屏"
            onClick={() => {
              const acts = actionsMapRef.current.get(active.id);
              acts?.clear();
              acts?.focus();
            }}
          >
            <svg
              viewBox="0 0 16 16"
              width="15"
              height="15"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M2.5 4.5h11" />
              <path d="M6 2.5h4" />
              <path d="M4.5 4.5l.6 8.2a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.2" />
            </svg>
          </button>
          <button
            type="button"
            className="terminal-action-btn terminal-close"
            onClick={onClose}
            title="关闭终端面板"
            aria-label="关闭终端"
          >
            <svg
              viewBox="0 0 16 16"
              width="15"
              height="15"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="m4 4 8 8m0-8-8 8" />
            </svg>
          </button>
        </div>
      </div>
      <div
        className="terminal-body"
        onClick={() => actionsMapRef.current.get(active.id)?.focus()}
      >
        {terminals.map((t) => (
          <XtermPane
            key={t.id}
            tabId={t.id}
            profile={t.profile}
            initialCwd={t.cwd}
            sessionSeq={t.seq}
            active={t.id === active.id}
            height={height}
            theme={theme}
            skinKey={skinId}
            onOpenBrowser={onOpenBrowser}
            onReady={handlePaneReady}
            onExit={handlePaneExit}
            registerActions={registerActions}
          />
        ))}
      </div>
    </div>
  );
}
