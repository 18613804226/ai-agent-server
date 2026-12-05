const WRITE_TOOLS = new Set([
  'execute_sql',
  'write_file',
  'edit_file',
  'apply_patch',
  'delete_file',
  'move_file',
  'create_directory',
  'run_terminal',
]);

const FILE_WRITE_TOOLS = new Set([
  'write_file',
  'edit_file',
  'apply_patch',
  'create_directory',
  'move_file',
]);

export type StepBadgeKind = 'read' | 'write' | 'exec' | 'delete' | 'think';

export type ToolOutcome = {
  state: 'running' | 'ok' | 'fail';
  failMeta?: string;
};

/** 是否属于写入 / 修改 / 命令执行类工具 */
export function isWriteTool(name: string): boolean {
  return WRITE_TOOLS.has(name);
}

/** 是否属于可连续合并的文件写入类工具 */
export function isFileWriteTool(name: string): boolean {
  return FILE_WRITE_TOOLS.has(name);
}

const SYSTEM_META_RE =
  /^\s*(当前模型：[^\n]*?循环上限：\d+\s*轮|当前模型：[^\n]+)/;

/** 是否是主进程注入的模型/轮数系统元信息 */
export function isSystemMetaThought(text: string): boolean {
  return /^当前模型：/.test(text.trim());
}

/** 分离主进程注入的「当前模型 / 循环上限」系统元信息与后续真实推理文本 */
export function splitSystemMetaThought(text: string): {
  meta: string | null;
  rest: string;
} {
  const m = SYSTEM_META_RE.exec(text);
  if (!m) return { meta: null, rest: text };
  return {
    meta: m[1].trim(),
    rest: text.slice(m[0].length).trim(),
  };
}

/** 写入类工具的橙色标签文本（兼容内联审批卡片） */
export function writeTagLabel(name: string): string | null {
  switch (name) {
    case 'delete_file':
      return '删除';
    case 'run_terminal':
      return '执行';
    case 'execute_sql':
    case 'write_file':
    case 'edit_file':
    case 'apply_patch':
    case 'move_file':
    case 'create_directory':
      return '写入';
    default:
      return null;
  }
}

/** 按工具分类返回定宽徽章类型与文案：读取（灰）/ 写入（橙）/ 执行（蓝）/ 删除（红） */
export function toolBadge(name: string): {
  kind: StepBadgeKind;
  label: string;
} {
  switch (name) {
    case 'delete_file':
      return { kind: 'delete', label: '删除' };
    case 'execute_sql':
    case 'write_file':
    case 'edit_file':
    case 'apply_patch':
    case 'move_file':
    case 'create_directory':
      return { kind: 'write', label: '写入' };
    case 'run_terminal':
    case 'verify_workspace':
    case 'http_request':
    case 'open_in_browser':
      return { kind: 'exec', label: '执行' };
    default:
      return { kind: 'read', label: '读取' };
  }
}

/** 解析工具返回结果里的退出码或失败状态，避免失败命令仍显示 ✓ */
export function parseToolOutcome(name: string, result?: string): ToolOutcome {
  if (result === undefined) return { state: 'running' };
  const trimmed = result.trim();
  const codeMatch = trimmed.match(
    /(?:（退出码\s*(-?\d+)）|exit\s+code[:\s]+(-?\d+))/i,
  );
  if (codeMatch) {
    const code = Number(codeMatch[1] ?? codeMatch[2]);
    if (!Number.isNaN(code) && code !== 0) {
      return { state: 'fail', failMeta: `退出码 ${code}` };
    }
  }
  if (/^(?:用户拒绝执行|工具被策略拒绝)/.test(trimmed)) {
    return { state: 'fail', failMeta: '已拒绝' };
  }
  if (
    /^(?:工具执行出错|命令执行失败|请求失败|git\s+\w+\s+失败|SQL\s*执行失败|查询失败|未知工具|错误：|⚠️)/i.test(
      trimmed,
    ) ||
    ((name === 'verify_workspace' || name === 'run_terminal') &&
      /(?:❌|\bFAIL\b|未通过|验证失败)/.test(trimmed))
  ) {
    return { state: 'fail', failMeta: '失败' };
  }
  return { state: 'ok' };
}

