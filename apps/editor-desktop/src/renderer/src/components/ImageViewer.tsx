import { useCallback, useEffect, useRef, useState } from 'react';

export interface ImageViewerStatus {
  width: number;
  height: number;
  zoom: number;
  fitMode: boolean;
  sizeBytes?: number;
  mime?: string;
}

interface ImageViewerProps {
  path: string;
  dataUrl: string;
  sizeBytes?: number;
  mime?: string;
  onStatusChange?: (status: ImageViewerStatus | null) => void;
}

type CanvasBg = 'checker' | 'light' | 'dark';

function formatBytes(bytes?: number): string {
  if (bytes == null || !Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function clampZoom(z: number): number {
  return Math.min(8, Math.max(0.1, Math.round(z * 100) / 100));
}

/** 工作区图片文件只读预览器：支持缩放、Ctrl+滚轮缩放、适应窗口与棋盘格/浅/深底切换 */
export function ImageViewer({
  path,
  dataUrl,
  sizeBytes,
  mime,
  onStatusChange,
}: ImageViewerProps) {
  const [fitMode, setFitMode] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [bg, setBg] = useState<CanvasBg>('checker');
  const [naturalSize, setNaturalSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setNaturalSize(null);
    setFitMode(true);
    setZoom(1);
  }, [path, dataUrl]);

  useEffect(() => {
    if (!onStatusChange) return;
    if (!naturalSize) {
      onStatusChange(null);
      return;
    }
    onStatusChange({
      width: naturalSize.width,
      height: naturalSize.height,
      zoom,
      fitMode,
      sizeBytes,
      mime,
    });
  }, [naturalSize, zoom, fitMode, sizeBytes, mime, onStatusChange]);

  useEffect(() => {
    return () => onStatusChange?.(null);
  }, [onStatusChange]);

  const currentEffectiveZoom = useCallback((): number => {
    if (!fitMode) return zoom;
    const img = imgRef.current;
    if (img && naturalSize && naturalSize.width > 0 && img.clientWidth > 0) {
      return img.clientWidth / naturalSize.width;
    }
    return 1;
  }, [fitMode, zoom, naturalSize]);

  const stepZoom = useCallback(
    (factor: number) => {
      const base = currentEffectiveZoom();
      setFitMode(false);
      setZoom(clampZoom(base * factor));
    },
    [currentEffectiveZoom],
  );

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      stepZoom(e.deltaY < 0 ? 1.15 : 0.87);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [stepZoom]);

  const handleResetOneToOne = useCallback(() => {
    setFitMode(false);
    setZoom(1);
  }, []);

  const handleFit = useCallback(() => {
    setFitMode(true);
  }, []);

  const zoomLabel = fitMode
    ? '适应窗口'
    : `${Math.round(zoom * 100)}%`;

  return (
    <div className="image-viewer">
      <div className="image-viewer-toolbar">
        <div className="image-viewer-meta">
          {naturalSize ? (
            <span>
              {naturalSize.width} × {naturalSize.height}
            </span>
          ) : (
            <span>加载中…</span>
          )}
          {sizeBytes != null && <span>· {formatBytes(sizeBytes)}</span>}
          {mime && <span>· {mime.replace('image/', '').toUpperCase()}</span>}
        </div>
        <div className="image-viewer-controls">
          <div className="image-viewer-group" role="group" aria-label="缩放">
            <button
              type="button"
              className="image-viewer-btn"
              onClick={() => stepZoom(0.8)}
              title="缩小 (Ctrl+滚轮)"
            >
              −
            </button>
            <span className="image-viewer-zoom">{zoomLabel}</span>
            <button
              type="button"
              className="image-viewer-btn"
              onClick={() => stepZoom(1.25)}
              title="放大 (Ctrl+滚轮)"
            >
              +
            </button>
          </div>
          <div className="image-viewer-group" role="group" aria-label="尺寸模式">
            <button
              type="button"
              className={`image-viewer-btn ${fitMode ? 'active' : ''}`}
              onClick={handleFit}
              title="适应编辑器区域"
            >
              适应
            </button>
            <button
              type="button"
              className={`image-viewer-btn ${!fitMode && zoom === 1 ? 'active' : ''}`}
              onClick={handleResetOneToOne}
              title="原始尺寸 (100%)"
            >
              1:1
            </button>
          </div>
          <div className="image-viewer-group" role="group" aria-label="画布背景">
            <button
              type="button"
              className={`image-viewer-btn ${bg === 'checker' ? 'active' : ''}`}
              onClick={() => setBg('checker')}
              title="透明棋盘格背景"
            >
              棋盘
            </button>
            <button
              type="button"
              className={`image-viewer-btn ${bg === 'light' ? 'active' : ''}`}
              onClick={() => setBg('light')}
              title="浅色背景"
            >
              浅底
            </button>
            <button
              type="button"
              className={`image-viewer-btn ${bg === 'dark' ? 'active' : ''}`}
              onClick={() => setBg('dark')}
              title="深色背景"
            >
              深底
            </button>
          </div>
        </div>
      </div>

      <div
        ref={canvasRef}
        className={`image-viewer-canvas bg-${bg} ${fitMode ? 'fit' : 'free'}`}
        onDoubleClick={() => (fitMode ? handleResetOneToOne() : handleFit())}
        title="Ctrl+滚轮缩放，双击切换 适应 / 1:1"
      >
        <img
          ref={imgRef}
          src={dataUrl}
          alt={path}
          draggable={false}
          style={
            fitMode || !naturalSize
              ? undefined
              : {
                  width: `${Math.max(1, Math.round(naturalSize.width * zoom))}px`,
                  height: `${Math.max(1, Math.round(naturalSize.height * zoom))}px`,
                }
          }
          onLoad={(e) => {
            const el = e.currentTarget;
            if (el.naturalWidth > 0 && el.naturalHeight > 0) {
              setNaturalSize({
                width: el.naturalWidth,
                height: el.naturalHeight,
              });
            }
          }}
        />
      </div>
    </div>
  );
}
