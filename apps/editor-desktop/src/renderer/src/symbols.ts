export type SymbolKind =
  | 'function'
  | 'class'
  | 'interface'
  | 'type'
  | 'enum'
  | 'method'
  | 'variable'
  | 'heading'
  | 'selector'
  | 'key';

export interface FileSymbol {
  name: string;
  kind: SymbolKind;
  kindLabel: string;
  line: number;
  column: number;
  detail?: string;
}

const KIND_LABELS: Record<SymbolKind, string> = {
  function: 'fn',
  class: 'cls',
  interface: 'iface',
  type: 'type',
  enum: 'enum',
  method: 'mtd',
  variable: 'var',
  heading: 'H',
  selector: 'css',
  key: 'key',
};

function makeSymbol(
  name: string,
  kind: SymbolKind,
  line: number,
  column = 1,
  detail?: string,
): FileSymbol {
  return {
    name,
    kind,
    kindLabel: detail || KIND_LABELS[kind],
    line,
    column,
    detail,
  };
}

function isTsLike(lang: string, path: string): boolean {
  if (
    ['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(
      lang,
    )
  ) {
    return true;
  }
  return /\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(path);
}

/** 轻量级零延迟文件符号提取，支持 TS/JS、Python、Go、Java/Rust/C 系、CSS、Markdown 与 JSON */
export function extractFileSymbols(
  content: string,
  languageId: string,
  filePath = '',
): FileSymbol[] {
  if (!content) return [];
  const lines = content.split(/\r?\n/);
  const symbols: FileSymbol[] = [];
  const seen = new Set<string>();

  const push = (
    name: string,
    kind: SymbolKind,
    lineIdx: number,
    rawLine: string,
    detail?: string,
  ) => {
    const clean = name.trim();
    if (!clean) return;
    const key = `${lineIdx + 1}:${clean}`;
    if (seen.has(key)) return;
    seen.add(key);
    const colIdx = rawLine.indexOf(clean);
    symbols.push(
      makeSymbol(
        clean,
        kind,
        lineIdx + 1,
        colIdx >= 0 ? colIdx + 1 : 1,
        detail,
      ),
    );
  };

  const lowerLang = languageId.toLowerCase();
  const ext = filePath.split('.').pop()?.toLowerCase() ?? '';

  if (lowerLang === 'markdown' || ext === 'md' || ext === 'mdx') {
    let inFence = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const m = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
      if (m) {
        push(m[2], 'heading', i, line, `H${m[1].length}`);
      }
    }
    return symbols;
  }

  if (lowerLang === 'json' || lowerLang === 'jsonc' || ext === 'json') {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const m = line.match(/^  "([^"]+)"\s*:/);
      if (m) {
        push(m[1], 'key', i, line);
      }
    }
    return symbols;
  }

  if (
    lowerLang === 'css' ||
    lowerLang === 'scss' ||
    lowerLang === 'less' ||
    ['css', 'scss', 'less'].includes(ext)
  ) {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('/*') || trimmed.startsWith('//')) {
        continue;
      }
      const atRule = trimmed.match(/^(@(?:keyframes|mixin|media)\s+[^{;]+)/);
      if (atRule) {
        push(atRule[1], 'selector', i, line);
        continue;
      }
      if (!trimmed.startsWith('}') && /^([.#a-zA-Z*[:@][^{};]+)\s*\{\s*$/.test(trimmed)) {
        const sel = trimmed.replace(/\s*\{\s*$/, '');
        if (sel.length <= 80 && !sel.includes(': ') ) {
          push(sel, 'selector', i, line);
        }
      }
    }
    return symbols;
  }

  if (lowerLang === 'python' || ext === 'py') {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const cls = line.match(/^(\s*)class\s+([A-Za-z_]\w*)/);
      if (cls) {
        push(cls[2], 'class', i, line);
        continue;
      }
      const fn = line.match(/^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/);
      if (fn) {
        push(fn[2], fn[1].length > 0 ? 'method' : 'function', i, line);
      }
    }
    return symbols;
  }

  if (lowerLang === 'go' || ext === 'go') {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const mtd = line.match(/^func\s*\(([^)]+)\)\s+([A-Za-z_]\w*)\s*\(/);
      if (mtd) {
        push(mtd[2], 'method', i, line);
        continue;
      }
      const fn = line.match(/^func\s+([A-Za-z_]\w*)\s*[\[|(]/);
      if (fn) {
        push(fn[1], 'function', i, line);
        continue;
      }
      const tp = line.match(/^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/);
      if (tp) {
        push(tp[1], tp[2] === 'interface' ? 'interface' : 'class', i, line, tp[2]);
        continue;
      }
      const tpAlias = line.match(/^type\s+([A-Za-z_]\w*)\b/);
      if (tpAlias) {
        push(tpAlias[1], 'type', i, line);
      }
    }
    return symbols;
  }

  if (isTsLike(lowerLang, filePath)) {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      let m: RegExpMatchArray | null;
      if (
        (m = line.match(
          /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/,
        ))
      ) {
        push(m[1], 'function', i, line);
      } else if (
        (m = line.match(
          /^\s*(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
        ))
      ) {
        push(m[1], 'class', i, line);
      } else if (
        (m = line.match(/^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/))
      ) {
        push(m[1], 'interface', i, line);
      } else if (
        (m = line.match(/^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*[=<]/))
      ) {
        push(m[1], 'type', i, line);
      } else if (
        (m = line.match(
          /^\s*(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/,
        ))
      ) {
        push(m[1], 'enum', i, line);
      } else if (
        (m = line.match(
          /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
        ))
      ) {
        push(m[1], 'function', i, line);
      } else if (
        (m = line.match(/^\s*export\s+(?:const|let)\s+([A-Za-z_$][\w$]*)\b/))
      ) {
        push(m[1], 'variable', i, line);
      }
    }
    return symbols;
  }

  // 通用 C / Java / Rust / PHP / Ruby 兜底匹配
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    let m: RegExpMatchArray | null;
    if (
      (m = line.match(
        /^\s*(?:pub(?:\([^)]*\))?\s+|public\s+|private\s+|protected\s+|abstract\s+|final\s+|static\s+)*(?:class|struct|trait|impl)\s+([A-Za-z_]\w*)/,
      ))
    ) {
      push(m[1], 'class', i, line);
    } else if (
      (m = line.match(
        /^\s*(?:pub\s+|public\s+|private\s+|protected\s+)?interface\s+([A-Za-z_]\w*)/,
      ))
    ) {
      push(m[1], 'interface', i, line);
    } else if (
      (m = line.match(
        /^\s*(?:pub\s+|public\s+)?enum\s+([A-Za-z_]\w*)/,
      ))
    ) {
      push(m[1], 'enum', i, line);
    } else if (
      (m = line.match(
        /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn|function)\s+([A-Za-z_]\w*)\s*[<(]/,
      ))
    ) {
      push(m[1], 'function', i, line);
    } else if (
      (m = line.match(
        /^\s*(?:public|private|protected|static|final|synchronized|override|\s)+\s+[A-Za-z_][\w<>[\],\s]*\s+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:throws\s+[^{]+)?\{?\s*$/,
      ))
    ) {
      if (!['if', 'for', 'while', 'switch', 'catch'].includes(m[1])) {
        push(m[1], 'method', i, line);
      }
    }
  }

  return symbols;
}
