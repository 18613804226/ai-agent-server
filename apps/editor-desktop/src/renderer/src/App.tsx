import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { ActivityBar, type SidebarView } from './components/ActivityBar';
import { ChatPanel } from './components/ChatPanel';
import type { ChatSession } from './components/ChatMessage';
import type { CodeEditorHandle } from './components/CodeEditor';
import { EditorPane } from './components/EditorPane';
import type { GitDiffEditorHandle } from './components/GitDiffEditor';
import { QuickOpen } from './components/QuickOpen';
import { Sidebar } from './components/Sidebar';
import { SettingsModal } from './components/SettingsModal';
import { ToastHost } from './components/ToastHost';
import { WindowControls } from './components/WindowControls';
import { cleanIpcError, type AppToast } from './errors';
import { aggregateChanges, describeRevertImpact } from './diff';
import { useAgentRun, type AgentBackend } from './hooks/useAgentRun';
import { useEditorTabs } from './hooks/useEditorTabs';
import { useGitStatus } from './hooks/useGitStatus';
import { useSettings } from './hooks/useSettings';
import { useWorkspace } from './hooks/useWorkspace';
import type {
  GitChangeEntry,
  GitCommitFile,
  GitDiffScope,
  GitFileDiffContent,
  GitStatusResult,
} from '../../shared/git';
import { useMode } from './mode/ModeContext';
import { LocalTransport, LocalWorkspace } from './mode/local';
import { RemoteTransport } from './mode/remote';
import type {
  AgentMode,
  AgentTransport,
  FileChange,
  WorkspaceProvider,
} from './mode/types';
import { useTheme, type Theme } from './theme/ThemeContext';

/** 顶栏主题按钮图标：暗色时显示太阳（点了变亮），亮色时显示月亮 */
function ThemeIcon({ theme }: { theme: Theme }) {
  return theme === 'dark' ? (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </svg>
  ) : (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </svg>
  );
}

function createBackend(mode: AgentMode): {
  transport: AgentTransport;
  workspace: WorkspaceProvider;
} {
  // 两种模式都编辑本地项目：只有编排器位置不同
  return {
    transport: mode === 'local' ? new LocalTransport() : new RemoteTransport(),
    workspace: new LocalWorkspace(),
  };
}

/** 新建一个空会话；保证任何时刻都有可写入的 activeSession，
 *  否则受控输入框的 setInput 没有落点，表现为「有光标但打不出字」。 */
