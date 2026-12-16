import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Keyboard,
  Loader2,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  extractDominioTractorFromQr,
  normalizeDominio,
  startQrCameraScanner,
  type QrCameraScannerController,
} from '../../services/qrDecoder';
import {
  isInsideAndroidBridge,
  reportAndroidWebIssue,
} from '../../services/androidPushBridge';

interface QrScannerPanelProps {
  active: boolean;
  helperText: string;
  externalError?: string | null;
  onDominioDetected: (dominioNormalizado: string) => void;
}

export const QrScannerPanel: React.FC<QrScannerPanelProps> = ({
  active,
  helperText,
  externalError,
  onDominioDetected,
}) => {
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [mode, setMode] = useState<'camera' | 'manual'>('camera');
  const [manualInput, setManualInput] = useState('');

  const useCanvasPreview = isInsideAndroidBridge();

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewRafRef = useRef<number | null>(null);
  const watchdogTimerRef = useRef<number | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const scannerRef = useRef<QrCameraScannerController | null>(null);
  const bootSeqRef = useRef(0);

  const stopCamera = useCallback(() => {
    bootSeqRef.current += 1;
    if (previewRafRef.current !== null) {
      window.cancelAnimationFrame(previewRafRef.current);
      previewRafRef.current = null;
    }
    if (watchdogTimerRef.current !== null) {
      window.clearTimeout(watchdogTimerRef.current);
      watchdogTimerRef.current = null;
    }
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (scannerRef.current) {
      scannerRef.current.stop();
      scannerRef.current = null;
    }
    setCameraActive(false);
  }, []);

  const handleRawDecoded = useCallback(
    (rawPayload: string) => {
      const dominio = extractDominioTractorFromQr(rawPayload);
      if (!dominio) {
        stopCamera();
        const msg = 'Este código QR no tiene una patente de tractor válida. Probá escribirla en "Manual".';
        setScanError(msg);
        toast.error(msg);
        return;
      }
      stopCamera();
      setScanError(null);
      onDominioDetected(dominio);
    },
    [onDominioDetected, stopCamera]
  );

  const bootCamera = useCallback(async (isAutoRetry = false) => {
    stopCamera();
    const seq = bootSeqRef.current;
    setCameraError(null);

    const videoEl = videoRef.current;
    if (!videoEl) return;

    try {
      const controller = await startQrCameraScanner({
        videoElement: videoEl,
        scanIntervalMs: 300,
        onDecodedRaw: handleRawDecoded,
      });
      if (seq !== bootSeqRef.current || document.visibilityState === 'hidden') {
        controller.stop();
        return;
      }
      scannerRef.current = controller;
      setCameraActive(true);

      watchdogTimerRef.current = window.setTimeout(() => {
        if (seq !== bootSeqRef.current) return;
        if (videoEl.videoWidth === 0 || videoEl.videoHeight === 0) {
          const detail = `readyState=${videoEl.readyState} size=${videoEl.videoWidth}x${videoEl.videoHeight}`;
          stopCamera();
          setCameraError(
            'La cámara no entregó imagen. Tocá "Reintentar cámara" o usá el modo "Manual".'
          );
          reportAndroidWebIssue('camera_no_frames', detail);
        }
      }, 4000);

      if (useCanvasPreview) {
        const canvasEl = previewCanvasRef.current;
        const ctx = canvasEl?.getContext('2d', { alpha: false }) ?? null;
        let lastDrawTs = 0;

        const drawPreviewFrame = (ts: number) => {
          if (seq !== bootSeqRef.current) return;
          previewRafRef.current = window.requestAnimationFrame(drawPreviewFrame);
          if (ts - lastDrawTs < 80) return;
          if (
            !canvasEl ||
            !ctx ||
            videoEl.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
            videoEl.videoWidth === 0 ||
            videoEl.videoHeight === 0
          ) {
            return;
          }
          lastDrawTs = ts;

          if (watchdogTimerRef.current !== null) {
            window.clearTimeout(watchdogTimerRef.current);
            watchdogTimerRef.current = null;
          }

          const rectW = Math.max(1, Math.round(canvasEl.clientWidth || 320));
          const rectH = Math.max(1, Math.round(canvasEl.clientHeight || 320));
          const maxDim = 640;
          const outScale = Math.min(1, maxDim / Math.max(rectW, rectH));
          const targetW = Math.max(1, Math.round(rectW * outScale));
          const targetH = Math.max(1, Math.round(rectH * outScale));

          if (canvasEl.width !== targetW || canvasEl.height !== targetH) {
            canvasEl.width = targetW;
            canvasEl.height = targetH;
          }

          const vw = videoEl.videoWidth;
          const vh = videoEl.videoHeight;
          const videoAspect = vw / vh;
          const targetAspect = targetW / targetH;
          let sx = 0;
          let sy = 0;
          let sw = vw;
          let sh = vh;
          if (videoAspect > targetAspect) {
            sw = vh * targetAspect;
            sx = (vw - sw) / 2;
          } else {
            sh = vw / targetAspect;
            sy = (vh - sh) / 2;
          }
          ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, targetW, targetH);
        };

        previewRafRef.current = window.requestAnimationFrame(drawPreviewFrame);
      }
    } catch (err) {
      if (seq !== bootSeqRef.current) return;
      const errMsg =
        err instanceof Error
          ? err.message
          : 'No se pudo iniciar la cámara. Usá el modo "Manual".';
      const isPermanentError =
        errMsg.includes('Permiso de cámara denegado') ||
        errMsg.includes('No se detectó cámara') ||
        errMsg.includes('no habilita cámara');
      if (!isAutoRetry && !isPermanentError && document.visibilityState !== 'hidden') {
        retryTimerRef.current = window.setTimeout(() => {
          retryTimerRef.current = null;
          if (seq === bootSeqRef.current && document.visibilityState !== 'hidden') {
            void bootCamera(true);
          }
        }, 450);
        return;
      }
      setCameraActive(false);
      setCameraError(errMsg);
      reportAndroidWebIssue('camera_boot_failed', errMsg);
    }
  }, [handleRawDecoded, stopCamera, useCanvasPreview]);

  useEffect(() => {
    if (!active || mode === 'manual') {
      stopCamera();
      return;
    }

    let cancelled = false;
    const run = async () => {
      if (cancelled || document.visibilityState === 'hidden') return;
      await bootCamera();
    };
    void run();

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        stopCamera();
      } else if (!cancelled) {
        void bootCamera();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      stopCamera();
    };
  }, [active, mode, bootCamera, stopCamera]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const norm = normalizeDominio(manualInput);
    if (norm.length < 3) {
      setScanError('Escribí una patente válida (por ejemplo: AG088KS).');
      return;
    }
    setManualInput('');
    setScanError(null);
    onDominioDetected(norm);
  };

  const displayError = scanError || externalError || null;

  return (
    <div className="space-y-4">
      {/* Toggle superior Cámara / Manual (wireframe top bar · 48px táctil · 16px) */}
      <div
        role="tablist"
        aria-label="Modo de lectura"
        className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-200/80 dark:bg-slate-800/90 border border-slate-500 dark:border-slate-500"
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'camera'}
          onClick={() => {
            setScanError(null);
            setMode('camera');
          }}
          className={`h-11 rounded-xl text-base font-semibold inline-flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] ${
            mode === 'camera'
              ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950 shadow-xs'
              : 'text-slate-700 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
          }`}
        >
          <Camera className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
          <span>Cámara</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={mode === 'manual'}
          onClick={() => {
            setScanError(null);
            setMode('manual');
          }}
          className={`h-11 rounded-xl text-base font-semibold inline-flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] ${
            mode === 'manual'
              ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950 shadow-xs'
              : 'text-slate-700 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
          }`}
        >
          <Keyboard className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
          <span>Manual</span>
        </button>
      </div>

      {displayError && (
        <div
          role="alert"
          className="rounded-xl bg-red-50 dark:bg-red-950/70 border border-red-300 dark:border-red-600/80 px-3.5 py-3 text-sm text-red-900 dark:text-red-100 flex items-start gap-2.5"
        >
          <XCircle
            className="w-5 h-5 shrink-0 mt-0.5 text-red-600 dark:text-red-400"
            strokeWidth={2}
            aria-hidden="true"
            focusable="false"
          />
          <span>{displayError}</span>
        </div>
      )}

      {mode === 'camera' ? (
        <>
          <div
            style={{ height: 'min(320px, 42vh)' }}
            className="relative w-full min-h-[240px] rounded-2xl overflow-hidden bg-slate-900 dark:bg-[#11161F] border border-slate-300 dark:border-slate-700 flex items-center justify-center shadow-xs"
          >
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={
                useCanvasPreview
                  ? 'absolute w-px h-px opacity-0 pointer-events-none'
                  : `w-full h-full object-cover ${cameraActive ? 'opacity-100' : 'opacity-0'}`
              }
            />

            {useCanvasPreview && (
              <canvas
                ref={previewCanvasRef}
                aria-label="Vista previa de cámara QR"
                className={`w-full h-full block ${cameraActive ? 'opacity-100' : 'opacity-0'}`}
              />
            )}

            {cameraActive && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="w-52 h-52 rounded-2xl border-2 border-emerald-400 shadow-[0_0_0_9999px_rgba(15,23,42,0.48)]" />
              </div>
            )}

            {!cameraActive && !cameraError && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-slate-100 dark:bg-[#11161F]">
                <Loader2
                  className="w-7 h-7 animate-spin text-emerald-700 dark:text-emerald-400 mb-2.5"
                  strokeWidth={2}
                  aria-hidden="true"
                  focusable="false"
                />
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                  Activando cámara...
                </p>
              </div>
            )}

            {cameraError && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-5 text-center gap-3 bg-slate-50 dark:bg-[#11161F]">
                <Camera className="w-8 h-8 text-amber-600 dark:text-amber-400" strokeWidth={2} aria-hidden="true" focusable="false" />
                <p className="text-sm text-slate-700 dark:text-slate-200 leading-relaxed">
                  {cameraError}
                </p>
                <button
                  type="button"
                  onClick={() => void bootCamera()}
                  className="h-12 px-4 rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-[#047857] dark:hover:bg-[#059669] active:scale-[0.98] border border-transparent text-base font-semibold text-white inline-flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
                >
                  <RefreshCw className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
                  <span>Reintentar cámara</span>
                </button>
              </div>
            )}
          </div>

          <p className="text-center text-sm text-slate-600 dark:text-slate-300">{helperText}</p>
        </>
      ) : (
        <form
          onSubmit={handleManualSubmit}
          className="bg-white dark:bg-[#11161F] border border-slate-300 dark:border-slate-700 rounded-2xl p-5 space-y-4 shadow-xs"
        >
          <div>
            <label
              htmlFor="manual-dominio"
              className="block text-sm font-semibold text-slate-800 dark:text-slate-200 mb-2"
            >
              Patente del tractor
            </label>
            <input
              id="manual-dominio"
              type="text"
              autoFocus
              autoCapitalize="characters"
              autoCorrect="off"
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value.toUpperCase())}
              placeholder="Ej: AG088KS"
              className="w-full h-12 rounded-xl bg-slate-50 dark:bg-[#070A0F] border border-slate-500 dark:border-slate-500 px-3.5 text-base font-mono tracking-wider uppercase text-slate-900 dark:text-white placeholder:text-slate-500 dark:placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F]"
            />
          </div>

          <button
            type="submit"
            className="w-full h-[52px] rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-[#047857] dark:hover:bg-[#059669] active:scale-[0.98] border border-transparent text-white font-semibold text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#11161F] transition-transform"
          >
            Buscar patente
          </button>
        </form>
      )}
    </div>
  );
};
