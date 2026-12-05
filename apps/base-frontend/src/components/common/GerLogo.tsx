import React from 'react';

interface GerLogoProps {
  className?: string;
}

/**
 * Logo vectorial flat de GER (araucarias, montaña y flechas de ciclo).
 * Hereda color vía currentColor para mantener contraste WCAG 2.2 en Light y Dark.
 */
export const GerLogo: React.FC<GerLogoProps> = ({ className = 'w-6 h-6' }) => {
  const maskId = React.useId();

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 128 128"
      fill="none"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <mask id={maskId}>
          <rect width="128" height="128" fill="white" />
          {/* Recorte de montaña y base inferior para contraste de "GER" */}
          <path d="M22 76 L64 46 L106 76 L106 112 L22 112 Z" fill="black" />
        </mask>
      </defs>

      {/* Flechas circulares exteriores */}
      <g fill="currentColor" fillOpacity="0.72">
        <path d="M10.9 78.2 A55 55 0 0 1 64 9 L64 3 L114 24 L82.3 24 A44 44 0 0 0 21.5 75.4 Z" />
        <path d="M117.1 49.8 A55 55 0 0 1 64 119 L64 125 L14 104 L45.7 104 A44 44 0 0 0 106.5 52.6 Z" />
      </g>

      {/* Círculo interior con silueta de montaña recortada */}
      <circle
        cx="64"
        cy="64"
        r="38"
        fill="currentColor"
        fillOpacity="0.72"
        mask={`url(#${maskId})`}
      />

      {/* Pehuén / Araucaria */}
      <g fill="currentColor">
        <rect x="61.5" y="31" width="5" height="41" rx="1" />
        <path d="M51 31 Q64 24 77 31 Q64 34.5 51 31 Z" />
        <path d="M45 34.5 Q64 40 83 34.5 Q80 38.5 64 41 Q48 38.5 45 34.5 Z" />
        <path d="M46.5 39.5 Q64 45 81.5 39.5 Q79 43 64 45.5 Q49 43 46.5 39.5 Z" />
        <path d="M49.5 44.5 Q64 49 78.5 44.5 Q76 47.5 64 49.5 Q52 47.5 49.5 44.5 Z" />
        <rect x="65" y="51" width="4" height="2" rx="1" />
        <rect x="59" y="57" width="3.5" height="2" rx="1" />
      </g>

      {/* Siglas GER */}
      <text
        x="64"
        y="99"
        textAnchor="middle"
        fill="currentColor"
        fontFamily="system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
        fontWeight="900"
        fontSize="33"
        letterSpacing="1"
      >
        GER
      </text>
    </svg>
  );
};
