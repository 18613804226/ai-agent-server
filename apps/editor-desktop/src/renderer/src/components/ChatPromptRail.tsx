import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import type { ChatMsg } from './ChatMessage';

interface ChatPromptRailProps {
  containerRef: RefObject<HTMLDivElement | null>;
  messages: ChatMsg[];
}

function summarizePrompt(msg: ChatMsg): string {
  const clean = (msg.content ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) {
    return msg.images?.length ? `[图片 × ${msg.images.length}]` : '(空消息)';
  }
  return clean.length > 110 ? `${clean.slice(0, 110)}…` : clean;
}

/**
 * 聊天消息流右侧用户提示词锚点导航条：
 * - 当当前会话存在 >= 2 条用户消息时显示（位于滚动条左侧）
 * - 自动高亮当前视口所在轮次；悬停展示 #N / M 摘要卡；点击平滑跳转并闪烁提示
 */
export function ChatPromptRail({
  containerRef,
  messages,
}: ChatPromptRailProps) {
  const userPrompts = useMemo(
    () => messages.filter((m) => m.role === 'user'),
    [messages],
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    index: number;
    id: string;
    summary: string;
    topPx: number;
  } | null>(null);

  const railRef = useRef<HTMLDivElement | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  const updateActiveFromScroll = useCallback(() => {
    const box = containerRef.current;
    if (!box || userPrompts.length < 2) return;
    const boxRect = box.getBoundingClientRect();
    const anchorY = boxRect.top + Math.min(72, boxRect.height * 0.25);

    let bestId = userPrompts[0].id;
    let bestPassedId: string | null = null;

    for (const p of userPrompts) {
      const el = box.querySelector<HTMLElement>(
        `[data-msg-id="${CSS.escape(p.id)}"]`,
      );
      if (!el) continue;
      const top = el.getBoundingClientRect().top;
      if (top <= anchorY) {
        bestPassedId = p.id;
      }
    }

    if (bestPassedId) {
      bestId = bestPassedId;
    }

    // 滚动到底部时激活最后一条用户提问
    const nearBottom =
      box.scrollHeight - box.scrollTop - box.clientHeight < 28;
    if (nearBottom) {
      bestId = userPrompts[userPrompts.length - 1].id;
    }

    setActiveId(bestId);
  }, [containerRef, userPrompts]);

  useEffect(() => {
    const box = containerRef.current;
    if (!box || userPrompts.length < 2) return;

    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        updateActiveFromScroll();
      });
    };

    updateActiveFromScroll();
    box.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      box.removeEventListener('scroll', onScroll);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [containerRef, userPrompts, updateActiveFromScroll]);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current != null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  const jumpToPrompt = (id: string) => {
    const box = containerRef.current;
    if (!box) return;
    const el = box.querySelector<HTMLElement>(
      `[data-msg-id="${CSS.escape(id)}"]`,
    );
    if (!el) return;

    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setActiveId(id);

    box
      .querySelectorAll('.chat-msg-flash')
      .forEach((n) => n.classList.remove('chat-msg-flash'));
    // 触发重排以确保连续点击同一条也能重新播放动画
    void el.offsetWidth;
    el.classList.add('chat-msg-flash');

    if (flashTimerRef.current != null) {
      window.clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = window.setTimeout(() => {
      el.classList.remove('chat-msg-flash');
    }, 1150);
  };

  if (userPrompts.length < 2) return null;

  const currentActiveId =
    activeId && userPrompts.some((p) => p.id === activeId)
      ? activeId
      : userPrompts[userPrompts.length - 1].id;

  // 若对话很长，限制显示密度在合理高度内均匀分布
  const dense = userPrompts.length > 24;

  return (
    <div
      ref={railRef}
      className={`chat-prompt-rail${dense ? ' is-dense' : ''}`}
      role="navigation"
      aria-label="提问轮次导航"
      onMouseLeave={() => setHoverInfo(null)}
    >
      {userPrompts.map((p, idx) => {
        const isActive = p.id === currentActiveId;
        const summary = summarizePrompt(p);
        return (
          <button
            key={p.id}
            type="button"
            className={`chat-rail-tick${isActive ? ' is-active' : ''}${
              hoverInfo?.id === p.id ? ' is-hovered' : ''
            }`}
            aria-label={`跳转到第 ${idx + 1} 条提问：${summary}`}
            onMouseEnter={(e) => {
              const railRect = railRef.current?.getBoundingClientRect();
              const btnRect = e.currentTarget.getBoundingClientRect();
              const topPx = railRect
                ? btnRect.top - railRect.top + btnRect.height / 2
                : 0;
              setHoverInfo({
                index: idx + 1,
                id: p.id,
                summary,
                topPx,
              });
            }}
            onClick={() => jumpToPrompt(p.id)}
          >
            <span className="chat-rail-bar" />
          </button>
        );
      })}

      {hoverInfo ? (
        <div
          className="chat-rail-preview"
          style={{ top: `${hoverInfo.topPx}px` }}
          role="tooltip"
        >
          <div className="chat-rail-preview-head">
            #{hoverInfo.index} / {userPrompts.length}
          </div>
          <div className="chat-rail-preview-body">{hoverInfo.summary}</div>
        </div>
      ) : null}
    </div>
  );
}
