import type { AgentEngine } from '../mode/types';

interface AgentEngineSettingsProps {
  agentEngine: AgentEngine;
  langGraphMultiRole: boolean;
  onChangeEngine: (engine: AgentEngine) => void;
  onChangeMultiRole: (enabled: boolean) => void;
}

/** Agent 编排引擎设置页：切换自研轻量引擎 vs LangGraph 状态图，以及多角色规划/审查开关 */
export function AgentEngineSettings({
  agentEngine,
  langGraphMultiRole,
  onChangeEngine,
  onChangeMultiRole,
}: AgentEngineSettingsProps) {
  const isLangGraph = agentEngine === 'langgraph';

  return (
    <section className="settings-section">
      <div className="section-head">
        <h4>Agent 编排引擎</h4>
      </div>
      <p className="hint">
        两种引擎共用同一套模型级联、工具集与界面协议，可随时切换对比；
        LangGraph 模式额外支持持久检查点与聊天区「时间旅行」分叉重跑。
      </p>

      <div className="engine-cards" role="radiogroup" aria-label="选择 Agent 引擎">
        <button
          type="button"
          role="radio"
          aria-checked={!isLangGraph}
          className={`engine-card${!isLangGraph ? ' active' : ''}`}
          onClick={() => onChangeEngine('custom')}
        >
          <div className="engine-card-head">
            <strong>自研轻量引擎</strong>
            <span className="engine-card-badge">默认</span>
          </div>
          <p className="engine-card-desc">
            零框架依赖纯 TS 编排循环，启动最轻、吞吐直接，适合日常高频单 Agent 编码。
          </p>
        </button>

        <button
          type="button"
          role="radio"
          aria-checked={isLangGraph}
          className={`engine-card${isLangGraph ? ' active' : ''}`}
          onClick={() => onChangeEngine('langgraph')}
        >
          <div className="engine-card-head">
            <strong>LangGraph 引擎</strong>
            <span className="engine-card-badge is-accent">状态图</span>
          </div>
          <p className="engine-card-desc">
            基于 LangGraph StateGraph：支持原生 interrupt 审批断点、持久检查点节点轨迹、多角色规划审查与时间旅行重跑。
          </p>
        </button>
      </div>

      <div
        className={`approval-row${!isLangGraph ? ' is-disabled' : ''}`}
        aria-disabled={!isLangGraph}
      >
        <div className="approval-row-text">
          <strong>多角色协同模式（Plan → Code → Review）</strong>
          <span className="muted small">
            {isLangGraph
              ? '开启后首轮先由 Planner 拆解任务清单，修改文件后由 Reviewer 自检一次（有缺陷可自动打回修复）'
              : '仅 LangGraph 状态图引擎可用，请先在上方切换为 LangGraph'}
          </span>
        </div>
        <div className="approval-row-control">
          <span
            className={`approval-state ${langGraphMultiRole && isLangGraph ? 'is-ask' : 'is-auto'}`}
          >
            {langGraphMultiRole && isLangGraph ? '开启' : '关闭'}
          </span>
          <label className="switch">
            <input
              type="checkbox"
              checked={langGraphMultiRole}
              disabled={!isLangGraph}
              aria-label="多角色协同模式"
              onChange={(e) => onChangeMultiRole(e.target.checked)}
            />
            <span className="switch-slider" />
          </label>
        </div>
      </div>
    </section>
  );
}
