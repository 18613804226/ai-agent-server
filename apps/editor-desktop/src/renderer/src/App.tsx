import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { ActivityBar, type SidebarView } from './components/ActivityBar';
import { ChatPanel } from './components/ChatPanel';
import type { ChatSession } from './components/ChatMessage';
import {
  languageFor,
  type CodeEditorHandle,
  type EditorRevealTarget,
} from './components/CodeEditor';
import {
  EditorPane,
  type BottomPanelTab,
  type MarkdownViewMode,
} from './components/EditorPane';
import type { GitDiffEditorHandle } from './components/GitDiffEditor';
import { QuickOpen, type PaletteCommand } from './components/QuickOpen';
import { SymbolPicker } from './components/SymbolPicker';
import { Sidebar } from './components/Sidebar';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';
import { ToastHost } from './components/ToastHost';
import { WindowControls } from './components/WindowControls';
import { setLspOpenLocationHandler } from './lsp/monacoLsp';
import {
  subscribeProblems,
  type ProblemCounts,
  type ProblemItem,
} from './lsp/diagnosticsStore';
import type { LspServerStatus } from '../../shared/lsp';
import { cleanIpcError, type AppToast } from './errors';
import { aggregateChanges, describeRevertImpact } from './diff';
import { isImageFile, isMarkdownFile } from './fileIcons';
import {
  useAgentRun,
  type AgentBackend,
  type EditorTab,
} from './hooks/useAgentRun';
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
import type { ProjectRuleSummary } from '../../shared/inline-edit';
import { useMode } from './mode/ModeContext';
import { useEditorSettings } from './settings/EditorSettingsContext';
import { SYSTEM_SKIN_ID } from './theme/skins';
import { useTheme } from './theme/ThemeContext';
import { LocalTransport, LocalWorkspace } from './mode/local';
import { RemoteTransport } from './mode/remote';
import type {
  AgentMode,
  AgentTransport,
  FileChange,
  WorkspaceProvider,
} from './mode/types';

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

const OPEN_TABS_KEY = 'editor_open_tabs_v1';

interface SavedWorkspaceTabs {
  paths: string[];
  active?: string;
}

