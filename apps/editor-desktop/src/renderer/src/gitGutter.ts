import { diffLines } from './diff';

export interface GutterChange {
  kind: 'added' | 'modified' | 'deleted';
  startLine: number;
  endLine: number;
}

const normalizeEol = (s: string): string => s.replace(/\r\n/g, '\n');

/**
 * 计算当前编辑器内容相对 HEAD 的行级增/改/删范围，用于左侧 Gutter 标记。
 * 先裁剪公共前后缀，只对中间改动窗口跑 LCS，保证大文件编辑响应流畅。
 */
export function computeGutterChanges(
  baseText: string,
  currentText: string,
): GutterChange[] {
  const base = normalizeEol(baseText);
  const curr = normalizeEol(currentText);
  if (base === curr) return [];

  const a = base.split('\n');
  const b = curr.split('\n');

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    a.length - 1 - suffix >= prefix &&
    b.length - 1 - suffix >= prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  const baseLineOffset = prefix + 1;

  if (aMid.length === 0 && bMid.length > 0) {
    return [
      {
        kind: 'added',
        startLine: baseLineOffset,
        endLine: baseLineOffset + bMid.length - 1,
      },
    ];
  }

  if (bMid.length === 0 && aMid.length > 0) {
    const line = Math.max(1, baseLineOffset - 1);
    return [{ kind: 'deleted', startLine: line, endLine: line }];
  }

  const lines = diffLines(aMid.join('\n'), bMid.join('\n'));
  const changes: GutterChange[] = [];
  let newLine = baseLineOffset;
  let i = 0;

  while (i < lines.length) {
    if (lines[i].type === 'same') {
      newLine++;
      i++;
      continue;
    }

    const startLine = newLine;
    let delCount = 0;
    let addCount = 0;
    while (i < lines.length && lines[i].type !== 'same') {
      if (lines[i].type === 'del') {
        delCount++;
      } else {
        addCount++;
        newLine++;
      }
      i++;
    }

    if (delCount > 0 && addCount > 0) {
      changes.push({
        kind: 'modified',
        startLine,
        endLine: startLine + addCount - 1,
      });
    } else if (addCount > 0) {
      changes.push({
        kind: 'added',
        startLine,
        endLine: startLine + addCount - 1,
      });
    } else if (delCount > 0) {
      const line = Math.max(1, startLine - 1);
      changes.push({ kind: 'deleted', startLine: line, endLine: line });
    }
  }

  return changes;
}
