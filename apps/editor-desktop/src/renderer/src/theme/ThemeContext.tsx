import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  SKINS,
  SYSTEM_SKIN_ID,
  findSkin,
  isSkinId,
  type Skin,
  type ThemeBase,
} from './skins';

/** 明暗基调（沿用 data-theme，已有的 light 覆盖规则继续生效） */
export type Theme = ThemeBase;

interface ThemeContextValue {
  /** 当前生效的明暗基调 */
  theme: Theme;
  /** 当前选择的皮肤 id（可能是 'system'） */
  skinId: string;
  /** 当前生效的皮肤 */
  skin: Skin;
  /** Monaco 主题名 */
  monacoTheme: string;
  skins: Skin[];
  setSkinId: (id: string) => void;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);
const THEME_KEY = 'editor_theme';
const SKIN_KEY = 'editor_skin';

function systemTheme(): Theme {
  if (typeof window.matchMedia !== 'function') return 'dark';
  return window.matchMedia('(prefers-color-scheme: light)').matches
    ? 'light'
    : 'dark';
}

function initialSkinId(): string {
  const saved = localStorage.getItem(SKIN_KEY);
  if (isSkinId(saved)) return saved;
  // 兼容旧版本只存了 light / dark
  const legacy = localStorage.getItem(THEME_KEY);
  if (legacy === 'light' || legacy === 'dark') return legacy;
  return SYSTEM_SKIN_ID;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [skinId, setSkinIdState] = useState<string>(initialSkinId);
  const [sysTheme, setSysTheme] = useState<Theme>(systemTheme);
  const prevTheme = useRef<Theme | null>(null);
  const appliedVars = useRef<string[]>([]);

  const skin: Skin = useMemo(() => {
    if (skinId === SYSTEM_SKIN_ID) return findSkin(sysTheme)!;
    return findSkin(skinId) ?? findSkin('dark')!;
  }, [skinId, sysTheme]);
  const theme = skin.base;

  // layout effect：在浏览器绘制前把 CSS 变量、color-scheme、原生 IPC 一起落定，
  // 避免「网页先变、标题栏和 Monaco 慢一帧」。切换瞬间还统一禁用过渡。
  useLayoutEffect(() => {
    const root = document.documentElement;
    const switching =
      prevTheme.current !== null && prevTheme.current !== theme;
    if (switching) root.classList.add('theme-switching');

    // 同步 IPC 先发出：主进程在系统层刷完窗口按钮底色后才返回，
    // 随后同一帧里网页才写入新的 CSS 变量，两者一起在下次绘制中生效
    window.electron?.setTheme?.(theme);
    root.dataset.theme = theme;
    root.dataset.skin = skin.id;
    root.style.colorScheme = theme;

    for (const key of appliedVars.current) root.style.removeProperty(key);
    appliedVars.current = Object.keys(skin.vars);
    for (const [key, value] of Object.entries(skin.vars)) {
      root.style.setProperty(key, value);
    }

    if (switching) {
      // 强制这一帧应用「禁用过渡」，颜色一次性翻完；下一帧恢复 hover 等动效
      void root.offsetWidth;
      requestAnimationFrame(() => {
        root.classList.remove('theme-switching');
      });
    }
    prevTheme.current = theme;
  }, [theme, skin]);

  // 跟踪系统明暗变化：仅在选择「跟随系统」时才会影响界面
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = (event: MediaQueryListEvent) => {
      setSysTheme(event.matches ? 'light' : 'dark');
    };
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  const value = useMemo<ThemeContextValue>(() => {
    const setSkinId = (id: string) => {
      if (!isSkinId(id)) return;
      setSkinIdState(id);
      localStorage.setItem(SKIN_KEY, id);
    };
    return {
      theme,
      skinId,
      skin,
      monacoTheme: skin.monacoTheme,
      skins: SKINS,
      setSkinId,
      setTheme: (next) => setSkinId(next),
      toggleTheme: () => setSkinId(theme === 'dark' ? 'light' : 'dark'),
    };
  }, [theme, skinId, skin]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme 必须在 ThemeProvider 内使用');
  return ctx;
}
