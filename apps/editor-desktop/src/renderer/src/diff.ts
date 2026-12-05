import type { FileChange } from './mode/types';

export interface DiffLine {
  type: 'same' | 'add' | 'del';
  text: string;
  oldNo?: number;
  newNo?: number;
}

export interface AggregatedChange {
  change: FileChange;
  added: number;
  deleted: number;
  count: number;
}

const MAX_DP_CELLS = 4_000_000;

/**
 * 行级 LCS diff。超大文件退化为「整段删除 + 整段新增」，避免 DP 占用过高。
 */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  const n = a.length;
  const m = b.length;

  if (n * m > MAX_DP_CELLS) {
    return [
      ...a.map((text, i) => ({ type: 'del' as const, text, oldNo: i + 1 })),
      ...b.map((text, j) => ({ type: 'add' as const, text, newNo: j + 1 })),
    ];
  }

  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    new Array<number>(m + 1).fill(0),
  );
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] =
        a[i] === b[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ type: 'same', text: a[i], oldNo: i + 1, newNo: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: 'del', text: a[i], oldNo: i + 1 });
      i++;
    } else {
      out.push({ type: 'add', text: b[j], newNo: j + 1 });
      j++;
    }
  }
  while (i < n) {
    out.push({ type: 'del', text: a[i], oldNo: i + 1 });
    i++;
  }
  while (j < m) {
    out.push({ type: 'add', text: b[j], newNo: j + 1 });
    j++;
  }
  return out;
}

/** 一个 diff 块（hunk）：相邻的新增/删除行 */
export interface Hunk {
  id: number;
  beforeStart: number;
  beforeLines: string[];
  afterStart: number;
  afterLines: string[];
}

/** 把行级 diff 分组成 hunk（相邻的非 same 行归为一块） */
export function groupHunks(lines: DiffLine[]): Hunk[] {
  const hunks: Hunk[] = [];
  let i = 0;
  let id = 0;
  while (i < lines.length) {
    if (lines[i].type === 'same') {
      i++;
      continue;
    }
    const first = lines[i];
    const beforeLines: string[] = [];
    const afterLines: string[] = [];
    while (i < lines.length && lines[i].type !== 'same') {
      const l = lines[i];
      if (l.type === 'del') beforeLines.push(l.text);
      else afterLines.push(l.text);
      i++;
    }
    hunks.push({
      id: id++,
      beforeStart: first.oldNo ?? 0,
      beforeLines,
      afterStart: first.newNo ?? 0,
      afterLines,
    });
  }
  return hunks;
}

/**
 * 根据用户选择合并 hunk：
 * accepted 中的 hunk 用 after（新内容），未接受的用 before（旧内容）。
 */
export function mergeHunks(
  before: string,
  after: string,
  accepted: Set<number>,
): string {
  const lines = diffLines(before, after);
  const hunks = groupHunks(lines);
  const result: string[] = [];
  let i = 0;
  let hi = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.type === 'same') {
      result.push(line.text);
      i++;
      continue;
    }
    const hunk = hunks[hi++];
    result.push(...(accepted.has(hunk.id) ? hunk.afterLines : hunk.beforeLines));
    i++;
    while (i < lines.length && lines[i].type !== 'same') i++;
  }
  return result.join('\n');
}

export function changeLabel(kind: string): string {
  switch (kind) {
    case 'created':
      return 'A';
    case 'deleted':
      return 'D';
    case 'renamed':
      return 'R';
    default:
      return 'M';
  }
}

export function changeTitle(kind: string): string {
  switch (kind) {
    case 'created':
      return '新增';
    case 'deleted':
      return '删除';
    case 'renamed':
      return '重命名';
    default:
      return '修改';
  }
}

function normalizeChangeKey(p: string): string {
  return p
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .toLowerCase();
}

/** 计算单条改动的净增删行数；新增/删除直接按行数计算避免 LCS 空行错配 */
export function countDiffLines(
  before: string | undefined,
  after: string | undefined,
  kind: FileChange['kind'],
): { added: number; deleted: number } {
  if (kind === 'created' || before === undefined) {
    return {
      added: after ? after.split('\n').length : 0,
      deleted: 0,
    };
  }
  if (kind === 'deleted' || after === undefined) {
    return {
      added: 0,
      deleted: before ? before.split('\n').length : 0,
    };
  }
  if (before === after) return { added: 0, deleted: 0 };
  const lines = diffLines(before, after);
  let added = 0;
  let deleted = 0;
  for (const l of lines) {
    if (l.type === 'add') added++;
    else if (l.type === 'del') deleted++;
  }
  return { added, deleted };
}

