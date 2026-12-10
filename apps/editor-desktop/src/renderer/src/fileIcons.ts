/** 提取文件名 */
export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** 扩展名 → 图标类型 */
const ICON_KINDS: Record<string, string> = {
  tsx: 'react',
  jsx: 'react',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  jsonc: 'json',
  css: 'style',
  scss: 'style',
  less: 'style',
  md: 'markdown',
  mdx: 'markdown',
  html: 'html',
  htm: 'html',
  go: 'go',
  java: 'java',
  py: 'python',
  pyw: 'python',
  pyi: 'python',
  c: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  h: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  cs: 'csharp',
  php: 'php',
  rb: 'ruby',
  rs: 'rust',
  swift: 'swift',
  kt: 'kotlin',
  kts: 'kotlin',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  bat: 'shell',
  cmd: 'shell',
  ps1: 'shell',
  sql: 'sql',
  vue: 'vue',
  yaml: 'yaml',
  yml: 'yaml',
  xml: 'xml',
  toml: 'toml',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  bmp: 'image',
  ico: 'image',
  avif: 'image',
  svg: 'image',
};

/** 图标类型 → 显示文本 */
const ICON_LABELS: Record<string, string> = {
  react: '<>',
  typescript: 'TS',
  javascript: 'JS',
  json: '{}',
  style: '#',
  markdown: 'M',
  html: '5',
  go: 'GO',
  java: 'JAVA',
  python: 'PY',
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  php: 'PHP',
  ruby: 'RB',
  rust: 'RS',
  swift: 'Swift',
  kotlin: 'KT',
  shell: 'SH',
  sql: 'SQL',
  vue: 'Vue',
  yaml: 'YML',
  xml: 'XML',
  toml: 'TOML',
  image: 'IMG',
};

export function fileIconKind(path: string): string {
  const extension = fileName(path).split('.').pop()?.toLowerCase() ?? '';
  return ICON_KINDS[extension] ?? 'default';
}

export function fileIconLabel(path: string): string {
  return ICON_LABELS[fileIconKind(path)] ?? '·';
}

const LANGUAGE_NAMES: Record<string, string> = {
  typescript: 'TypeScript',
  javascript: 'JavaScript',
  java: 'Java',
  python: 'Python',
  json: 'JSON',
  markdown: 'Markdown',
  css: 'CSS',
  scss: 'SCSS',
  less: 'LESS',
  html: 'HTML',
  go: 'Go',
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  php: 'PHP',
  ruby: 'Ruby',
  rust: 'Rust',
  swift: 'Swift',
  kotlin: 'Kotlin',
  scala: 'Scala',
  shell: 'Shell',
  sql: 'SQL',
  yaml: 'YAML',
  xml: 'XML',
  dockerfile: 'Dockerfile',
  powershell: 'PowerShell',
  bat: 'Batch',
  ini: 'INI',
  graphql: 'GraphQL',
  protobuf: 'Protobuf',
  dart: 'Dart',
  elixir: 'Elixir',
  clojure: 'Clojure',
  fsharp: 'F#',
  lua: 'Lua',
  perl: 'Perl',
  r: 'R',
  plaintext: 'Plain Text',
};

export function languageDisplayName(langId: string): string {
  return LANGUAGE_NAMES[langId] ?? langId;
}

/** 是否可通过内置浏览器直接预览的文件类型 */
export function isBrowserPreviewableFile(path: string): boolean {
  return /\.(?:html?|svg)$/i.test(path.trim());
}

/** 是否为可内置预览的位图图片格式（SVG 保持可编辑文本 + 浏览器预览） */
export function isImageFile(path: string): boolean {
  return /\.(?:png|jpe?g|gif|webp|bmp|ico|avif)$/i.test(path.trim());
}

/** 是否为 Markdown 文档 */
export function isMarkdownFile(path: string): boolean {
  return /\.(?:md|mdx|markdown)$/i.test(path.trim());
}

/** 归一化聊天/步骤里的文件名或相对路径；非法标识（空白、URL、纯命令、目录）返回 null */
export function normalizeFileCandidate(raw: string): string | null {
  let clean = raw.trim().replace(/\\/g, '/');
  if (!clean || /\s/.test(clean) || /^https?:\/\//i.test(clean)) return null;
  clean = clean
    .replace(/#L\d+(?:-L?\d+)?$/i, '')
    .replace(/:\d+(?::\d+)?$/, '')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
  if (!clean || clean.endsWith('/')) return null;
  if (!clean.includes('.') && !clean.includes('/')) return null;
  return clean;
}

function normalizeListedPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

/** 按「精确区分大小写 → 后缀区分大小写 → 精确忽略大小写 → 后缀忽略大小写」优先级匹配 */
function findPathMatches(target: string, list: string[]): string[] {
  const suffix = `/${target}`;
  const targetLower = target.toLowerCase();
  const suffixLower = `/${targetLower}`;

  const exact: string[] = [];
  const suf: string[] = [];
  const exactCi: string[] = [];
  const sufCi: string[] = [];

  for (const item of list) {
    const norm = normalizeListedPath(item);
    if (!norm) continue;
    if (norm === target) exact.push(item);
    else if (norm.endsWith(suffix)) suf.push(item);
    else {
      const normLower = norm.toLowerCase();
      if (normLower === targetLower) exactCi.push(item);
      else if (normLower.endsWith(suffixLower)) sufCi.push(item);
    }
  }

  if (exact.length) return exact;
  if (suf.length) return suf;
  if (exactCi.length) return exactCi;
  if (sufCi.length) return sufCi;
  return [];
}

/**
 * 将相对路径或简写路径解析为工作区实时目录树中的完整路径（带根目录前缀），
 * 可借助本轮优先路径列表（changes/工具操作路径）消除同名文件歧义；不存在或仍歧义返回 null。
 */
export function resolveWorkspacePath(
  raw: string,
  workspaceFiles: string[],
  preferredPaths?: string[],
): string | null {
  const clean = normalizeFileCandidate(raw);
  if (!clean || !workspaceFiles.length) return null;

  if (preferredPaths?.length) {
    const prefMatches = findPathMatches(clean, preferredPaths);
    for (const pref of prefMatches) {
      const cleanPref = normalizeListedPath(pref);
      if (!cleanPref) continue;
      const wsFromPref = findPathMatches(cleanPref, workspaceFiles);
      if (wsFromPref.length === 1) return wsFromPref[0];
    }
  }

  const matches = findPathMatches(clean, workspaceFiles);
  if (matches.length === 1) return matches[0];

  if (matches.length > 1 && preferredPaths?.length) {
    const parentDirs = new Set<string>();
    for (const p of preferredPaths) {
      const norm = normalizeListedPath(p);
      const slash = norm.lastIndexOf('/');
      if (slash > 0) parentDirs.add(norm.slice(0, slash));
    }
    if (parentDirs.size) {
      const narrowed = matches.filter((m) => {
        const norm = normalizeListedPath(m);
        for (const dir of parentDirs) {
          if (norm.startsWith(`${dir}/`) || norm.includes(`/${dir}/`)) {
            return true;
          }
        }
        return false;
      });
      if (narrowed.length === 1) return narrowed[0];
    }
  }

  return null;
}

/** 在候选路径列表（如本轮工具操作过的文件路径）里做唯一匹配 */
export function matchUniquePath(
  raw: string,
  candidates: string[],
): string | null {
  const clean = normalizeFileCandidate(raw);
  if (!clean || !candidates.length) return null;
  const matches = findPathMatches(clean, candidates);
  return matches.length === 1 ? matches[0] : null;
}