function createEmptySession(): ChatSession {
  return {
    id: crypto.randomUUID(),
    title: '新任务',
    messages: [],
    input: '',
    images: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

export function App() {
  const { mode, setMode } = useMode();
  const { theme, toggleTheme } = useTheme();
  const backend = useMemo(() => createBackend(mode), [mode]);

  const [activeDiff, setActiveDiff] = useState<FileChange | null>(null);
  const [activeDiffList, setActiveDiffList] = useState<FileChange[]>([]);
  const [revertConfirm, setRevertConfirm] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    onConfirm: () => Promise<void> | void;
  } | null>(null);
  const [revertConfirmBusy, setRevertConfirmBusy] = useState(false);
  const [activeGitDiff, setActiveGitDiff] =
    useState<GitFileDiffContent | null>(null);
  const [activeFileGitHead, setActiveFileGitHead] = useState<string | null>(
    null,
  );
  const [gitDiffDirty, setGitDiffDirty] = useState(false);
  const [gitActionBusy, setGitActionBusy] = useState(false);
  const [gitRefreshTick, setGitRefreshTick] = useState(0);
  const [toasts, setToasts] = useState<AppToast[]>([]);
  const [modelBannerDismissed, setModelBannerDismissed] = useState(false);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const setError = useCallback((raw: string) => {
    if (!raw || !raw.trim()) return;
    const [firstPart, ...restParts] = raw.split('\n');
    const cleaned = cleanIpcError(firstPart);
    const detail = restParts.length
      ? restParts.join('\n').trim()
      : cleaned.detail;
    setToasts((prev) => {
      const nextItem: AppToast = {
        id: crypto.randomUUID(),
        message: cleaned.message,
        detail,
        kind: 'error',
      };
      const filtered = prev.filter((t) => t.message !== cleaned.message);
      return [...filtered.slice(-2), nextItem];
    });
  }, []);
  const pushInfo = useCallback((message: string) => {
    if (!message || !message.trim()) return;
    setToasts((prev) => {
      const nextItem: AppToast = {
        id: crypto.randomUUID(),
        message,
        kind: 'info',
      };
      const filtered = prev.filter((t) => t.message !== message);
      return [...filtered.slice(-2), nextItem];
    });
  }, []);

  /** 聊天任务（多会话） */
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeId, setActiveId] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  /** 内置浏览器预览地址；null 表示未打开 */
  const [browserUrl, setBrowserUrl] = useState<string | null>(null);
  /** 本地 HTML/SVG 预览内容（当热重载下旧主进程不支持 file:// 时兜底渲染） */
  const [browserPreview, setBrowserPreview] = useState<{
    path: string;
    html: string;
  } | null>(null);
  /** 数据库面板是否打开（tab 是否存在） */
  const [databaseOpen, setDatabaseOpen] = useState(false);
  /** 数据库标签是否激活（切走到文件后 tab 保留，可再切回） */
  const [databaseTabActive, setDatabaseTabActive] = useState(false);
  /** 浏览器标签是否处于激活（可与文件标签切换） */
  const [browserTabActive, setBrowserTabActive] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarView, setSidebarView] = useState<SidebarView>('explorer');
  const [streamingEditPath, setStreamingEditPath] = useState<string | null>(
    null,
  );
  const [sidebarWidth, setSidebarWidth] = useState(
    () => Number(localStorage.getItem('editor_sidebar_width')) || 260,
  );
  const [chatWidth, setChatWidth] = useState(
    () => Number(localStorage.getItem('editor_chat_width')) || 400,
  );
  const chatRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const editorRef = useRef<CodeEditorHandle | null>(null);
  const gitDiffEditorRef = useRef<GitDiffEditorHandle | null>(null);
  const reloadRef = useRef<() => Promise<void>>(async () => {});

  /** 更新当前会话（消息/输入/图片）；patch 可以是值或基于最新会话的函数 */
  const updateSession = useCallback(
    (
      patch:
        | Partial<ChatSession>
        | ((prev: ChatSession) => Partial<ChatSession>),
    ) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== activeId) return s;
          const p = typeof patch === 'function' ? patch(s) : patch;
          return { ...s, ...p, updatedAt: Date.now() };
        }),
      );
    },
    [activeId],
  );

  const openBrowser = useCallback((url: string) => {
    setBrowserPreview(null);
    setBrowserUrl(url || 'http://localhost:3000');
    setDatabaseTabActive(false);
    setBrowserTabActive(true);
  }, []);
  const closeBrowser = useCallback(() => {
    setBrowserUrl(null);
    setBrowserPreview(null);
    setBrowserTabActive(false);
  }, []);

  const activeSession: ChatSession =
    sessions.find((s) => s.id === activeId) ?? {
      id: '',
      title: '',
      messages: [],
      input: '',
      images: [],
      createdAt: 0,
      updatedAt: 0,
    };

  const {
    editorTabs,
    setEditorTabs,
    tabContextMenu,
    setTabContextMenu,
    tabClosePrompt,
    setTabClosePrompt,
    tabCloseSaving,
    tabCloseError,
    activeFile,
    setActiveFile,
    fileContent,
    setFileContentState,
    savedContent,
    setSavedContentState,
    setFileContent,
    setSavedContent,
    openFile,
    removeEditorTabs,
    requestCloseEditorTabs,
    respondToTabClosePrompt,
    selectEditorTab,
    saveCurrent,
    saveAllDirty,
    dirty,
  } = useEditorTabs({ backend, setActiveDiff, setError, onInfo: pushInfo });

  const editorTabsRef = useRef(editorTabs);
  editorTabsRef.current = editorTabs;
  /** 始终指向最新 activeFile，避免事件回调里拿到闭包旧值 */
  const activeFileRef = useRef(activeFile);
  activeFileRef.current = activeFile;

  const {
    messages,
    streaming,
    changes,
    setChanges,
    pendingApproval,
    pendingClarification,
    todos,
    runState,
    setRunState,
    checkpoint,
    setCheckpoint,
    elapsedMs,
    send,
    stop,
    pauseRun,
    cancelRun,
    resumeRun,
    respondApproval,
    respondClarification,
    resolvePendingChanges,
    undoLastRun,
  } = useAgentRun({
    backend,
    mode,
    session: activeSession,
    updateSession,
    activeFile,
    fileContent,
    editorRef,
    activeFileRef,
    editorTabsRef,
    setActiveFile,
    setFileContentState,
    setSavedContentState,
    setEditorTabs,
    setStreamingEditPath,
    setFileContent,
    setSavedContent,
    setActiveDiff,
    setError,
    reloadRef,
    onBrowserOpen: openBrowser,
  });

  const {
    workspaceRoot,
    roots,
    nodes,
    reload,
    openFolder,
    openDemoFolder,
    removeRoot,
    clearWorkspace,
  } = useWorkspace({
    backend,
    setActiveFile,
    setFileContentState,
    setSavedContentState,
    setEditorTabs,
    setActiveDiff,
    setChanges,
    updateSession,
    setError,
  });

  // 把工作区重载同步给 agent-run（避免循环依赖）
  useEffect(() => {
    reloadRef.current = reload;
  }, [reload]);

  const bumpGitRefresh = useCallback(() => {
    setGitRefreshTick((n) => n + 1);
  }, []);

  const gitRefreshKey = useMemo(
    () => ({ nodes, gitRefreshTick }),
    [nodes, gitRefreshTick],
  );

  const {
    status: gitStatus,
    loading: gitLoading,
    refresh: refreshGitStatus,
    changeCount: gitChangeCount,
  } = useGitStatus({
    enabled: roots.length > 0,
    refreshKey: gitRefreshKey,
  });

  useEffect(() => {
    if (!roots.length) {
      setActiveGitDiff(null);
      setGitDiffDirty(false);
    }
  }, [roots.length]);

  useEffect(() => {
    setActiveGitDiff(null);
    setGitDiffDirty(false);
  }, [mode]);

  const handleOpenFile = useCallback(
    (path: string, fallbackDiff?: FileChange) => {
      setBrowserTabActive(false);
      setDatabaseTabActive(false);
      setActiveGitDiff(null);
      setGitDiffDirty(false);
      void openFile(path, fallbackDiff);
    },
    [openFile],
  );

  /** 在内置浏览器中预览工作区里的 HTML / SVG 文件；若有未保存改动先写盘 */
  const openFileInBrowser = useCallback(
    async (path: string) => {
      try {
        const tab = editorTabsRef.current.find((t) => t.path === path);
        if (
          tab &&
          !tab.missingError &&
          tab.content !== tab.savedContent &&
          backend.workspace.writeFile
        ) {
          await backend.workspace.writeFile(path, tab.content);
          setEditorTabs((prev) =>
            prev.map((item) =>
              item.path === path
                ? { ...item, savedContent: tab.content }
                : item,
            ),
          );
          if (activeFileRef.current === path) {
            setSavedContentState(tab.content);
          }
          bumpGitRefresh();
        }
        const html =
          tab && !tab.missingError
            ? tab.content
            : await backend.workspace.readFile(path);

        let url = `preview://${path}`;
        const fileUrlFn = (
          window.electron?.workspace as {
            fileUrl?: (p: string) => Promise<{ url: string }>;
          }
        )?.fileUrl;
        if (typeof fileUrlFn === 'function') {
          try {
            const res = await fileUrlFn(path);
            if (res?.url) url = res.url;
          } catch {
            // 主进程尚未重启（无 workspace:fileUrl）时自动走 srcDoc 预览
          }
        }

        setBrowserPreview({ path, html });
        setBrowserUrl(url);
        setDatabaseTabActive(false);
        setBrowserTabActive(true);
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [
      backend.workspace,
      setEditorTabs,
      setSavedContentState,
      bumpGitRefresh,
      setError,
    ],
  );

  const reloadBrowserPreview = useCallback(async () => {
    if (!browserPreview) return;
    try {
      const tab = editorTabsRef.current.find(
        (t) => t.path === browserPreview.path,
      );
      const html =
        tab && !tab.missingError
          ? tab.content
          : await backend.workspace.readFile(browserPreview.path);
      setBrowserPreview({ path: browserPreview.path, html });
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [browserPreview, backend.workspace, setError]);

  const activeGitDiffRef = useRef(activeGitDiff);
  activeGitDiffRef.current = activeGitDiff;
  const gitDiffDirtyRef = useRef(gitDiffDirty);
  gitDiffDirtyRef.current = gitDiffDirty;

  useEffect(() => {
    if (!activeFile || !gitStatus?.available) {
      setActiveFileGitHead(null);
      return;
    }
    let cancelled = false;
    void window.electron.git
      .fileHead(activeFile)
      .then((res) => {
        if (cancelled) return;
        setActiveFileGitHead(
          res.available && res.tracked ? (res.content ?? '') : null,
        );
      })
      .catch(() => {
        if (!cancelled) setActiveFileGitHead(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeFile, gitStatus]);

  const syncActiveGitDiff = useCallback(
    async (
      nextStatus: GitStatusResult | null,
      current: GitFileDiffContent | null,
      forceReload = false,
    ) => {
      if (!current) return;
      if (current.scope === 'commit') return;
      if (!nextStatus?.available) {
        if (!gitDiffDirtyRef.current || forceReload) {
          setActiveGitDiff(null);
          setGitDiffDirty(false);
        }
        return;
      }
      const matched = nextStatus.entries.find((e) => {
        if (e.gitPath !== current.gitPath) return false;
        if (current.scope === 'staged') return e.staged;
        if (current.scope === 'conflicted') return e.conflicted;
        return e.unstaged;
      });
      if (!matched) {
        if (!gitDiffDirtyRef.current || forceReload) {
          setActiveGitDiff(null);
          setGitDiffDirty(false);
        }
        return;
      }
      const refreshed = await window.electron.git.diffContent({
        gitPath: matched.gitPath,
        origPath: matched.origPath,
        scope: current.scope,
      });
      const changed =
        refreshed.original !== current.original ||
        refreshed.modified !== current.modified ||
        refreshed.originalLabel !== current.originalLabel ||
        refreshed.modifiedLabel !== current.modifiedLabel ||
        refreshed.editable !== current.editable ||
        refreshed.message !== current.message ||
        refreshed.origPath !== current.origPath;
      if (changed) {
        setActiveGitDiff(refreshed);
      }
      if (forceReload) setGitDiffDirty(false);
    },
    [],
  );

  useEffect(() => {
    if (!activeGitDiffRef.current || gitDiffDirtyRef.current) return;
    void syncActiveGitDiff(gitStatus, activeGitDiffRef.current);
  }, [gitStatus, syncActiveGitDiff]);

  const openGitDiff = useCallback(
    async (entry: GitChangeEntry, scope: GitDiffScope) => {
      try {
        const content = await window.electron.git.diffContent({
          gitPath: entry.gitPath,
          origPath: entry.origPath,
          scope,
        });
        setActiveDiff(null);
        setBrowserTabActive(false);
        setDatabaseTabActive(false);
        setGitDiffDirty(false);
        setActiveGitDiff(content);
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [],
  );

  const openCommitDiff = useCallback(
    async (hash: string, file: GitCommitFile) => {
      try {
        const content = await window.electron.git.commitDiffContent({
          hash,
          gitPath: file.gitPath,
          origPath: file.origPath,
        });
        setActiveDiff(null);
        setBrowserTabActive(false);
        setDatabaseTabActive(false);
        setGitDiffDirty(false);
        setActiveGitDiff(content);
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [],
  );

  const handleAfterGitMutation = useCallback(async () => {
    const nextStatus = await refreshGitStatus();
    await syncActiveGitDiff(nextStatus, activeGitDiff);
  }, [refreshGitStatus, syncActiveGitDiff, activeGitDiff]);

  const handleWorktreeChanged = useCallback(
    async (paths?: string[]) => {
      await reload();
      const changedSet = paths ? new Set(paths) : null;
      const removedPaths: string[] = [];
      for (const tab of editorTabsRef.current) {
        if (changedSet && !changedSet.has(tab.path)) continue;
        if (!changedSet && tab.content !== tab.savedContent) continue;
        try {
          const content = await backend.workspace.readFile(tab.path);
          setEditorTabs((prev) =>
            prev.map((item) =>
              item.path === tab.path
                ? { ...item, content, savedContent: content }
                : item,
            ),
          );
          if (activeFileRef.current === tab.path) {
            setFileContentState(content);
            setSavedContentState(content);
          }
        } catch {
          removedPaths.push(tab.path);
        }
      }
      if (removedPaths.length) {
        removeEditorTabs(removedPaths);
      }
      const nextStatus = await refreshGitStatus();
      const affectedActive = Boolean(
        activeGitDiff && (!changedSet || changedSet.has(activeGitDiff.path)),
      );
      await syncActiveGitDiff(nextStatus, activeGitDiff, affectedActive);
    },
    [
      reload,
      backend.workspace,
      setEditorTabs,
      setFileContentState,
      setSavedContentState,
      removeEditorTabs,
      refreshGitStatus,
      syncActiveGitDiff,
      activeGitDiff,
    ],
  );

  const handleSaveGitDiff = useCallback(
    async (path: string, content: string) => {
      if (!backend.workspace.writeFile) return;
      try {
        await backend.workspace.writeFile(path, content);
        setEditorTabs((prev) =>
          prev.map((item) =>
            item.path === path
              ? { ...item, content, savedContent: content }
              : item,
          ),
        );
        if (activeFileRef.current === path) {
          setFileContentState(content);
          setSavedContentState(content);
        }
        setError('');
        await reload();
        const nextStatus = await refreshGitStatus();
        await syncActiveGitDiff(nextStatus, activeGitDiff, true);
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : String(e));
        throw e;
      }
    },
    [
      backend.workspace,
      setEditorTabs,
      setFileContentState,
      setSavedContentState,
      reload,
      refreshGitStatus,
      syncActiveGitDiff,
      activeGitDiff,
    ],
  );

  const handleStageGitDiff = useCallback(
    async (gitPath: string) => {
      if (gitActionBusy) return;
      setGitActionBusy(true);
      try {
        const res = await window.electron.git.stage([gitPath]);
        if (!res.ok) {
          setError(res.message || '暂存失败');
          return;
        }
        const nextStatus = await refreshGitStatus();
        const matched = nextStatus?.entries.find((e) => e.gitPath === gitPath);
        if (matched?.staged) {
          await openGitDiff(matched, 'staged');
        } else if (matched?.unstaged) {
          await openGitDiff(matched, 'worktree');
        } else {
          setActiveGitDiff(null);
          setGitDiffDirty(false);
        }
      } finally {
        setGitActionBusy(false);
      }
    },
    [gitActionBusy, refreshGitStatus, openGitDiff],
  );

  const handleUnstageGitDiff = useCallback(
    async (gitPath: string, origPath?: string) => {
      if (gitActionBusy) return;
      setGitActionBusy(true);
      try {
        const res = await window.electron.git.unstage(
          origPath ? [gitPath, origPath] : [gitPath],
        );
        if (!res.ok) {
          setError(res.message || '取消暂存失败');
          return;
        }
        const nextStatus = await refreshGitStatus();
        const matched = nextStatus?.entries.find(
          (e) => e.gitPath === gitPath || (origPath && e.gitPath === origPath),
        );
        if (matched?.unstaged) {
          await openGitDiff(matched, 'worktree');
        } else if (matched?.staged) {
          await openGitDiff(matched, 'staged');
        } else {
          setActiveGitDiff(null);
          setGitDiffDirty(false);
        }
      } finally {
        setGitActionBusy(false);
      }
    },
    [gitActionBusy, refreshGitStatus, openGitDiff],
  );

  const {
    config,
    providerStatus,
    modelOptions,
    modelGroups,
    modelConfigured,
    currentModel,
    saveConfig,
    updateModel,
    toggleApproval,
    mentionFiles,
  } = useSettings({ backend, mode, nodes, reload, setError });

  // 启动时加载会话
  useEffect(() => {
    void window.electron.chat
      .getSessions()
      .then((h) => {
        if (Array.isArray(h) && h.length) {
          setSessions(h as ChatSession[]);
          setActiveId((h as ChatSession[])[0].id);
        } else {
          const session = createEmptySession();
          setSessions([session]);
          setActiveId(session.id);
        }
      })
      // 读取失败也要保证有一个可输入的空会话，不能停在 sessions=[] 的状态
      .catch(() => {
        const session = createEmptySession();
        setSessions([session]);
        setActiveId(session.id);
      });
  }, []);

  // 兜底：activeId 为空或指向已不存在的会话时，自动选中第一个
  useEffect(() => {
    if (!sessions.length) return;
    if (!sessions.some((s) => s.id === activeId)) {
      setActiveId(sessions[0].id);
    }
  }, [sessions, activeId]);

  // 会话变化时落盘（debounce）
  useEffect(() => {
    if (!sessions.length) return;
    if (process.env.NODE_ENV === 'development') {
      console.log(
        '[chat] 保存会话',
        sessions.length,
        '当前消息数',
        sessions.find((s) => s.id === activeId)?.messages.length ?? 0,
      );
    }
    const t = setTimeout(() => {
      void window.electron.chat.saveSessions(sessions);
    }, 500);
    return () => clearTimeout(t);
  }, [sessions, activeId]);

  const createSession = () => {
    const session = createEmptySession();
    setSessions((prev) => [...prev, session]);
    setActiveId(session.id);
  };

  const deleteSession = (id: string) => {
    const next = sessions.filter((s) => s.id !== id);
    // 删掉最后一个会话时立刻补一个空会话，避免 activeId 指向不存在的会话
    if (!next.length) {
      const session = createEmptySession();
      setSessions([session]);
      setActiveId(session.id);
      return;
    }
    setSessions(next);
    if (activeId === id) setActiveId(next[0].id);
  };

  useEffect(() => {
    void backend.transport.getRunState?.().then((info) => {
      setRunState(info.state);
      setCheckpoint(info.checkpoint);
    });
  }, [backend.transport, setRunState, setCheckpoint]);

  useEffect(() => {
    if (!tabContextMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest('.editor-tab-context-menu')
      ) {
        return;
      }
      setTabContextMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTabContextMenu(null);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [tabContextMenu]);

  useEffect(() => {
    localStorage.setItem('editor_sidebar_width', String(sidebarWidth));
  }, [sidebarWidth]);

  useEffect(() => {
    localStorage.setItem('editor_chat_width', String(chatWidth));
  }, [chatWidth]);

  const startDrag = (
    event: ReactMouseEvent,
    target: 'sidebar' | 'chat',
  ) => {
    event.preventDefault();
    const startX = event.clientX;
    const startSidebar = sidebarWidth;
    const startChat = chatWidth;
    const min = target === 'sidebar' ? 180 : 280;
    const max = target === 'sidebar' ? 480 : 720;

    const onMove = (e: MouseEvent) => {
      const dx = e.clientX - startX;
      if (target === 'sidebar') {
        setSidebarWidth(Math.min(max, Math.max(min, startSidebar + dx)));
      } else {
        setChatWidth(Math.min(max, Math.max(min, startChat - dx)));
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.userSelect = '';
    };
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const askAI = (path: string, selection?: string) => {
    const selectedCode = selection?.trim();
    const context = selectedCode
      ? `请帮我分析这段代码：\n${selectedCode}\n\n`
      : '';
    const v = activeSession.input;
    const separator = v && !v.endsWith('\n') ? '\n' : '';
    updateSession({ input: `${v}${separator}${context}@${path} ` });
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  /** 应用 diff 块审批结果：写回文件并同步改动记录与编辑器 */
  const applyDiff = async (path: string, content: string) => {
    try {
      await backend.workspace.writeFile?.(path, content);
    } catch (e: any) {
      setError(e?.message || String(e));
      return;
    }
    setChanges((prev) =>
      prev.map((c) => (c.path === path ? { ...c, after: content } : c)),
    );
    // 同步更新当前对比对象，否则再次应用会基于旧的 after
    setActiveDiff((prev) =>
      prev && prev.path === path ? { ...prev, after: content } : prev,
    );
    if (activeFile === path) {
      setFileContent(content);
      setSavedContent(content);
    }
    // 已写盘：清掉待确认标记，消息里不再显示「确认写入」
    resolvePendingChanges([path], 'applied');
    setActiveDiff((prev) =>
      prev && prev.path === path ? { ...prev, pending: false } : prev,
    );
    setActiveDiffList((prev) =>
      prev.map((c) => (c.path === path ? { ...c, pending: false } : c)),
    );
    // 写盘后刷新目录树：新建文件立即出现在侧边栏
    await reload();
    bumpGitRefresh();
  };

  /** 待确认改动逐个写盘；任一失败则回滚已写入的部分，避免半截状态 */
  const applyPendingChanges = async (list: FileChange[]) => {
    const pending = (list ?? []).filter((c) => c.pending);
    if (!pending.length) return;

    const writeOne = async (c: FileChange) => {
      if (c.kind === 'renamed') {
        if (!c.from) throw new Error('缺少重命名原路径');
        await window.electron.workspace.rename(c.from, c.path);
        // 重命名前有未落盘编辑时，把最新内容写到目标文件
        if (c.after !== undefined && c.after !== c.before) {
          await backend.workspace.writeFile?.(c.path, c.after);
        }
      } else if (c.kind === 'deleted') {
        await window.electron.workspace.delete(c.path);
      } else {
        await backend.workspace.writeFile?.(c.path, c.after ?? '');
      }
    };

    const undoOne = async (c: FileChange) => {
      if (c.kind === 'created') {
        await window.electron.workspace.delete(c.path);
      } else if (c.kind === 'renamed') {
        if (c.from) {
          await window.electron.workspace.rename(c.path, c.from);
          // 重命名时夹带的编辑要一并还原
          if (c.before !== undefined && c.after !== c.before) {
            await backend.workspace.writeFile?.(c.from, c.before);
          }
        }
      } else {
        if (c.before === undefined) {
          throw new Error('缺少原始内容，无法回滚（可能是二进制文件）');
        }
        await backend.workspace.writeFile?.(c.path, c.before);
      }
    };

    const applied: FileChange[] = [];
    try {
      for (const change of pending) {
        await writeOne(change);
        applied.push(change);
      }
    } catch (e: any) {
      for (const change of [...applied].reverse()) {
        try {
          await undoOne(change);
        } catch {
          // 回滚失败时保留原始错误提示
        }
      }
      setError(
        `写入失败，已回滚 ${
          applied.length ? `${applied.length} 个已写入文件` : '未写入文件'
        }：${e?.message || String(e)}`,
      );
      return;
    }

    resolvePendingChanges(
      pending.map((c) => c.path),
      'applied',
    );
    const appliedSet = new Set(pending.map((c) => c.path));
    setActiveDiff((prev) =>
      prev && appliedSet.has(prev.path) ? { ...prev, pending: false } : prev,
    );
    setActiveDiffList((prev) =>
      prev.map((c) =>
        appliedSet.has(c.path) ? { ...c, pending: false } : c,
      ),
    );
    // 同步已打开标签的内容（重命名/删除交给目录树刷新）
    setEditorTabs((prev) =>
      prev.map((tab) => {
        const change = pending.find(
          (c) =>
            c.path === tab.path &&
            (c.kind === 'created' || c.kind === 'modified'),
        );
        if (!change) return tab;
        const next = change.after ?? '';
        return { ...tab, content: next, savedContent: next };
      }),
    );
    await reload();
    if (activeFile) {
      try {
        const content = await backend.workspace.readFile(activeFile);
        setFileContent(content);
        setSavedContent(content);
      } catch {
        // 当前文件已被改动删除：关掉标签，不停留在旧内容上
        const deleted = pending.some(
          (c) => c.kind === 'deleted' && c.path === activeFile,
        );
        if (deleted) {
          setEditorTabs((prev) => prev.filter((t) => t.path !== activeFile));
          setActiveFile('');
          setFileContent('');
          setSavedContent('');
        }
      }
    }
    bumpGitRefresh();
  };

  /** 回滚一条消息的改动：新建文件删除、修改/删除写回 before、重命名还原；
   *  pending（尚未落盘）的项只从列表移除，不动磁盘。 */
  const revertChanges = async (list: FileChange[]) => {
    const failures: string[] = [];
    for (const c of [...list].reverse()) {
      if (c.pending) continue;
      try {
        if (c.kind === 'created') {
          await window.electron.workspace.delete(c.path);
        } else if (c.kind === 'renamed') {
          if (c.from) {
            if (c.before === undefined) {
              // 二进制/不可读文件：直接移回原路径，不能写空内容
              await window.electron.workspace.rename(c.path, c.from);
            } else {
              await backend.workspace.writeFile?.(c.from, c.before);
              await window.electron.workspace.delete(c.path);
            }
          } else {
            await window.electron.workspace.delete(c.path);
          }
        } else if (c.before === undefined) {
          // 二进制/不可读文件没有 before：宁可报错也不能写空内容
          failures.push(`${c.path}: 缺少原始内容，无法恢复`);
        } else {
          await backend.workspace.writeFile?.(c.path, c.before);
        }
      } catch (e: any) {
        failures.push(`${c.path}: ${e?.message || String(e)}`);
      }
    }
    const reverted = new Set(list.map((c) => c.path));
    // 同步移除 pending 标记与会话消息里的改动记录
    resolvePendingChanges([...reverted], 'reverted');
    // 同步更新 diff 预览列表；当前查看项若被回滚则切换到相邻项或关闭
    setActiveDiffList((prev) => {
      const next = prev.filter((c) => !reverted.has(c.path));
      setActiveDiff((curr) => {
        if (!curr || !reverted.has(curr.path)) return curr;
        return next[0] ?? null;
      });
      return next;
    });
    await reload();
    setError(failures.length ? `回滚失败：${failures.join('；')}` : '');
    if (activeFile) {
      try {
        const content = await backend.workspace.readFile(activeFile);
        setFileContent(content);
        setSavedContent(content);
      } catch {
        // 文件已被回滚删除：关掉对应标签，不停留在报错状态
        setEditorTabs((prev) => prev.filter((t) => t.path !== activeFile));
        setActiveFile('');
        setFileContent('');
        setSavedContent('');
      }
    }
    bumpGitRefresh();
  };

  /** 触发回滚：多个文件或删除新增文件时弹二次确认并说明影响范围 */
  const requestRevertChanges = (list: FileChange[]) => {
    const net = aggregateChanges(list).map((item) => item.change);
    if (!net.length) return;
    if (net.every((c) => c.pending)) {
      void revertChanges(net);
      return;
    }
    if (net.length === 1) {
      const target = net[0];
      if (target.kind === 'created') {
        setRevertConfirm({
          title: '确认删除文件？',
          description: `将从磁盘删除新增文件「${target.path}」，此操作不可撤销。`,
          confirmLabel: '删除文件',
          onConfirm: () => revertChanges([target]),
        });
        return;
      }
      void revertChanges([target]);
      return;
    }
    setRevertConfirm({
      title: '确认全部回滚？',
      description: `${describeRevertImpact(net)}，此操作不可撤销。`,
      confirmLabel: '确认回滚',
      onConfirm: () => revertChanges(net),
    });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.shiftKey && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        setSidebarView('explorer');
        setSidebarOpen(true);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        setSidebarView('git');
        setSidebarOpen(true);
      } else if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (
          activeGitDiff &&
          !browserTabActive &&
          !databaseTabActive &&
          !activeDiff
        ) {
          void gitDiffEditorRef.current?.save();
        } else {
          void saveCurrent().then(bumpGitRefresh);
        }
      } else if (mod && e.key === '`') {
        e.preventDefault();
        setTerminalOpen((v) => !v);
      } else if (mod && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      } else if (mod && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setQuickOpen(true);
      } else if (mod && e.key === ',') {
        e.preventDefault();
        setSettingsOpen(true);
      } else if (e.key === 'Escape') {
        setQuickOpen(false);
        setSettingsOpen(false);
        if (!revertConfirmBusy) setRevertConfirm(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    saveCurrent,
    bumpGitRefresh,
    activeGitDiff,
    browserTabActive,
    databaseTabActive,
    activeDiff,
    revertConfirmBusy,
  ]);

  return (
    <div className="app">
      <header className="topbar">
        <button
          type="button"
          className="brand"
          title="回到欢迎页"
          onClick={() => {
            setActiveFile('');
            setActiveDiff(null);
            setActiveGitDiff(null);
            setGitDiffDirty(false);
          }}
        >
          AI <span>Editor</span>
        </button>
        <div className="topbar-spacer" />
        <div className="mode-switch">
          <button
            className={mode === 'local' ? 'active' : ''}
            onClick={() => setMode('local')}
          >
            本地
          </button>
          <button
            className={mode === 'remote' ? 'active' : ''}
            onClick={() => setMode('remote')}
          >
            云端
          </button>
        </div>
        <button
          type="button"
          className="icon-btn theme-toggle"
          onClick={toggleTheme}
          title={theme === 'dark' ? '切换到亮色主题' : '切换到暗色主题'}
          aria-label={theme === 'dark' ? '切换到亮色主题' : '切换到暗色主题'}
        >
          <ThemeIcon theme={theme} />
        </button>
        <WindowControls />
      </header>

      {!modelConfigured && mode === 'local' && !modelBannerDismissed ? (
        <div className="banner">
          <span>
            没有可用模型：请在设置里配置至少一个提供商的 API Key（例如
            GLM_API_KEY）。
          </span>
          <div className="banner-inline-actions">
            <button
              type="button"
              className="banner-link-btn"
              onClick={() => setSettingsOpen(true)}
            >
              去设置
            </button>
            <button
              type="button"
              className="banner-close-btn"
              aria-label="关闭提示"
              onClick={() => setModelBannerDismissed(true)}
            >
              ×
            </button>
          </div>
        </div>
      ) : null}

      <div
        className="layout"
        style={{
          gridTemplateColumns: sidebarOpen
            ? `48px ${sidebarWidth}px 4px minmax(0, 1fr) 4px ${chatWidth}px`
            : `48px minmax(0, 1fr) 4px ${chatWidth}px`,
        }}
      >
        <ActivityBar
          activeView={sidebarView}
          sidebarOpen={sidebarOpen}
          gitChangeCount={gitChangeCount}
          terminalOpen={terminalOpen}
          browserOpen={Boolean(browserUrl && browserTabActive)}
          databaseOpen={Boolean(databaseOpen && databaseTabActive)}
          onSelectView={(view) => {
            if (sidebarOpen && sidebarView === view) {
              setSidebarOpen(false);
            } else {
              setSidebarView(view);
              setSidebarOpen(true);
            }
          }}
          onToggleTerminal={() => setTerminalOpen((v) => !v)}
          onToggleBrowser={() => {
            if (browserUrl && browserTabActive) {
              closeBrowser();
            } else if (browserUrl) {
              setBrowserTabActive(true);
              setDatabaseTabActive(false);
            } else {
              openBrowser('http://localhost:3000');
            }
          }}
          onToggleDatabase={() => {
            if (databaseOpen && databaseTabActive) {
              setDatabaseOpen(false);
              setDatabaseTabActive(false);
            } else {
              setDatabaseOpen(true);
              setDatabaseTabActive(true);
              setBrowserTabActive(false);
            }
          }}
          onOpenSettings={() => setSettingsOpen(true)}
        />
        {sidebarOpen ? (
          <>
            <Sidebar
              view={sidebarView}
              workspaceRoot={workspaceRoot}
              roots={roots}
              nodes={nodes}
              activeFile={activeFile}
              onOpenFolder={() => void openFolder()}
              onRefresh={() => void reload()}
              onClearWorkspace={() => void clearWorkspace()}
              onOpenFile={handleOpenFile}
              onOpenFileInBrowser={(path) => void openFileInBrowser(path)}
              onRemoveRoot={removeRoot}
              onAskAI={askAI}
              onFileDeleted={(path) => {
                const remainingTabs = editorTabs.filter(
                  (tab) => tab.path !== path && !tab.path.startsWith(path + '/'),
                );
                setEditorTabs(remainingTabs);
                if (
                  activeFile === path ||
                  activeFile.startsWith(path + '/')
                ) {
                  const nextTab = remainingTabs[0];
                  setActiveFile(nextTab?.path ?? '');
                  setFileContentState(nextTab?.content ?? '');
                  setSavedContentState(nextTab?.savedContent ?? '');
                  setActiveDiff(null);
                }
                bumpGitRefresh();
              }}
              onError={(msg) => setError(msg)}
              gitStatus={gitStatus}
              gitLoading={gitLoading}
              gitBusy={gitActionBusy}
              activeGitDiffKey={
                activeGitDiff
                  ? activeGitDiff.scope === 'commit'
                    ? `commit:${activeGitDiff.commitHash ?? ''}:${activeGitDiff.gitPath}`
                    : `${activeGitDiff.scope}:${activeGitDiff.gitPath}`
                  : null
              }
              onRefreshGit={refreshGitStatus}
              onOpenGitDiff={(entry, scope) => void openGitDiff(entry, scope)}
              onOpenCommitDiff={(hash, file) => void openCommitDiff(hash, file)}
              onWorktreeChanged={handleWorktreeChanged}
              onAfterGitMutation={handleAfterGitMutation}
            />

            <div
              className="resizer"
              role="separator"
              aria-orientation="vertical"
              onMouseDown={(e) => startDrag(e, 'sidebar')}
            />
          </>
        ) : null}

        <EditorPane
          editorTabs={editorTabs}
          activeFile={activeFile}
          activeDiff={activeDiff}
          activeDiffList={activeDiffList}
          activeGitDiff={activeGitDiff}
          activeFileGitHead={activeFileGitHead}
          gitDiffDirty={gitDiffDirty}
          gitDiffBusy={gitActionBusy}
          fileContent={fileContent}
          streamingEditPath={streamingEditPath}
          tabContextMenu={tabContextMenu}
          terminalOpen={terminalOpen}
          editorRef={editorRef}
          gitDiffRef={gitDiffEditorRef}
          onSelectTab={(path) => {
            setBrowserTabActive(false);
            setDatabaseTabActive(false);
            setActiveGitDiff(null);
            setGitDiffDirty(false);
            void selectEditorTab(path);
          }}
          onRequestCloseTabs={requestCloseEditorTabs}
          onOpenDemoWorkspace={() => void openDemoFolder()}
          onTabContextMenu={(menu) => setTabContextMenu(menu)}
          onCloseDiff={() => {
            setActiveDiff(null);
            setActiveDiffList([]);
          }}
          onSelectDiff={(diff) => {
            setBrowserTabActive(false);
            setDatabaseTabActive(false);
            setActiveGitDiff(null);
            setGitDiffDirty(false);
            setActiveDiff(diff);
          }}
          onOpenFileFromDiff={handleOpenFile}
          onSelectGitDiffTab={() => {
            setBrowserTabActive(false);
            setDatabaseTabActive(false);
            setActiveDiff(null);
          }}
          onCloseGitDiff={() => {
            setActiveGitDiff(null);
            setGitDiffDirty(false);
          }}
          onGitDiffDirtyChange={setGitDiffDirty}
          onSaveGitDiff={handleSaveGitDiff}
          onStageGitDiff={(gitPath) => void handleStageGitDiff(gitPath)}
          onUnstageGitDiff={(gitPath, origPath) =>
            void handleUnstageGitDiff(gitPath, origPath)
          }
          onOpenFileFromGitDiff={handleOpenFile}
          onEditorChange={setFileContent}
          onAskAI={askAI}
          onCloseTerminal={() => setTerminalOpen(false)}
          onApplyDiff={(path, content) => {
            if (activeDiff?.pending && activeDiff.path === path) {
              void applyPendingChanges([activeDiff]);
            } else {
              void applyDiff(path, content);
            }
          }}
          onRevertDiff={(c) => requestRevertChanges([c])}
          browserUrl={browserUrl}
          browserPreview={browserPreview}
          onCloseBrowser={closeBrowser}
          browserTabActive={browserTabActive}
          onSelectBrowserTab={() => {
            setBrowserTabActive(true);
            setDatabaseTabActive(false);
          }}
          onOpenBrowser={openBrowser}
          onOpenFileInBrowser={(path) => void openFileInBrowser(path)}
          onReloadBrowserPreview={() => void reloadBrowserPreview()}
          databaseOpen={databaseOpen}
          databaseTabActive={databaseTabActive}
          onSelectDatabaseTab={() => {
            setDatabaseTabActive(true);
            setBrowserTabActive(false);
          }}
          onCloseDatabase={() => {
            setDatabaseOpen(false);
            setDatabaseTabActive(false);
          }}
          gitBranch={gitStatus?.available ? gitStatus.branch : null}
          onRetryOpenFile={handleOpenFile}
          onOpenGitView={() => {
            setSidebarView('git');
            setSidebarOpen(true);
          }}
        />

        <div
          className="resizer"
          role="separator"
          aria-orientation="vertical"
          onMouseDown={(e) => startDrag(e, 'chat')}
        />

        <ChatPanel
          mode={mode}
          sessionId={activeSession.id}
          sessions={sessions}
          activeId={activeId}
          onCreateSession={createSession}
          onSelectSession={(id) => setActiveId(id)}
          onDeleteSession={deleteSession}
          messages={activeSession.messages}
          streaming={streaming}
          elapsedMs={elapsedMs}
          changes={changes}
          todos={todos}
          activeDiff={activeDiff}
          runState={runState}
          checkpoint={checkpoint}
          input={activeSession.input}
          setInput={(v) =>
            updateSession({
              input:
                typeof v === 'function'
                  ? (v as (prev: string) => string)(activeSession.input)
                  : v,
            })
          }
          images={activeSession.images}
          setImages={(v) =>
            updateSession({
              images:
                typeof v === 'function'
                  ? (v as (prev: string[]) => string[])(activeSession.images)
                  : v,
            })
          }
          mentionFiles={mentionFiles}
          config={config}
          currentModel={currentModel}
          modelGroups={modelGroups}
          modelOptions={modelOptions}
          chatRef={chatRef}
          inputRef={inputRef}
          onSend={() => void send(currentModel)}
          onStop={stop}
          onPause={() => void pauseRun()}
          onResume={() => void resumeRun()}
          onCancel={() => void cancelRun()}
          onUndo={() => {
            const net = aggregateChanges(changes).map((item) => item.change);
            if (!net.length) return;
            setRevertConfirm({
              title: '确认撤销本轮改动？',
              description: `${describeRevertImpact(net)}，此操作不可撤销。`,
              confirmLabel: '确认撤销',
              onConfirm: () => undoLastRun(),
            });
          }}
          onSelectDiff={(diff, list) => {
            if (diff) {
              setBrowserTabActive(false);
              setDatabaseTabActive(false);
              setActiveGitDiff(null);
              setGitDiffDirty(false);
            }
            setActiveDiff(diff);
            setActiveDiffList(list?.length ? list : diff ? [diff] : []);
          }}
          onModelChange={(id) => void updateModel(id)}
          onToggleApproval={toggleApproval}
          pendingApproval={pendingApproval}
          pendingClarification={pendingClarification}
          onRespondApproval={respondApproval}
          onRespondClarification={respondClarification}
          onOpenFile={handleOpenFile}
          onOpenBrowser={openBrowser}
          onApplyDiff={(path, content) => void applyDiff(path, content)}
          onApplyPending={(list) => void applyPendingChanges(list)}
          onRevertPending={(list) => void revertChanges(list)}
          onRevertChanges={(list) => requestRevertChanges(list)}
          onSaveChanges={async () => {
            await saveAllDirty();
            // 保存写盘后刷新目录树，新建文件立即出现在侧边栏
            await reload();
            bumpGitRefresh();
          }}
        />
      </div>

      {quickOpen ? (
        <QuickOpen
          nodes={nodes}
          onSelect={(path) => handleOpenFile(path)}
          onClose={() => setQuickOpen(false)}
        />
      ) : null}

      {settingsOpen && config ? (
        <SettingsModal
          config={config}
          status={providerStatus}
          onClose={() => setSettingsOpen(false)}
          onSave={saveConfig}
        />
      ) : null}

      {tabClosePrompt ? (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!tabCloseSaving) void respondToTabClosePrompt('cancel');
          }}
        >
          <div
            className="modal small"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-title">保存更改？</div>
            <div className="modal-body">
              <p className="confirm-message">
                “{tabClosePrompt.dirtyPaths[tabClosePrompt.index]}”有未保存的更改。
                要在关闭前保存吗？
              </p>
              {tabCloseError ? (
                <div className="modal-error">⚠️ {tabCloseError}</div>
              ) : null}
            </div>
            <div className="modal-actions">
              <button
                className="ghost"
                disabled={tabCloseSaving}
                onClick={() => void respondToTabClosePrompt('cancel')}
              >
                取消
              </button>
              <button
                className="ghost"
                disabled={tabCloseSaving}
                onClick={() => void respondToTabClosePrompt('discard')}
              >
                不保存
              </button>
              <button
                disabled={tabCloseSaving}
                onClick={() => void respondToTabClosePrompt('save')}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {revertConfirm ? (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!revertConfirmBusy) setRevertConfirm(null);
          }}
        >
          <div
            className="modal small"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-title">{revertConfirm.title}</div>
            <div className="modal-body">
              <p className="confirm-message">{revertConfirm.description}</p>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="ghost"
                disabled={revertConfirmBusy}
                onClick={() => setRevertConfirm(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="danger"
                disabled={revertConfirmBusy}
                onClick={() => {
                  const task = revertConfirm.onConfirm;
                  setRevertConfirmBusy(true);
                  void Promise.resolve(task()).finally(() => {
                    setRevertConfirmBusy(false);
                    setRevertConfirm(null);
                  });
                }}
              >
                {revertConfirm.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <ToastHost toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
