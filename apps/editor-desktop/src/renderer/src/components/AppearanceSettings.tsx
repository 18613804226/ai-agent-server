import { SYSTEM_SKIN_ID, type Skin } from '../theme/skins';
import { useTheme } from '../theme/ThemeContext';

/** 皮肤缩略预览：用配色画一个迷你编辑器布局 */
function SkinPreview({ skin }: { skin: Skin }) {
  const { bg, side, bar, text, accent } = skin.preview;
  return (
    <div className="skin-preview" style={{ background: bg }}>
      <div className="skin-preview-bar" style={{ background: bar }}>
        <span style={{ background: accent }} />
      </div>
      <div className="skin-preview-body">
        <div className="skin-preview-side" style={{ background: side }}>
          <i style={{ background: text }} />
          <i style={{ background: text }} />
          <i style={{ background: accent }} />
        </div>
        <div className="skin-preview-main">
          <i style={{ background: accent, width: '42%' }} />
          <i style={{ background: text, width: '78%' }} />
          <i style={{ background: text, width: '60%' }} />
          <i style={{ background: text, width: '70%' }} />
        </div>
      </div>
    </div>
  );
}

/** 「跟随系统」预览：左浅右深对半 */
function SystemPreview({ light, dark }: { light: Skin; dark: Skin }) {
  return (
    <div className="skin-preview skin-preview-system">
      <div className="skin-preview-half">
        <SkinPreview skin={light} />
      </div>
      <div className="skin-preview-half right">
        <SkinPreview skin={dark} />
      </div>
    </div>
  );
}

/** 设置里的外观 / 主题选择 */
export function AppearanceSettings() {
  const { skinId, skins, setSkinId } = useTheme();
  const light = skins.find((s) => s.id === 'light')!;
  const dark = skins.find((s) => s.id === 'dark')!;

  const cards: Array<{ id: string; name: string; preview: React.ReactNode }> = [
    {
      id: 'light',
      name: '浅色',
      preview: <SkinPreview skin={light} />,
    },
    {
      id: 'dark',
      name: '深色',
      preview: <SkinPreview skin={dark} />,
    },
    {
      id: SYSTEM_SKIN_ID,
      name: '跟随系统',
      preview: <SystemPreview light={light} dark={dark} />,
    },
    ...skins
      .filter((s) => s.id !== 'light' && s.id !== 'dark')
      .map((s) => ({
        id: s.id,
        name: s.name,
        preview: <SkinPreview skin={s} />,
      })),
  ];

  return (
    <section className="settings-section">
      <div className="section-head">
        <h4>外观主题</h4>
      </div>
      <div className="skin-grid" role="radiogroup" aria-label="外观主题">
        {cards.map((card) => {
          const active = skinId === card.id;
          return (
            <button
              key={card.id}
              type="button"
              role="radio"
              aria-checked={active}
              className={`skin-card${active ? ' active' : ''}`}
              onClick={() => setSkinId(card.id)}
              title={card.name}
            >
              {card.preview}
              <span className="skin-card-name">{card.name}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