function loadSavedWorkspaceTabs(sig: string): SavedWorkspaceTabs | null {
  if (!sig) return null;
  try {
    const raw = localStorage.getItem(OPEN_TABS_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, SavedWorkspaceTabs>;
    const entry = map?.[sig];
    if (!entry || !Array.isArray(entry.paths)) return null;
    return entry;
  } catch {
    return null;
  }
}

function saveWorkspaceTabs(
  sig: string,
  paths: string[],
  active: string,
): void {
  if (!sig) return;
  try {
    const raw = localStorage.getItem(OPEN_TABS_KEY);
    const map: Record<string, SavedWorkspaceTabs> = raw
      ? (JSON.parse(raw) as Record<string, SavedWorkspaceTabs>)
      : {};
    delete map[sig];
    map[sig] = { paths, active };
    const keys = Object.keys(map);
    if (keys.length > 10) {
      for (const oldKey of keys.slice(0, keys.length - 10)) {
        delete map[oldKey];
      }
    }
    localStorage.setItem(OPEN_TABS_KEY, JSON.stringify(map));
  } catch {
    /* 忽略 localStorage 不可用 */
  }
}

export function App() {
  const { mode, setMode } = useMode();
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
  const [windowClosePrompt, setWindowClosePrompt] = useState<{
    dirtyPaths: string[];
    gitDiffDirty: boolean;
  } | null>(null);
  const [windowCloseSaving, setWindowCloseSaving] = useState(false);
  const [windowCloseError, setWindowCloseError] = useState('');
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
  const [settingsInitialTab, setSettingsInitialTab] = useState<
    SettingsTab | undefined
  >(undefined);
  const [lspStatuses, setLspStatuses] = useState<LspServerStatus[]>([]);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [bottomTab, setBottomTab] = useState<BottomPanelTab>('terminal');
  const [symbolPickerOpen, setSymbolPickerOpen] = useState(false);
  const [problems, setProblems] = useState<ProblemItem[]>([]);
  const [problemCounts, setProblemCounts] = useState<ProblemCounts>({
    errors: 0,
    warnings: 0,
    total: 0,
  });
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
  const { settings: editorSettings, updateSettings: updateEditorSettings } =
    useEditorSettings();
  const { skins, setSkinId } = useTheme();
  const [browserTabActive, setBrowserTabActive] = useState(false);
  const [paletteMode, setPaletteMode] = useState<null | 'files' | 'commands'>(
    null,
  );
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarView, setSidebarView] = useState<SidebarView>('explorer');
  const [searchFocusToken, setSearchFocusToken] = useState(0);
  const [searchOpenReplaceToken, setSearchOpenReplaceToken] = useState(0);
  const [searchInitialQuery, setSearchInitialQuery] = useState('');
  const [pendingReveal, setPendingReveal] = useState<
    ({ path: string } & EditorRevealTarget) | null
  >(null);
  const revealSeqRef = useRef(0);
  const [streamingEditPath, setStreamingEditPath] = useState<string | null>(
    null,
  );
  const [sidebarWidth, setSidebarWidth] = useState(
    () => Number(localStorage.getItem('editor_sidebar_width')) || 260,
  );
  const [chatWidth, setChatWidth] = useState(
    () => Number(localStorage.getItem('editor_chat_width')) || 400,
  );
  const layoutRef = useRef<HTMLDivElement>(null);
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
    reloadTabFromDisk,
    dismissTabDiskConflict,
    dirty,
  } = useEditorTabs({ backend, setActiveDiff, setError, onInfo: pushInfo });

  const [mdViewMode, setMdViewModeState] = useState<MarkdownViewMode>(() => {
    const raw = localStorage.getItem('editor_md_view_mode_v1');
    return raw === 'split' || raw === 'preview' ? raw : 'source';
  });
  const [projectRules, setProjectRules] = useState<ProjectRuleSummary[]>([]);

  const refreshProjectRules = useCallback(async () => {
    if (typeof window.electron?.workspace?.projectRules !== 'function') {
      setProjectRules([]);
      return;
    }
    try {
      const list = await window.electron.workspace.projectRules();
      setProjectRules(Array.isArray(list) ? list : []);
    } catch {
      setProjectRules([]);
    }
  }, []);
  const setMdViewMode = useCallback((mode: MarkdownViewMode) => {
    setMdViewModeState(mode);
    localStorage.setItem('editor_md_view_mode_v1', mode);
  }, []);
  const cycleMdViewMode = useCallback(() => {
    setMdViewModeState((prev) => {
      const next: MarkdownViewMode =
        prev === 'source' ? 'split' : prev === 'split' ? 'preview' : 'source';
      localStorage.setItem('editor_md_view_mode_v1', next);
      return next;
    });
  }, []);

  const editorTabsRef = useRef(editorTabs);
  editorTabsRef.current = editorTabs;
  /** 始终指向最新 activeFile，避免事件回调里拿到闭包旧值 */
  const activeFileRef = useRef(activeFile);
  activeFileRef.current = activeFile;

  // 关闭整个窗口前检查是否存在未保存文件或未保存 Git Diff
  useEffect(() => {
    const winApi = window.electron?.window;
    if (!winApi || typeof winApi.onBeforeClose !== 'function') return;
    return winApi.onBeforeClose(() => {
      const dirtyPaths = editorTabsRef.current
        .filter(
          (tab) =>
            tab.kind !== 'image' &&
            !tab.missingError &&
            tab.content !== tab.savedContent,
        )
        .map((tab) => tab.path);
      const hasGitDirty = gitDiffDirtyRef.current;
      if (!dirtyPaths.length && !hasGitDirty) {
        winApi.confirmClose?.();
        return;
      }
      winApi.ackBeforeClose?.();
      setWindowCloseError('');
      setWindowClosePrompt({ dirtyPaths, gitDiffDirty: hasGitDirty });
    });
  }, []);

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
    loadGraphHistory,
    timeTravel,
    respondApproval,
    respondClarification,
    resolvePendingChanges,
    undoLastRun,
  } = useAgentRun({
    backend,
    mode,
    sessionId: activeSession.id,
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

  const workspaceSig = useMemo(
    () => roots.map((r) => r.path).sort().join('|'),
    [roots],
  );
  const restoredWorkspaceSigRef = useRef('');
  const restoringTabsRef = useRef(false);

  useEffect(() => {
    if (!workspaceSig) {
      setProjectRules([]);
      return;
    }
    void refreshProjectRules();
  }, [workspaceSig, refreshProjectRules]);

  // 工作区加载时恢复上次打开的文件标签
  useEffect(() => {
    if (!workspaceSig) {
      restoredWorkspaceSigRef.current = '';
      return;
    }
    if (restoredWorkspaceSigRef.current === workspaceSig) return;
    restoredWorkspaceSigRef.current = workspaceSig;
    if (editorTabsRef.current.length > 0) return;

    const saved = loadSavedWorkspaceTabs(workspaceSig);
    if (!saved?.paths.length) return;

    let cancelled = false;
    restoringTabsRef.current = true;
    void (async () => {
      try {
        const loaded: EditorTab[] = [];
        for (const path of saved.paths) {
          if (cancelled) return;
          try {
            if (isImageFile(path)) {
              if (!backend.workspace.readImage) continue;
              const img = await backend.workspace.readImage(path);
              loaded.push({
                path,
                content: '',
                savedContent: '',
                kind: 'image',
                imageUrl: img.dataUrl,
                imageSizeBytes: img.sizeBytes,
                imageMime: img.mime,
              });
            } else {
              const content = await backend.workspace.readFile(path);
              loaded.push({
                path,
                content,
                savedContent: content,
                kind: 'text',
              });
            }
          } catch {
            /* 跳过已删除或不可读的文件 */
          }
        }
        if (cancelled || !loaded.length || editorTabsRef.current.length > 0) {
          return;
        }
        const target =
          loaded.find((t) => t.path === saved.active) ??
          loaded[loaded.length - 1];
        setEditorTabs(loaded);
        setActiveFile(target.path);
        setFileContentState(target.content);
        setSavedContentState(target.savedContent);
      } finally {
        restoringTabsRef.current = false;
      }
    })();

    return () => {
      cancelled = true;
      restoringTabsRef.current = false;
    };
  }, [
    workspaceSig,
    backend,
    setEditorTabs,
    setActiveFile,
    setFileContentState,
    setSavedContentState,
  ]);

  // 持久化当前工作区已打开的文件标签
  useEffect(() => {
    if (
      !workspaceSig ||
      restoringTabsRef.current ||
      restoredWorkspaceSigRef.current !== workspaceSig
    ) {
      return;
    }
    const validPaths = editorTabs
      .filter((t) => !t.missingError)
      .map((t) => t.path);
    const active = validPaths.includes(activeFile)
      ? activeFile
      : validPaths[0] ?? '';
    saveWorkspaceTabs(workspaceSig, validPaths, active);
  }, [workspaceSig, editorTabs, activeFile]);

  // 把工作区重载同步给 agent-run（避免循环依赖）
  useEffect(() => {
    reloadRef.current = reload;
  }, [reload]);

  const bumpGitRefresh = useCallback(() => {
    setGitRefreshTick((n) => n + 1);
  }, []);

  // 自动保存（开启 afterDelay 后延迟落盘）
  useEffect(() => {
    if (
      editorSettings.autoSave !== 'afterDelay' ||
      !dirty ||
      !activeFile
    ) {
      return;
    }
    const timer = setTimeout(() => {
      void saveCurrent().then(bumpGitRefresh);
    }, editorSettings.autoSaveDelay);
    return () => clearTimeout(timer);
  }, [
    editorSettings.autoSave,
    editorSettings.autoSaveDelay,
    dirty,
    activeFile,
    fileContent,
    saveCurrent,
    bumpGitRefresh,
  ]);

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

  const handleOpenMatch = useCallback(
    (path: string, line: number, column: number, length: number) => {
      handleOpenFile(path);
      const seq = ++revealSeqRef.current;
      setPendingReveal({ path, line, column, length, seq });
    },
    [handleOpenFile],
  );
  const handleOpenMatchRef = useRef(handleOpenMatch);
  handleOpenMatchRef.current = handleOpenMatch;

  useEffect(() => {
    setLspOpenLocationHandler((path, line, col) =>
      handleOpenMatchRef.current(path, line, col, 0),
    );
    return () => setLspOpenLocationHandler(null);
  }, []);

  useEffect(() => {
    return subscribeProblems((nextItems, nextCounts) => {
      setProblems(nextItems);
      setProblemCounts(nextCounts);
    });
  }, []);

  useEffect(() => {
    const lspApi = window.electron?.lsp;
    if (!lspApi) return;
    if (typeof lspApi.status === 'function') {
      void lspApi
        .status()
        .then((list) => {
          if (Array.isArray(list)) setLspStatuses(list);
        })
        .catch(() => {});
    }
    if (typeof lspApi.onStatusChange === 'function') {
      return lspApi.onStatusChange((list) => {
        if (Array.isArray(list)) setLspStatuses(list);
      });
    }
    return undefined;
  }, [workspaceSig]);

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

  const matchesChangedPath = useCallback(
    (tabPath: string, changedSet: Set<string>): boolean => {
      const norm = (p: string) => {
        const clean = p
          .replace(/\\/g, '/')
          .replace(/^\.\//, '')
          .replace(/^\/+/, '');
        return window.electron?.platform === 'win32'
          ? clean.toLowerCase()
          : clean;
      };
      const target = norm(tabPath);
      for (const raw of changedSet) {
        const c = norm(raw);
        if (c === target) return true;
        const slash = c.indexOf('/');
        if (slash > 0 && c.slice(slash + 1) === target) return true;
      }
      return false;
    },
    [],
  );

  const handleWorktreeChanged = useCallback(
    async (paths?: string[]) => {
      await reload();
      const changedSet = paths ? new Set(paths) : null;
      const removedPaths: string[] = [];
      for (const tab of editorTabsRef.current) {
        if (changedSet && !matchesChangedPath(tab.path, changedSet)) continue;
        if (!changedSet && tab.content !== tab.savedContent) continue;
        try {
          if (tab.kind === 'image' || isImageFile(tab.path)) {
            if (!backend.workspace.readImage) continue;
            const img = await backend.workspace.readImage(tab.path);
            setEditorTabs((prev) =>
              prev.map((item) =>
                item.path === tab.path
                  ? {
                      ...item,
                      kind: 'image',
                      imageUrl: img.dataUrl,
                      imageSizeBytes: img.sizeBytes,
                      imageMime: img.mime,
                      missingError: undefined,
                    }
                  : item,
              ),
            );
            continue;
          }
          const content = await backend.workspace.readFile(tab.path);
          setEditorTabs((prev) =>
            prev.map((item) =>
              item.path === tab.path
                ? {
                    ...item,
                    content,
                    savedContent: content,
                    kind: 'text',
                    missingError: undefined,
                    diskConflictContent: undefined,
                  }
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
        activeGitDiff &&
          (!changedSet || matchesChangedPath(activeGitDiff.path, changedSet)),
      );
      await syncActiveGitDiff(nextStatus, activeGitDiff, affectedActive);
    },
    [
      reload,
      matchesChangedPath,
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

  const handleExternalWorkspaceChangedRef = useRef<
    (paths: string[]) => Promise<void>
  >(async () => {});
  handleExternalWorkspaceChangedRef.current = async (paths: string[]) => {
    await reload();
    bumpGitRefresh();
    if (!paths.length) return;
    const changedSet = new Set(paths);
    const removedPaths: string[] = [];

    for (const tab of editorTabsRef.current) {
      if (!matchesChangedPath(tab.path, changedSet)) continue;
      if (tab.kind === 'image' || isImageFile(tab.path)) {
        if (!backend.workspace.readImage) continue;
        try {
          const img = await backend.workspace.readImage(tab.path);
          setEditorTabs((prev) =>
            prev.map((item) =>
              item.path === tab.path
                ? {
                    ...item,
                    kind: 'image',
                    imageUrl: img.dataUrl,
                    imageSizeBytes: img.sizeBytes,
                    imageMime: img.mime,
                    missingError: undefined,
                  }
                : item,
            ),
          );
        } catch {
          removedPaths.push(tab.path);
        }
        continue;
      }

      const isDirtyTab = tab.content !== tab.savedContent;
      try {
        const content = await backend.workspace.readFile(tab.path);
        if (!isDirtyTab) {
          if (content !== tab.savedContent || tab.missingError) {
            setEditorTabs((prev) =>
              prev.map((item) =>
                item.path === tab.path
                  ? {
                      ...item,
                      content,
                      savedContent: content,
                      kind: 'text',
                      missingError: undefined,
                      diskConflictContent: undefined,
                    }
                  : item,
              ),
            );
            if (activeFileRef.current === tab.path) {
              setFileContentState(content);
              setSavedContentState(content);
            }
          }
        } else {
          const hasConflict =
            content !== tab.savedContent && content !== tab.content;
          setEditorTabs((prev) =>
            prev.map((item) =>
              item.path === tab.path
                ? {
                    ...item,
                    diskConflictContent: hasConflict ? content : undefined,
                  }
                : item,
            ),
          );
        }
      } catch {
        if (!isDirtyTab) {
          removedPaths.push(tab.path);
        }
      }
    }

    if (removedPaths.length) {
      removeEditorTabs(removedPaths);
    }
    void refreshProjectRules();
  };

  useEffect(() => {
    if (typeof window.electron?.workspace?.onChanged !== 'function') return;
    return window.electron.workspace.onChanged((payload) => {
      void handleExternalWorkspaceChangedRef.current(payload?.paths ?? []);
    });
  }, []);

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

  const renameSession = (id: string, title: string) => {
    const clean = title.trim();
    if (!clean) return;
    setSessions((prev) =>
      prev.map((s) =>
        s.id === id ? { ...s, title: clean, updatedAt: Date.now() } : s,
      ),
    );
  };

  const clearOtherSessions = () => {
    setSessions((prev) => {
      const current = prev.find((s) => s.id === activeId);
      if (current) return [current];
      return prev.length ? [prev[0]] : [createEmptySession()];
    });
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

  const startDrag = (
    event: ReactMouseEvent,
    target: 'sidebar' | 'chat',
  ) => {
    event.preventDefault();
    const resizerEl = event.currentTarget as HTMLElement;
    const layoutEl = layoutRef.current;
    const startX = event.clientX;
    const startWidth = target === 'sidebar' ? sidebarWidth : chatWidth;
    const min = target === 'sidebar' ? 180 : 280;
    const max = Math.max(
      min,
      Math.min(
        target === 'sidebar' ? 480 : 720,
        window.innerWidth -
          48 -
          (target === 'sidebar' ? chatWidth : sidebarOpen ? sidebarWidth : 0) -
          240,
      ),
    );
    const cssVar = target === 'sidebar' ? '--sidebar-w' : '--chat-w';
    let latestWidth = startWidth;
    let rafId = 0;

    document.body.classList.add('is-resizing-x');
    resizerEl.classList.add('dragging');

    const applyWidth = () => {
      rafId = 0;
      layoutEl?.style.setProperty(cssVar, `${latestWidth}px`);
    };

    const onMove = (e: MouseEvent) => {
      const dx = e.clientX - startX;
      latestWidth = Math.round(
        Math.min(
          max,
          Math.max(
            min,
            target === 'sidebar' ? startWidth + dx : startWidth - dx,
          ),
        ),
      );
      if (!rafId) {
        rafId = requestAnimationFrame(applyWidth);
      }
    };

    const onUp = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      layoutEl?.style.setProperty(cssVar, `${latestWidth}px`);
      document.body.classList.remove('is-resizing-x');
      resizerEl.classList.remove('dragging');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);

      if (target === 'sidebar') {
        setSidebarWidth(latestWidth);
        localStorage.setItem('editor_sidebar_width', String(latestWidth));
      } else {
        setChatWidth(latestWidth);
        localStorage.setItem('editor_chat_width', String(latestWidth));
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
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

  const openSearchPanelRef = useRef<(withReplace: boolean) => void>(() => {});
  openSearchPanelRef.current = (withReplace: boolean) => {
    const sel =
      !activeDiff && !activeGitDiff && !browserTabActive && !databaseTabActive
        ? editorRef.current?.getSelection() ?? ''
        : '';
    const trimmedSel =
      sel && !/[\r\n]/.test(sel) && sel.length <= 200 ? sel : '';
    setSearchInitialQuery(trimmedSel);
    setSidebarView('search');
    setSidebarOpen(true);
    setSearchFocusToken((n) => n + 1);
    if (withReplace) setSearchOpenReplaceToken((n) => n + 1);
  };

  const closeActiveTabRef = useRef<() => void>(() => {});
  closeActiveTabRef.current = () => {
    if (databaseOpen && databaseTabActive) {
      setDatabaseOpen(false);
      setDatabaseTabActive(false);
      return;
    }
    if (browserUrl && browserTabActive) {
      closeBrowser();
      return;
    }
    if (activeDiff) {
      setActiveDiff(null);
      setActiveDiffList([]);
      return;
    }
    if (activeGitDiff) {
      setActiveGitDiff(null);
      setGitDiffDirty(false);
      return;
    }
    if (activeFile) {
      requestCloseEditorTabs([activeFile]);
    }
  };

  const cycleTabRef = useRef<(reverse: boolean) => void>(() => {});
  cycleTabRef.current = (reverse: boolean) => {
    if (editorTabs.length < 2) return;
    const currentIdx = editorTabs.findIndex((t) => t.path === activeFile);
    const step = reverse ? -1 : 1;
    const nextIdx =
      currentIdx < 0
        ? 0
        : (currentIdx + step + editorTabs.length) % editorTabs.length;
    setBrowserTabActive(false);
    setDatabaseTabActive(false);
    setActiveGitDiff(null);
    setGitDiffDirty(false);
    void selectEditorTab(editorTabs[nextIdx].path);
  };

  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandlerRef.current = (e: KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    const isCodeEditorVisible =
      Boolean(activeFile) &&
      !browserTabActive &&
      !databaseTabActive &&
      !activeDiff &&
      !activeGitDiff &&
      !isImageFile(activeFile);

    if (mod && e.shiftKey && key === 'p') {
      e.preventDefault();
      setPaletteMode('commands');
    } else if (mod && !e.shiftKey && key === 'p') {
      e.preventDefault();
      setPaletteMode('files');
    } else if (mod && e.shiftKey && key === 'o') {
      if (isCodeEditorVisible) {
        e.preventDefault();
        setSymbolPickerOpen(true);
      }
    } else if (mod && e.shiftKey && key === 'm') {
      e.preventDefault();
      if (terminalOpen && bottomTab === 'problems') {
        setTerminalOpen(false);
      } else {
        setBottomTab('problems');
        setTerminalOpen(true);
      }
    } else if (!mod && e.shiftKey && e.altKey && key === 'f') {
      if (isCodeEditorVisible) {
        e.preventDefault();
        void editorRef.current?.formatDocument();
      }
    } else if (mod && e.shiftKey && key === 'e') {
      e.preventDefault();
      setSidebarView('explorer');
      setSidebarOpen(true);
    } else if (mod && e.shiftKey && key === 'f') {
      e.preventDefault();
      openSearchPanelRef.current(false);
    } else if (mod && e.shiftKey && key === 'h') {
      e.preventDefault();
      openSearchPanelRef.current(true);
    } else if (mod && e.shiftKey && key === 'g') {
      e.preventDefault();
      setSidebarView('git');
      setSidebarOpen(true);
    } else if (mod && e.shiftKey && key === 'v') {
      if (
        activeFile &&
        !browserTabActive &&
        !databaseTabActive &&
        !activeDiff &&
        !activeGitDiff &&
        isMarkdownFile(activeFile) &&
        !isImageFile(activeFile)
      ) {
        e.preventDefault();
        cycleMdViewMode();
      }
    } else if (mod && !e.shiftKey && key === 'w') {
      if (!settingsOpen && !paletteMode) {
        e.preventDefault();
        closeActiveTabRef.current();
      }
    } else if (mod && e.key === 'Tab') {
      if (!settingsOpen && !paletteMode && editorTabs.length > 1) {
        e.preventDefault();
        cycleTabRef.current(e.shiftKey);
      }
    } else if (mod && !e.shiftKey && key === 's') {
      e.preventDefault();
      if (
        activeGitDiff &&
        !browserTabActive &&
        !databaseTabActive &&
        !activeDiff
      ) {
        void gitDiffEditorRef.current?.save();
      } else {
        void (async () => {
          let formattedOverride: string | undefined;
          if (editorSettings.formatOnSave && isCodeEditorVisible) {
            const formatted = await editorRef.current?.formatDocument();
            if (formatted?.changed && typeof formatted.content === 'string') {
              formattedOverride = formatted.content;
            }
          }
          await saveCurrent(formattedOverride);
          bumpGitRefresh();
        })();
      }
    } else if (mod && e.key === '`') {
      e.preventDefault();
      if (terminalOpen && bottomTab === 'terminal') {
        setTerminalOpen(false);
      } else {
        setBottomTab('terminal');
        setTerminalOpen(true);
      }
    } else if (mod && !e.shiftKey && key === 'b') {
      e.preventDefault();
      setSidebarOpen((v) => !v);
    } else if (mod && e.key === ',') {
      e.preventDefault();
      setSettingsInitialTab(undefined);
      setSettingsOpen(true);
    } else if (e.key === 'Escape') {
      setPaletteMode(null);
      setSymbolPickerOpen(false);
      setSettingsOpen(false);
      if (!revertConfirmBusy) setRevertConfirm(null);
      if (windowClosePrompt && !windowCloseSaving) {
        setWindowClosePrompt(null);
        setWindowCloseError('');
        window.electron?.window?.cancelClose?.();
      }
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyHandlerRef.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const paletteCommands = useMemo<PaletteCommand[]>(
    () => [
      {
        id: 'file.openFolder',
        category: '文件',
        title: '打开文件夹',
        keywords: 'open folder workspace',
        run: () => void openFolder(),
      },
      {
        id: 'file.openDemo',
        category: '文件',
        title: '打开内置演示文件夹',
        keywords: 'demo workspace',
        run: () => void openDemoFolder(),
      },
      {
        id: 'file.save',
        category: '文件',
        title: '保存当前文件',
        shortcut: 'Ctrl+S',
        keywords: 'save file',
        run: () => {
          if (
            activeGitDiff &&
            !browserTabActive &&
            !databaseTabActive &&
            !activeDiff
          ) {
            void gitDiffEditorRef.current?.save();
          } else {
            void (async () => {
              let formattedOverride: string | undefined;
              const isCodeVisible =
                Boolean(activeFile) &&
                !browserTabActive &&
                !databaseTabActive &&
                !activeDiff &&
                !activeGitDiff &&
                !isImageFile(activeFile);
              if (editorSettings.formatOnSave && isCodeVisible) {
                const formatted = await editorRef.current?.formatDocument();
                if (
                  formatted?.changed &&
                  typeof formatted.content === 'string'
                ) {
                  formattedOverride = formatted.content;
                }
              }
              await saveCurrent(formattedOverride);
              bumpGitRefresh();
            })();
          }
        },
      },
      {
        id: 'file.saveAll',
        category: '文件',
        title: '保存所有未保存文件',
        keywords: 'save all dirty',
        run: () => void saveAllDirty().then(bumpGitRefresh),
      },
      {
        id: 'file.closeTab',
        category: '文件',
        title: '关闭当前标签页',
        shortcut: 'Ctrl+W',
        keywords: 'close tab',
        run: () => closeActiveTabRef.current(),
      },
      {
        id: 'file.closeAllTabs',
        category: '文件',
        title: '关闭全部文件标签页',
        keywords: 'close all tabs',
        run: () => requestCloseEditorTabs(editorTabs.map((t) => t.path)),
      },
      {
        id: 'view.explorer',
        category: '视图',
        title: '显示资源管理器',
        shortcut: 'Ctrl+Shift+E',
        keywords: 'explorer files sidebar',
        run: () => {
          setSidebarView('explorer');
          setSidebarOpen(true);
        },
      },
      {
        id: 'view.search',
        category: '视图',
        title: '全局文本搜索',
        shortcut: 'Ctrl+Shift+F',
        keywords: 'find search workspace',
        run: () => openSearchPanelRef.current(false),
      },
      {
        id: 'view.replace',
        category: '视图',
        title: '全局文本替换',
        shortcut: 'Ctrl+Shift+H',
        keywords: 'replace search workspace',
        run: () => openSearchPanelRef.current(true),
      },
      {
        id: 'view.git',
        category: '视图',
        title: '显示源代码管理',
        shortcut: 'Ctrl+Shift+G',
        keywords: 'git source control',
        run: () => {
          setSidebarView('git');
          setSidebarOpen(true);
        },
      },
      {
        id: 'view.toggleSidebar',
        category: '视图',
        title: '切换侧边栏显示',
        shortcut: 'Ctrl+B',
        keywords: 'toggle sidebar',
        run: () => setSidebarOpen((v) => !v),
      },
      {
        id: 'view.toggleTerminal',
        category: '视图',
        title: '切换终端面板',
        shortcut: 'Ctrl+`',
        keywords: 'terminal console',
        run: () => {
          if (terminalOpen && bottomTab === 'terminal') {
            setTerminalOpen(false);
          } else {
            setBottomTab('terminal');
            setTerminalOpen(true);
          }
        },
      },
      {
        id: 'view.browser',
        category: '视图',
        title: '打开内置浏览器',
        keywords: 'browser web preview',
        run: () => openBrowser(browserUrl || 'http://localhost:3000'),
      },
      {
        id: 'view.database',
        category: '视图',
        title: '打开数据库面板',
        keywords: 'database sql sqlite',
        run: () => {
          setDatabaseOpen(true);
          setDatabaseTabActive(true);
          setBrowserTabActive(false);
        },
      },
      {
        id: 'markdown.cyclePreview',
        category: '视图',
        title: 'Markdown: 切换预览模式（源码 / 分屏 / 预览）',
        shortcut: 'Ctrl+Shift+V',
        keywords: 'markdown preview split source',
        run: () => {
          cycleMdViewMode();
        },
      },
      {
        id: 'editor.toggleWrap',
        category: '编辑器',
        title:
          editorSettings.wordWrap === 'on'
            ? '关闭自动换行'
            : '开启自动换行',
        keywords: 'word wrap',
        run: () =>
          updateEditorSettings({
            wordWrap: editorSettings.wordWrap === 'on' ? 'off' : 'on',
          }),
      },
      {
        id: 'editor.toggleMinimap',
        category: '编辑器',
        title: editorSettings.minimap ? '隐藏缩略图 (Minimap)' : '显示缩略图 (Minimap)',
        keywords: 'minimap',
        run: () =>
          updateEditorSettings({ minimap: !editorSettings.minimap }),
      },
      {
        id: 'editor.toggleAutoSave',
        category: '编辑器',
        title:
          editorSettings.autoSave === 'afterDelay'
            ? '关闭自动保存'
            : '开启自动保存',
        keywords: 'auto save',
        run: () =>
          updateEditorSettings({
            autoSave:
              editorSettings.autoSave === 'afterDelay' ? 'off' : 'afterDelay',
          }),
      },
      {
        id: 'editor.zoomIn',
        category: '编辑器',
        title: '增大编辑器字体',
        keywords: 'font size zoom in',
        run: () =>
          updateEditorSettings({ fontSize: editorSettings.fontSize + 1 }),
      },
      {
        id: 'editor.zoomOut',
        category: '编辑器',
        title: '减小编辑器字体',
        keywords: 'font size zoom out',
        run: () =>
          updateEditorSettings({ fontSize: editorSettings.fontSize - 1 }),
      },
      {
        id: 'editor.zoomReset',
        category: '编辑器',
        title: '重置编辑器字体大小',
        keywords: 'font size reset',
        run: () => updateEditorSettings({ fontSize: 14 }),
      },
      {
        id: 'ai.inlineEdit',
        category: 'AI 助手',
        title: 'AI: 行内编辑代码',
        shortcut: 'Ctrl+K',
        keywords: 'inline edit ai cursor ctrl k',
        run: () => {
          editorRef.current?.openInlineEdit();
        },
      },
      {
        id: 'editor.gotoSymbol',
        category: '编辑器',
        title: '转到文件中的符号',
        shortcut: 'Ctrl+Shift+O',
        keywords: 'symbol outline jump goto ctrl shift o',
        run: () => {
          if (activeFile && !isImageFile(activeFile)) {
            setSymbolPickerOpen(true);
          }
        },
      },
      {
        id: 'editor.formatDocument',
        category: '编辑器',
        title: '格式化当前文档',
        shortcut: 'Shift+Alt+F',
        keywords: 'format prettier gofmt document',
        run: () => {
          void editorRef.current?.formatDocument();
        },
      },
      {
        id: 'view.problems',
        category: '视图',
        title: '切换问题面板',
        shortcut: 'Ctrl+Shift+M',
        keywords: 'problems errors warnings diagnostics panel',
        run: () => {
          if (terminalOpen && bottomTab === 'problems') {
            setTerminalOpen(false);
          } else {
            setBottomTab('problems');
            setTerminalOpen(true);
          }
        },
      },
      {
        id: 'editor.toggleInlineCompletion',
        category: 'AI 助手',
        title: `切换 AI 幽灵补全（当前：${editorSettings.inlineCompletion ? '开启' : '关闭'}）`,
        keywords: 'ghost text inline completion tab ai',
        run: () =>
          updateEditorSettings({
            inlineCompletion: !editorSettings.inlineCompletion,
          }),
      },
      {
        id: 'editor.toggleFormatOnSave',
        category: '编辑器',
        title: `切换保存时自动格式化（当前：${editorSettings.formatOnSave ? '开启' : '关闭'}）`,
        keywords: 'format on save prettier auto',
        run: () =>
          updateEditorSettings({
            formatOnSave: !editorSettings.formatOnSave,
          }),
      },
      {
        id: 'chat.new',
        category: 'AI 助手',
        title: '新建对话',
        keywords: 'new chat session',
        run: () => createSession(),
      },
      {
        id: 'app.settings',
        category: '设置',
        title: '打开设置',
        shortcut: 'Ctrl+,',
        keywords: 'settings preferences',
        run: () => {
          setSettingsInitialTab(undefined);
          setSettingsOpen(true);
        },
      },
      {
        id: 'theme.system',
        category: '主题皮肤',
        title: '切换到「跟随系统」',
        keywords: 'theme skin system',
        run: () => setSkinId(SYSTEM_SKIN_ID),
      },
      ...skins.map((s) => ({
        id: `theme.${s.id}`,
        category: '主题皮肤',
        title: `切换到「${s.name}」`,
        keywords: `theme skin ${s.name} ${s.id}`,
        run: () => setSkinId(s.id),
      })),
    ],
    [
      activeDiff,
      activeGitDiff,
      browserTabActive,
      browserUrl,
      bumpGitRefresh,
      createSession,
      cycleMdViewMode,
      databaseTabActive,
      editorSettings.autoSave,
      editorSettings.fontSize,
      editorSettings.minimap,
      editorSettings.wordWrap,
      editorTabs,
      openBrowser,
      openDemoFolder,
      openFolder,
      requestCloseEditorTabs,
      saveAllDirty,
      saveCurrent,
      setSkinId,
      skins,
      updateEditorSettings,
    ],
  );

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
        ref={layoutRef}
        className="layout"
        style={
          {
            '--sidebar-w': `${sidebarWidth}px`,
            '--chat-w': `${chatWidth}px`,
            gridTemplateColumns: sidebarOpen
              ? '48px var(--sidebar-w) 0px minmax(0, 1fr) 0px var(--chat-w)'
              : '48px minmax(0, 1fr) 0px var(--chat-w)',
          } as CSSProperties
        }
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
          onToggleTerminal={() => {
            if (terminalOpen && bottomTab === 'terminal') {
              setTerminalOpen(false);
            } else {
              setBottomTab('terminal');
              setTerminalOpen(true);
            }
          }}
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
              searchFocusToken={searchFocusToken}
              searchInitialQuery={searchInitialQuery}
              searchOpenReplaceToken={searchOpenReplaceToken}
              onOpenMatch={handleOpenMatch}
              onSearchFilesModified={async (paths) => {
                await handleWorktreeChanged(paths);
                await handleAfterGitMutation();
              }}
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
          bottomTab={bottomTab}
          onChangeBottomTab={(tab) => {
            setBottomTab(tab);
            setTerminalOpen(true);
          }}
          problems={problems}
          problemCounts={problemCounts}
          onOpenProblem={(path, line, col) =>
            handleOpenMatchRef.current(path, line, col, 0)
          }
          onOpenProblemsPanel={() => {
            if (terminalOpen && bottomTab === 'problems') {
              setTerminalOpen(false);
            } else {
              setBottomTab('problems');
              setTerminalOpen(true);
            }
          }}
          onOpenSymbolPicker={() => {
            if (activeFile && !isImageFile(activeFile)) {
              setSymbolPickerOpen(true);
            }
          }}
          onNotifyError={setError}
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
          revealTarget={
            pendingReveal && pendingReveal.path === activeFile
              ? pendingReveal
              : null
          }
          onRetryOpenFile={handleOpenFile}
          mdViewMode={mdViewMode}
          onMdViewModeChange={setMdViewMode}
          onReloadFromDisk={(path) => void reloadTabFromDisk(path)}
          onDismissDiskConflict={dismissTabDiskConflict}
          lspStatuses={lspStatuses}
          onOpenLspSettings={() => {
            setSettingsInitialTab('lsp');
            setSettingsOpen(true);
          }}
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
          onRenameSession={renameSession}
          onClearOtherSessions={clearOtherSessions}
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
          projectRules={projectRules}
          config={config}
          currentModel={currentModel}
          modelGroups={modelGroups}
          modelOptions={modelOptions}
          chatRef={chatRef}
          inputRef={inputRef}
          onSend={() =>
            void send(currentModel, {
              engine: config?.agentEngine,
              multiRole: config?.langGraphMultiRole,
            })
          }
          onStop={stop}
          onPause={() => void pauseRun()}
          onResume={() => void resumeRun()}
          onCancel={() => void cancelRun()}
          onLoadGraphHistory={loadGraphHistory}
          onTimeTravel={(cpId, prompt) => void timeTravel(cpId, prompt)}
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

      {paletteMode ? (
        <QuickOpen
          nodes={nodes}
          commands={paletteCommands}
          initialPrefix={paletteMode === 'commands' ? '> ' : ''}
          onSelect={(path) => handleOpenFile(path)}
          onClose={() => setPaletteMode(null)}
        />
      ) : null}

      {symbolPickerOpen && activeFile && !isImageFile(activeFile) ? (
        <SymbolPicker
          filePath={activeFile}
          languageId={languageFor(activeFile)}
          content={fileContent}
          onJump={(line, column) => editorRef.current?.revealLine(line, column)}
          onClose={() => setSymbolPickerOpen(false)}
        />
      ) : null}

      {settingsOpen && config ? (
        <SettingsModal
          config={config}
          status={providerStatus}
          initialTab={settingsInitialTab}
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

      {windowClosePrompt ? (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!windowCloseSaving) {
              setWindowClosePrompt(null);
              setWindowCloseError('');
              window.electron?.window?.cancelClose?.();
            }
          }}
        >
          <div
            className="modal small"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-title">关闭前保存更改？</div>
            <div className="modal-body">
              <p className="confirm-message">
                以下内容尚未保存，直接关闭将丢失编辑：
              </p>
              <ul className="confirm-file-list">
                {windowClosePrompt.dirtyPaths.slice(0, 6).map((p) => (
                  <li key={p} title={p}>
                    {p}
                  </li>
                ))}
                {windowClosePrompt.dirtyPaths.length > 6 ? (
                  <li className="confirm-file-more">
                    等共 {windowClosePrompt.dirtyPaths.length} 个文件
                  </li>
                ) : null}
                {windowClosePrompt.gitDiffDirty ? (
                  <li>Git Diff 对比编辑器中的未保存修改</li>
                ) : null}
              </ul>
              {windowCloseError ? (
                <div className="modal-error">⚠️ {windowCloseError}</div>
              ) : null}
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="ghost"
                disabled={windowCloseSaving}
                onClick={() => {
                  setWindowClosePrompt(null);
                  setWindowCloseError('');
                  window.electron?.window?.cancelClose?.();
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="ghost"
                disabled={windowCloseSaving}
                onClick={() => {
                  setWindowClosePrompt(null);
                  setWindowCloseError('');
                  window.electron?.window?.confirmClose?.();
                }}
              >
                不保存并关闭
              </button>
              <button
                type="button"
                disabled={windowCloseSaving}
                onClick={() => {
                  if (windowCloseSaving) return;
                  setWindowCloseSaving(true);
                  setWindowCloseError('');
                  void (async () => {
                    try {
                      if (
                        windowClosePrompt.dirtyPaths.length &&
                        backend.workspace.writeFile
                      ) {
                        for (const p of windowClosePrompt.dirtyPaths) {
                          const tab = editorTabsRef.current.find(
                            (t) => t.path === p,
                          );
                          if (
                            !tab ||
                            tab.kind === 'image' ||
                            tab.missingError ||
                            tab.content === tab.savedContent
                          ) {
                            continue;
                          }
                          await backend.workspace.writeFile(tab.path, tab.content);
                          setEditorTabs((prev) =>
                            prev.map((item) =>
                              item.path === tab.path
                                ? {
                                    ...item,
                                    savedContent: tab.content,
                                    diskConflictContent: undefined,
                                  }
                                : item,
                            ),
                          );
                          if (activeFileRef.current === tab.path) {
                            setSavedContentState(tab.content);
                          }
                        }
                      }
                      if (windowClosePrompt.gitDiffDirty) {
                        await gitDiffEditorRef.current?.save();
                      }
                      setWindowClosePrompt(null);
                      window.electron?.window?.confirmClose?.();
                    } catch (err: unknown) {
                      const msg =
                        err instanceof Error ? err.message : String(err);
                      setWindowCloseError(msg || '保存失败，请检查文件权限');
                    } finally {
                      setWindowCloseSaving(false);
                    }
                  })();
                }}
              >
                {windowCloseSaving ? '正在保存…' : '全部保存并关闭'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <ToastHost toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
