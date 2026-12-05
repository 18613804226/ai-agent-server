import {
  useEffect,
  useMemo,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import type { WorkspaceNode } from '../mode/types';
import {
  fileIconKind,
  fileIconLabel,
  isBrowserPreviewableFile,
} from '../fileIcons';
import type {
  GitChangeEntry,
  GitChangeKind,
  GitDiffScope,
} from '../../../shared/git';

const GIT_PRIORITY: Record<GitChangeKind, number> = {
  conflicted: 6,
  deleted: 5,
  modified: 4,
  renamed: 3,
  added: 2,
  untracked: 1,
};

const GIT_BADGE: Record<GitChangeKind, string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  untracked: 'U',
  conflicted: '!',
};

function primaryKindOf(entry: GitChangeEntry): GitChangeKind {
  if (entry.conflicted) return 'conflicted';
  return entry.worktreeKind ?? entry.stagedKind ?? entry.kind;
}

interface Props {
  nodes: WorkspaceNode[];
  activePath: string;
  gitEntries?: GitChangeEntry[];
  onOpen: (path: string) => void;
  onOpenInBrowser?: (path: string) => void;
  onOpenFolder?: () => void;
  onOpenGitDiff?: (entry: GitChangeEntry, scope: GitDiffScope) => void;
  /** 顶层文件夹的移除回调（多根工作区） */
  onRemoveRoot?: (name: string) => void;
  /** 右键「问 AI」 */
  onAskAI?: (path: string) => void;
  /** 文件结构变化后刷新目录树 */
  onRefresh?: () => void;
  /** 删除后通知宿主清理当前打开文件 */
  onDeleted?: (path: string) => void;
  onError?: (message: string) => void;
}

type DialogState =
  | { kind: 'newFile' | 'newFolder'; dirPath: string }
  | { kind: 'rename'; node: WorkspaceNode }
  | { kind: 'delete'; node: WorkspaceNode }
  | null;

const Chevron = ({ open }: { open: boolean }) => (
  <svg
    className={`chevron ${open ? 'open' : ''}`}
    viewBox="0 0 16 16"
    width="12"
    height="12"
    aria-hidden
  >
    <path
      d="M6 4l4 4-4 4"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const FolderIcon = () => (
  <svg className="file-icon folder" viewBox="0 0 16 16" width="14" height="14" aria-hidden>
    <path
      d="M1.5 4.5A1.5 1.5 0 0 1 3 3h3l1.5 1.5H13A1.5 1.5 0 0 1 14.5 6v5.5A1.5 1.5 0 0 1 13 13H3a1.5 1.5 0 0 1-1.5-1.5z"
      fill="currentColor"
    />
  </svg>
);

const FileIcon = () => (
  <svg className="file-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden>
    <path d="M4 1.5h5L12.5 5v9.5H4z" fill="none" stroke="currentColor" strokeWidth="1.2" />
    <path d="M9 1.5V5h3.5" fill="none" stroke="currentColor" strokeWidth="1.2" />
  </svg>
);

function sortNodes(nodes: WorkspaceNode[]): WorkspaceNode[] {
  return [...nodes].sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN');
  });
}

const parentOf = (path: string) =>
  path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';

const joinPath = (dir: string, name: string) =>
  dir ? `${dir}/${name}` : name;

