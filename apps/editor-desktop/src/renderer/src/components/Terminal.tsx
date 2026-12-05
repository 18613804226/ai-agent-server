import { useEffect, useRef, useState } from 'react';

interface Line {
  type: 'cmd' | 'out' | 'sys' | 'err';
  text: string;
  promptPrefix?: string;
  promptPath?: string;
  promptFullPath?: string;
  promptSymbol?: string;
}

interface TerminalTab {
  id: string;
  name: string;
  profile: string;
  lines: Line[];
  cwd: string;
  input: string;
  running: boolean;
}

const TERMINAL_PROFILES = [
  { id: 'powershell', name: 'PowerShell', tag: 'ps1' },
  { id: 'cmd', name: 'Command Prompt', tag: 'cmd' },
  { id: 'gitbash', name: 'Git Bash', tag: 'sh' },
] as const;

/** 剥离 ANSI 转义码并规范回车符，避免终端输出乱码 */
function stripAnsi(s: string): string {
  return s
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '');
}

/** 将过长的工作路径压缩为首尾片段，悬停时仍可通过 title 查看完整路径 */
function formatDisplayCwd(cwd: string): string {
  if (!cwd) return '';
  if (cwd.length <= 46) return cwd;
  const sep = cwd.includes('\\') ? '\\' : '/';
  const parts = cwd.split(sep).filter(Boolean);
  if (parts.length >= 4) {
    const prefix = cwd.startsWith('/') ? '/' : '';
    return `${prefix}${parts[0]}${sep}…${sep}${parts.slice(-2).join(sep)}`;
  }
  return cwd;
}

