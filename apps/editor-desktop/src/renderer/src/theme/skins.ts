import * as monaco from 'monaco-editor';

/** 明暗基调：决定 data-theme（沿用已有的 light 覆盖规则）与 Monaco 基础主题 */
export type ThemeBase = 'light' | 'dark';

export interface Skin {
  id: string;
  name: string;
  base: ThemeBase;
  /** 覆盖到 :root 的 CSS 变量；内置浅色/深色为空，直接用 tokens.css */
  vars: Record<string, string>;
  /** Monaco 主题名 */
  monacoTheme: string;
  /** 设置页缩略预览用的几种代表色 */
  preview: { bg: string; side: string; bar: string; text: string; accent: string };
}

interface Palette {
  bg: string;
  side: string;
  /** 顶栏 / 标签栏 / 聊天头 */
  bar: string;
  /** 弹窗、输入框外壳、AI 消息 */
  elevated: string;
  /** 输入框、代码块、终端 */
  sunken: string;
  hover: string;
  active: string;
  border: string;
  borderStrong: string;
  text: string;
  textStrong: string;
  dim: string;
  accent: string;
  accentStrong: string;
  link: string;
  userMsg: string;
}

function mix(color: string, percent: number): string {
  return `color-mix(in srgb, ${color} ${percent}%, transparent)`;
}

function varsFromPalette(p: Palette): Record<string, string> {
  return {
    '--bg': p.bg,
    '--bg-side': p.side,
    '--bg-elevated': p.elevated,
    '--bg-hover': p.hover,
    '--bg-active': p.active,
    '--border': p.border,
    '--text': p.text,
    '--text-dim': p.dim,
    '--accent': p.accent,
    '--accent-strong': p.accentStrong,
    '--accent-soft': mix(p.accent, 16),
    '--surface': p.sunken,
    '--surface-raised': p.elevated,
    '--bg-subtle': p.sunken,
    '--border-subtle': mix(p.border, 55),
    '--focus-ring': mix(p.accent, 18),
    '--bg-topbar': p.bar,
    '--bg-mode-switch': p.bar,
    '--bg-tabbar': p.bar,
    '--bg-chat-header': p.bar,
    '--bg-input-wrap': p.elevated,
    '--bg-input': p.sunken,
    '--bg-input-focus': p.sunken,
    '--bg-code': p.sunken,
    '--bg-terminal': p.sunken,
    '--bg-terminal-tab': p.elevated,
    '--bg-terminal-tab-active': p.active,
    '--bg-modal': p.elevated,
    '--bg-user-msg': p.userMsg,
    '--bg-assistant-msg': p.elevated,
    '--bg-thought': p.sunken,
    '--border-strong': p.borderStrong,
    '--border-soft': p.borderStrong,
    '--border-thought': mix(p.accent, 45),
    '--text-strong': p.textStrong,
    '--text-icon': p.dim,
    '--text-label': p.dim,
    '--text-tab': p.text,
    '--thought-accent': p.accent,
    '--link': p.link,
    '--code-inline-bg': mix(p.text, 9),
    '--table-head-bg': mix(p.text, 6),
    '--selection-bg': mix(p.accent, 38),
    '--panel': p.bg,
    '--muted': p.dim,
  };
}

function hexAlpha(hex: string, alpha: number): string {
  const a = Math.round(alpha * 255)
    .toString(16)
    .padStart(2, '0');
  return `${hex}${a}`;
}

function paletteSkin(
  id: string,
  name: string,
  base: ThemeBase,
  p: Palette,
): Skin {
  return {
    id,
    name,
    base,
    vars: varsFromPalette(p),
    monacoTheme: `skin-${id}`,
    preview: {
      bg: p.bg,
      side: p.side,
      bar: p.bar,
      text: p.dim,
      accent: p.accent,
    },
  };
}

/** 内置浅色 / 深色：不覆盖变量，保持原有外观 */
const LIGHT: Skin = {
  id: 'light',
  name: '浅色',
  base: 'light',
  vars: {},
  monacoTheme: 'vs',
  preview: {
    bg: '#ffffff',
    side: '#f5f6f8',
    bar: '#e9edf3',
    text: '#9aa3b2',
    accent: '#2f6fdb',
  },
};

const DARK: Skin = {
  id: 'dark',
  name: '深色',
  base: 'dark',
  vars: {},
  monacoTheme: 'vs-dark',
  preview: {
    bg: '#1e1e1e',
    side: '#23252c',
    bar: '#17191f',
    text: '#6f7686',
    accent: '#75a7ff',
  },
};

