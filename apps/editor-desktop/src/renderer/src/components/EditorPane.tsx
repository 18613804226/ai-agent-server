import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react';
import { BrowserPanel } from './BrowserPanel';
import {
  CodeEditor,
  languageFor,
  type CodeEditorHandle,
  type EditorRevealTarget,
  type EditorStatusInfo,
} from './CodeEditor';
import { DatabasePanel, type DatabaseStatusInfo } from './DatabasePanel';
import { DiffView } from './DiffView';
import { GitDiffEditor, type GitDiffEditorHandle } from './GitDiffEditor';
import { ImageViewer, type ImageViewerStatus } from './ImageViewer';
import { MarkdownPreview } from './MarkdownPreview';
import { ProblemsPanel } from './ProblemsPanel';
import { Terminal } from './Terminal';
import { Welcome } from './Welcome';
import type { ProblemCounts, ProblemItem } from '../lsp/diagnosticsStore';

export type BottomPanelTab = 'terminal' | 'problems';
import {
  changeTitle,
  countDiffLines,
  splitPathParts,
} from '../diff';
import {
  fileIconKind,
  fileIconLabel,
  fileName,
  isBrowserPreviewableFile,
  isImageFile,
  isMarkdownFile,
  languageDisplayName,
} from '../fileIcons';

export type MarkdownViewMode = 'source' | 'split' | 'preview';
import type { FileChange } from '../mode/types';
import type { GitFileDiffContent } from '../../../shared/git';
import { isLspLanguage, type LspServerStatus } from '../../../shared/lsp';
import type { EditorTab } from '../hooks/useAgentRun';

function TabCloseIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="m4 4 8 8m0-8-8 8" />
    </svg>
  );
}

function WelcomeIcon() {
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
      <path d="M8 2.2 9.4 6.6 13.8 8 9.4 9.4 8 13.8 6.6 9.4 2.2 8 6.6 6.6Z" />
    </svg>
  );
}

function BrowserIcon() {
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
      <circle cx="8" cy="8" r="5.5" />
      <path d="M2.5 8h11M8 2.5a8.5 8.5 0 0 1 0 11M8 2.5a8.5 8.5 0 0 0 0 11" />
    </svg>
  );
}

function DatabaseIcon() {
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
      <ellipse cx="8" cy="4.2" rx="5" ry="1.8" />
      <path d="M3 4.2v7.6c0 1 2.2 1.8 5 1.8s5-.8 5-1.8V4.2" />
      <path d="M3 8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8" />
    </svg>
  );
}

