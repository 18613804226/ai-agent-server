import { useEffect, useMemo, useRef, useState } from 'react';
import { splitPathParts } from '../diff';
import { fileIconKind, fileIconLabel } from '../fileIcons';
import { flattenFiles } from '../files';
import type { WorkspaceNode } from '../mode/types';

export interface PaletteCommand {
  id: string;
  title: string;
  category?: string;
  shortcut?: string;
  keywords?: string;
  run: () => void;
}

function DefaultFileIcon() {
  return (
    <svg
      className="file-icon"
      viewBox="0 0 16 16"
      width="14"
      height="14"
      aria-hidden="true"
    >
      <path
        d="M4 1.5h5L12.5 5v9.5H4z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path
        d="M9 1.5V5h3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
      />
    </svg>
  );
}

/**
 * 快速跳转与命令面板：
 * - 普通输入：搜索工作区文件（Ctrl+P）
 * - 以 `>` 开头：命令面板，搜索并执行编辑器操作（Ctrl+Shift+P）
 */
export function QuickOpen({
  nodes,
  commands,
  initialPrefix = '',
  onSelect,
  onClose,
}: {
  nodes: WorkspaceNode[];
  commands: PaletteCommand[];
  initialPrefix?: string;
  onSelect: (path: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(initialPrefix);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    setQuery(initialPrefix);
    setActive(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [initialPrefix]);

  const isCommandMode = query.trimStart().startsWith('>');

  const files = useMemo(() => flattenFiles(nodes), [nodes]);

  const fileResults = useMemo(() => {
    if (isCommandMode) return [];
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = terms.length
      ? files.filter((f) => {
          const lower = f.toLowerCase();
          return terms.every((t) => lower.includes(t));
        })
      : files;
    return list.slice(0, 60);
  }, [files, isCommandMode, query]);

  const commandResults = useMemo(() => {
    if (!isCommandMode) return [];
    const raw = query.trimStart().slice(1).trim().toLowerCase();
    const terms = raw.split(/\s+/).filter(Boolean);
    if (!terms.length) return commands;
    return commands.filter((cmd) => {
      const hay = [cmd.category, cmd.title, cmd.keywords, cmd.shortcut]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [commands, isCommandMode, query]);

  const count = isCommandMode ? commandResults.length : fileResults.length;

  useEffect(() => {
    const activeBtn = listRef.current?.querySelector<HTMLElement>(
      'button.active',
    );
    activeBtn?.scrollIntoView({ block: 'nearest' });
  }, [active, isCommandMode, count]);

  const chooseFile = (path: string) => {
    onSelect(path);
    onClose();
  };

  const runCommand = (cmd: PaletteCommand) => {
    onClose();
    cmd.run();
  };

  return (
    <div className="quickopen-backdrop" onClick={onClose}>
      <div className="quickopen" onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          autoFocus
          value={query}
          placeholder="输入文件名搜索，或输入 > 运行命令…"
          aria-label="快速打开或命令面板"
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              if (count > 0) setActive((i) => (i + 1) % count);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              if (count > 0) setActive((i) => (i - 1 + count) % count);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (isCommandMode && commandResults[active]) {
                runCommand(commandResults[active]);
              } else if (!isCommandMode && fileResults[active]) {
                chooseFile(fileResults[active]);
              }
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            }
          }}
        />
        <ul ref={listRef} className="quickopen-list">
          {isCommandMode ? (
            commandResults.length ? (
              commandResults.map((cmd, i) => (
                <li key={cmd.id}>
                  <button
                    type="button"
                    className={`quickopen-item${i === active ? ' active' : ''}`}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => runCommand(cmd)}
                  >
                    <span className="quickopen-item-main">
                      {cmd.category ? (
                        <span className="quickopen-cat">{cmd.category}:</span>
                      ) : null}
                      <span className="quickopen-name">{cmd.title}</span>
                    </span>
                    {cmd.shortcut ? (
                      <kbd className="quickopen-kbd">{cmd.shortcut}</kbd>
                    ) : null}
                  </button>
                </li>
              ))
            ) : (
              <li className="muted small">没有匹配的命令</li>
            )
          ) : fileResults.length ? (
            fileResults.map((file, i) => {
              const { name, dir } = splitPathParts(file);
              const kind = fileIconKind(file);
              return (
                <li key={file}>
                  <button
                    type="button"
                    className={`quickopen-item${i === active ? ' active' : ''}`}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => chooseFile(file)}
                  >
                    <span className="quickopen-item-main">
                      {kind !== 'default' ? (
                        <span
                          className={`editor-file-icon editor-file-icon-${kind}`}
                          aria-hidden="true"
                        >
                          {fileIconLabel(file)}
                        </span>
                      ) : (
                        <DefaultFileIcon />
                      )}
                      <span className="quickopen-name">{name}</span>
                      {dir ? (
                        <span className="quickopen-dir">{dir}</span>
                      ) : null}
                    </span>
                  </button>
                </li>
              );
            })
          ) : (
            <li className="muted small">没有匹配的文件</li>
          )}
        </ul>
      </div>
    </div>
  );
}
