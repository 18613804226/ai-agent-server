import { useEffect, useRef, useState } from 'react';

function buildPreviewSrcDoc(path: string, content: string): string {
  if (/\.svg$/i.test(path)) {
    return `<!doctype html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#fff;">${content}</body></html>`;
  }
  return content;
}

/**
 * 内置浏览器面板：优先使用主进程 WebContentsView 嵌入；
 * 当热重载下主进程尚未支持 file:// 时，自动降级为沙箱 <iframe srcDoc> 渲染本地 HTML/SVG。
 */
export function BrowserPanel({
  initialUrl,
  preview = null,
  onReloadPreview,
  onClose,
}: {
  initialUrl: string;
  preview?: { path: string; html: string } | null;
  onReloadPreview?: () => void;
  onClose: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const tabIdRef = useRef<number | null>(null);
  const [address, setAddress] = useState(initialUrl);
  const [fallbackToIframe, setFallbackToIframe] = useState(false);
  const [iframeKey, setIframeKey] = useState(0);

  useEffect(() => {
    setAddress(initialUrl);
    setFallbackToIframe(false);
  }, [initialUrl]);

  const useIframe = Boolean(
    preview && (initialUrl.startsWith('preview://') || fallbackToIframe),
  );

  useEffect(() => {
    if (useIframe) return;
    let disposed = false;

    const syncBounds = () => {
      const id = tabIdRef.current;
      const el = containerRef.current;
      if (id == null || !el) return;
      const rect = el.getBoundingClientRect();
      void window.electron.browser.setBounds(id, {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      });
    };

    void window.electron.browser
      .create('about:blank')
      .then(async (id) => {
        if (disposed) {
          void window.electron.browser.close(id);
          return;
        }
        const nav = await window.electron.browser.navigate(id, initialUrl);
        if (disposed) {
          void window.electron.browser.close(id);
          return;
        }
        if (!nav?.ok) {
          void window.electron.browser.close(id);
          if (preview) {
            setFallbackToIframe(true);
          }
          return;
        }
        tabIdRef.current = id;
        // 等布局完成后同步位置
        requestAnimationFrame(syncBounds);
        setTimeout(syncBounds, 100);
      })
      .catch(() => {
        if (!disposed && preview) setFallbackToIframe(true);
      });

    const ro = new ResizeObserver(syncBounds);
    if (containerRef.current) ro.observe(containerRef.current);
    window.addEventListener('resize', syncBounds);

    return () => {
      disposed = true;
      ro.disconnect();
      window.removeEventListener('resize', syncBounds);
      const id = tabIdRef.current;
      tabIdRef.current = null;
      if (id != null) void window.electron.browser.close(id);
    };
  }, [initialUrl, useIframe, preview]);

  const go = () => {
    if (useIframe) {
      onReloadPreview?.();
      setIframeKey((k) => k + 1);
      return;
    }
    const id = tabIdRef.current;
    if (id == null) return;
    if (
      !/^(?:https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)|file:\/\/)/i.test(
        address.trim(),
      )
    ) {
      return;
    }
    void window.electron.browser.navigate(id, address.trim());
  };

  return (
    <div className="browser-panel">
      <div className="browser-toolbar">
        <button
          type="button"
          title="刷新"
          aria-label="刷新"
          onClick={go}
        >
          ↻
        </button>
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') go();
          }}
          spellCheck={false}
          aria-label="浏览器地址"
        />
        <button
          type="button"
          className="browser-close"
          title="关闭浏览器"
          onClick={onClose}
        >
          ×
        </button>
      </div>
      {useIframe && preview ? (
        <iframe
          key={`${preview.path}-${iframeKey}`}
          className="browser-iframe"
          title={preview.path}
          srcDoc={buildPreviewSrcDoc(preview.path, preview.html)}
          sandbox="allow-scripts allow-forms allow-modals allow-popups"
        />
      ) : (
        <div ref={containerRef} className="browser-container" />
      )}
    </div>
  );
}
