import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { isReadOnlySql } from '@repo/editor-agent';
import type { DatabaseSchema } from '@repo/editor-agent';
import { cleanIpcError } from '../errors';
import {
  DEMO_DB_ID,
  type DatabaseConfig,
  type DatabaseConnection,
} from '../mode/types';
import { SelectMenu } from './SelectMenu';
import { SqlEditor, type SqlEditorHandle } from './database/SqlEditor';

export interface DatabaseStatusInfo {
  summary: string;
  hasRows: boolean;
  copyNotice?: string;
  onExportCsv?: () => void;
  onCopyTable?: () => void;
}

interface DatabasePanelProps {
  onStatusChange?: (status: DatabaseStatusInfo | null) => void;
}

interface QueryResult {
  columns: string[];
  rows: unknown[][];
}

interface SortState {
  columnIndex: number;
  columnName: string;
  dir: 'asc' | 'desc';
}

interface PendingWriteConfirm {
  sql: string;
  reason: string;
  estimatedRows?: number | null;
}

const HISTORY_STORAGE_KEY = 'editor-desktop:db-history';
const MAX_HISTORY_ITEMS = 20;

const DRIVER_BADGE_LABELS: Record<DatabaseConnection['driver'], string> = {
  sqlite: 'SQLite',
  postgres: 'PG',
  mysql: 'MySQL',
};

function stripDriverSuffix(name: string): string {
  return name.replace(/\s*\((?:sqlite|postgres(?:ql)?|mysql)\)\s*$/i, '').trim();
}

function formatConnDisplayName(conn: DatabaseConnection): string {
  const cleaned = stripDriverSuffix(conn.name.trim());
  return cleaned || conn.name.trim() || '未命名连接';
}

function formatConnTarget(conn: DatabaseConnection): string {
  if (conn.driver === 'sqlite') {
    return conn.filename?.trim() || ':memory:';
  }
  const defaultPort = conn.driver === 'postgres' ? 5432 : 3306;
  return `${conn.host || 'localhost'}:${conn.port ?? defaultPort}/${conn.database || ''}`;
}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/--.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .trim();
}

function isRiskyWriteSql(sql: string): boolean {
  const cleaned = stripSqlComments(sql);
  if (/^(drop|truncate)\b/i.test(cleaned)) return true;
  if (
    /^(update|delete)\b/i.test(cleaned) &&
    !/\bwhere\b/i.test(cleaned)
  ) {
    return true;
  }
  return false;
}

