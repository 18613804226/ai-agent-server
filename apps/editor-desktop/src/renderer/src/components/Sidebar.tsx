import { useEffect, useRef, useState } from 'react';
import { FileTree, FolderIcon } from './FileTree';
import { GitPanel } from './git';
import { SearchPanel } from './SearchPanel';
import type { SidebarView } from './ActivityBar';
import type { WorkspaceNode, WorkspaceRootInfo } from '../mode/types';
import type {
  GitChangeEntry,
  GitCommitFile,
  GitDiffScope,
  GitStatusResult,
} from '../../../shared/git';

/** 左侧工作区栏：根据 Activity Bar 视图切换资源管理器或源代码管理 */
export function Sidebar({
  view,
  workspaceRoot,
  roots,
  nodes,
  activeFile,
  onOpenFolder,
  onRefresh,
  onClearWorkspace,
  onOpenFile,
  onOpenFileInBrowser,
  onRemoveRoot,
  onAskAI,
  onFileDeleted,
  onError,
  gitStatus,
  gitLoading,
  gitBusy,
  activeGitDiffKey,
  onRefreshGit,
  onOpenGitDiff,
  onOpenCommitDiff,
  onWorktreeChanged,
  onAfterGitMutation,
  searchFocusToken,
  searchInitialQuery,
  searchOpenReplaceToken,
  onOpenMatch,
  onSearchFilesModified,
}: {
  view: SidebarView;
  workspaceRoot: string;
  roots: WorkspaceRootInfo[];
  nodes: WorkspaceNode[];
  activeFile: string;
  onOpenFolder: () => void;
  onRefresh: () => void;
  onClearWorkspace: () => void;
  onOpenFile: (path: string) => void;
  onOpenFileInBrowser?: (path: string) => void;
  onRemoveRoot: (name: string) => void;
  onAskAI: (path: string, selection?: string) => void;
  onFileDeleted: (path: string) => void;
  onError: (msg: string) => void;
  gitStatus: GitStatusResult | null;
  gitLoading: boolean;
  gitBusy: boolean;
  activeGitDiffKey: string | null;
  onRefreshGit: () => Promise<GitStatusResult | null>;
  onOpenGitDiff: (entry: GitChangeEntry, scope: GitDiffScope) => void;
  onOpenCommitDiff: (hash: string, file: GitCommitFile) => void;
  onWorktreeChanged: (paths?: string[]) => Promise<void>;
  onAfterGitMutation: () => Promise<void>;
  searchFocusToken: number;
  searchInitialQuery?: string;
  searchOpenReplaceToken: number;
  onOpenMatch: (
    path: string,
    line: number,
    column: number,
    length: number,
  ) => void;
  onSearchFilesModified: (paths: string[]) => Promise<void>;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (
        menuWrapRef.current &&
        !menuWrapRef.current.contains(e.target as Node)
      ) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  return (
    <aside
      className={`sidebar${
        view === 'git'
          ? ' sidebar-git'
          : view === 'search'
            ? ' sidebar-search'
            : ''
      }`}
    >
      {view === 'explorer' ? (
        <>
          <div className="sidebar-root">
            <span className="sidebar-root-name" title={workspaceRoot}>
              <FolderIcon />
              {roots.length ? `${roots.length} 个文件夹` : '未选择工作区'}
            </span>
            <div className="sidebar-root-actions">
              <button
                type="button"
                className="icon-btn"
                title="添加文件夹"
                aria-label="添加文件夹"
                onClick={onOpenFolder}
              >
                <svg
                  viewBox="0 0 16 16"
                  width="18"
                  height="18"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <path d="M1.5 4.5A1.5 1.5 0 0 1 3 3h3l1.5 1.5H13A1.5 1.5 0 0 1 14.5 6v5.5A1.5 1.5 0 0 1 13 13H3a1.5 1.5 0 0 1-1.5-1.5z" />
                  <path d="M8 7.5v3M6.5 9h3" />
                </svg>
              </button>
              <button
                type="button"
                className="icon-btn"
                title="刷新目录"
                aria-label="刷新目录"
                onClick={onRefresh}
              >
                <svg
                  viewBox="0 0 16 16"
                  width="18"
                  height="18"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <path d="M13.5 3.5a6 6 0 1 0 1.7 4.3" />
                  <path d="M14.5 2.5v3h-3" />
                </svg>
              </button>
              {roots.length ? (
                <div className="sidebar-more-wrap" ref={menuWrapRef}>
                  <button
                    type="button"
                    className="icon-btn"
                    title="更多操作"
                    aria-label="更多操作"
                    aria-expanded={menuOpen}
                    onClick={() => setMenuOpen((v) => !v)}
                  >
                    <svg
                      viewBox="0 0 16 16"
                      width="18"
                      height="18"
                      fill="currentColor"
                      aria-hidden
                    >
                      <circle cx="3.5" cy="8" r="1.2" />
                      <circle cx="8" cy="8" r="1.2" />
                      <circle cx="12.5" cy="8" r="1.2" />
                    </svg>
                  </button>
                  {menuOpen ? (
                    <div className="sidebar-more-menu" role="menu">
                      <button
                        type="button"
                        role="menuitem"
                        className="danger"
                        onClick={() => {
                          setMenuOpen(false);
                          setConfirmClear(true);
                        }}
                      >
                        清空工作区
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
          <FileTree
            nodes={nodes}
            activePath={activeFile}
            gitEntries={gitStatus?.available ? gitStatus.entries : []}
            onOpen={onOpenFile}
            onOpenInBrowser={onOpenFileInBrowser}
            onOpenFolder={onOpenFolder}
            onOpenGitDiff={onOpenGitDiff}
            onRemoveRoot={onRemoveRoot}
            onAskAI={onAskAI}
            onRefresh={onRefresh}
            onDeleted={onFileDeleted}
            onError={onError}
          />
          {confirmClear ? (
            <div
              className="modal-backdrop"
              onClick={() => setConfirmClear(false)}
            >
              <div
                className="modal small"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="modal-title">清空工作区</div>
                <div className="modal-body">
                  <p className="confirm-message">
                    确定清空当前工作区？不会删除磁盘上的文件，仅从工作区列表中移除所有文件夹。
                  </p>
                </div>
                <div className="modal-actions">
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => setConfirmClear(false)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="danger-btn"
                    onClick={() => {
                      setConfirmClear(false);
                      onClearWorkspace();
                    }}
                  >
                    清空
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </>
      ) : view === 'search' ? (
        <SearchPanel
          enabled={roots.length > 0}
          nodes={nodes}
          focusToken={searchFocusToken}
          initialQuery={searchInitialQuery}
          openReplaceToken={searchOpenReplaceToken}
          onOpenMatch={onOpenMatch}
          onFilesModified={onSearchFilesModified}
        />
      ) : (
        <GitPanel
          enabled={roots.length > 0}
          status={gitStatus}
          loading={gitLoading}
          busy={gitBusy}
          activeDiffKey={activeGitDiffKey}
          onRefresh={onRefreshGit}
          onOpenDiff={onOpenGitDiff}
          onOpenCommitDiff={onOpenCommitDiff}
          onOpenFile={onOpenFile}
          onWorktreeChanged={onWorktreeChanged}
          onAfterMutation={onAfterGitMutation}
        />
      )}
    </aside>
  );
}