/**
 * 按文件路径合并本轮多次改动：
 * 以第一次修改前的 before 为基线、最后一次 after 为结果，过滤写了又改回原样或新建后又删除的无效条目。
 */
export function aggregateChanges(changes?: FileChange[]): AggregatedChange[] {
  if (!changes?.length) return [];
  const map = new Map<
    string,
    { change: FileChange; count: number; createdInTurn: boolean }
  >();

  for (const e of changes) {
    const key = normalizeChangeKey(e.path);
    if (!key) continue;

    if (e.kind === 'renamed' && e.from) {
      const fromKey = normalizeChangeKey(e.from);
      const fromPrev = map.get(fromKey);
      if (fromPrev && fromKey !== key) {
        map.delete(fromKey);
        map.set(key, {
          change: {
            ...e,
            before:
              fromPrev.change.before !== undefined
                ? fromPrev.change.before
                : e.before,
            from: fromPrev.change.from ?? e.from,
          },
          count: fromPrev.count + 1,
          createdInTurn: fromPrev.createdInTurn,
        });
        continue;
      }
    }

    const prev = map.get(key);
    if (!prev) {
      map.set(key, {
        change: e,
        count: 1,
        createdInTurn: e.kind === 'created',
      });
      continue;
    }

    if (e.kind === 'deleted' && prev.createdInTurn) {
      map.delete(key);
      continue;
    }

    const nextKind: FileChange['kind'] =
      e.kind === 'deleted'
        ? 'deleted'
        : prev.createdInTurn
          ? 'created'
          : prev.change.kind === 'renamed'
            ? 'renamed'
            : e.kind;

    map.set(key, {
      change: {
        ...e,
        kind: nextKind,
        before:
          prev.change.before !== undefined ? prev.change.before : e.before,
        from: prev.change.from ?? e.from,
      },
      count: prev.count + 1,
      createdInTurn: prev.createdInTurn,
    });
  }

  const out: AggregatedChange[] = [];
  for (const entry of map.values()) {
    const c = entry.change;
    if (
      c.kind === 'modified' &&
      c.before !== undefined &&
      c.after !== undefined &&
      c.before === c.after
    ) {
      continue;
    }
    const { added, deleted } = countDiffLines(c.before, c.after, c.kind);
    out.push({ change: c, added, deleted, count: entry.count });
  }
  return out;
}

/** 拆出文件名与所属目录，便于列表里文件名加粗、目录弱化显示 */
export function splitPathParts(path: string): { name: string; dir: string } {
  const norm = path.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  const idx = norm.lastIndexOf('/');
  if (idx < 0) return { name: norm, dir: '' };
  return { name: norm.slice(idx + 1), dir: norm.slice(0, idx) };
}

/** 计算 5 格迷你改动比例条 */
export function changeRatioBlocks(
  added: number,
  deleted: number,
  totalBlocks = 5,
): Array<'add' | 'del' | 'empty'> {
  const sum = added + deleted;
  if (sum <= 0) return Array.from({ length: totalBlocks }, () => 'empty');

  const minFilled = added > 0 && deleted > 0 ? 2 : 1;
  const filled = Math.min(
    totalBlocks,
    Math.max(minFilled, Math.round(Math.log2(sum + 1) * 0.9)),
  );

  let addCount = 0;
  let delCount = 0;
  if (added > 0 && deleted > 0) {
    addCount = Math.max(
      1,
      Math.min(filled - 1, Math.round((added / sum) * filled)),
    );
    delCount = filled - addCount;
  } else if (added > 0) {
    addCount = filled;
  } else {
    delCount = filled;
  }

  const out: Array<'add' | 'del' | 'empty'> = [];
  for (let i = 0; i < addCount; i++) out.push('add');
  for (let i = 0; i < delCount; i++) out.push('del');
  while (out.length < totalBlocks) out.push('empty');
  return out;
}

/** 生成回滚确认提示的影响范围描述 */
export function describeRevertImpact(changes: FileChange[]): string {
  const items = aggregateChanges(changes);
  if (!items.length) return '将回滚本次改动';
  let created = 0;
  let modified = 0;
  let deleted = 0;
  let renamed = 0;
  for (const { change } of items) {
    if (change.kind === 'created') created++;
    else if (change.kind === 'deleted') deleted++;
    else if (change.kind === 'renamed') renamed++;
    else modified++;
  }
  const parts: string[] = [];
  if (created > 0) parts.push(`删除 ${created} 个新增文件`);
  if (modified > 0) parts.push(`还原 ${modified} 个修改文件`);
  if (deleted > 0) parts.push(`恢复 ${deleted} 个已删除文件`);
  if (renamed > 0) parts.push(`还原 ${renamed} 个重命名文件`);
  return parts.length ? `将${parts.join('、')}` : '将回滚本次改动';
}
