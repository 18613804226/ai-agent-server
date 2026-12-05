import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

type ControlKey = 'min' | 'max' | 'close';

/** 自定义窗口右上角控制按钮（最小化 / 最大化还原 / 关闭），随应用主题同一帧切换配色 */
export function WindowControls() {
  const showControls =
    Boolean(window.electron?.window) && window.electron.platform !== 'darwin';
  const [maximized, setMaximized] = useState(false);
  const [hovered, setHovered] = useState<ControlKey | null>(null);

  const lastScreenPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const suppressedPosRef = useRef<{ x: number; y: number } | null>(null);
  const suppressUntilRef = useRef(0);

  /** 窗口缩放/最小化后光标相对窗口位移，抑制静止光标下的合成悬停误触发 */
  const suppressHover = useCallback(
    (pos?: { x: number; y: number }, durationMs = 350) => {
      setHovered(null);
      suppressedPosRef.current = pos ?? { ...lastScreenPosRef.current };
      suppressUntilRef.current = Date.now() + durationMs;
    },
    [],
  );

  useEffect(() => {
    const winApi = window.electron?.window;
    if (!showControls || !winApi) return;
    let active = true;
    void winApi
      .isMaximized()
      .then((value) => {
        if (active) setMaximized(value);
      })
      .catch(() => {});
    const offMaximized = winApi.onMaximizedChange((value) => {
      setMaximized(value);
      suppressHover(undefined, 250);
    });
    const onResize = () => suppressHover(undefined, 250);
    const onBlur = () => suppressHover(undefined, 250);
    const onVisibility = () => {
      if (document.hidden) suppressHover(undefined, 250);
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      offMaximized();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [showControls, suppressHover]);

  const handlePointerMove = (
    id: ControlKey,
    e: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    lastScreenPosRef.current = { x: e.screenX, y: e.screenY };
    if (Date.now() < suppressUntilRef.current) return;
    if (suppressedPosRef.current) {
      const dx = e.screenX - suppressedPosRef.current.x;
      const dy = e.screenY - suppressedPosRef.current.y;
      if (dx * dx + dy * dy < 16) return;
      suppressedPosRef.current = null;
    }
    setHovered((prev) => (prev === id ? prev : id));
  };

  const handleActionMouseDown = (e: ReactMouseEvent<HTMLButtonElement>) => {
    suppressHover({ x: e.screenX, y: e.screenY }, 400);
  };

  if (!showControls) return null;

  return (
    <div
      className="window-controls"
      role="group"
      aria-label="窗口控制"
      onPointerLeave={() => setHovered(null)}
    >
      <button
        type="button"
        className={`window-control-btn${hovered === 'min' ? ' is-hovered' : ''}`}
        title="最小化"
        aria-label="最小化"
        onPointerMove={(e) => handlePointerMove('min', e)}
        onPointerLeave={() => setHovered((prev) => (prev === 'min' ? null : prev))}
        onMouseDown={handleActionMouseDown}
        onClick={(e) => {
          suppressHover({ x: e.screenX, y: e.screenY }, 400);
          e.currentTarget.blur();
          void window.electron.window?.minimize();
        }}
      >
        <svg
          viewBox="0 0 10 10"
          width="10"
          height="10"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.15"
          aria-hidden="true"
        >
          <path d="M0.5 5h9" />
        </svg>
      </button>
      <button
        type="button"
        className={`window-control-btn${hovered === 'max' ? ' is-hovered' : ''}`}
        title={maximized ? '向下还原' : '最大化'}
        aria-label={maximized ? '向下还原' : '最大化'}
        onPointerMove={(e) => handlePointerMove('max', e)}
        onPointerLeave={() => setHovered((prev) => (prev === 'max' ? null : prev))}
        onMouseDown={handleActionMouseDown}
        onClick={(e) => {
          suppressHover({ x: e.screenX, y: e.screenY }, 400);
          e.currentTarget.blur();
          void window.electron.window?.toggleMaximize();
        }}
      >
        {maximized ? (
          <svg
            viewBox="0 0 10 10"
            width="10"
            height="10"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.15"
            aria-hidden="true"
          >
            <path d="M2.5 2.5V1h6.5v6.5h-1.5" />
            <rect x="1" y="2.5" width="6.5" height="6.5" />
          </svg>
        ) : (
          <svg
            viewBox="0 0 10 10"
            width="10"
            height="10"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.15"
            aria-hidden="true"
          >
            <rect x="1" y="1" width="8" height="8" />
          </svg>
        )}
      </button>
      <button
        type="button"
        className={`window-control-btn window-control-close${hovered === 'close' ? ' is-hovered' : ''}`}
        title="关闭"
        aria-label="关闭"
        onPointerMove={(e) => handlePointerMove('close', e)}
        onPointerLeave={() =>
          setHovered((prev) => (prev === 'close' ? null : prev))
        }
        onClick={() => void window.electron.window?.close()}
      >
        <svg
          viewBox="0 0 10 10"
          width="10"
          height="10"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M1.2 1.2 8.8 8.8M8.8 1.2 1.2 8.8" />
        </svg>
      </button>
    </div>
  );
}
