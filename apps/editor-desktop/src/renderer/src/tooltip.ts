let installed = false;

const SHOW_DELAY_MS = 380;
const GAP = 8;
const EDGE = 8;

/**
 * 全局自绘提示：接管所有带 `title` 属性的元素。
 * 浏览器原生 title 提示样式无法定制（白底黑边、不跟随主题），
 * 这里在鼠标移入时把 title 转存到 data-tip（避免原生提示弹出），
 * 再用跟随主题的气泡显示。
 */
export function setupTooltips(): void {
  if (installed) return;
  installed = true;

  const tip = document.createElement('div');
  tip.className = 'app-tooltip';
  tip.setAttribute('role', 'tooltip');
  document.body.appendChild(tip);

  let current: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const hide = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    current = null;
    tip.classList.remove('visible');
  };

  const place = (target: HTMLElement) => {
    const rect = target.getBoundingClientRect();
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let left = rect.left + rect.width / 2 - tw / 2;
    left = Math.max(EDGE, Math.min(left, window.innerWidth - tw - EDGE));
    let top = rect.bottom + GAP;
    let below = true;
    if (top + th > window.innerHeight - EDGE) {
      top = rect.top - th - GAP;
      below = false;
    }
    top = Math.max(EDGE, top);
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
    tip.dataset.side = below ? 'bottom' : 'top';
  };

  const show = (target: HTMLElement) => {
    const text = target.getAttribute('data-tip');
    if (!text || !target.isConnected) return;
    tip.textContent = text;
    tip.classList.remove('visible');
    place(target);
    tip.classList.add('visible');
  };

  const findTarget = (node: EventTarget | null): HTMLElement | null => {
    const el =
      node instanceof Element
        ? node
        : (node as Node | null)?.parentElement ?? null;
    return (el?.closest('[title],[data-tip]') as HTMLElement | null) ?? null;
  };

  document.addEventListener(
    'pointerover',
    (e) => {
      if (e.buttons !== 0) {
        hide();
        return;
      }
      const target = findTarget(e.target);
      if (target === current) return;
      hide();
      if (!target) return;

      const title = target.getAttribute('title');
      if (title) {
        target.setAttribute('data-tip', title);
        target.removeAttribute('title');
      }
      const text = target.getAttribute('data-tip');
      if (!text || !text.trim()) return;

      current = target;
      timer = setTimeout(() => {
        timer = null;
        if (current === target) show(target);
      }, SHOW_DELAY_MS);
    },
    true,
  );

  document.addEventListener(
    'pointerout',
    (e) => {
      if (!current) return;
      const to = e.relatedTarget as Node | null;
      if (to && current.contains(to)) return;
      hide();
    },
    true,
  );

  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
}