const EXTRA_SKINS: Skin[] = [
  paletteSkin('nord', 'Nord', 'dark', {
    bg: '#2e3440',
    side: '#292e39',
    bar: '#272c36',
    elevated: '#3b4252',
    sunken: '#2a303b',
    hover: '#353c4a',
    active: '#434c5e',
    border: '#434c5e',
    borderStrong: '#4c566a',
    text: '#d8dee9',
    textStrong: '#eceff4',
    dim: '#9aa5b8',
    accent: '#88c0d0',
    accentStrong: '#5e81ac',
    link: '#88c0d0',
    userMsg: '#3a4a5f',
  }),
  paletteSkin('dracula', 'Dracula', 'dark', {
    bg: '#282a36',
    side: '#21222c',
    bar: '#1e1f29',
    elevated: '#343746',
    sunken: '#1f2029',
    hover: '#343746',
    active: '#44475a',
    border: '#3a3d4d',
    borderStrong: '#565971',
    text: '#f8f8f2',
    textStrong: '#ffffff',
    dim: '#9ea3c0',
    accent: '#bd93f9',
    accentStrong: '#9d6df0',
    link: '#8be9fd',
    userMsg: '#44407a',
  }),
  paletteSkin('midnight', '午夜蓝', 'dark', {
    bg: '#0f1724',
    side: '#0b1220',
    bar: '#09101c',
    elevated: '#172235',
    sunken: '#0b1322',
    hover: '#17233a',
    active: '#1f3150',
    border: '#1f2d45',
    borderStrong: '#2b3f60',
    text: '#dbe5f5',
    textStrong: '#ffffff',
    dim: '#8ea2c2',
    accent: '#4da3ff',
    accentStrong: '#2b7de0',
    link: '#6cb4ff',
    userMsg: '#18365e',
  }),
  paletteSkin('green', '护眼绿', 'light', {
    bg: '#f1f7ee',
    side: '#e6efe1',
    bar: '#dde9d8',
    elevated: '#f8fcf6',
    sunken: '#e9f2e5',
    hover: '#dfead9',
    active: '#d0e2c8',
    border: '#cfdcc8',
    borderStrong: '#b9cbb0',
    text: '#2d3b2a',
    textStrong: '#16210f',
    dim: '#627060',
    accent: '#3f9a5b',
    accentStrong: '#2d7d45',
    link: '#2d7d45',
    userMsg: '#d6ecd2',
  }),
  paletteSkin('paper', '暖纸', 'light', {
    bg: '#fbf6ec',
    side: '#f3ecdd',
    bar: '#ece3d0',
    elevated: '#fffdf8',
    sunken: '#f6efe0',
    hover: '#eee5d2',
    active: '#e5d9c0',
    border: '#e0d5bd',
    borderStrong: '#cdbf9f',
    text: '#3b3226',
    textStrong: '#1f1a12',
    dim: '#7a6d58',
    accent: '#c0762a',
    accentStrong: '#a45f1a',
    link: '#a45f1a',
    userMsg: '#f0e0c0',
  }),
];

/** 「跟随系统」只是一个入口，不对应具体配色 */
export const SYSTEM_SKIN_ID = 'system';

export const SKINS: Skin[] = [LIGHT, DARK, ...EXTRA_SKINS];

export function findSkin(id: string): Skin | undefined {
  return SKINS.find((s) => s.id === id);
}

export function isSkinId(id: string | null): id is string {
  return id === SYSTEM_SKIN_ID || (id !== null && Boolean(findSkin(id)));
}

// 各套配色对应的 Monaco 主题：只覆盖底色/前景/选区，语法配色沿用 vs / vs-dark
for (const skin of EXTRA_SKINS) {
  const v = skin.vars;
  const hexOf = (key: string, fallback: string) => {
    const value = v[key];
    return value && value.startsWith('#') ? value : fallback;
  };
  const bg = hexOf('--bg', '#1e1e1e');
  const text = hexOf('--text', '#d4d4d4');
  const dim = hexOf('--text-dim', '#858585');
  const accent = hexOf('--accent', '#75a7ff');
  const hover = hexOf('--bg-hover', '#2a2d2e');
  const elevated = hexOf('--bg-elevated', '#252526');
  const border = hexOf('--border', '#3c3c3c');
  monaco.editor.defineTheme(skin.monacoTheme, {
    base: skin.base === 'light' ? 'vs' : 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': bg,
      'editor.foreground': text,
      'editorLineNumber.foreground': dim,
      'editorLineNumber.activeForeground': text,
      'editor.lineHighlightBackground': hover,
      'editor.selectionBackground': hexAlpha(accent, 0.35),
      'editor.inactiveSelectionBackground': hexAlpha(accent, 0.2),
      'editorCursor.foreground': accent,
      'editorGutter.background': bg,
      'editorWidget.background': elevated,
      'editorSuggestWidget.background': elevated,
      'editorSuggestWidget.border': border,
      'editorHoverWidget.background': elevated,
      'editorHoverWidget.border': border,
      'scrollbarSlider.background': hexAlpha(dim, 0.28),
      'scrollbarSlider.hoverBackground': hexAlpha(dim, 0.45),
    },
  });
}
