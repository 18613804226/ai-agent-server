import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  AppConfig,
  ProviderConfig,
  ProviderStatus,
} from '../mode/types';
import { ProviderModal } from './ProviderModal';
import { DatabaseSettings } from './DatabaseSettings';
import { AppearanceSettings } from './AppearanceSettings';
import { EditorSettingsPanel } from './EditorSettingsPanel';
import { LspSettings } from './LspSettings';
import { McpSettings } from './McpSettings';
import { AgentEngineSettings } from './AgentEngineSettings';
import { DEFAULT_MODEL_ID } from '../../../shared/providers';
import './SettingsModal.css';

export type SettingsTab =
  | 'appearance'
  | 'editor'
  | 'providers'
  | 'agent'
  | 'approval'
  | 'mcp'
  | 'lsp'
  | 'database';

const SETTINGS_TAB_KEY = 'editor_settings_tab';
const VALID_TABS: ReadonlySet<SettingsTab> = new Set([
  'appearance',
  'editor',
  'providers',
  'agent',
  'approval',
  'mcp',
  'lsp',
  'database',
]);

function readInitialTab(): SettingsTab {
  try {
    const saved = localStorage.getItem(SETTINGS_TAB_KEY) as SettingsTab | null;
    if (saved && VALID_TABS.has(saved)) return saved;
  } catch {
    /* 忽略 localStorage 不可用 */
  }
  return 'appearance';
}

function AppearanceIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 2.5a5.5 5.5 0 0 0 0 11V2.5Z" fill="currentColor" />
    </svg>
  );
}

function EditorPrefsIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5" />
      <path d="M9 3.5 7 12.5" />
    </svg>
  );
}

function ProvidersIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="4" y="4" width="8" height="8" rx="1.5" />
      <path d="M6.5 2v2M9.5 2v2M6.5 12v2M9.5 12v2M2 6.5h2M2 9.5h2M12 6.5h2M12 9.5h2" />
    </svg>
  );
}

function ApprovalIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 1.8 13 3.8v3.7c0 3.1-2.1 5.6-5 6.7-2.9-1.1-5-3.6-5-6.7V3.8L8 1.8Z" />
      <path d="m5.8 8.1 1.5 1.5 3-3" />
    </svg>
  );
}

function McpIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 3.5v2.5M10 3.5v2.5M4.5 6h7v2.2a3.5 3.5 0 0 1-7 0V6Z" />
      <path d="M8 11.7V14" />
    </svg>
  );
}

function LspIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 2.2v1.6M8 12.2v1.6M2.2 8h1.6M12.2 8h1.6M3.9 3.9l1.1 1.1M11 11l1.1 1.1M12.1 3.9 11 5M5 11l-1.1 1.1" />
    </svg>
  );
}

function AgentEngineIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="3.5" cy="8" r="1.5" />
      <circle cx="12.5" cy="4" r="1.5" />
      <circle cx="12.5" cy="12" r="1.5" />
      <path d="M5 7.5 11 4.5M5 8.5l6 3" />
    </svg>
  );
}

function DatabaseIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <ellipse cx="8" cy="3.8" rx="4.8" ry="1.8" />
      <path d="M3.2 3.8v8.4c0 1 2.15 1.8 4.8 1.8s4.8-.8 4.8-1.8V3.8" />
      <path d="M3.2 8c0 1 2.15 1.8 4.8 1.8s4.8-.8 4.8-1.8" />
    </svg>
  );
}

