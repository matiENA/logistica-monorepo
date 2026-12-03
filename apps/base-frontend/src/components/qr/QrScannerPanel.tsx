import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Image as ImageIcon,
  Keyboard,
  Loader2,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  decodeQrFromImageFile,
  extractDominioTractorFromQr,
  normalizeDominio,
  startQrCameraScanner,
  type QrCameraScannerController,
} from '../../services/qrDecoder';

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
  const [photoBusy, setPhotoBusy] = useState(false);
  const [mode, setMode] = useState<'camera' | 'manual'>('camera');
  const [manualInput, setManualInput] = useState('');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scannerRef = useRef<QrCameraScannerController | null>(null);

  const stopCamera = useCallback(() => {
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
        const msg = 'QR inválido: no contiene un dominio de tractor válido.';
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

  const bootCamera = useCallback(async () => {
    stopCamera();
    setCameraError(null);

    const videoEl = videoRef.current;
    if (!videoEl) return;

    try {
      const controller = await startQrCameraScanner({
        videoElement: videoEl,
        scanIntervalMs: 300,
        onDecodedRaw: handleRawDecoded,
      });
      scannerRef.current = controller;
      setCameraActive(true);
    } catch (err) {
      setCameraActive(false);
      setCameraError(
        err instanceof Error
          ? err.message
          : 'No se pudo iniciar la cámara. Usá "Foto" o ingreso manual.'
      );
    }
  }, [handleRawDecoded, stopCamera]);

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

  const handlePhotoCapture = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    stopCamera();
    setPhotoBusy(true);
    setScanError(null);
    try {
      const raw = await decodeQrFromImageFile(file);
      if (!raw) {
        const msg = 'No se detectó ningún código QR en la foto. Intentá acercarte y enfocar.';
        setScanError(msg);
        toast.error(msg);
        return;
      }
      handleRawDecoded(raw);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error leyendo la foto.';
      setScanError(msg);
      toast.error(msg);
    } finally {
      setPhotoBusy(false);
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const norm = normalizeDominio(manualInput);
    if (norm.length < 3) {
      setScanError('Ingresá un dominio válido (ej: AG088KS).');
      return;
    }
    setManualInput('');
    setScanError(null);
    onDominioDetected(norm);
  };

  const displayError = scanError || externalError || null;

  return (
    <div className="space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handlePhotoCapture}
        className="hidden"
      />

      {/* Toggle superior Cámara / Manual (wireframe top bar · 48px táctil · 16px) */}
      <div
        role="tablist"
        aria-label="Modo de lectura"
        className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-200/80 dark:bg-slate-800/90 border border-slate-300 dark:border-slate-700"
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'camera'}
          onClick={() => {
            setScanError(null);
            setMode('camera');
          }}
          className={`h-11 rounded-lg text-base font-semibold inline-flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 ${
            mode === 'camera'
              ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950 shadow-xs'
              : 'text-slate-700 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
          }`}
        >
          <Camera className="w-[18px] h-[18px]" strokeWidth={2} aria-hidden="true" />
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
          className={`h-11 rounded-lg text-base font-semibold inline-flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 ${
            mode === 'manual'
              ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950 shadow-xs'
              : 'text-slate-700 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
          }`}
        >
          <Keyboard className="w-[18px] h-[18px]" strokeWidth={2} aria-hidden="true" />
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
          />
          <span>{displayError}</span>
        </div>
      )}

      {mode === 'camera' ? (
        <>
          <div className="relative w-full aspect-square max-h-[320px] rounded-2xl overflow-hidden bg-slate-900 dark:bg-[#11161F] border border-slate-300 dark:border-slate-700 flex items-center justify-center shadow-xs">
            <video
              ref={videoRef}
              playsInline
              muted
              className={`w-full h-full object-cover ${cameraActive ? 'opacity-100' : 'opacity-0'}`}
            />

            {cameraActive && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="w-52 h-52 rounded-2xl border-2 border-emerald-400 shadow-[0_0_0_9999px_rgba(15,23,42,0.48)]" />
              </div>
            )}

            {!cameraActive && !cameraError && !photoBusy && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-slate-100 dark:bg-[#11161F]">
                <Loader2
                  className="w-7 h-7 animate-spin text-emerald-700 dark:text-emerald-400 mb-2.5"
                  strokeWidth={2}
                  aria-hidden="true"
                />
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                  Activando cámara...
                </p>
              </div>
            )}

            {photoBusy && (
              <div className="absolute inset-0 bg-slate-900/85 flex flex-col items-center justify-center p-6 text-center">
                <Loader2
                  className="w-7 h-7 animate-spin text-emerald-400 mb-2.5"
                  strokeWidth={2}
                  aria-hidden="true"
                />
                <p className="text-sm text-white">Leyendo QR de la foto...</p>
              </div>
            )}

            {cameraError && !photoBusy && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-5 text-center gap-3 bg-slate-50 dark:bg-[#11161F]">
                <Camera className="w-8 h-8 text-amber-600 dark:text-amber-400" strokeWidth={2} aria-hidden="true" />
                <p className="text-sm text-slate-700 dark:text-slate-200 leading-relaxed">
                  {cameraError}
                </p>
                <button
                  type="button"
                  onClick={() => void bootCamera()}
                  className="h-12 px-4 rounded-xl bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 active:scale-[0.98] border border-transparent dark:border-slate-500 text-base font-medium text-white inline-flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 transition-transform"
                >
                  <RefreshCw className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
                  <span>Reintentar cámara</span>
                </button>
              </div>
            )}
          </div>

          <p className="text-center text-sm text-slate-600 dark:text-slate-300">{helperText}</p>

          {/* Fallback nativo Foto (48px · 16px · box-model border) */}
          <button
            type="button"
            disabled={photoBusy}
            onClick={() => fileInputRef.current?.click()}
            className="w-full h-12 px-4 rounded-xl bg-white dark:bg-[#11161F] hover:bg-slate-100 dark:hover:bg-slate-800 active:scale-[0.98] disabled:opacity-50 border border-slate-300 dark:border-slate-600 text-slate-900 dark:text-slate-100 text-base font-medium inline-flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 transition-transform"
          >
            <ImageIcon
              className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0"
              strokeWidth={2}
              aria-hidden="true"
            />
            <span>Foto con cámara nativa</span>
          </button>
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
              Dominio del tractor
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
              className="w-full h-12 rounded-xl bg-slate-50 dark:bg-[#070A0F] border border-slate-300 dark:border-slate-600 px-3.5 text-base font-mono tracking-wider uppercase text-slate-900 dark:text-white placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400"
            />
          </div>

          <button
            type="submit"
            className="w-full h-[52px] rounded-xl bg-[#047857] hover:bg-[#065F46] dark:bg-emerald-600 dark:hover:bg-emerald-700 active:scale-[0.98] border border-transparent text-white font-semibold text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 dark:focus-visible:ring-emerald-400 focus-visible:ring-offset-2 transition-transform"
          >
            Buscar tractor
          </button>
        </form>
      )}
    </div>
  );
};
