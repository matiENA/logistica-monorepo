import React, { useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { Maximize2, X } from 'lucide-react';
import { normalizeDominio } from '../../services/qrDecoder';

export function buildUnitQrPayload(dominioTractor: string): string {
  const normalized = normalizeDominio(dominioTractor);
  return JSON.stringify({ dominioTractor: normalized });
}

interface QrSvgMatrix {
  size: number;
  pathData: string;
}

function buildQrSvgMatrix(payload: string, quietMarginModules = 2): QrSvgMatrix | null {
  if (!payload) return null;
  try {
    const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    const data = qr.modules.data;
    const total = count + quietMarginModules * 2;
    const parts: string[] = [];

    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (data[r * count + c]) {
          parts.push(`M${c + quietMarginModules} ${r + quietMarginModules}h1v1h-1z`);
        }
      }
    }

    return {
      size: total,
      pathData: parts.join(''),
    };
  } catch {
    return null;
  }
}

export interface UnitQrCodeProps {
  dominioTractor: string | null | undefined;
  size?: number;
  expandable?: boolean;
  subtitle?: string | null;
  className?: string;
}

/**
 * QR vectorial 100% local idéntico al QR físico de altas (`{"dominioTractor":"<DOMINIO>"}`).
 * Renderiza siempre módulos #000000 sobre fondo #FFFFFF con quiet zone ISO/IEC 18004
 * para garantizar lectura instantánea con jsQR (`dontInvert`) y BarcodeDetector desde móvil o monitor.
 */
export const UnitQrCode: React.FC<UnitQrCodeProps> = ({
  dominioTractor,
  size = 104,
  expandable = false,
  subtitle = null,
  className = '',
}) => {
  const [zoomOpen, setZoomOpen] = useState(false);

  const normalizedDominio = useMemo(
    () => (dominioTractor ? normalizeDominio(dominioTractor) : ''),
    [dominioTractor]
  );

  const matrix = useMemo(() => {
    if (normalizedDominio.length < 3) return null;
    return buildQrSvgMatrix(buildUnitQrPayload(normalizedDominio), 2);
  }, [normalizedDominio]);

  if (!matrix) return null;

  const renderSvg = (px: number) => (
    <svg
      width={px}
      height={px}
      viewBox={`0 0 ${matrix.size} ${matrix.size}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={`Código QR de unidad ${normalizedDominio}`}
      className="block shrink-0"
    >
      <rect width={matrix.size} height={matrix.size} fill="#FFFFFF" />
      <path d={matrix.pathData} fill="#000000" />
    </svg>
  );

  if (!expandable) {
    return (
      <div
        className={`inline-flex flex-col items-center justify-center bg-white p-2 rounded-xl border border-slate-200 shadow-xs shrink-0 ${className}`}
      >
        {renderSvg(size)}
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        draggable={false}
        onDragStart={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={(e) => {
          e.stopPropagation();
          setZoomOpen(true);
        }}
        aria-label={`Ampliar QR de ${normalizedDominio} para escanear`}
        title="Clic para ampliar QR y escanear con el celular"
        className={`group/qr relative inline-flex flex-col items-center justify-center bg-white p-1.5 rounded-lg border border-slate-400 hover:border-emerald-600 shadow-xs shrink-0 cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 transition-colors ${className}`}
      >
        {renderSvg(size)}
        <span className="mt-1 inline-flex items-center gap-1 text-[11px] font-mono font-bold text-slate-800 leading-none">
          <Maximize2 size={14} strokeWidth={2} aria-hidden="true" focusable="false" />
          <span>QR</span>
        </span>
      </button>

      {zoomOpen && (
        <div
          className="fixed inset-0 z-[90] bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={(e) => {
            e.stopPropagation();
            setZoomOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`QR para traspaso de ${normalizedDominio}`}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xs bg-white text-slate-950 rounded-2xl p-5 shadow-2xl border border-slate-200 flex flex-col items-center gap-3.5"
          >
            <div className="w-full flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] font-mono font-bold uppercase tracking-wider text-slate-500">
                  Código QR de la unidad
                </p>
                <p className="text-base font-extrabold font-mono text-slate-950 truncate">
                  {normalizedDominio}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setZoomOpen(false)}
                aria-label="Cerrar QR ampliado"
                className="w-11 h-11 sm:w-9 sm:h-9 rounded-xl border border-slate-500 hover:bg-slate-100 text-slate-800 flex items-center justify-center shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2"
              >
                <X className="w-5 h-5" strokeWidth={2} aria-hidden="true" focusable="false" />
              </button>
            </div>

            <div className="bg-white p-3 rounded-xl border border-slate-200">
              {renderSvg(224)}
            </div>

            {subtitle && (
              <p className="text-xs font-medium text-slate-700 text-center leading-snug">
                {subtitle}
              </p>
            )}
          </div>
        </div>
      )}
    </>
  );
};
