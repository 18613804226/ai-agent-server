let installed = false;

function isScrollable(el: HTMLElement): boolean {
  const overflowY = el.scrollHeight > el.clientHeight + 1;
  const overflowX = el.scrollWidth > el.clientWidth + 1;
  if (!overflowY && !overflowX) return false;
  const style = getComputedStyle(el);
  return (
    (overflowY && (style.overflowY === 'auto' || style.overflowY === 'scroll')) ||
    (overflowX && (style.overflowX === 'auto' || style.overflowX === 'scroll'))
  );
}

/**
 * Chromium Blink 对 `*:hover::-webkit-scrollbar-thumb` 经常不触发重绘，
 * 改由全局 pointermove / scroll 维护 `.sb-hover` 类，让所有滚动条仅在鼠标移入或滚动时显现。
 */
export function setupHoverScrollbars(): void {
  if (installed) return;
  installed = true;

  const active = new Set<HTMLElement>();
  const scrollTimers = new Map<HTMLElement, ReturnType<typeof setTimeout>>();
  let lastTarget: EventTarget | null = null;

  const clearNonScrolling = () => {
    lastTarget = null;
    for (const el of [...active]) {
      if (scrollTimers.has(el)) continue;
      el.classList.remove('sb-hover');
      active.delete(el);
    }
  };

  document.addEventListener(
    'pointermove',
    (e) => {
      if (e.buttons !== 0) return;
      if (e.target === lastTarget) return;
      lastTarget = e.target;

      const next = new Set<HTMLElement>();
      let node: HTMLElement | null =
        e.target instanceof HTMLElement
          ? e.target
          : (e.target as Node | null)?.parentElement ?? null;
      while (node && node !== document.documentElement) {
        if (isScrollable(node)) next.add(node);
        node = node.parentElement;
      }

      for (const el of [...active]) {
        if (!next.has(el) && !scrollTimers.has(el)) {
          el.classList.remove('sb-hover');
          active.delete(el);
        }
      }
      for (const el of next) {
        if (!active.has(el)) {
          el.classList.add('sb-hover');
          active.add(el);
        }
      }
    },
    { passive: true },
  );

  document.addEventListener(
    'scroll',
    (e) => {
      const target = e.target;
      if (!(target instanceof HTMLElement) || !isScrollable(target)) return;
      target.classList.add('sb-hover');
      active.add(target);
      const prevTimer = scrollTimers.get(target);
      if (prevTimer) clearTimeout(prevTimer);
      scrollTimers.set(
        target,
        setTimeout(() => {
          scrollTimers.delete(target);
          if (!target.matches(':hover')) {
            target.classList.remove('sb-hover');
            active.delete(target);
          }
        }, 900),
      );
    },
    { capture: true, passive: true },
  );

  document.documentElement.addEventListener('mouseleave', clearNonScrolling);
  window.addEventListener('blur', clearNonScrolling);
  window.addEventListener('pointerup', () => {
    lastTarget = null;
  });
}