/** 中间编辑区：标签栏 + 编辑器/对比/欢迎页 + 终端 + 底部状态栏 */
export function EditorPane({
  editorTabs,
  activeFile,
  activeDiff,
  activeDiffList = [],
  activeGitDiff,
  activeFileGitHead = null,
  gitDiffDirty,
  gitDiffBusy,
  fileContent,
  streamingEditPath,
  tabContextMenu,
  terminalOpen,
  bottomTab = 'terminal',
  onChangeBottomTab,
  problems = [],
  problemCounts = { errors: 0, warnings: 0, total: 0 },
  onOpenProblem,
  onOpenProblemsPanel,
  onOpenSymbolPicker,
  onNotifyError,
  editorRef,
  gitDiffRef,
  onSelectTab,
  onRequestCloseTabs,
  onOpenDemoWorkspace,
  onTabContextMenu,
  onCloseDiff,
  onSelectDiff,
  onOpenFileFromDiff,
  onSelectGitDiffTab,
  onCloseGitDiff,
  onGitDiffDirtyChange,
  onSaveGitDiff,
  onStageGitDiff,
  onUnstageGitDiff,
  onOpenFileFromGitDiff,
  onApplyDiff,
  onRevertDiff,
  onEditorChange,
  onAskAI,
  onCloseTerminal,
  browserUrl,
  browserPreview,
  onCloseBrowser,
  browserTabActive,
  onSelectBrowserTab,
  onOpenBrowser,
  onOpenFileInBrowser,
  onReloadBrowserPreview,
  databaseOpen,
  databaseTabActive,
  onSelectDatabaseTab,
  onCloseDatabase,
  gitBranch = null,
  onOpenGitView,
  onRetryOpenFile,
  revealTarget = null,
  mdViewMode = 'source',
  onMdViewModeChange,
  onReloadFromDisk,
  onDismissDiskConflict,
  lspStatuses = [],
  onOpenLspSettings,
}: {
  editorTabs: EditorTab[];
  activeFile: string;
  activeDiff: FileChange | null;
  activeDiffList?: FileChange[];
  activeGitDiff: GitFileDiffContent | null;
  activeFileGitHead?: string | null;
  gitDiffDirty: boolean;
  gitDiffBusy: boolean;
  fileContent: string;
  streamingEditPath: string | null;
  tabContextMenu: { x: number; y: number; path: string } | null;
  terminalOpen: boolean;
  bottomTab?: BottomPanelTab;
  onChangeBottomTab?: (tab: BottomPanelTab) => void;
  problems?: ProblemItem[];
  problemCounts?: ProblemCounts;
  onOpenProblem?: (path: string, line: number, column: number) => void;
  onOpenProblemsPanel?: () => void;
  onOpenSymbolPicker?: () => void;
  onNotifyError?: (message: string) => void;
  editorRef: RefObject<CodeEditorHandle | null>;
  gitDiffRef: RefObject<GitDiffEditorHandle | null>;
  onSelectTab: (path: string) => void;
  onRequestCloseTabs: (paths: string[]) => void;
  onOpenDemoWorkspace: () => void;
  onTabContextMenu: (menu: { x: number; y: number; path: string } | null) => void;
  onCloseDiff: () => void;
  onSelectDiff?: (change: FileChange) => void;
  onOpenFileFromDiff?: (path: string) => void;
  onSelectGitDiffTab: () => void;
  onCloseGitDiff: () => void;
  onGitDiffDirtyChange: (dirty: boolean) => void;
  onSaveGitDiff: (path: string, content: string) => Promise<void>;
  onStageGitDiff: (gitPath: string) => void;
  onUnstageGitDiff: (gitPath: string, origPath?: string) => void;
  onOpenFileFromGitDiff: (path: string) => void;
  onRevertDiff?: (change: FileChange) => void;
  onEditorChange: (content: string) => void;
  onAskAI: (path: string, selection?: string) => void;
  onCloseTerminal: () => void;
  onApplyDiff: (path: string, content: string) => void;
  browserUrl: string | null;
  browserPreview?: { path: string; html: string } | null;
  onCloseBrowser: () => void;
  browserTabActive: boolean;
  onSelectBrowserTab: () => void;
  onOpenBrowser: (url: string) => void;
  onOpenFileInBrowser?: (path: string) => void;
  onReloadBrowserPreview?: () => void;
  databaseOpen: boolean;
  databaseTabActive: boolean;
  onSelectDatabaseTab: () => void;
  onCloseDatabase: () => void;
  gitBranch?: string | null;
  onOpenGitView?: () => void;
  onRetryOpenFile?: (path: string) => void;
  revealTarget?: EditorRevealTarget | null;
  mdViewMode?: MarkdownViewMode;
  onMdViewModeChange?: (mode: MarkdownViewMode) => void;
  onReloadFromDisk?: (path: string) => void;
  onDismissDiskConflict?: (path: string) => void;
  lspStatuses?: LspServerStatus[];
  onOpenLspSettings?: () => void;
}) {
  const [terminalHeight, setTerminalHeight] = useState(
    () => Number(localStorage.getItem('editor_terminal_height')) || 240,
  );
  const [terminalMounted, setTerminalMounted] = useState(false);

  useEffect(() => {
    if (!terminalOpen) {
      setTerminalMounted(false);
    } else if (bottomTab === 'terminal') {
      setTerminalMounted(true);
    }
  }, [terminalOpen, bottomTab]);
  const [editorStatus, setEditorStatus] = useState<EditorStatusInfo | null>(
    null,
  );
  const [imageStatus, setImageStatus] = useState<ImageViewerStatus | null>(
    null,
  );
  const [dbStatus, setDbStatus] = useState<DatabaseStatusInfo | null>(null);
  const editorMainRef = useRef<HTMLElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const activeTab = editorTabs.find((tab) => tab.path === activeFile);
  const showingFile =
    Boolean(activeFile) &&
    !browserTabActive &&
    !databaseTabActive &&
    !activeDiff &&
    !activeGitDiff &&
    !activeTab?.missingError;
  const isActiveImage =
    showingFile && (activeTab?.kind === 'image' || isImageFile(activeFile));
  const isActiveMarkdown =
    showingFile && !isActiveImage && isMarkdownFile(activeFile);

  const activeDiffTabLabel = (() => {
    if (!activeDiff) return '';
    const { name, dir } = splitPathParts(activeDiff.path);
    const hasDuplicateName =
      activeDiffList.some(
        (item) =>
          item.path !== activeDiff.path && fileName(item.path) === name,
      ) ||
      editorTabs.some(
        (tab) => tab.path !== activeDiff.path && fileName(tab.path) === name,
      );
    if (!hasDuplicateName || !dir) return name;
    const parent = dir.split('/').pop();
    return parent ? `${parent}/${name}` : name;
  })();

  const activeDiffCounts = activeDiff
    ? countDiffLines(activeDiff.before, activeDiff.after, activeDiff.kind)
    : null;

  useEffect(() => {
    if (!activeFile || activeTab?.missingError) setEditorStatus(null);
  }, [activeFile, activeTab?.missingError]);

  // 标签栏支持鼠标滚轮横向滚动（隐藏滚动条时仍可滑动）
  useEffect(() => {
    const el = tabsRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY !== 0) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  /** 拖拽调整终端高度 */
  const startTerminalResize = (e: ReactMouseEvent) => {
    e.preventDefault();
    const resizerEl = e.currentTarget as HTMLElement;
    const termEl = editorMainRef.current?.querySelector<HTMLElement>('.terminal');
    const startY = e.clientY;
    const startHeight = terminalHeight;
    let latestHeight = startHeight;
    let rafId = 0;

    document.body.classList.add('is-resizing-y');
    resizerEl.classList.add('dragging');

    const applyHeight = () => {
      rafId = 0;
      if (termEl) termEl.style.height = `${latestHeight}px`;
    };

    const onMove = (ev: MouseEvent) => {
      const delta = startY - ev.clientY;
      latestHeight = Math.round(
        Math.min(520, Math.max(120, startHeight + delta)),
      );
      if (!rafId) {
        rafId = requestAnimationFrame(applyHeight);
      }
    };

    const onUp = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (termEl) termEl.style.height = `${latestHeight}px`;
      document.body.classList.remove('is-resizing-y');
      resizerEl.classList.remove('dragging');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      setTerminalHeight(latestHeight);
      localStorage.setItem('editor_terminal_height', String(latestHeight));
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  return (
    <main ref={editorMainRef} className="editor">
      <div className="editor-tabbar">
        <div
          className="editor-tabs"
          role="tablist"
          aria-label="打开的文件"
          ref={tabsRef}
        >
          {editorTabs.map((tab) => {
            const isActive =
              !browserTabActive &&
              !databaseTabActive &&
              !activeDiff &&
              !activeGitDiff &&
              activeFile === tab.path;
            const isDirty = tab.content !== tab.savedContent;
            return (
              <div
                key={tab.path}
                className={`editor-tab-item closable${isActive ? ' active' : ''}${isDirty ? ' dirty' : ''}`}
                role="presentation"
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    onRequestCloseTabs([tab.path]);
                  }
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  onTabContextMenu({
                    x: Math.min(event.clientX, window.innerWidth - 180),
                    y: Math.min(event.clientY, window.innerHeight - 150),
                    path: tab.path,
                  });
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className="editor-tab-button"
                  title={tab.path}
                  onClick={() => onSelectTab(tab.path)}
                >
                  <span
                    className={`editor-file-icon editor-file-icon-${fileIconKind(
                      tab.path,
                    )}`}
                    aria-hidden="true"
                  >
                    {fileIconLabel(tab.path)}
                  </span>
                  <span className="editor-tab-label">
                    {fileName(tab.path)}
                  </span>
                </button>
                <span className="editor-tab-end">
                  {isDirty ? (
                    <span className="editor-tab-dirty" aria-label="未保存" />
                  ) : null}
                  <button
                    type="button"
                    className="editor-tab-close"
                    title={`关闭 ${fileName(tab.path)}`}
                    aria-label={`关闭 ${tab.path}`}
                    onClick={() => onRequestCloseTabs([tab.path])}
                  >
                    <TabCloseIcon />
                  </button>
                </span>
              </div>
            );
          })}
          {activeDiff && !browserTabActive && !databaseTabActive ? (
            <div
              className="editor-tab-item closable active"
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                  onCloseDiff();
                }
              }}
            >
              <span className="editor-tab-button" title={activeDiff.path}>
                <span
                  className={`editor-file-icon editor-file-icon-${fileIconKind(
                    activeDiff.path,
                  )}`}
                  aria-hidden="true"
                >
                  {fileIconLabel(activeDiff.path)}
                </span>
                <span className="editor-tab-label diff-preview-label">
                  diff: {activeDiffTabLabel}
                </span>
              </span>
              <span className="editor-tab-end">
                <button
                  type="button"
                  className="editor-tab-close"
                  title="关闭对比"
                  aria-label="关闭对比"
                  onClick={onCloseDiff}
                >
                  <TabCloseIcon />
                </button>
              </span>
            </div>
          ) : null}
          {activeGitDiff ? (
            <div
              className={`editor-tab-item closable${
                !browserTabActive && !databaseTabActive && !activeDiff
                  ? ' active'
                  : ''
              }${gitDiffDirty ? ' dirty' : ''}`}
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                  onCloseGitDiff();
                }
              }}
            >
              <button
                type="button"
                className="editor-tab-button"
                title={activeGitDiff.gitPath}
                onClick={onSelectGitDiffTab}
              >
                <span
                  className={`editor-file-icon editor-file-icon-${fileIconKind(
                    activeGitDiff.path,
                  )}`}
                  aria-hidden="true"
                >
                  {fileIconLabel(activeGitDiff.path)}
                </span>
                <span className="editor-tab-label">
                  {fileName(activeGitDiff.path)} (
                  {activeGitDiff.scope === 'staged'
                    ? '暂存区'
                    : activeGitDiff.scope === 'conflicted'
                      ? '冲突'
                      : activeGitDiff.scope === 'commit'
                        ? activeGitDiff.commitHash?.slice(0, 7) ?? '提交'
                        : '工作区'}
                  )
                </span>
              </button>
              <span className="editor-tab-end">
                {gitDiffDirty ? (
                  <span className="editor-tab-dirty" aria-label="未保存" />
                ) : null}
                <button
                  type="button"
                  className="editor-tab-close"
                  title="关闭 Git 对比"
                  aria-label="关闭 Git 对比"
                  onClick={onCloseGitDiff}
                >
                  <TabCloseIcon />
                </button>
              </span>
            </div>
          ) : null}
          {browserUrl ? (
            <div
              className={`editor-tab-item closable${
                browserTabActive ? ' active' : ''
              }`}
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                  onCloseBrowser();
                }
              }}
            >
              <button
                type="button"
                className="editor-tab-button"
                onClick={onSelectBrowserTab}
              >
                <span className="editor-tab-kind-icon">
                  <BrowserIcon />
                </span>
                <span className="editor-tab-label">浏览器</span>
              </button>
              <span className="editor-tab-end">
                <button
                  type="button"
                  className="editor-tab-close"
                  title="关闭浏览器"
                  aria-label="关闭浏览器"
                  onClick={onCloseBrowser}
                >
                  <TabCloseIcon />
                </button>
              </span>
            </div>
          ) : null}
          {databaseOpen ? (
            <div
              className={`editor-tab-item closable${databaseTabActive ? ' active' : ''}`}
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                  onCloseDatabase();
                }
              }}
            >
              <button
                type="button"
                className="editor-tab-button"
                onClick={onSelectDatabaseTab}
              >
                <span className="editor-tab-kind-icon">
                  <DatabaseIcon />
                </span>
                <span className="editor-tab-label">数据库</span>
              </button>
              <span className="editor-tab-end">
                <button
                  type="button"
                  className="editor-tab-close"
                  title="关闭数据库"
                  aria-label="关闭数据库"
                  onClick={onCloseDatabase}
                >
                  <TabCloseIcon />
                </button>
              </span>
            </div>
          ) : null}
          {!editorTabs.length &&
          !activeDiff &&
          !activeGitDiff &&
          !browserUrl &&
          !databaseOpen ? (
            <div className="editor-tab-item active">
              <span className="editor-tab-button">
                <span className="editor-tab-kind-icon">
                  <WelcomeIcon />
                </span>
                <span className="editor-tab-label">欢迎</span>
              </span>
            </div>
          ) : null}
        </div>
        {isActiveMarkdown && onMdViewModeChange ? (
          <div className="editor-tabbar-actions">
            <div
              className="md-mode-switch"
              role="group"
              aria-label="Markdown 视图模式"
            >
              {(
                [
                  ['source', '源码'],
                  ['split', '分屏'],
                  ['preview', '预览'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  className={`md-mode-btn${mdViewMode === mode ? ' active' : ''}`}
                  onClick={() => onMdViewModeChange(mode)}
                  title={`切换到${label}模式 (Ctrl+Shift+V)`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {tabContextMenu ? (
          <div
            className="context-menu editor-tab-context-menu"
            style={{ left: tabContextMenu.x, top: tabContextMenu.y }}
            onMouseDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
          >
            {onOpenFileInBrowser &&
            isBrowserPreviewableFile(tabContextMenu.path) ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const targetPath = tabContextMenu.path;
                    onTabContextMenu(null);
                    onOpenFileInBrowser(targetPath);
                  }}
                >
                  在内置浏览器中打开
                </button>
                <div className="context-menu-separator" />
              </>
            ) : null}
            <button
              type="button"
              onClick={() => {
                onTabContextMenu(null);
                onRequestCloseTabs([tabContextMenu.path]);
              }}
            >
              关闭当前
            </button>
            <button
              type="button"
              onClick={() => {
                onTabContextMenu(null);
                onRequestCloseTabs(editorTabs.map((tab) => tab.path));
              }}
            >
              关闭所有
            </button>
            <div className="context-menu-separator" />
            <button
              type="button"
              disabled={
                !editorTabs.some(
                  (tab) => tab.content === tab.savedContent,
                )
              }
              onClick={() => {
                onTabContextMenu(null);
                onRequestCloseTabs(
                  editorTabs
                    .filter((tab) => tab.content === tab.savedContent)
                    .map((tab) => tab.path),
                );
              }}
            >
              关闭已保存
            </button>
          </div>
        ) : null}
      </div>
      <div className="editor-content">
        {databaseOpen && databaseTabActive ? (
          <DatabasePanel onStatusChange={setDbStatus} />
        ) : browserUrl && browserTabActive ? (
          <BrowserPanel
            initialUrl={browserUrl}
            preview={browserPreview}
            onReloadPreview={onReloadBrowserPreview}
            onClose={onCloseBrowser}
          />
        ) : (
          <>
            {streamingEditPath ? (
              <div className="streaming-banner">
                <span className="streaming-dot" />
                AI 正在编辑 {streamingEditPath}…
              </div>
            ) : null}
            {activeDiff ? (
              <DiffView
                change={activeDiff}
                changesList={activeDiffList}
                onSelectChange={onSelectDiff}
                onApply={(content) => onApplyDiff?.(activeDiff.path, content)}
                onRevert={onRevertDiff}
                onOpenFile={onOpenFileFromDiff}
              />
            ) : activeGitDiff ? (
              <GitDiffEditor
                key={`${activeGitDiff.scope}:${activeGitDiff.commitHash ?? ''}:${activeGitDiff.gitPath}`}
                ref={gitDiffRef}
                diff={activeGitDiff}
                busy={gitDiffBusy}
                onDirtyChange={onGitDiffDirtyChange}
                onSave={onSaveGitDiff}
                onStage={onStageGitDiff}
                onUnstage={onUnstageGitDiff}
                onOpenFile={onOpenFileFromGitDiff}
              />
            ) : activeFile && activeTab?.missingError ? (
              <div className="editor-missing">
                <svg
                  className="editor-missing-icon"
                  viewBox="0 0 24 24"
                  width="32"
                  height="32"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <path d="M14 2v6h6" />
                  <path d="m9.5 12.5 5 5M14.5 12.5l-5 5" />
                </svg>
                <div className="editor-missing-title">文件不存在或已被移动</div>
                <div className="editor-missing-path">{activeFile}</div>
                <div className="editor-missing-desc">
                  {activeTab.missingError}
                </div>
                <div className="editor-missing-actions">
                  {onRetryOpenFile ? (
                    <button
                      type="button"
                      className="editor-missing-btn primary"
                      onClick={() => onRetryOpenFile(activeFile)}
                    >
                      重试
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="editor-missing-btn"
                    onClick={() => onRequestCloseTabs([activeFile])}
                  >
                    关闭标签
                  </button>
                </div>
              </div>
            ) : activeFile ? (
              <>
                {activeTab?.diskConflictContent !== undefined && !isActiveImage ? (
                  <div className="disk-conflict-banner" role="alert">
                    <span className="disk-conflict-text">
                      文件已在外部被修改，当前标签页有未保存内容。
                    </span>
                    <div className="disk-conflict-actions">
                      <button
                        type="button"
                        className="disk-conflict-btn primary"
                        onClick={() => onReloadFromDisk?.(activeFile)}
                      >
                        重新加载磁盘内容
                      </button>
                      <button
                        type="button"
                        className="disk-conflict-btn"
                        onClick={() => onDismissDiskConflict?.(activeFile)}
                      >
                        保留当前编辑
                      </button>
                    </div>
                  </div>
                ) : null}
                {isActiveImage ? (
                  activeTab?.imageUrl ? (
                    <ImageViewer
                      path={activeFile}
                      dataUrl={activeTab.imageUrl}
                      sizeBytes={activeTab.imageSizeBytes}
                      mime={activeTab.imageMime}
                      onStatusChange={setImageStatus}
                    />
                  ) : (
                    <div className="editor-missing">
                      <div className="editor-missing-title">
                        正在加载图片或图片暂不可用
                      </div>
                      <div className="editor-missing-path">{activeFile}</div>
                      <div className="editor-missing-actions">
                        {onRetryOpenFile ? (
                          <button
                            type="button"
                            className="editor-missing-btn primary"
                            onClick={() => onRetryOpenFile(activeFile)}
                          >
                            重新加载
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="editor-missing-btn"
                          onClick={() => onRequestCloseTabs([activeFile])}
                        >
                          关闭标签
                        </button>
                      </div>
                    </div>
                  )
                ) : isActiveMarkdown && mdViewMode === 'preview' ? (
                  <MarkdownPreview content={fileContent} />
                ) : isActiveMarkdown && mdViewMode === 'split' ? (
                  <div className="md-split">
                    <div className="md-split-pane md-split-editor">
                      <CodeEditor
                        ref={editorRef}
                        path={activeFile}
                        value={fileContent}
                        gitHeadContent={activeFileGitHead}
                        revealTarget={revealTarget}
                        onChange={onEditorChange}
                        onAskAI={onAskAI}
                        onOpenInBrowser={onOpenFileInBrowser}
                        onStatusChange={setEditorStatus}
                        onOpenSymbolPicker={onOpenSymbolPicker}
                        onNotifyError={onNotifyError}
                      />
                    </div>
                    <div className="md-split-pane md-split-preview">
                      <MarkdownPreview content={fileContent} />
                    </div>
                  </div>
                ) : (
                  <CodeEditor
                    ref={editorRef}
                    path={activeFile}
                    value={fileContent}
                    gitHeadContent={activeFileGitHead}
                    revealTarget={revealTarget}
                    onChange={onEditorChange}
                    onAskAI={onAskAI}
                    onOpenInBrowser={onOpenFileInBrowser}
                    onStatusChange={setEditorStatus}
                    onOpenSymbolPicker={onOpenSymbolPicker}
                    onNotifyError={onNotifyError}
                  />
                )}
              </>
            ) : (
              <Welcome onOpenDemo={onOpenDemoWorkspace} />
            )}
          </>
        )}
      </div>
      {terminalOpen ? (
        <>
          <div
            className="terminal-resize"
            onMouseDown={startTerminalResize}
            title="拖拽调整底部面板高度"
          />
          <section className="bottom-panel" aria-label="底部面板">
            <div className="bottom-panel-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={bottomTab === 'terminal'}
                className={`bottom-panel-tab${bottomTab === 'terminal' ? ' active' : ''}`}
                onClick={() => onChangeBottomTab?.('terminal')}
              >
                终端
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={bottomTab === 'problems'}
                className={`bottom-panel-tab${bottomTab === 'problems' ? ' active' : ''}`}
                onClick={() => onChangeBottomTab?.('problems')}
              >
                <span>问题</span>
                {problemCounts.total > 0 ? (
                  <span
                    className={`bottom-panel-badge${
                      problemCounts.errors > 0
                        ? ' has-errors'
                        : problemCounts.warnings > 0
                          ? ' has-warnings'
                          : ''
                    }`}
                  >
                    {problemCounts.total}
                  </span>
                ) : null}
              </button>
              <button
                type="button"
                className="bottom-panel-close"
                title="关闭底部面板"
                aria-label="关闭底部面板"
                onClick={onCloseTerminal}
              >
                <TabCloseIcon />
              </button>
            </div>
            {terminalMounted ? (
              <div
                className="bottom-panel-terminal-host"
                style={{ display: bottomTab === 'terminal' ? 'flex' : 'none' }}
              >
                <Terminal
                  onClose={onCloseTerminal}
                  height={terminalHeight}
                  onOpenBrowser={onOpenBrowser}
                />
              </div>
            ) : null}
            {bottomTab === 'problems' ? (
              <ProblemsPanel
                items={problems}
                counts={problemCounts}
                height={terminalHeight}
                onOpenProblem={(path, line, col) =>
                  onOpenProblem?.(path, line, col)
                }
              />
            ) : null}
          </section>
        </>
      ) : null}
      <footer className="editor-statusbar" aria-label="编辑器状态栏">
        <div className="editor-statusbar-left">
          <button
            type="button"
            className={`editor-statusbar-btn statusbar-problems-btn${
              problemCounts.errors > 0
                ? ' has-errors'
                : problemCounts.warnings > 0
                  ? ' has-warnings'
                  : ''
            }`}
            title="打开问题面板 (Ctrl+Shift+M)"
            onClick={onOpenProblemsPanel}
          >
            <span className="statusbar-prob-item">
              <svg
                viewBox="0 0 16 16"
                width="12"
                height="12"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                aria-hidden="true"
              >
                <circle cx="8" cy="8" r="6" />
                <path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" strokeLinecap="round" />
              </svg>
              <span>{problemCounts.errors}</span>
            </span>
            <span className="statusbar-prob-item">
              <svg
                viewBox="0 0 16 16"
                width="12"
                height="12"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M8 2.4 13.8 13.2H2.2z" />
                <path d="M8 6.3v3.2M8 11.4v.2" strokeLinecap="round" />
              </svg>
              <span>{problemCounts.warnings}</span>
            </span>
          </button>
          {gitBranch ? (
            <button
              type="button"
              className="editor-statusbar-btn"
              title="打开源代码管理"
              onClick={onOpenGitView}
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
                <circle cx="4.5" cy="3.5" r="1.5" />
                <circle cx="4.5" cy="12.5" r="1.5" />
                <circle cx="11.5" cy="5.5" r="1.5" />
                <path d="M4.5 5v6M11.5 7A4 4 0 0 1 7.5 11H6" />
              </svg>
              <span>{gitBranch}</span>
            </button>
          ) : null}
        </div>
        <div className="editor-statusbar-right">
          {isActiveImage && imageStatus ? (
            <>
              <span className="editor-statusbar-item">
                {imageStatus.width} × {imageStatus.height}
              </span>
              <span className="editor-statusbar-item">
                {imageStatus.fitMode
                  ? '适应窗口'
                  : `${Math.round(imageStatus.zoom * 100)}%`}
              </span>
              {imageStatus.mime ? (
                <span className="editor-statusbar-item">
                  {imageStatus.mime.replace('image/', '').toUpperCase()}
                </span>
              ) : null}
            </>
          ) : isActiveMarkdown && mdViewMode === 'preview' ? (
            <>
              <span className="editor-statusbar-item">UTF-8</span>
              <span className="editor-statusbar-item">Markdown</span>
              <span className="editor-statusbar-item">预览</span>
            </>
          ) : activeFile &&
            !activeTab?.missingError &&
            !activeDiff &&
            !activeGitDiff &&
            !browserTabActive &&
            !databaseTabActive &&
            !isActiveImage &&
            editorStatus ? (
            <>
              <span className="editor-statusbar-item">
                行 {editorStatus.line}, 列 {editorStatus.column}
              </span>
              <span className="editor-statusbar-item">UTF-8</span>
              <span className="editor-statusbar-item">
                {languageDisplayName(editorStatus.language)}
              </span>
              {isLspLanguage(editorStatus.language)
                ? (() => {
                    const st = lspStatuses.find(
                      (s) => s.languageId === editorStatus.language,
                    );
                    const stateText =
                      st?.state === 'running'
                        ? 'LSP: 就绪'
                        : st?.state === 'starting'
                          ? 'LSP: 启动中…'
                          : st?.state === 'error'
                            ? 'LSP: 异常'
                            : st?.state === 'stopped'
                              ? st.command
                                ? 'LSP: 待命'
                                : 'LSP: 已停用'
                              : 'LSP: 未安装';
                    const titleText =
                      st?.error ||
                      (st?.state === 'unavailable'
                        ? `${st.name} 未安装（点击查看安装说明：${st.installHint}）`
                        : `${st?.name ?? '语言服务'} · 点击管理`);
                    return (
                      <button
                        type="button"
                        className={`editor-statusbar-btn lsp-status-btn state-${st?.state ?? 'unavailable'}`}
                        title={titleText}
                        onClick={() => onOpenLspSettings?.()}
                      >
                        {stateText}
                      </button>
                    );
                  })()
                : null}
              <span className="editor-statusbar-item">
                {editorStatus.insertSpaces
                  ? `空格: ${editorStatus.tabSize}`
                  : `Tab: ${editorStatus.tabSize}`}
              </span>
            </>
          ) : activeDiff &&
            !browserTabActive &&
            !databaseTabActive &&
            activeDiffCounts ? (
            <>
              <span className="editor-statusbar-item diff-stat-status">
                <span className="changes-added">+{activeDiffCounts.added}</span>{' '}
                <span className="changes-deleted">
                  -{activeDiffCounts.deleted}
                </span>
              </span>
              <span className="editor-statusbar-item">UTF-8</span>
              <span className="editor-statusbar-item">
                {languageDisplayName(languageFor(activeDiff.path))}
              </span>
              <span className="editor-statusbar-item">
                {changeTitle(activeDiff.kind)}
              </span>
            </>
          ) : activeGitDiff &&
            !browserTabActive &&
            !databaseTabActive &&
            !activeDiff ? (
            <>
              <span className="editor-statusbar-item">UTF-8</span>
              <span className="editor-statusbar-item">
                {languageDisplayName(languageFor(activeGitDiff.path))}
              </span>
              <span className="editor-statusbar-item">Git Diff</span>
            </>
          ) : databaseTabActive && dbStatus ? (
            <>
              {dbStatus.copyNotice ? (
                <span className="editor-statusbar-item db-status-notice">
                  {dbStatus.copyNotice}
                </span>
              ) : null}
              <span className="editor-statusbar-item">{dbStatus.summary}</span>
              {dbStatus.hasRows ? (
                <>
                  <button
                    type="button"
                    className="editor-statusbar-btn"
                    onClick={() => dbStatus.onCopyTable?.()}
                    title="复制当前结果表（制表符分隔，可直接粘贴到表格）"
                  >
                    复制
                  </button>
                  <button
                    type="button"
                    className="editor-statusbar-btn"
                    onClick={() => dbStatus.onExportCsv?.()}
                    title="导出当前结果表为 CSV 文件"
                  >
                    导出 CSV
                  </button>
                </>
              ) : null}
            </>
          ) : null}
        </div>
      </footer>
    </main>
  );
}