export function SettingsModal({
  config,
  status,
  initialTab,
  onClose,
  onSave,
}: {
  config: AppConfig;
  status: ProviderStatus[];
  initialTab?: SettingsTab;
  onClose: () => void;
  onSave: (next: AppConfig) => Promise<void>;
}) {
  const [draft, setDraft] = useState<AppConfig>(structuredClone(config));
  const [activeTab, setActiveTab] = useState<SettingsTab>(
    () => initialTab ?? readInitialTab(),
  );
  const [editing, setEditing] = useState<ProviderConfig | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab]);

  const selectTab = (tab: SettingsTab) => {
    setActiveTab(tab);
    try {
      localStorage.setItem(SETTINGS_TAB_KEY, tab);
    } catch {
      /* 忽略 */
    }
  };

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [activeTab]);

  // 分区脏状态（外观、数据库为即时生效，不走此处草稿保存）
  const providersDirty = useMemo(
    () => JSON.stringify(draft.providers) !== JSON.stringify(config.providers),
    [draft.providers, config.providers],
  );
  const approvalDirty =
    (draft.commandApproval ?? 'ask') !== (config.commandApproval ?? 'ask') ||
    (draft.fileApproval ?? 'ask') !== (config.fileApproval ?? 'ask') ||
    (draft.databaseApproval ?? 'ask') !== (config.databaseApproval ?? 'ask');
  const mcpDirty = useMemo(
    () =>
      JSON.stringify(draft.mcpServers ?? []) !==
      JSON.stringify(config.mcpServers ?? []),
    [draft.mcpServers, config.mcpServers],
  );
  const lspDirty = useMemo(
    () =>
      JSON.stringify(draft.lspServers ?? []) !==
      JSON.stringify(config.lspServers ?? []),
    [draft.lspServers, config.lspServers],
  );
  const engineDirty =
    (draft.agentEngine ?? 'custom') !== (config.agentEngine ?? 'custom') ||
    Boolean(draft.langGraphMultiRole) !== Boolean(config.langGraphMultiRole);
  const dirty =
    providersDirty || approvalDirty || mcpDirty || lspDirty || engineDirty;

  const dirtyLabels = [
    providersDirty ? '模型提供商' : '',
    engineDirty ? 'Agent 引擎' : '',
    approvalDirty ? '工具审批' : '',
    mcpDirty ? 'MCP 服务器' : '',
    lspDirty ? '语言服务' : '',
  ].filter(Boolean);

  const navItems: Array<{
    id: SettingsTab;
    label: string;
    icon: ReactNode;
    dirty?: boolean;
    count?: number;
  }> = [
    { id: 'appearance', label: '外观', icon: <AppearanceIcon /> },
    { id: 'editor', label: '编辑器', icon: <EditorPrefsIcon /> },
    {
      id: 'providers',
      label: '模型提供商',
      icon: <ProvidersIcon />,
      dirty: providersDirty,
      count: draft.providers.length,
    },
    {
      id: 'agent',
      label: 'Agent 引擎',
      icon: <AgentEngineIcon />,
      dirty: engineDirty,
    },
    {
      id: 'approval',
      label: '工具审批',
      icon: <ApprovalIcon />,
      dirty: approvalDirty,
    },
    {
      id: 'mcp',
      label: 'MCP 服务器',
      icon: <McpIcon />,
      dirty: mcpDirty,
      count: (draft.mcpServers ?? []).length,
    },
    {
      id: 'lsp',
      label: '语言服务',
      icon: <LspIcon />,
      dirty: lspDirty,
    },
    { id: 'database', label: '数据库', icon: <DatabaseIcon /> },
  ];

  const saveProvider = async (provider: ProviderConfig) => {
    setDraft((d) => {
      const exists = d.providers.some((p) => p.id === provider.id);
      const providers = exists
        ? d.providers.map((p) => (p.id === provider.id ? provider : p))
        : [...d.providers, provider];
      return { ...d, providers };
    });
  };

  const removeProvider = (p: ProviderConfig) => {
    if (!window.confirm(`确定删除提供商「${p.name}」吗？`)) return;
    setDraft((d) => ({
      ...d,
      providers: d.providers.filter((x) => x.id !== p.id),
    }));
  };

  const requestClose = () => {
    if (saving) return;
    if (dirty && !window.confirm('有未保存的更改，确定放弃并关闭吗？')) return;
    onClose();
  };

  const save = async () => {
    if (saving || !dirty) return;
    setSaving(true);
    setError('');
    try {
      await onSave({
        ...draft,
        commandApproval: draft.commandApproval ?? 'ask',
        fileApproval: draft.fileApproval ?? 'ask',
        databaseApproval: draft.databaseApproval ?? 'ask',
        mcpServers: draft.mcpServers ?? [],
      });
      onClose();
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setSaving(false);
    }
  };

  // 快捷键：Esc 关闭、Ctrl/Cmd+S 保存；子弹窗打开时不拦截
  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandlerRef.current = (e: KeyboardEvent) => {
    if (editing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      requestClose();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void save();
    }
  };
  useEffect(() => {
    const listener = (e: KeyboardEvent) => keyHandlerRef.current(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const isInstantTab =
    activeTab === 'appearance' ||
    activeTab === 'editor' ||
    activeTab === 'database';

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        className="modal wide settings-modal"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-title">
          <span>设置</span>
          <button
            type="button"
            className="modal-close"
            onClick={requestClose}
            aria-label="关闭"
            title="关闭 (Esc)"
          >
            <svg
              viewBox="0 0 16 16"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              aria-hidden
            >
              <path d="m4 4 8 8m0-8-8 8" />
            </svg>
          </button>
        </div>

        <div className="settings-layout">
          <nav
            className="settings-nav"
            role="tablist"
            aria-orientation="vertical"
            aria-label="设置分类"
          >
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`settings-nav-item${active ? ' active' : ''}`}
                  onClick={() => selectTab(item.id)}
                >
                  <span className="settings-nav-icon">{item.icon}</span>
                  <span className="settings-nav-label">{item.label}</span>
                  {item.dirty ? (
                    <span
                      className="settings-nav-dot"
                      title="有未保存的更改"
                    />
                  ) : null}
                  {typeof item.count === 'number' && item.count > 0 ? (
                    <span className="settings-nav-count">{item.count}</span>
                  ) : null}
                </button>
              );
            })}
          </nav>

          <div ref={contentRef} className="settings-content" role="tabpanel">
            {activeTab === 'appearance' ? <AppearanceSettings /> : null}
            {activeTab === 'editor' ? <EditorSettingsPanel /> : null}

            {activeTab === 'providers' ? (
              <section className="settings-section">
                <div className="section-head">
                  <h4>模型提供商</h4>
                  <button
                    className="ghost small"
                    onClick={() => setEditing('new')}
                  >
                    + 添加提供商
                  </button>
                </div>

                {draft.providers.length === 0 ? (
                  <div className="muted small">
                    还没有提供商，点击右上角「添加提供商」开始配置
                  </div>
                ) : (
                  <ul className="provider-list">
                    {draft.providers.map((p) => {
                      const hasKey = status.find((s) => s.id === p.id)?.hasKey;
                      const meta = [
                        p.baseUrl,
                        p.apiKeyEnv,
                        `${p.models.length} 个模型`,
                      ]
                        .filter((s) => typeof s === 'string' && s.trim())
                        .join(' · ');
                      return (
                        <li key={p.id}>
                          <div className="provider-info">
                            <div className="provider-name">
                              {p.name}{' '}
                              <span className="muted small">{p.id}</span>{' '}
                              <span
                                className={`approval-state ${hasKey ? 'is-ask' : 'is-auto'}`}
                              >
                                {hasKey ? 'Key 已配置' : 'Key 未配置'}
                              </span>
                            </div>
                            <div className="muted small" title={meta}>
                              {meta}
                            </div>
                          </div>
                          <div className="provider-actions">
                            <button
                              className="ghost small"
                              onClick={() => setEditing(p)}
                            >
                              编辑
                            </button>
                            <button
                              className="ghost small"
                              onClick={() => removeProvider(p)}
                            >
                              删除
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}

                <p className="hint">
                  API Key 可以直接填写（保存在本地配置），也可以只填环境变量名，从
                  <code> apps/editor-desktop/.env </code>
                  读取（修改后要重启）。没有 Key 的提供商不会出现在模型选择里。默认只内置免费模型
                  <code> {DEFAULT_MODEL_ID} </code>，需要其他模型请自行添加。
                </p>
              </section>
            ) : null}

            {activeTab === 'approval' ? (
              <section className="settings-section">
                <div className="section-head">
                  <h4>工具审批</h4>
                </div>
                <p className="hint">
                  <strong>开 = 每次询问</strong>，<strong>关 = 自动放行</strong>。只读操作始终不询问。
                </p>
                <ApprovalToggle
                  title="命令执行"
                  description="run_terminal / http_request / MCP 工具"
                  value={draft.commandApproval}
                  onChange={(v) =>
                    setDraft((d) => ({ ...d, commandApproval: v }))
                  }
                />
                <ApprovalToggle
                  title="文件写操作"
                  description="开启后先生成 diff，可逐块接受或拒绝"
                  value={draft.fileApproval}
                  onChange={(v) => setDraft((d) => ({ ...d, fileApproval: v }))}
                />
                <ApprovalToggle
                  title="数据库写操作"
                  description="execute_sql 写入前确认"
                  value={draft.databaseApproval}
                  onChange={(v) =>
                    setDraft((d) => ({ ...d, databaseApproval: v }))
                  }
                />
              </section>
            ) : null}

            {activeTab === 'mcp' ? (
              <McpSettings
                servers={draft.mcpServers ?? []}
                onChange={(mcpServers) => setDraft((d) => ({ ...d, mcpServers }))}
              />
            ) : null}

            {activeTab === 'lsp' ? (
              <LspSettings
                servers={draft.lspServers ?? []}
                onChange={(lspServers) => setDraft((d) => ({ ...d, lspServers }))}
              />
            ) : null}

            {activeTab === 'agent' ? (
              <AgentEngineSettings
                agentEngine={draft.agentEngine ?? 'custom'}
                langGraphMultiRole={Boolean(draft.langGraphMultiRole)}
                onChangeEngine={(agentEngine) =>
                  setDraft((d) => ({ ...d, agentEngine }))
                }
                onChangeMultiRole={(langGraphMultiRole) =>
                  setDraft((d) => ({ ...d, langGraphMultiRole }))
                }
              />
            ) : null}

            {activeTab === 'database' ? <DatabaseSettings /> : null}

            {error ? <div className="modal-error">⚠️ {error}</div> : null}
          </div>
        </div>

        <div className="modal-actions">
          <span
            className={`settings-footer-status${dirty ? ' is-dirty' : ''}`}
          >
            {dirty ? (
              <>
                <span className="settings-nav-dot" aria-hidden="true" />
                <span>有未保存的更改（{dirtyLabels.join('、')}）</span>
              </>
            ) : isInstantTab ? (
              '此页修改自动生效'
            ) : (
              ''
            )}
          </span>
          {dirty ? (
            <>
              <button
                type="button"
                className="ghost"
                onClick={requestClose}
                disabled={saving}
              >
                放弃
              </button>
              <button
                type="button"
                className="settings-save"
                onClick={() => void save()}
                disabled={saving}
                title="保存 (Ctrl+S)"
              >
                {saving ? '保存中…' : '保存'}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="ghost"
              onClick={requestClose}
              disabled={saving}
            >
              关闭
            </button>
          )}
        </div>
      </div>

      {editing ? (
        <ProviderModal
          provider={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSave={saveProvider}
        />
      ) : null}
    </div>
  );
}

/**
 * 审批开关：开 = ask（每次询问），关 = auto（自动放行）。
 * 当前状态通过悬停提示和 aria-label 给出，不再在开关旁重复显示文字。
 */
function ApprovalToggle({
  title,
  description,
  value,
  onChange,
}: {
  title: string;
  description: string;
  value: 'ask' | 'auto';
  onChange: (value: 'ask' | 'auto') => void;
}) {
  const ask = value === 'ask';
  const stateText = ask
    ? '当前：每次询问（点击改为自动放行）'
    : '当前：自动放行（点击改为每次询问）';
  return (
    <div className="approval-row">
      <div className="approval-row-text">
        <strong>{title}</strong>
        <span className="muted small">{description}</span>
      </div>
      <div className="approval-row-control">
        <span className={`approval-state ${ask ? 'is-ask' : 'is-auto'}`}>
          {ask ? '每次询问' : '自动放行'}
        </span>
        <label className="switch" title={stateText}>
          <input
            type="checkbox"
            checked={ask}
            aria-label={`${title}：${stateText}`}
            onChange={(e) => onChange(e.target.checked ? 'ask' : 'auto')}
          />
          <span className="switch-slider" />
        </label>
      </div>
    </div>
  );
}