/** 提取步骤行主目标（不再重复动词，让「[写入] go-service/go.mod」一目了然） */
export function toolTarget(
  name: string,
  args?: Record<string, unknown>,
): string {
  const a = (args ?? {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const firstLine = (v: unknown) =>
    s(v)
      .split(/\r?\n/)
      .find((line) => line.trim())
      ?.replace(/\s+/g, ' ') ?? '';

  switch (name) {
    case 'read_file':
    case 'write_file':
    case 'edit_file':
    case 'delete_file':
    case 'create_directory':
      return s(a.path) || name;
    case 'list_dir':
      return s(a.path) || '.';
    case 'apply_patch': {
      const path = s(a.path);
      if (path) return path;
      const edits = Array.isArray(a.edits) ? (a.edits as unknown[]) : [];
      return edits.length ? `${edits.length} 处补丁` : 'apply_patch';
    }
    case 'move_file':
      return `${s(a.from)} → ${s(a.to)}`;
    case 'search_files':
      return `/${s(a.pattern)}/`;
    case 'glob':
      return s(a.pattern) || '*';
    case 'run_terminal':
      return firstLine(a.command) || name;
    case 'http_request':
      return `${s(a.method) || 'GET'} ${s(a.url)}`.trim();
    case 'git_status':
      return 'git status';
    case 'git_diff':
      return s(a.path) || 'git diff';
    case 'query_database':
    case 'execute_sql':
      return firstLine(a.sql) || name;
    case 'get_database_schema':
      return '数据库表结构';
    case 'ask_user':
      return s(a.question) || '向用户提问';
    case 'todo_write': {
      const todos = Array.isArray(a.todos) ? (a.todos as unknown[]) : [];
      return todos.length ? `任务清单 (${todos.length})` : '任务清单';
    }
    case 'verify_workspace':
      return '工作区验证';
    case 'open_in_browser':
      return s(a.url) || name;
    default:
      return name.startsWith('mcp_')
        ? name.slice(4).replace(/_/g, '/')
        : name;
  }
}

/** 把工具入参提炼成单行可读摘要 */
export function toolSummary(
  name: string,
  args?: Record<string, unknown>,
): string {
  const a = (args ?? {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const firstLine = (v: unknown) =>
    s(v).split(/\r?\n/)[0]?.replace(/\s+/g, ' ') ?? '';

  switch (name) {
    case 'read_file':
      return `读取 ${s(a.path)}`;
    case 'write_file':
      return `写入 ${s(a.path)}`;
    case 'edit_file':
      return `编辑 ${s(a.path)}`;
    case 'apply_patch': {
      const edits = Array.isArray(a.edits) ? (a.edits as unknown[]) : [];
      return `应用补丁 ${edits.length} 处`;
    }
    case 'delete_file':
      return `删除 ${s(a.path)}`;
    case 'move_file':
      return `移动 ${s(a.from)} → ${s(a.to)}`;
    case 'create_directory':
      return `创建目录 ${s(a.path)}`;
    case 'list_dir':
      return `列出 ${s(a.path) || '.'}`;
    case 'search_files':
      return `搜索 /${s(a.pattern)}/`;
    case 'glob':
      return `查找文件 ${s(a.pattern)}`;
    case 'run_terminal':
      return firstLine(a.command);
    case 'http_request':
      return `${s(a.method) || 'GET'} ${s(a.url)}`;
    case 'git_status':
      return 'git status';
    case 'git_diff':
      return `git diff ${s(a.path ?? '')}`.trim();
    case 'query_database':
      return firstLine(a.sql) || '执行只读查询';
    case 'execute_sql':
      return firstLine(a.sql) || '执行写 SQL';
    case 'get_database_schema':
      return '获取数据库表结构';
    case 'ask_user':
      return s(a.question) || '向用户提问';
    case 'todo_write': {
      const todos = Array.isArray(a.todos) ? (a.todos as unknown[]) : [];
      return todos.length ? `更新任务清单 (${todos.length})` : '更新任务清单';
    }
    case 'verify_workspace':
      return '验证工作区';
    case 'open_in_browser':
      return `打开预览 ${s(a.url)}`;
    default:
      return name.startsWith('mcp_')
        ? `MCP · ${name.slice(4).replace(/_/g, '/')}`
        : name;
  }
}

/** 提取数据库工具里的完整 SQL 字符串 */
export function extractSql(
  name: string,
  args?: Record<string, unknown>,
): string | null {
  if (name !== 'execute_sql' && name !== 'query_database') return null;
  const sql = args?.sql;
  if (typeof sql !== 'string') return null;
  const trimmed = sql.trim();
  return trimmed || null;
}

/** 单步耗时格式化（<=0 或未知返回空串） */
export function formatStepDuration(ms?: number): string {
  if (ms == null || ms <= 0) return '';
  if (ms < 1000) return `${(ms / 1000).toFixed(1)}s`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.floor(sec % 60);
  return `${min}:${rem.toString().padStart(2, '0')}`;
}