function extractWriteTargetTable(sql: string): string | null {
  const cleaned = stripSqlComments(sql);
  const match = cleaned.match(
    /^(?:delete\s+from|update)\s+["`\[]?([A-Za-z_][A-Za-z0-9_$.]*)["`\]]?/i,
  );
  return match?.[1] ?? null;
}

function formatCellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return String(v);
}

function isNum(v: unknown): boolean {
  return typeof v === 'number' || typeof v === 'bigint';
}

function escapeCsvField(text: string): string {
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function toCsv(columns: string[], rows: unknown[][]): string {
  const lines = [columns.map(escapeCsvField).join(',')];
  for (const row of rows) {
    lines.push(row.map((cell) => escapeCsvField(formatCellText(cell))).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

function toTsv(columns: string[], rows: unknown[][]): string {
  const cleanCell = (v: unknown) =>
    formatCellText(v).replace(/[\t\r\n]+/g, ' ');
  const lines = [columns.map((c) => cleanCell(c)).join('\t')];
  for (const row of rows) {
    lines.push(row.map(cleanCell).join('\t'));
  }
  return lines.join('\n');
}

function loadHistory(): string[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
      .slice(0, MAX_HISTORY_ITEMS);
  } catch {
    return [];
  }
}

function saveHistory(items: string[]): void {
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(items));
  } catch {
    /* 忽略存储受限 */
  }
}

/** 把驱动返回的行（对象数组）转成表格 */
function rowsToTable(rows: unknown[]): QueryResult {
  if (!rows.length) return { columns: [], rows: [] };
  const first = rows[0];
  const columns = Array.isArray(first)
    ? first.map((_, i) => `col${i + 1}`)
    : Object.keys(first as Record<string, unknown>);
  const data = rows.map((r) =>
    Array.isArray(r)
      ? r
      : columns.map((c) => (r as Record<string, unknown>)[c]),
  );
  return { columns, rows: data };
}

function compareCells(a: unknown, b: unknown): number {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull && bNull) return 0;
  if (aNull) return 1;
  if (bNull) return -1;
  if (isNum(a) && isNum(b)) {
    const diff = Number(a) - Number(b);
    return Number.isNaN(diff) ? 0 : diff;
  }
  return formatCellText(a).localeCompare(formatCellText(b), 'zh-CN', {
    numeric: true,
    sensitivity: 'base',
  });
}

function RefreshIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.65" />
      <path d="M13.5 2.5v2.75H10.75" />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="12"
      height="12"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M4 2.75a.6.6 0 0 1 .91-.51l8.5 5.25a.6.6 0 0 1 0 1.02l-8.5 5.25A.6.6 0 0 1 4 13.25V2.75Z" />
    </svg>
  );
}

function LockIcon({ unlocked }: { unlocked: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="7" width="10" height="7" rx="1.5" />
      {unlocked ? (
        <path d="M5.5 7V4.8a2.5 2.5 0 0 1 4.8-.95" />
      ) : (
        <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
      )}
    </svg>
  );
}

function HistoryIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 8a5 5 0 1 0 1.46-3.54L3 5.9" />
      <path d="M3 2.75V6h3.25" />
      <path d="M8 5.25V8l2 1.25" />
    </svg>
  );
}

/**
 * 数据库面板：左侧连接切换与可搜索表/列结构，右侧 Monaco SQL 编辑器、只读/危险写保护与结果网格。
 * 通过 IPC 走主进程，渲染层不接触连接密码。
 */
export function DatabasePanel({ onStatusChange }: DatabasePanelProps) {
  const [dbConfig, setDbConfig] = useState<DatabaseConfig | null>(null);
  const [schema, setSchema] = useState<DatabaseSchema | null>(null);
  const [loadingSchema, setLoadingSchema] = useState(true);
  const [expandedTables, setExpandedTables] = useState<Record<string, boolean>>(
    {},
  );
  const [activeTable, setActiveTable] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [sql, setSql] = useState('');
  const sqlRef = useRef('');
  const sqlDirtyRef = useRef(false);
  const sqlEditorRef = useRef<SqlEditorHandle>(null);
  const [hasSelection, setHasSelection] = useState(false);

  const [writable, setWritable] = useState(false);
  const [result, setResult] = useState<QueryResult | null>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [lastExecutedSql, setLastExecutedSql] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sortState, setSortState] = useState<SortState | null>(null);
  const [colWidths, setColWidths] = useState<Record<string, number>>({});

  const [history, setHistory] = useState<string[]>(loadHistory);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyWrapRef = useRef<HTMLDivElement>(null);

  const [pendingConfirm, setPendingConfirm] =
    useState<PendingWriteConfirm | null>(null);
  const [copyNotice, setCopyNotice] = useState('');
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [editorHeight, setEditorHeight] = useState(128);
  const workspaceCardRef = useRef<HTMLDivElement>(null);
  const editorPaneRef = useRef<HTMLDivElement>(null);

  const flashNotice = useCallback((text: string) => {
    setCopyNotice(text);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopyNotice('');
      copyTimerRef.current = null;
    }, 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const updateSql = useCallback((next: string, dirty: boolean) => {
    sqlDirtyRef.current = dirty;
    sqlRef.current = next;
    setSql(next);
  }, []);

  const pushHistory = useCallback((statement: string) => {
    const trimmed = statement.trim();
    if (!trimmed) return;
    setHistory((prev) => {
      const next = [trimmed, ...prev.filter((item) => item !== trimmed)].slice(
        0,
        MAX_HISTORY_ITEMS,
      );
      saveHistory(next);
      return next;
    });
  }, []);

  const loadAll = useCallback(async () => {
    setLoadingSchema(true);
    try {
      const cfg = await window.electron.database.list();
      setDbConfig(cfg);
      const hasActive = cfg.connections.some((c) => c.id === cfg.activeId);
      if (!hasActive) {
        setSchema(null);
        setError('');
        if (!sqlDirtyRef.current) updateSql('', false);
        return;
      }
      try {
        const nextSchema = await window.electron.database.schema();
        setSchema(nextSchema);
        setError('');
        if (!sqlDirtyRef.current) {
          if (nextSchema.tables.length > 0) {
            const preferred =
              nextSchema.tables.find((t) => t.name === 'users') ??
              nextSchema.tables[0];
            setActiveTable(preferred.name);
            updateSql(`SELECT * FROM ${preferred.name} LIMIT 200`, false);
          } else {
            setActiveTable(null);
            updateSql('', false);
          }
        }
      } catch (e) {
        setSchema(null);
        setError(cleanIpcError(e).message);
      }
    } catch (e) {
      setError(cleanIpcError(e).message);
    } finally {
      setLoadingSchema(false);
    }
  }, [updateSql]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const executeConfirmed = useCallback(
    async (sqlText: string) => {
      const text = sqlText.trim();
      if (!text) return;
      setBusy(true);
      setError('');
      const startAt = performance.now();
      try {
        if (isReadOnlySql(text)) {
          const res = await window.electron.database.query(text);
          setDurationMs(Math.max(1, Math.round(performance.now() - startAt)));
          setLastExecutedSql(text);
          setSortState(null);
          setResult(rowsToTable(res.rows));
        } else {
          const res = await window.electron.database.execute(text);
          setDurationMs(Math.max(1, Math.round(performance.now() - startAt)));
          setLastExecutedSql(text);
          setSortState(null);
          setResult({
            columns: ['result'],
            rows: [
              [`执行成功，受影响行数：${res.rowsAffected ?? '未知'}`],
            ],
          });
        }
        pushHistory(text);
      } catch (e) {
        setError(cleanIpcError(e).message);
        setResult(null);
        setDurationMs(null);
      } finally {
        setBusy(false);
      }
    },
    [pushHistory],
  );

  const executeInput = useCallback(
    async (sqlText: string) => {
      const text = sqlText.trim();
      if (!text) return;
      if (!isReadOnlySql(text)) {
        if (!writable) {
          setError(
            '当前为只读模式，已阻止写操作。如需执行请先将右上角切换为「可写」。',
          );
          return;
        }
        if (isRiskyWriteSql(text)) {
          let estimatedRows: number | null = null;
          const cleaned = stripSqlComments(text);
          const targetTable = extractWriteTargetTable(cleaned);
          if (targetTable && !/^(drop|truncate)\b/i.test(cleaned)) {
            try {
              const cntRes = await window.electron.database.query(
                `SELECT COUNT(*) AS cnt FROM ${targetTable}`,
              );
              const firstRow = cntRes.rows[0] as
                | { cnt?: number | bigint }
                | unknown[]
                | undefined;
              const rawVal = Array.isArray(firstRow)
                ? firstRow[0]
                : firstRow?.cnt;
              if (rawVal !== undefined && rawVal !== null) {
                estimatedRows = Number(rawVal);
              }
            } catch {
              /* 估算失败不阻塞二次确认 */
            }
          }
          const reason = /^(drop|truncate)\b/i.test(cleaned)
            ? '检测到 DROP / TRUNCATE 语句，执行后将删除表结构或清空整表数据。'
            : '检测到不带 WHERE 条件的 DELETE / UPDATE 语句，将会修改表内全部记录。';
          setPendingConfirm({ sql: text, reason, estimatedRows });
          return;
        }
      }
      await executeConfirmed(text);
    },
    [executeConfirmed, writable],
  );

  // AI 的 execute_sql / 面板写操作 / 连接变更完成后，主进程广播 changed，实时刷新
  useEffect(() => {
    return window.electron.database.onChanged(() => {
      void loadAll();
      const text = sqlRef.current.trim();
      if (text && isReadOnlySql(text)) void executeConfirmed(text);
    });
  }, [executeConfirmed, loadAll]);

  useEffect(() => {
    if (!historyOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!historyWrapRef.current?.contains(e.target as Node)) {
        setHistoryOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHistoryOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [historyOpen]);

  const fillTableQuery = useCallback(
    (name: string) => {
      setActiveTable(name);
      setExpandedTables((prev) => ({ ...prev, [name]: true }));
      updateSql(`SELECT * FROM ${name} LIMIT 200`, false);
    },
    [updateSql],
  );

  const openTable = useCallback(
    async (name: string) => {
      setActiveTable(name);
      setExpandedTables((prev) => ({ ...prev, [name]: true }));
      const displaySql = `SELECT * FROM ${name} LIMIT 200`;
      updateSql(displaySql, false);
      setBusy(true);
      setError('');
      const startAt = performance.now();
      try {
        const res = await window.electron.database.tableRows(name, 200);
        setDurationMs(Math.max(1, Math.round(performance.now() - startAt)));
        setLastExecutedSql(displaySql);
        setSortState(null);
        setResult(rowsToTable(res.rows));
        pushHistory(displaySql);
      } catch (e) {
        setError(cleanIpcError(e).message);
        setResult(null);
        setDurationMs(null);
      } finally {
        setBusy(false);
      }
    },
    [pushHistory, updateSql],
  );

  const switchConnection = useCallback(
    async (id: string) => {
      setBusy(true);
      setError('');
      setResult(null);
      setDurationMs(null);
      setSortState(null);
      sqlDirtyRef.current = false;
      try {
        await window.electron.database.setActive(id);
        await loadAll();
      } catch (e) {
        setError(cleanIpcError(e).message);
      } finally {
        setBusy(false);
      }
    },
    [loadAll],
  );

  const restoreDemo = useCallback(async () => {
    setBusy(true);
    setError('');
    setResult(null);
    setDurationMs(null);
    setSortState(null);
    sqlDirtyRef.current = false;
    try {
      const hasDemo = Boolean(
        dbConfig?.connections.some((c) => c.id === DEMO_DB_ID),
      );
      if (!hasDemo) {
        await window.electron.database.save({
          id: DEMO_DB_ID,
          name: '演示数据库 (SQLite)',
          driver: 'sqlite',
          filename: '',
        });
      }
      await window.electron.database.setActive(DEMO_DB_ID);
      if (
        dbConfig?.activeId === DEMO_DB_ID &&
        (!schema || schema.tables.length === 0)
      ) {
        await window.electron.database.resetDemo();
      }
      await loadAll();
    } catch (e) {
      setError(cleanIpcError(e).message);
    } finally {
      setBusy(false);
    }
  }, [dbConfig, loadAll, schema]);

  const activeConn = useMemo(
    () => dbConfig?.connections.find((c) => c.id === dbConfig.activeId) ?? null,
    [dbConfig],
  );
  const connOptions = useMemo(
    () =>
      (dbConfig?.connections ?? []).map((c) => ({
        value: c.id,
        label: formatConnDisplayName(c),
      })),
    [dbConfig],
  );
  const hasDemoConn = Boolean(
    dbConfig?.connections.some((c) => c.id === DEMO_DB_ID),
  );
  const isBlankMemorySqlite = Boolean(
    activeConn &&
      activeConn.driver === 'sqlite' &&
      !activeConn.filename?.trim(),
  );

  const filteredTables = useMemo(() => {
    const tables = schema?.tables ?? [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return tables;
    return tables.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.columns.some((c) => c.name.toLowerCase().includes(q)),
    );
  }, [schema, searchQuery]);

  const sortedRows = useMemo(() => {
    if (!result) return [];
    if (!sortState) return result.rows;
    const { columnIndex, dir } = sortState;
    const copy = [...result.rows];
    copy.sort((ra, rb) => {
      const cmp = compareCells(ra[columnIndex], rb[columnIndex]);
      return dir === 'asc' ? cmp : -cmp;
    });
    return copy;
  }, [result, sortState]);

  const handleSortHeader = (columnIndex: number, columnName: string) => {
    setSortState((prev) => {
      if (!prev || prev.columnIndex !== columnIndex) {
        return { columnIndex, columnName, dir: 'asc' };
      }
      if (prev.dir === 'asc') {
        return { columnIndex, columnName, dir: 'desc' };
      }
      return null;
    });
  };

  const startColResize = (
    e: ReactMouseEvent<HTMLSpanElement>,
    colName: string,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const th = e.currentTarget.parentElement as HTMLElement | null;
    const startX = e.clientX;
    const startWidth = th?.getBoundingClientRect().width ?? 120;
    const onMove = (ev: MouseEvent) => {
      const nextWidth = Math.max(72, Math.round(startWidth + ev.clientX - startX));
      setColWidths((prev) => ({ ...prev, [colName]: nextWidth }));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startSplitterDrag = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const splitterEl = e.currentTarget;
    const paneEl = editorPaneRef.current;
    const startY = e.clientY;
    const startHeight = editorHeight;
    const cardHeight =
      workspaceCardRef.current?.getBoundingClientRect().height ?? 600;
    const maxHeight = Math.max(180, Math.round(cardHeight - 150));
    let latestHeight = startHeight;
    let rafId = 0;

    document.body.classList.add('is-resizing-y');
    splitterEl.classList.add('dragging');

    const applyHeight = () => {
      rafId = 0;
      if (paneEl) paneEl.style.height = `${latestHeight}px`;
    };

    const onMove = (ev: MouseEvent) => {
      latestHeight = Math.min(
        maxHeight,
        Math.max(72, Math.round(startHeight + ev.clientY - startY)),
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
      if (paneEl) paneEl.style.height = `${latestHeight}px`;
      document.body.classList.remove('is-resizing-y');
      splitterEl.classList.remove('dragging');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      setEditorHeight(latestHeight);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  const copyCell = useCallback(
    async (value: unknown) => {
      const text = value === null || value === undefined ? 'NULL' : formatCellText(value);
      try {
        await navigator.clipboard.writeText(text);
        flashNotice('已复制单元格');
      } catch {
        flashNotice('复制失败');
      }
    },
    [flashNotice],
  );

  const copyErrorText = useCallback(async () => {
    if (!error) return;
    try {
      await navigator.clipboard.writeText(error);
      flashNotice('已复制报错');
    } catch {
      flashNotice('复制失败');
    }
  }, [error, flashNotice]);

  const copyTableData = useCallback(async () => {
    if (!result || result.columns.length === 0) return;
    try {
      await navigator.clipboard.writeText(toTsv(result.columns, sortedRows));
      flashNotice('已复制表格');
    } catch {
      flashNotice('复制失败');
    }
  }, [flashNotice, result, sortedRows]);

  const exportCsvData = useCallback(() => {
    if (!result || result.columns.length === 0) return;
    const csv = toCsv(result.columns, sortedRows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${activeTable || 'query-result'}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
    flashNotice('已导出 CSV');
  }, [activeTable, flashNotice, result, sortedRows]);

  useEffect(() => {
    if (!onStatusChange) return;
    const connName = activeConn
      ? formatConnDisplayName(activeConn)
      : '未配置连接';
    const summary =
      result && !error
        ? `${sortedRows.length} 行 · ${durationMs ?? 0} ms · ${connName}`
        : `${connName} · 就绪`;
    onStatusChange({
      summary,
      hasRows: Boolean(result && result.columns.length > 0),
      copyNotice: copyNotice || undefined,
      onCopyTable: () => void copyTableData(),
      onExportCsv: exportCsvData,
    });
  }, [
    activeConn,
    copyNotice,
    copyTableData,
    durationMs,
    error,
    exportCsvData,
    onStatusChange,
    result,
    sortedRows.length,
  ]);

  useEffect(() => {
    return () => {
      onStatusChange?.(null);
    };
  }, [onStatusChange]);

  const limitNotice = useMemo(() => {
    if (!result) return '';
    if (result.rows.length >= 500) {
      return '已显示前 500 行（达到安全查询上限）';
    }
    if (
      result.rows.length >= 200 &&
      /\blimit\s+200\b/i.test(lastExecutedSql)
    ) {
      return '已显示前 200 行（当前语句包含 LIMIT 200，可调大至最多 500 行）';
    }
    return '';
  }, [lastExecutedSql, result]);

  const toggleTable = (name: string) => {
    setExpandedTables((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  return (
    <div className="db-panel">
      <aside className="db-panel-side">
        <div className="db-panel-head">
          <span className="db-panel-title">表结构</span>
          <button
            type="button"
            className="icon-btn"
            disabled={loadingSchema || busy}
            onClick={() => void loadAll()}
            title="刷新表结构"
            aria-label="刷新表结构"
          >
            <RefreshIcon />
          </button>
        </div>

        <div
          className="db-conn-bar"
          title={activeConn ? formatConnTarget(activeConn) : '未选择活动连接'}
        >
          {connOptions.length > 0 ? (
            <div className="db-conn-row">
              <SelectMenu
                value={dbConfig?.activeId ?? ''}
                options={connOptions}
                onChange={(id) => void switchConnection(id)}
                placeholder="选择数据库连接"
                disabled={busy}
              />
              {activeConn ? (
                <span className="db-conn-badge">
                  {DRIVER_BADGE_LABELS[activeConn.driver] ?? activeConn.driver}
                </span>
              ) : null}
            </div>
          ) : (
            <div className="db-conn-meta">未配置连接</div>
          )}

          {schema && schema.tables.length > 0 ? (
            <div className="db-search-box">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="筛选表或列…"
                aria-label="筛选表或列"
              />
              {searchQuery ? (
                <button
                  type="button"
                  className="db-search-clear"
                  onClick={() => setSearchQuery('')}
                  title="清空筛选"
                  aria-label="清空筛选"
                >
                  ×
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="db-tables">
          {loadingSchema && !schema ? (
            <div className="db-empty muted small">加载中…</div>
          ) : !activeConn ? (
            <div className="db-empty">
              <div className="db-empty-title">尚未配置数据库连接</div>
              <div className="db-empty-desc">
                可在「设置 → 数据库」中添加连接，或直接恢复内置演示库。
              </div>
              <button
                type="button"
                className="ghost small"
                disabled={busy}
                onClick={() => void restoreDemo()}
              >
                恢复演示数据库
              </button>
            </div>
          ) : schema && schema.tables.length === 0 ? (
            <div className="db-empty">
              <div className="db-empty-title">当前数据库暂无数据表</div>
              <div className="db-empty-desc">
                {isBlankMemorySqlite
                  ? '当前连接未填写文件路径，正在使用临时内存库（:memory:），不包含任何表。'
                  : '可在右侧执行 CREATE TABLE 建表，或切换到其他数据库连接。'}
              </div>
              <button
                type="button"
                className="ghost small"
                disabled={busy}
                onClick={() => void restoreDemo()}
              >
                {activeConn.id === DEMO_DB_ID
                  ? '初始化演示数据'
                  : hasDemoConn
                    ? '切换到演示数据库'
                    : '恢复演示数据库'}
              </button>
            </div>
          ) : filteredTables.length === 0 ? (
            <div className="db-empty muted small">
              未找到匹配「{searchQuery}」的表或列
            </div>
          ) : (
            filteredTables.map((t) => {
              const forceExpanded = Boolean(searchQuery.trim());
              const expanded = forceExpanded || Boolean(expandedTables[t.name]);
              const isActive = activeTable === t.name;
              const countLabel =
                typeof t.rowCount === 'number'
                  ? `${t.rowCount} 行`
                  : `${t.columns.length} 列`;
              const countTooltip =
                typeof t.rowCount === 'number'
                  ? `${t.columns.length} 列 · ${t.rowCount} 行`
                  : `${t.columns.length} 列`;

              return (
                <div
                  key={t.name}
                  className={`db-table${isActive ? ' active' : ''}`}
                >
                  <div className="db-table-head">
                    <button
                      type="button"
                      className="db-table-toggle"
                      onClick={() => toggleTable(t.name)}
                      aria-label={expanded ? `折叠 ${t.name}` : `展开 ${t.name}`}
                      title={expanded ? '折叠列' : '展开列'}
                    >
                      <svg
                        className={`db-chevron${expanded ? ' open' : ''}`}
                        viewBox="0 0 16 16"
                        width="16"
                        height="16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="m6 3.5 4.5 4.5L6 12.5" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className="db-table-name"
                      onClick={() => fillTableQuery(t.name)}
                      onDoubleClick={() => void openTable(t.name)}
                      title={`单击填充 SQL，双击查询 ${t.name} 前 200 行`}
                    >
                      {t.name}
                    </button>
                    <span className="db-table-count" title={countTooltip}>
                      {countLabel}
                    </span>
                  </div>
                  {expanded ? (
                    <div className="db-cols">
                      {t.columns.map((c) => {
                        const colTooltip = [
                          `${c.name}: ${c.type}`,
                          c.primaryKey ? 'PRIMARY KEY' : '',
                          c.foreignKey
                            ? `外键 → ${c.foreignKey.table}.${c.foreignKey.column}`
                            : '',
                          c.nullable ? '可空' : 'NOT NULL',
                          '点击插入列名',
                        ]
                          .filter(Boolean)
                          .join(' · ');
                        return (
                          <button
                            key={c.name}
                            type="button"
                            className="db-col-row"
                            onClick={() =>
                              sqlEditorRef.current?.insertText(c.name)
                            }
                            title={colTooltip}
                          >
                            <span className="db-col-name">{c.name}</span>
                            {c.primaryKey ? (
                              <span className="db-col-pk">PK</span>
                            ) : null}
                            {c.foreignKey ? (
                              <span
                                className="db-col-fk"
                                title={`外键 → ${c.foreignKey.table}.${c.foreignKey.column}`}
                              >
                                FK
                              </span>
                            ) : null}
                            <span className="db-col-type">{c.type}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
      </aside>

      <div className="db-panel-main">
        <div ref={workspaceCardRef} className="db-workspace-card">
          <div className="db-toolbar">
            <div className="db-toolbar-left">
              <button
                type="button"
                className="db-run-btn"
                onClick={() =>
                  void executeInput(
                    sqlEditorRef.current?.getExecutableSql() ?? sql,
                  )
                }
                disabled={busy || !sql.trim()}
                title="执行当前或选中的 SQL (Ctrl+Enter)"
              >
                <PlayIcon />
                <span>
                  {busy ? '运行中…' : hasSelection ? '运行选中' : '运行'}
                </span>
                <kbd>Ctrl+Enter</kbd>
              </button>

              <div ref={historyWrapRef} className="db-history-wrap">
                <button
                  type="button"
                  className="ghost small db-history-btn"
                  onClick={() => setHistoryOpen((v) => !v)}
                  disabled={history.length === 0}
                  title="最近执行的 SQL"
                >
                  <HistoryIcon />
                  <span>历史 ({history.length})</span>
                </button>
                {historyOpen ? (
                  <div className="db-history-menu">
                    {history.map((item, idx) => (
                      <button
                        key={`${idx}-${item}`}
                        type="button"
                        className="db-history-item"
                        onClick={() => {
                          updateSql(item, true);
                          setHistoryOpen(false);
                          sqlEditorRef.current?.focus();
                        }}
                        title={item}
                      >
                        {item}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>

            <div className="db-toolbar-right">
              <button
                type="button"
                className={`db-mode-toggle${writable ? ' writable' : ''}`}
                onClick={() => setWritable((v) => !v)}
                title={
                  writable
                    ? '当前允许执行 INSERT/UPDATE/DELETE/DDL；高风险语句仍需确认。点击切回只读'
                    : '当前为只读保护模式，仅允许 SELECT/WITH/EXPLAIN 等查询。点击切换为可写'
                }
              >
                <LockIcon unlocked={writable} />
                <span>{writable ? '可写' : '只读'}</span>
              </button>
            </div>
          </div>

          <div
            ref={editorPaneRef}
            className="db-editor-pane"
            style={{ height: `${editorHeight}px` }}
          >
            <SqlEditor
              ref={sqlEditorRef}
              value={sql}
              schema={schema}
              onChange={(next) => updateSql(next, true)}
              onRun={(execSql) => void executeInput(execSql)}
              onSelectionChange={setHasSelection}
            />
          </div>

          <div
            className="db-splitter"
            role="separator"
            aria-orientation="horizontal"
            onMouseDown={startSplitterDrag}
            title="拖拽调整 SQL 编辑区高度"
          >
            <span className="db-splitter-handle" />
          </div>

          <div className="db-result-pane">
            {error ? (
              <div className="db-error-bar" role="alert">
                <span className="db-error-text">⚠️ {error}</span>
                <button
                  type="button"
                  className="ghost small db-error-copy"
                  onClick={() => void copyErrorText()}
                >
                  复制
                </button>
              </div>
            ) : null}

            {limitNotice ? (
              <div className="db-limit-notice">{limitNotice}</div>
            ) : null}

            {!result && !error ? (
              <div className="db-result-empty">
                <div className="db-result-empty-title">
                  运行查询查看结果 · Ctrl+Enter
                </div>
                <div className="db-result-empty-desc">
                  支持多行 SQL 与选中片段执行，或双击左侧表名快速查看前 200 行
                </div>
              </div>
            ) : result ? (
              result.columns.length === 0 ? (
                <div className="db-result-empty">
                  <div className="db-result-empty-title">（无结果）</div>
                  <div className="db-result-empty-desc">
                    语句已执行，当前查询返回 0 行
                  </div>
                </div>
              ) : (
                <div className="db-grid-wrap">
                  <table className="db-grid">
                    <thead>
                      <tr>
                        <th className="db-grid-rownum">#</th>
                        {result.columns.map((col, colIdx) => {
                          const sorted =
                            sortState && sortState.columnIndex === colIdx
                              ? sortState.dir
                              : null;
                          const w = colWidths[col];
                          return (
                            <th
                              key={col}
                              style={w ? { width: w, minWidth: w } : undefined}
                            >
                              <button
                                type="button"
                                className="db-th-btn"
                                onClick={() => handleSortHeader(colIdx, col)}
                                title={`按 ${col} 排序`}
                              >
                                <span className="db-th-label">{col}</span>
                                {sorted ? (
                                  <span className="db-th-sort">
                                    {sorted === 'asc' ? '↑' : '↓'}
                                  </span>
                                ) : null}
                              </button>
                              <span
                                className="db-col-resizer"
                                onMouseDown={(ev) => startColResize(ev, col)}
                                title="拖拽调整列宽"
                              />
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {sortedRows.map((row, rowIdx) => (
                        <tr key={rowIdx}>
                          <td className="db-grid-rownum">{rowIdx + 1}</td>
                          {row.map((val, cellIdx) => {
                            const isNull = val === null || val === undefined;
                            const numeric = !isNull && isNum(val);
                            const fullText = isNull
                              ? 'NULL'
                              : formatCellText(val);
                            const colWidth = colWidths[result.columns[cellIdx]];
                            return (
                              <td
                                key={cellIdx}
                                className={numeric ? 'num' : undefined}
                                style={
                                  colWidth
                                    ? { maxWidth: colWidth }
                                    : undefined
                                }
                                title={`${fullText}\n（点击复制单元格）`}
                                onClick={() => void copyCell(val)}
                              >
                                {isNull ? (
                                  <span className="db-cell-null">NULL</span>
                                ) : (
                                  fullText
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : null}
          </div>
        </div>
      </div>

      {pendingConfirm ? (
        <div
          className="db-confirm-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="确认执行危险 SQL"
        >
          <div className="db-confirm-card">
            <h4>确认执行高风险写操作？</h4>
            <p className="db-confirm-reason">{pendingConfirm.reason}</p>
            {typeof pendingConfirm.estimatedRows === 'number' ? (
              <p className="db-confirm-impact">
                预计受影响行数：<strong>{pendingConfirm.estimatedRows}</strong> 行
              </p>
            ) : null}
            <pre className="db-confirm-sql">{pendingConfirm.sql}</pre>
            <div className="db-confirm-actions">
              <button
                type="button"
                className="ghost"
                onClick={() => setPendingConfirm(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="db-confirm-danger"
                onClick={() => {
                  const targetSql = pendingConfirm.sql;
                  setPendingConfirm(null);
                  void executeConfirmed(targetSql);
                }}
              >
                确认执行
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