/** 按终端类型生成对应的提示符片段 */
function getPromptParts(profile: string, cwd: string) {
  const path = formatDisplayCwd(cwd);
  if (profile === 'cmd') {
    return { prefix: '', path, fullPath: cwd, symbol: '>' };
  }
  if (profile === 'gitbash') {
    return { prefix: '', path, fullPath: cwd, symbol: '$' };
  }
  return { prefix: 'PS', path, fullPath: cwd, symbol: '>' };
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

/** 把输出行里的 URL 渲染成可点击链接 */
function renderLine(text: string, onOpenBrowser?: (url: string) => void) {
  const parts = text.split(/(https?:\/\/[^\s]+)/g);
  return parts.map((part, i) => {
    if (/^https?:\/\//.test(part)) {
      return (
        <a
          key={i}
          href={part}
          className="terminal-link"
          onClick={(e) => {
            e.preventDefault();
            // Ctrl/Cmd + 点击 → 外部浏览器
            if (e.ctrlKey || e.metaKey) {
              window.open(part, '_blank', 'noopener,noreferrer');
              return;
            }
            if (/^https?:\/\/(localhost|127\.0\.0\.1)/.test(part)) {
              onOpenBrowser?.(part);
            } else {
              window.open(part, '_blank', 'noopener,noreferrer');
            }
          }}
        >
          {part}
        </a>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

/** 终端：多标签 + 实时输出 + 历史命令（↑/↓）+ 可点击链接 */
export function Terminal({
  onClose,
  height,
  onOpenBrowser,
}: {
  onClose: () => void;
  height?: number;
  onOpenBrowser?: (url: string) => void;
}) {
  const [terminals, setTerminals] = useState<TerminalTab[]>([
    {
      id: 'default',
      name: 'PowerShell',
      profile: 'powershell',
      lines: [
        {
          type: 'sys',
          text: '本地终端已就绪 · 支持 cd / clear / ↑↓ 历史命令 / Ctrl+L 清屏 / Ctrl+C 停止',
        },
      ],
      cwd: '',
      input: '',
      running: false,
    },
  ]);
  const [activeId, setActiveId] = useState('default');
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const addWrapRef = useRef<HTMLDivElement>(null);
  const runningTabIdRef = useRef<string | null>(null);

  const active = terminals.find((t) => t.id === activeId) ?? terminals[0];
  const activeProfileName =
    TERMINAL_PROFILES.find((p) => p.id === active.profile)?.name ?? '终端';
  const hasExecutedCmd = active.lines.some((line) => line.type === 'cmd');

  useEffect(() => {
    if (!active.cwd) {
      void window.electron.terminal
        .cwd()
        .then((c) =>
          setTerminals((prev) =>
            prev.map((t) => (t.id === activeId ? { ...t, cwd: c } : t)),
          ),
        )
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  // 切换或新建终端标签时自动聚焦命令输入框
  useEffect(() => {
    inputRef.current?.focus();
  }, [activeId]);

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
      if (e.key === 'Escape') {
        setShowProfileMenu(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [showProfileMenu]);

  // 实时输出（spawn 长进程）
  useEffect(() => {
    const off = window.electron.terminal.onOutput((ev) => {
      const targetId = runningTabIdRef.current ?? activeId;
      if (ev.type === 'data' && ev.data) {
        const text = stripAnsi(ev.data);
        setTerminals((prev) =>
          prev.map((t) => {
            if (t.id !== targetId) return t;
            const lines = [...t.lines];
            const parts = text.split('\n');
            const last = lines[lines.length - 1];
            if (last && last.type === 'out') {
              lines[lines.length - 1] = { ...last, text: last.text + parts[0] };
            } else {
              lines.push({ type: 'out', text: parts[0] });
            }
            for (let i = 1; i < parts.length; i++) {
              lines.push({ type: 'out', text: parts[i] });
            }
            return { ...t, lines };
          }),
        );
      } else if (ev.type === 'clear') {
        runningTabIdRef.current = null;
        setTerminals((prev) =>
          prev.map((t) =>
            t.id === targetId ? { ...t, lines: [], running: false } : t,
          ),
        );
      } else if (ev.type === 'cwd' && ev.cwd) {
        runningTabIdRef.current = null;
        setTerminals((prev) =>
          prev.map((t) =>
            t.id === targetId ? { ...t, cwd: ev.cwd!, running: false } : t,
          ),
        );
      } else if (ev.type === 'exit') {
        runningTabIdRef.current = null;
        setTerminals((prev) =>
          prev.map((t) => (t.id === targetId ? { ...t, running: false } : t)),
        );
      }
    });
    return off;
  }, [activeId]);

  // 输出自动贴底；用户向上查看时不打断
  const stickToBottomRef = useRef(true);
  const onScroll = () => {
    const el = bodyRef.current;
    if (!el) return;
    stickToBottomRef.current =
      el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };
  useEffect(() => {
    if (stickToBottomRef.current) {
      bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight });
    }
  }, [active.lines, activeId]);

  const updateTerminal = (
    id: string,
    patch: Partial<TerminalTab> | ((prev: TerminalTab) => Partial<TerminalTab>),
  ) => {
    setTerminals((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        const p = typeof patch === 'function' ? patch(t) : patch;
        return { ...t, ...p };
      }),
    );
  };

  const addTerminal = (profile: string) => {
    const p = TERMINAL_PROFILES.find((x) => x.id === profile);
    const id = crypto.randomUUID();
    setTerminals((prev) => [
      ...prev,
      {
        id,
        name: p?.name ?? '终端',
        profile,
        lines: [],
        cwd: active.cwd,
        input: '',
        running: false,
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

  const run = async (command: string) => {
    const id = active.id;
    const cmd = command.trim();
    if (!cmd || active.running) return;
    stickToBottomRef.current = true;
    const parts = getPromptParts(active.profile, active.cwd);
    // 记录历史（去重相邻重复）
    setHistory((prev) =>
      prev[prev.length - 1] === cmd ? prev : [...prev, cmd],
    );
    setHistoryIndex(-1);
    runningTabIdRef.current = id;
    updateTerminal(id, (prev) => ({
      lines: [
        ...prev.lines,
        {
          type: 'cmd',
          text: cmd,
          promptPrefix: parts.prefix,
          promptPath: parts.path,
          promptFullPath: parts.fullPath,
          promptSymbol: parts.symbol,
        },
      ],
      input: '',
      running: true,
    }));
    try {
      const res = await window.electron.terminal.spawn(
        cmd,
        active.cwd || undefined,
        active.profile,
      );
      if (!res?.pid) {
        runningTabIdRef.current = null;
        updateTerminal(id, { running: false });
      }
    } catch (e: any) {
      runningTabIdRef.current = null;
      updateTerminal(id, (prev) => ({
        lines: [
          ...prev.lines,
          { type: 'err', text: String(e?.message || e) },
        ],
        running: false,
      }));
    }
  };

  const onInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Ctrl+C：有选区时保留系统复制，否则停止进程或清空当前输入
    if (
      (e.key === 'c' || e.key === 'C') &&
      e.ctrlKey &&
      !e.shiftKey &&
      !e.altKey
    ) {
      const selected = window.getSelection()?.toString();
      const inputHasSelection =
        e.currentTarget.selectionStart !== e.currentTarget.selectionEnd;
      if (selected || inputHasSelection) {
        return;
      }
      e.preventDefault();
      if (active.running) {
        void window.electron.terminal.kill();
      } else if (active.input) {
        setHistoryIndex(-1);
        updateTerminal(active.id, { input: '' });
      }
      return;
    }
    // Ctrl+L 清屏
    if (
      (e.key === 'l' || e.key === 'L') &&
      e.ctrlKey &&
      !e.shiftKey &&
      !e.altKey
    ) {
      e.preventDefault();
      updateTerminal(active.id, { lines: [] });
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!history.length) return;
      const idx =
        historyIndex < 0 ? history.length - 1 : Math.max(0, historyIndex - 1);
      setHistoryIndex(idx);
      updateTerminal(active.id, { input: history[idx] });
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIndex < 0) return;
      const idx = historyIndex + 1;
      if (idx >= history.length) {
        setHistoryIndex(-1);
        updateTerminal(active.id, { input: '' });
      } else {
        setHistoryIndex(idx);
        updateTerminal(active.id, { input: history[idx] });
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      void run(active.input);
    }
  };

  const handleBodyClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('a, button, input')) return;
    if (window.getSelection()?.toString()) return;
    inputRef.current?.focus();
  };

  const promptParts = getPromptParts(active.profile, active.cwd);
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
                className={`terminal-tab${t.id === active.id ? ' active' : ''}${t.running ? ' running' : ''}${canCloseTabs ? ' closable' : ''}`}
              >
                <button
                  type="button"
                  className="terminal-tab-label"
                  title={t.cwd || t.name}
                  onClick={() => setActiveId(t.id)}
                >
                  {t.running ? (
                    <span className="terminal-tab-dot" aria-hidden="true" />
                  ) : (
                    <span className="terminal-tab-icon">
                      {renderProfileIcon(t.profile)}
                    </span>
                  )}
                  <span className="terminal-tab-name">{t.name}</span>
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
          {active.running ? (
            <>
              <span className="terminal-running-pill">
                <span className="terminal-running-dot" aria-hidden="true" />
                运行中
              </span>
              <button
                type="button"
                className="terminal-action-btn danger"
                title="停止进程 (Ctrl+C)"
                aria-label="停止进程"
                onClick={() => void window.electron.terminal.kill()}
              >
                <svg
                  viewBox="0 0 16 16"
                  width="14"
                  height="14"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <rect x="4" y="4" width="8" height="8" rx="1.5" />
                </svg>
              </button>
            </>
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
            title="清屏 (Ctrl+L)"
            aria-label="清屏"
            onClick={() => {
              updateTerminal(active.id, { lines: [] });
              inputRef.current?.focus();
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
        ref={bodyRef}
        onScroll={onScroll}
        onClick={handleBodyClick}
      >
        {active.lines.map((line, i) =>
          line.type === 'cmd' ? (
            <div key={i} className="term-line cmd">
              <span className="term-cmd-prompt">
                {line.promptPrefix ? (
                  <span className="term-ps-prefix">{line.promptPrefix}</span>
                ) : null}
                {line.promptPath ? (
                  <span className="term-ps-path" title={line.promptFullPath}>
                    {line.promptPath}
                  </span>
                ) : null}
                <span className="term-ps-symbol">
                  {line.promptSymbol ?? '>'}
                </span>
              </span>
              <span className="term-cmd-text">{line.text}</span>
            </div>
          ) : (
            <div key={i} className={`term-line ${line.type}`}>
              {renderLine(line.text, onOpenBrowser)}
            </div>
          ),
        )}
        <div className={`term-prompt${active.running ? ' running' : ''}`}>
          <span className="term-ps" title={promptParts.fullPath}>
            {promptParts.prefix ? (
              <span className="term-ps-prefix">{promptParts.prefix}</span>
            ) : null}
            {promptParts.path ? (
              <span className="term-ps-path">{promptParts.path}</span>
            ) : null}
            <span className="term-ps-symbol">{promptParts.symbol}</span>
          </span>
          <input
            ref={inputRef}
            aria-label="终端命令"
            value={active.input}
            placeholder={
              active.running
                ? '命令执行中，按 Ctrl+C 停止...'
                : hasExecutedCmd
                  ? ''
                  : '输入命令，按 Enter 执行...'
            }
            onChange={(e) =>
              updateTerminal(active.id, { input: e.target.value })
            }
            onKeyDown={onInputKeyDown}
            autoFocus
            spellCheck={false}
            autoComplete="off"
          />
        </div>
      </div>
    </div>
  );
}
