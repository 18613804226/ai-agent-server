import { useEffect, useMemo, useRef, useState } from 'react';
import { splitPathParts } from '../diff';
import { extractFileSymbols } from '../symbols';

interface SymbolPickerProps {
  filePath: string;
  languageId: string;
  content: string;
  onJump: (line: number, column: number) => void;
  onClose: () => void;
}

/** 当前文件符号大纲快速跳转弹窗（Ctrl+Shift+O） */
export function SymbolPicker({
  filePath,
  languageId,
  content,
  onJump,
  onClose,
}: SymbolPickerProps) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    setQuery('');
    setActive(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [filePath]);

  const symbols = useMemo(
    () => extractFileSymbols(content, languageId, filePath),
    [content, languageId, filePath],
  );

  const filtered = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return symbols;
    return symbols.filter((sym) => {
      const hay = `${sym.name} ${sym.kind} ${sym.kindLabel}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [query, symbols]);

  useEffect(() => {
    const btn = listRef.current?.querySelector<HTMLElement>('button.active');
    btn?.scrollIntoView({ block: 'nearest' });
  }, [active, filtered.length]);

  const { name: fileName } = splitPathParts(filePath);

  const jumpAt = (idx: number) => {
    const sym = filtered[idx];
    if (!sym) return;
    onClose();
    onJump(sym.line, sym.column);
  };

  return (
    <div className="quickopen-backdrop" onClick={onClose}>
      <div
        className="quickopen symbol-picker"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="symbol-picker-header">
          <span className="symbol-picker-file">{fileName || filePath}</span>
          <span className="muted small">
            {symbols.length} 个符号 · 输入过滤 · Enter 跳转
          </span>
        </div>
        <input
          ref={inputRef}
          autoFocus
          value={query}
          placeholder="转到当前文件中的符号（函数、类、接口、标题…）"
          aria-label="当前文件符号跳转"
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              if (filtered.length > 0) {
                setActive((i) => (i + 1) % filtered.length);
              }
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              if (filtered.length > 0) {
                setActive(
                  (i) => (i - 1 + filtered.length) % filtered.length,
                );
              }
            } else if (e.key === 'Enter') {
              e.preventDefault();
              jumpAt(active);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            }
          }}
        />
        <ul ref={listRef} className="quickopen-list">
          {filtered.length ? (
            filtered.map((sym, i) => (
              <li key={`${sym.line}:${sym.column}:${sym.name}`}>
                <button
                  type="button"
                  className={`quickopen-item${i === active ? ' active' : ''}`}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => jumpAt(i)}
                >
                  <span className="quickopen-item-main">
                    <span
                      className={`symbol-kind-badge is-${sym.kind}`}
                      aria-hidden="true"
                    >
                      {sym.kindLabel}
                    </span>
                    <span className="quickopen-name">{sym.name}</span>
                  </span>
                  <span className="symbol-line-num">:{sym.line}</span>
                </button>
              </li>
            ))
          ) : (
            <li className="muted small symbol-empty">
              {symbols.length === 0
                ? '当前文件未识别到可跳转符号'
                : '没有匹配的符号'}
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}
