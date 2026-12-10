import { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_LSP_SERVERS,
  type LspLanguageId,
  type LspServerConfig,
  type LspServerStatus,
} from '../../../shared/lsp';

const LANGUAGE_META: Record<
  LspLanguageId,
  { title: string; subtitle: string; defaultHint: string }
> = {
  python: {
    title: 'Python (Pyright / Pylsp)',
    subtitle: '自动探测 PATH 中的 pyright-langserver、basedpyright-langserver 或 pylsp',
    defaultHint: 'npm i -g pyright  或  pip install python-lsp-server',
  },
  go: {
    title: 'Go (gopls)',
    subtitle: '自动探测 PATH 中的 gopls 语言服务器',
    defaultHint: 'go install golang.org/x/tools/gopls@latest',
  },
  java: {
    title: 'Java (JDT LS)',
    subtitle: '自动探测 PATH 中的 jdtls 语言服务器',
    defaultHint: '安装 Eclipse JDT Language Server (jdtls) 并加入 PATH',
  },
};

function argsToString(args?: string[]): string {
  return (args ?? []).join(' ');
}

function stringToArgs(raw: string): string[] {
  return raw
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 设置里的「语言服务 (LSP)」分页：管理 Python / Go / Java 语义支持、自定义路径与状态检查 */
export function LspSettings({
  servers,
  onChange,
}: {
  servers: LspServerConfig[];
  onChange: (next: LspServerConfig[]) => void;
}) {
  const [statuses, setStatuses] = useState<LspServerStatus[]>([]);
  const [busyLang, setBusyLang] = useState<LspLanguageId | null>(null);

  const normalizedServers: LspServerConfig[] = DEFAULT_LSP_SERVERS.map(
    (def) =>
      servers.find((s) => s.languageId === def.languageId) ?? { ...def },
  );

  const refreshStatus = useCallback(async () => {
    if (typeof window.electron?.lsp?.status !== 'function') return;
    try {
      const list = await window.electron.lsp.status();
      if (Array.isArray(list)) setStatuses(list);
    } catch {
      /* 忽略 */
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
    if (typeof window.electron?.lsp?.onStatusChange !== 'function') return;
    return window.electron.lsp.onStatusChange((next) => {
      if (Array.isArray(next)) setStatuses(next);
    });
  }, [refreshStatus]);

  const updateServer = (
    languageId: LspLanguageId,
    patch: Partial<LspServerConfig>,
  ) => {
    onChange(
      normalizedServers.map((item) =>
        item.languageId === languageId ? { ...item, ...patch } : item,
      ),
    );
  };

  const restartServer = async (languageId: LspLanguageId) => {
    if (typeof window.electron?.lsp?.restart !== 'function') return;
    setBusyLang(languageId);
    try {
      const next = await window.electron.lsp.restart(languageId);
      if (Array.isArray(next)) setStatuses(next);
    } finally {
      setBusyLang(null);
    }
  };

  return (
    <section className="settings-section">
      <div className="section-head">
        <h4>语言服务 (LSP)</h4>
        <button
          type="button"
          className="ghost small"
          onClick={() => void refreshStatus()}
        >
          刷新检测
        </button>
      </div>
      <p className="hint">
        为 Python、Go、Java 提供实时错误诊断波浪线、悬浮类型提示、补全与跳转定义（F12）。仅在打开对应语言文件时按需启动；未安装对应语言服务器时自动静默降级为语法高亮。修改配置后点击下方「保存」生效。
      </p>

      <div className="lsp-list">
        {normalizedServers.map((cfg) => {
          const meta = LANGUAGE_META[cfg.languageId];
          const st = statuses.find((s) => s.languageId === cfg.languageId);

          let pillClass = 'unavailable';
          let pillLabel = '未检测到';
          if (!cfg.enabled) {
            pillClass = 'stopped';
            pillLabel = '已停用';
          } else if (st?.state === 'running') {
            pillClass = 'running';
            pillLabel = st.pid ? `运行中 · PID ${st.pid}` : '运行中';
          } else if (st?.state === 'starting') {
            pillClass = 'starting';
            pillLabel = '启动中…';
          } else if (st?.state === 'error') {
            pillClass = 'error';
            pillLabel = '启动异常';
          } else if (st?.state === 'stopped') {
            pillClass = 'ready';
            pillLabel = st.command ? `已就绪 · ${st.command}` : '已停用';
          }

          return (
            <div key={cfg.languageId} className="lsp-card">
              <div className="lsp-card-head">
                <div className="lsp-card-title-wrap">
                  <strong>{meta.title}</strong>
                  <span className={`lsp-status-pill ${pillClass}`}>
                    {pillLabel}
                  </span>
                </div>
                <div className="lsp-card-controls">
                  <button
                    type="button"
                    className="ghost small"
                    disabled={busyLang === cfg.languageId || !cfg.enabled}
                    onClick={() => void restartServer(cfg.languageId)}
                    title="重新探测可执行文件或重启该语言服务器"
                  >
                    {busyLang === cfg.languageId ? '检测中…' : '重新检测 / 重启'}
                  </button>
                  <label
                    className="switch"
                    title={cfg.enabled ? '已启用（点击停用）' : '已停用（点击启用）'}
                  >
                    <input
                      type="checkbox"
                      checked={cfg.enabled}
                      onChange={(e) =>
                        updateServer(cfg.languageId, {
                          enabled: e.target.checked,
                        })
                      }
                    />
                    <span className="switch-slider" />
                  </label>
                </div>
              </div>

              <div className="muted small lsp-card-sub">{meta.subtitle}</div>

              <div className="lsp-card-fields">
                <label className="lsp-field">
                  <span className="lsp-field-label">自定义命令（可选）</span>
                  <input
                    type="text"
                    value={cfg.command ?? ''}
                    placeholder="留空自动探测 PATH"
                    onChange={(e) =>
                      updateServer(cfg.languageId, { command: e.target.value })
                    }
                  />
                </label>
                <label className="lsp-field">
                  <span className="lsp-field-label">启动参数（空格分隔）</span>
                  <input
                    type="text"
                    value={argsToString(cfg.args)}
                    placeholder="留空使用默认参数"
                    onChange={(e) =>
                      updateServer(cfg.languageId, {
                        args: stringToArgs(e.target.value),
                      })
                    }
                  />
                </label>
              </div>

              {cfg.enabled && st?.state === 'unavailable' ? (
                <div className="lsp-install-hint">
                  安装参考：<code>{st.installHint || meta.defaultHint}</code>
                </div>
              ) : null}

              {cfg.enabled && st?.state === 'error' && st.error ? (
                <div className="modal-error lsp-error">{st.error}</div>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
