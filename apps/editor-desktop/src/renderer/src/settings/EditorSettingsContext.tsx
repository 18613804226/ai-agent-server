import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

export interface EditorSettings {
  fontSize: number;
  tabSize: 2 | 4;
  wordWrap: 'on' | 'off';
  minimap: boolean;
  lineNumbers: 'on' | 'relative' | 'off';
  autoSave: 'off' | 'afterDelay';
  autoSaveDelay: number;
  inlineCompletion: boolean;
  formatOnSave: boolean;
}

export const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  fontSize: 14,
  tabSize: 2,
  wordWrap: 'on',
  minimap: false,
  lineNumbers: 'on',
  autoSave: 'off',
  autoSaveDelay: 1000,
  inlineCompletion: true,
  formatOnSave: false,
};

const STORAGE_KEY = 'editor_preferences_v1';

function clampFontSize(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return DEFAULT_EDITOR_SETTINGS.fontSize;
  return Math.min(24, Math.max(11, Math.round(n)));
}

function loadEditorSettings(): EditorSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_EDITOR_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<EditorSettings>;
    return {
      fontSize: clampFontSize(parsed.fontSize),
      tabSize: parsed.tabSize === 4 ? 4 : 2,
      wordWrap: parsed.wordWrap === 'off' ? 'off' : 'on',
      minimap: Boolean(parsed.minimap),
      lineNumbers:
        parsed.lineNumbers === 'relative' || parsed.lineNumbers === 'off'
          ? parsed.lineNumbers
          : 'on',
      autoSave: parsed.autoSave === 'afterDelay' ? 'afterDelay' : 'off',
      autoSaveDelay:
        typeof parsed.autoSaveDelay === 'number' &&
        Number.isFinite(parsed.autoSaveDelay) &&
        parsed.autoSaveDelay >= 300
          ? Math.round(parsed.autoSaveDelay)
          : DEFAULT_EDITOR_SETTINGS.autoSaveDelay,
      inlineCompletion:
        typeof parsed.inlineCompletion === 'boolean'
          ? parsed.inlineCompletion
          : DEFAULT_EDITOR_SETTINGS.inlineCompletion,
      formatOnSave:
        typeof parsed.formatOnSave === 'boolean'
          ? parsed.formatOnSave
          : DEFAULT_EDITOR_SETTINGS.formatOnSave,
    };
  } catch {
    return DEFAULT_EDITOR_SETTINGS;
  }
}

function persistEditorSettings(next: EditorSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* 忽略 localStorage 不可用 */
  }
}

interface EditorSettingsContextValue {
  settings: EditorSettings;
  updateSettings: (patch: Partial<EditorSettings>) => void;
  resetSettings: () => void;
}

const EditorSettingsContext =
  createContext<EditorSettingsContextValue | null>(null);

export function EditorSettingsProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [settings, setSettings] = useState<EditorSettings>(loadEditorSettings);

  const updateSettings = useCallback((patch: Partial<EditorSettings>) => {
    setSettings((prev) => {
      const next: EditorSettings = {
        ...prev,
        ...patch,
        fontSize: clampFontSize(patch.fontSize ?? prev.fontSize),
        tabSize: (patch.tabSize ?? prev.tabSize) === 4 ? 4 : 2,
      };
      persistEditorSettings(next);
      return next;
    });
  }, []);

  const resetSettings = useCallback(() => {
    setSettings(DEFAULT_EDITOR_SETTINGS);
    persistEditorSettings(DEFAULT_EDITOR_SETTINGS);
  }, []);

  const value = useMemo<EditorSettingsContextValue>(
    () => ({ settings, updateSettings, resetSettings }),
    [settings, updateSettings, resetSettings],
  );

  return (
    <EditorSettingsContext.Provider value={value}>
      {children}
    </EditorSettingsContext.Provider>
  );
}

export function useEditorSettings(): EditorSettingsContextValue {
  const ctx = useContext(EditorSettingsContext);
  if (!ctx) {
    throw new Error(
      'useEditorSettings 必须在 EditorSettingsProvider 内使用',
    );
  }
  return ctx;
}