function PromptDialog({
  title,
  initial,
  placeholder,
  onSubmit,
  onClose,
}: {
  title: string;
  initial: string;
  placeholder?: string;
  onSubmit: (value: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal small" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">{title}</div>
        <div className="modal-body">
          <input
            autoFocus
            className="dialog-input"
            value={value}
            placeholder={placeholder}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onSubmit(value);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
          />
        </div>
        <div className="modal-actions">
          <button className="ghost" onClick={onClose}>
            取消
          </button>
          <button onClick={() => onSubmit(value)}>确定</button>
        </div>
      </div>
    </div>
  );
}

function ConfirmDialog({
  title,
  message,
  onConfirm,
  onClose,
}: {
  title: string;
  message: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal small" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">{title}</div>
        <div className="modal-body">
          <p className="confirm-message">{message}</p>
        </div>
        <div className="modal-actions">
          <button className="ghost" onClick={onClose}>
            取消
          </button>
          <button className="danger-btn" onClick={onConfirm}>
            删除
          </button>
        </div>
      </div>
    </div>
  );
}

interface LevelProps extends Props {
  depth: number;
  expanded: Set<string>;
  fileKindMap: Map<string, GitChangeKind>;
  dirKindMap: Map<string, GitChangeKind>;
  toggle: (path: string) => void;
  onContextMenu: (
    event: ReactMouseEvent,
    node: WorkspaceNode,
    isRoot: boolean,
  ) => void;
}

function TreeLevel({
  nodes,
  depth,
  expanded,
  fileKindMap,
  dirKindMap,
  toggle,
  activePath,
  onOpen,
  onRemoveRoot,
  onContextMenu,
}: LevelProps) {
  return (
    <ul className="tree" role={depth === 0 ? 'tree' : 'group'}>
      {sortNodes(nodes).map((node) => {
        const isDir = node.type === 'dir';
        const open = expanded.has(node.path);
        const gitKind = isDir
          ? dirKindMap.get(node.path)
          : fileKindMap.get(node.path);

        return (
          <li
            key={node.path}
            role="treeitem"
            aria-expanded={isDir ? open : undefined}
            className={depth === 0 ? 'tree-root-item' : undefined}
          >
            <div className="tree-row-wrap">
              <button
                className={`tree-row ${isDir ? 'dir' : 'file'} ${
                  activePath === node.path ? 'active' : ''
                }`}
                style={{
                  paddingLeft: 8 + depth * 14,
                  paddingRight: depth === 0 && onRemoveRoot ? 28 : undefined,
                }}
                onClick={() => (isDir ? toggle(node.path) : onOpen(node.path))}
                onContextMenu={(e) => onContextMenu(e, node, depth === 0)}
                title={node.path}
              >
                {isDir ? (
                  <span className="tree-chevron-wrap">
                    <Chevron open={open} />
                  </span>
                ) : (
                  <span className="chevron-spacer" />
                )}
                {isDir ? (
                  <FolderIcon />
                ) : fileIconKind(node.path) !== 'default' ? (
                  <span
                    className={`editor-file-icon editor-file-icon-${fileIconKind(
                      node.path,
                    )}`}
                    aria-hidden="true"
                  >
                    {fileIconLabel(node.path)}
                  </span>
                ) : (
                  <FileIcon />
                )}
                <span
                  className={`tree-name${
                    gitKind
                      ? isDir
                        ? ` tree-git-dir-${gitKind}`
                        : ` tree-git-${gitKind}`
                      : ''
                  }`}
                >
                  {node.name}
                </span>
                {gitKind ? (
                  isDir ? (
                    <span
                      className={`tree-git-dot git-dot-${gitKind}`}
                      aria-hidden
                    />
                  ) : (
                    <span
                      className={`tree-git-badge git-status-${gitKind}`}
                      title={gitKind}
                    >
                      {GIT_BADGE[gitKind]}
                    </span>
                  )
                ) : null}
              </button>
              {depth === 0 && onRemoveRoot ? (
                <button
                  type="button"
                  className="root-remove"
                  title="移除文件夹"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveRoot(node.name);
                  }}
                >
                  ×
                </button>
              ) : null}
            </div>
            {isDir && open && node.children?.length ? (
              <TreeLevel
                nodes={node.children}
                depth={depth + 1}
                expanded={expanded}
                fileKindMap={fileKindMap}
                dirKindMap={dirKindMap}
                toggle={toggle}
                activePath={activePath}
                onOpen={onOpen}
                onRemoveRoot={onRemoveRoot}
                onContextMenu={onContextMenu}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function FileTree({
  nodes,
  activePath,
  gitEntries = [],
  onOpen,
  onOpenInBrowser,
  onOpenFolder,
  onOpenGitDiff,
  onRemoveRoot,
  onAskAI,
  onRefresh,
  onDeleted,
  onError,
}: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    node: WorkspaceNode;
    isRoot: boolean;
  } | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);

  const { entryByPath, fileKindMap, dirKindMap } = useMemo(() => {
    const byPath = new Map<string, GitChangeEntry>();
    const files = new Map<string, GitChangeKind>();
    const dirs = new Map<string, GitChangeKind>();

    for (const entry of gitEntries) {
      byPath.set(entry.path, entry);
      const kind = primaryKindOf(entry);
      const prevFile = files.get(entry.path);
      if (!prevFile || GIT_PRIORITY[kind] > GIT_PRIORITY[prevFile]) {
        files.set(entry.path, kind);
      }

      const parts = entry.path.split('/');
      for (let i = 1; i < parts.length; i++) {
        const dirPath = parts.slice(0, i).join('/');
        const prevDir = dirs.get(dirPath);
        if (!prevDir || GIT_PRIORITY[kind] > GIT_PRIORITY[prevDir]) {
          dirs.set(dirPath, kind);
        }
      }
    }

    return { entryByPath: byPath, fileKindMap: files, dirKindMap: dirs };
  }, [gitEntries]);

  const toggle = (path: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  const createEntry = async (
    kind: 'newFile' | 'newFolder',
    dirPath: string,
    name: string,
  ) => {
    const clean = name.trim();
    setDialog(null);
    if (!clean) return;
    const path = joinPath(dirPath, clean);
    try {
      if (kind === 'newFile') {
        await window.electron.workspace.createFile(path);
        onOpen(path);
      } else {
        await window.electron.workspace.createDir(path);
      }
      onRefresh?.();
    } catch (e: any) {
      onError?.(e?.message || String(e));
    }
  };

  const renameEntry = async (node: WorkspaceNode, name: string) => {
    const clean = name.trim();
    setDialog(null);
    if (!clean || clean === node.name) return;
    try {
      await window.electron.workspace.rename(
        node.path,
        joinPath(parentOf(node.path), clean),
      );
      onRefresh?.();
    } catch (e: any) {
      onError?.(e?.message || String(e));
    }
  };

  const deleteEntry = async (node: WorkspaceNode) => {
    setDialog(null);
    try {
      await window.electron.workspace.delete(node.path);
      onDeleted?.(node.path);
      onRefresh?.();
    } catch (e: any) {
      onError?.(e?.message || String(e));
    }
  };

  if (!nodes.length) {
    return (
      <div className="tree-empty">
        <p>尚未打开工作区文件夹</p>
        {onOpenFolder ? (
          <button
            type="button"
            className="tree-empty-btn"
            onClick={onOpenFolder}
          >
            打开文件夹
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <>
      <TreeLevel
        nodes={nodes}
        depth={0}
        expanded={expanded}
        fileKindMap={fileKindMap}
        dirKindMap={dirKindMap}
        toggle={toggle}
        activePath={activePath}
        onOpen={onOpen}
        onRemoveRoot={onRemoveRoot}
        onContextMenu={(e, node, isRoot) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, node, isRoot });
        }}
      />

      {menu ? (
        <div
          className="context-menu"
          style={{ left: menu.x, top: menu.y }}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          {menu.node.type === 'file' ? (
            <>
              <button
                onClick={() => {
                  onOpen(menu.node.path);
                  setMenu(null);
                }}
              >
                打开
              </button>
              {onOpenInBrowser && isBrowserPreviewableFile(menu.node.path) ? (
                <button
                  onClick={() => {
                    onOpenInBrowser(menu.node.path);
                    setMenu(null);
                  }}
                >
                  在内置浏览器中打开
                </button>
              ) : null}
              {onOpenGitDiff && entryByPath.has(menu.node.path) ? (
                <button
                  onClick={() => {
                    const entry = entryByPath.get(menu.node.path);
                    setMenu(null);
                    if (!entry) return;
                    onOpenGitDiff(
                      entry,
                      entry.conflicted
                        ? 'conflicted'
                        : entry.unstaged
                          ? 'worktree'
                          : 'staged',
                    );
                  }}
                >
                  查看 Git 更改
                </button>
              ) : null}
              <button
                onClick={() => {
                  onAskAI?.(menu.node.path);
                  setMenu(null);
                }}
              >
                问 AI
              </button>
              <button
                onClick={() => {
                  setDialog({ kind: 'rename', node: menu.node });
                  setMenu(null);
                }}
              >
                重命名
              </button>
              <button
                className="danger"
                onClick={() => {
                  setDialog({ kind: 'delete', node: menu.node });
                  setMenu(null);
                }}
              >
                删除
              </button>
            </>
          ) : (
            <>
              <button
                onClick={() => {
                  setDialog({ kind: 'newFile', dirPath: menu.node.path });
                  setMenu(null);
                }}
              >
                新建文件
              </button>
              <button
                onClick={() => {
                  setDialog({ kind: 'newFolder', dirPath: menu.node.path });
                  setMenu(null);
                }}
              >
                新建文件夹
              </button>
              <button
                onClick={() => {
                  onAskAI?.(menu.node.path);
                  setMenu(null);
                }}
              >
                问 AI
              </button>
              {!menu.isRoot ? (
                <button
                  onClick={() => {
                    setDialog({ kind: 'rename', node: menu.node });
                    setMenu(null);
                  }}
                >
                  重命名
                </button>
              ) : null}
              {!menu.isRoot ? (
                <button
                  className="danger"
                  onClick={() => {
                    setDialog({ kind: 'delete', node: menu.node });
                    setMenu(null);
                  }}
                >
                  删除
                </button>
              ) : null}
              {menu.isRoot && onRemoveRoot ? (
                <button
                  className="danger"
                  onClick={() => {
                    onRemoveRoot(menu.node.name);
                    setMenu(null);
                  }}
                >
                  移除文件夹
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {dialog?.kind === 'newFile' || dialog?.kind === 'newFolder' ? (
        <PromptDialog
          title={dialog.kind === 'newFile' ? '新建文件' : '新建文件夹'}
          initial=""
          placeholder={
            dialog.kind === 'newFile' ? '文件名，如 index.ts' : '文件夹名'
          }
          onSubmit={(name) => void createEntry(dialog.kind, dialog.dirPath, name)}
          onClose={() => setDialog(null)}
        />
      ) : null}

      {dialog?.kind === 'rename' ? (
        <PromptDialog
          title="重命名"
          initial={dialog.node.name}
          onSubmit={(name) => void renameEntry(dialog.node, name)}
          onClose={() => setDialog(null)}
        />
      ) : null}

      {dialog?.kind === 'delete' ? (
        <ConfirmDialog
          title="删除"
          message={`确定删除 ${dialog.node.path}？`}
          onConfirm={() => void deleteEntry(dialog.node)}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </>
  );
}
