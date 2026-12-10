export type SidebarView = 'explorer' | 'search' | 'git';

/** 最左侧 VS Code 风格 Activity Bar：侧栏视图、底部面板入口与设置 */
export function ActivityBar({
  activeView,
  sidebarOpen,
  gitChangeCount,
  terminalOpen,
  browserOpen,
  databaseOpen,
  onSelectView,
  onToggleTerminal,
  onToggleBrowser,
  onToggleDatabase,
  onOpenSettings,
}: {
  activeView: SidebarView;
  sidebarOpen: boolean;
  gitChangeCount: number;
  terminalOpen: boolean;
  browserOpen: boolean;
  databaseOpen: boolean;
  onSelectView: (view: SidebarView) => void;
  onToggleTerminal: () => void;
  onToggleBrowser: () => void;
  onToggleDatabase: () => void;
  onOpenSettings: () => void;
}) {
  const explorerActive = sidebarOpen && activeView === 'explorer';
  const searchActive = sidebarOpen && activeView === 'search';
  const gitActive = sidebarOpen && activeView === 'git';

  return (
    <nav className="activity-bar" aria-label="活动栏">
      <div className="activity-bar-top">
        <button
          type="button"
          className={`activity-btn${explorerActive ? ' active' : ''}`}
          title="资源管理器 (Ctrl+Shift+E)"
          aria-label="资源管理器"
          aria-pressed={explorerActive}
          onClick={() => onSelectView('explorer')}
        >
          <svg
            viewBox="0 0 24 24"
            width="21"
            height="21"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <path d="M14 2v6h6" />
          </svg>
        </button>

        <button
          type="button"
          className={`activity-btn${searchActive ? ' active' : ''}`}
          title="全局搜索 (Ctrl+Shift+F)"
          aria-label="全局搜索"
          aria-pressed={searchActive}
          onClick={() => onSelectView('search')}
        >
          <svg
            viewBox="0 0 24 24"
            width="20"
            height="20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <circle cx="10.5" cy="10.5" r="6.5" />
            <path d="m15.5 15.5 5 5" />
          </svg>
        </button>

        <button
          type="button"
          className={`activity-btn${gitActive ? ' active' : ''}`}
          title="源代码管理 (Ctrl+Shift+G)"
          aria-label="源代码管理"
          aria-pressed={gitActive}
          onClick={() => onSelectView('git')}
        >
          <svg
            viewBox="0 0 24 24"
            width="21"
            height="21"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <circle cx="6" cy="6" r="3" />
            <circle cx="6" cy="18" r="3" />
            <circle cx="18" cy="8" r="3" />
            <path d="M6 9v6" />
            <path d="M18 11a6 6 0 0 1-6 6H9" />
          </svg>
          {gitChangeCount > 0 ? (
            <span className="activity-badge">
              {gitChangeCount > 99 ? '99+' : gitChangeCount}
            </span>
          ) : null}
        </button>

        <div className="activity-bar-divider" aria-hidden="true" />

        <button
          type="button"
          className={`activity-btn${terminalOpen ? ' active' : ''}`}
          title="终端"
          aria-label="终端"
          aria-pressed={terminalOpen}
          onClick={onToggleTerminal}
        >
          <svg
            viewBox="0 0 24 24"
            width="20"
            height="20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <rect x="3" y="4" width="18" height="16" rx="2.5" />
            <path d="m7.5 10 3 2.5-3 2.5" />
            <path d="M12.5 15h4" />
          </svg>
        </button>

        <button
          type="button"
          className={`activity-btn${browserOpen ? ' active' : ''}`}
          title="内置浏览器"
          aria-label="内置浏览器"
          aria-pressed={browserOpen}
          onClick={onToggleBrowser}
        >
          <svg
            viewBox="0 0 24 24"
            width="20"
            height="20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M3 12h18" />
            <path d="M12 3a14 14 0 0 1 0 18" />
            <path d="M12 3a14 14 0 0 0 0 18" />
          </svg>
        </button>

        <button
          type="button"
          className={`activity-btn${databaseOpen ? ' active' : ''}`}
          title="数据库"
          aria-label="数据库"
          aria-pressed={databaseOpen}
          onClick={onToggleDatabase}
        >
          <svg
            viewBox="0 0 24 24"
            width="20"
            height="20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <ellipse cx="12" cy="6" rx="7.5" ry="2.8" />
            <path d="M4.5 6v12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8V6" />
            <path d="M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8" />
          </svg>
        </button>
      </div>

      <div className="activity-bar-bottom">
        <button
          type="button"
          className="activity-btn"
          title="设置 (Ctrl+,)"
          aria-label="设置"
          onClick={onOpenSettings}
        >
          <svg
            viewBox="0 0 24 24"
            width="21"
            height="21"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>
    </nav>
  );
}
