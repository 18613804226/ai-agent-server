import { useEditorSettings } from '../settings/EditorSettingsContext';
import { SelectMenu } from './SelectMenu';

const FONT_SIZE_OPTIONS = [12, 13, 14, 15, 16, 18].map((size) => ({
  value: String(size),
  label: `${size} px`,
}));

const TAB_SIZE_OPTIONS = [
  { value: '2', label: '2 个空格' },
  { value: '4', label: '4 个空格' },
];

const LINE_NUMBER_OPTIONS = [
  { value: 'on', label: '显示行号' },
  { value: 'relative', label: '相对行号' },
  { value: 'off', label: '隐藏' },
];

/** 设置里的「编辑器」分页（实时生效，无需点击保存） */
export function EditorSettingsPanel() {
  const { settings, updateSettings, resetSettings } = useEditorSettings();
  const autoSaveOn = settings.autoSave === 'afterDelay';

  return (
    <section className="settings-section">
      <div className="section-head">
        <h4>编辑器</h4>
        <button type="button" className="ghost small" onClick={resetSettings}>
          恢复默认
        </button>
      </div>

      <div className="approval-row">
        <div className="approval-row-text">
          <strong>字体大小</strong>
          <span className="muted small">代码编辑器的显示字号（行高自动按比例调整）</span>
        </div>
        <div className="editor-pref-select">
          <SelectMenu
            value={String(settings.fontSize)}
            options={FONT_SIZE_OPTIONS}
            onChange={(v) => updateSettings({ fontSize: Number(v) })}
          />
        </div>
      </div>

      <div className="approval-row">
        <div className="approval-row-text">
          <strong>缩进宽度</strong>
          <span className="muted small">按 Tab 键插入的空格数</span>
        </div>
        <div className="editor-pref-select">
          <SelectMenu
            value={String(settings.tabSize)}
            options={TAB_SIZE_OPTIONS}
            onChange={(v) =>
              updateSettings({ tabSize: v === '4' ? 4 : 2 })
            }
          />
        </div>
      </div>

      <div className="approval-row">
        <div className="approval-row-text">
          <strong>行号显示</strong>
          <span className="muted small">代码区左侧行号展示方式</span>
        </div>
        <div className="editor-pref-select">
          <SelectMenu
            value={settings.lineNumbers}
            options={LINE_NUMBER_OPTIONS}
            onChange={(v) =>
              updateSettings({
                lineNumbers:
                  v === 'relative' || v === 'off' ? v : 'on',
              })
            }
          />
        </div>
      </div>

      <div className="approval-row">
        <div className="approval-row-text">
          <strong>自动换行</strong>
          <span className="muted small">长行按视口宽度自动折行显示</span>
        </div>
        <div className="approval-row-control">
          <span
            className={`approval-state ${settings.wordWrap === 'on' ? 'is-ask' : 'is-auto'}`}
          >
            {settings.wordWrap === 'on' ? '开启' : '关闭'}
          </span>
          <label className="switch">
            <input
              type="checkbox"
              checked={settings.wordWrap === 'on'}
              aria-label="自动换行"
              onChange={(e) =>
                updateSettings({ wordWrap: e.target.checked ? 'on' : 'off' })
              }
            />
            <span className="switch-slider" />
          </label>
        </div>
      </div>

      <div className="approval-row">
        <div className="approval-row-text">
          <strong>代码缩略图（Minimap）</strong>
          <span className="muted small">在编辑器右侧显示代码整体预览图</span>
        </div>
        <div className="approval-row-control">
          <span
            className={`approval-state ${settings.minimap ? 'is-ask' : 'is-auto'}`}
          >
            {settings.minimap ? '显示' : '隐藏'}
          </span>
          <label className="switch">
            <input
              type="checkbox"
              checked={settings.minimap}
              aria-label="代码缩略图"
              onChange={(e) => updateSettings({ minimap: e.target.checked })}
            />
            <span className="switch-slider" />
          </label>
        </div>
      </div>

      <div className="approval-row">
        <div className="approval-row-text">
          <strong>自动保存</strong>
          <span className="muted small">停止输入 1 秒后自动将当前修改写入磁盘</span>
        </div>
        <div className="approval-row-control">
          <span
            className={`approval-state ${autoSaveOn ? 'is-ask' : 'is-auto'}`}
          >
            {autoSaveOn ? '开启' : '关闭'}
          </span>
          <label className="switch">
            <input
              type="checkbox"
              checked={autoSaveOn}
              aria-label="自动保存"
              onChange={(e) =>
                updateSettings({
                  autoSave: e.target.checked ? 'afterDelay' : 'off',
                })
              }
            />
            <span className="switch-slider" />
          </label>
        </div>
      </div>

      <div className="approval-row">
        <div className="approval-row-text">
          <strong>AI 幽灵补全（Tab 接受）</strong>
          <span className="muted small">
            输入停顿片刻后在光标后显示灰色续写建议，按 Tab 接受、Esc 取消
          </span>
        </div>
        <div className="approval-row-control">
          <span
            className={`approval-state ${settings.inlineCompletion ? 'is-ask' : 'is-auto'}`}
          >
            {settings.inlineCompletion ? '开启' : '关闭'}
          </span>
          <label className="switch">
            <input
              type="checkbox"
              checked={settings.inlineCompletion}
              aria-label="AI 幽灵补全"
              onChange={(e) =>
                updateSettings({ inlineCompletion: e.target.checked })
              }
            />
            <span className="switch-slider" />
          </label>
        </div>
      </div>

      <div className="approval-row">
        <div className="approval-row-text">
          <strong>保存时自动格式化</strong>
          <span className="muted small">
            按 Ctrl+S 保存时自动使用 Prettier / 语言格式化文档
          </span>
        </div>
        <div className="approval-row-control">
          <span
            className={`approval-state ${settings.formatOnSave ? 'is-ask' : 'is-auto'}`}
          >
            {settings.formatOnSave ? '开启' : '关闭'}
          </span>
          <label className="switch">
            <input
              type="checkbox"
              checked={settings.formatOnSave}
              aria-label="保存时自动格式化"
              onChange={(e) =>
                updateSettings({ formatOnSave: e.target.checked })
              }
            />
            <span className="switch-slider" />
          </label>
        </div>
      </div>
    </section>
  );
}
