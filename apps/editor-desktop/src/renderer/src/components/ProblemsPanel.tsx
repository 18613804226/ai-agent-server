import { useMemo, useState } from 'react';
import { splitPathParts } from '../diff';
import type {
  ProblemCounts,
  ProblemItem,
  ProblemSeverity,
} from '../lsp/diagnosticsStore';

type FilterKind = 'all' | 'error' | 'warning';

interface ProblemsPanelProps {
  items: ProblemItem[];
  counts: ProblemCounts;
  height: number;
  onOpenProblem: (path: string, line: number, column: number) => void;
}

function SeverityIcon({ severity }: { severity: ProblemSeverity }) {
  if (severity === 'error') {
    return (
      <svg
        className="problem-icon is-error"
        viewBox="0 0 16 16"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6" />
        <path d="M5.7 5.7l4.6 4.6M10.3 5.7l-4.6 4.6" strokeLinecap="round" />
      </svg>
    );
  }
  if (severity === 'warning') {
    return (
      <svg
        className="problem-icon is-warning"
        viewBox="0 0 16 16"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M8 2.4 14 13.2H2z" />
        <path d="M8 6.2v3.3M8 11.4v.2" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg
      className="problem-icon is-info"
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6" />
      <path d="M8 7.2v4M8 4.8v.2" strokeLinecap="round" />
    </svg>
  );
}

/** 底部「问题」汇总面板：按文件分组展示 TS/JS 与外部 LSP 诊断，点击定位具体行列 */
export function ProblemsPanel({
  items,
  counts,
  height,
  onOpenProblem,
}: ProblemsPanelProps) {
  const [filterKind, setFilterKind] = useState<FilterKind>('all');
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const filtered = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((item) => {
      if (filterKind === 'error' && item.severity !== 'error') return false;
      if (filterKind === 'warning' && item.severity !== 'warning') return false;
      if (!terms.length) return true;
      const hay =
        `${item.path} ${item.message} ${item.source ?? ''}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [items, filterKind, query]);

  const grouped = useMemo(() => {
    const map = new Map<string, ProblemItem[]>();
    for (const item of filtered) {
      const list = map.get(item.path);
      if (list) list.push(item);
      else map.set(item.path, [item]);
    }
    return [...map.entries()];
  }, [filtered]);

  return (
    <div className="problems-panel" style={{ height }}>
      <div className="problems-toolbar">
        <div className="problems-filters" role="group" aria-label="严重级别过滤">
          <button
            type="button"
            className={`problems-filter-btn${filterKind === 'all' ? ' active' : ''}`}
            onClick={() => setFilterKind('all')}
          >
            全部 ({counts.total})
          </button>
          <button
            type="button"
            className={`problems-filter-btn${filterKind === 'error' ? ' active' : ''}`}
            onClick={() => setFilterKind('error')}
          >
            错误 ({counts.errors})
          </button>
          <button
            type="button"
            className={`problems-filter-btn${filterKind === 'warning' ? ' active' : ''}`}
            onClick={() => setFilterKind('warning')}
          >
            警告 ({counts.warnings})
          </button>
        </div>
        <input
          type="text"
          className="problems-search"
          value={query}
          placeholder="过滤文件路径或问题描述…"
          aria-label="过滤问题"
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      <div className="problems-list" role="tree" aria-label="问题列表">
        {grouped.length === 0 ? (
          <div className="problems-empty">
            {items.length === 0
              ? '当前未检测到错误或警告'
              : '没有匹配筛选条件的问题'}
          </div>
        ) : (
          grouped.map(([filePath, list]) => {
            const isCollapsed = Boolean(collapsed[filePath]);
            const { name, dir } = splitPathParts(filePath);
            return (
              <div key={filePath} className="problems-group">
                <button
                  type="button"
                  className="problems-file-row"
                  aria-expanded={!isCollapsed}
                  onClick={() =>
                    setCollapsed((prev) => ({
                      ...prev,
                      [filePath]: !prev[filePath],
                    }))
                  }
                >
                  <span className="problems-chevron" aria-hidden="true">
                    {isCollapsed ? '▸' : '▾'}
                  </span>
                  <span className="problems-file-name">{name}</span>
                  {dir ? (
                    <span className="problems-file-dir">{dir}</span>
                  ) : null}
                  <span className="problems-file-count">{list.length}</span>
                </button>
                {!isCollapsed ? (
                  <div className="problems-items">
                    {list.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className="problems-item-row"
                        onClick={() => onOpenProblem(p.path, p.line, p.column)}
                      >
                        <SeverityIcon severity={p.severity} />
                        <span className="problems-item-msg">{p.message}</span>
                        {p.source ? (
                          <span className="problems-item-src">{p.source}</span>
                        ) : null}
                        <span className="problems-item-loc">
                          [{p.line}, {p.column}]
                        </span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
