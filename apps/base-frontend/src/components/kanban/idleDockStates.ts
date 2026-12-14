export type IdleDockState = 'zoom-out' | 'hover' | 'pinned';
export type IdleCardState = 'zoom-out' | 'hover' | 'pinned';

export interface IdleDockStateDependencies {
  isHovered: boolean;
  hasPinned: boolean;
  isDraggingCard: boolean;
}

export interface IdleCardStateDependencies {
  dockState: IdleDockState;
  isCardPinned: boolean;
}

export interface IdleDockStateSpec {
  heightClass: string;
  surfaceClass: string;
  dependsOn: readonly ('isHovered' | 'hasPinned' | 'isDraggingCard')[];
}

export interface IdleCardStateSpec {
  widthPx: number;
  heightPx: number;
  sizeClass: string;
  headerLayoutClass: string;
  platesGroupGapClass: string;
  plateSize: 'sm';
  surfaceStandardClass: string;
  surfaceReservadoClass: string;
  surfacePreasignadoClass: string;
  surfaceFreedClass: string;
  slots: {
    showGrip: boolean;
    showMetadata: boolean;
    showHoverNotePreview: boolean;
    showPinnedHeaderMeta: boolean;
    showPinnedComments: boolean;
    showPinnedNoteInput: boolean;
  };
  dataDependencies: {
    fetchFullNotesOnDemand: boolean;
    allowNoteInputFocus: boolean;
  };
}

export const IDLE_SMOOTH_EASE =
  'duration-[360ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none';

export const IDLE_TAB_AUTO_CYCLE_MS = 4500;

/**
 * Declaración de estados y dependencias del contenedor horizontal (Dock).
 * - zoom-out: reposo sin hover, sin cards fijadas y sin arrastre activo.
 * - hover: cursor sobre el dock o drag activo, sin cards fijadas.
 * - pinned: al menos una card fijada (prioridad sobre hover y zoom-out).
 */
export const IDLE_DOCK_STATE_SPEC: Record<IdleDockState, IdleDockStateSpec> = {
  'zoom-out': {
    heightClass: 'h-auto',
    surfaceClass: 'border-zinc-400/60 bg-zinc-200/30',
    dependsOn: [],
  },
  hover: {
    heightClass: 'h-auto',
    surfaceClass: 'border-zinc-400/80 bg-zinc-200/50',
    dependsOn: ['isHovered', 'isDraggingCard'],
  },
  pinned: {
    heightClass: 'h-auto',
    surfaceClass: 'border-zinc-400/85 bg-zinc-200/50',
    dependsOn: ['hasPinned'],
  },
};

/**
 * Declaración de estados, dimensiones fluidas (h-auto sin espacios en blanco) y strokes suaves WCAG 2.2
 * para cada card dentro del dock.
 */
export const IDLE_CARD_STATE_SPEC: Record<IdleCardState, IdleCardStateSpec> = {
  'zoom-out': {
    widthPx: 120,
    heightPx: 108,
    sizeClass: 'w-[120px] h-auto px-[7px] py-1.5',
    headerLayoutClass: 'items-center gap-0 justify-center',
    platesGroupGapClass: 'gap-0',
    plateSize: 'sm',
    surfaceStandardClass:
      'bg-white border-zinc-200/80 shadow-2xs hover:border-zinc-300/90 hover:shadow-sm',
    surfaceReservadoClass:
      'bg-[#EFF6FF] border-[#2563EB]/25 shadow-2xs hover:border-[#2563EB]/40 hover:shadow-sm',
    surfacePreasignadoClass:
      'bg-[#FDE68A] border-amber-500/25 shadow-xs hover:bg-[#FCD34D] hover:border-amber-500/40',
    surfaceFreedClass:
      'animate-card-freed border-[#047857]/25 shadow-2xs hover:border-[#047857]/40 hover:shadow-sm',
    slots: {
      showGrip: false,
      showMetadata: false,
      showHoverNotePreview: false,
      showPinnedHeaderMeta: false,
      showPinnedComments: false,
      showPinnedNoteInput: false,
    },
    dataDependencies: {
      fetchFullNotesOnDemand: false,
      allowNoteInputFocus: false,
    },
  },
  hover: {
    widthPx: 316,
    heightPx: 148,
    sizeClass: 'w-[316px] h-auto p-2.5',
    headerLayoutClass: 'items-stretch gap-2.5',
    platesGroupGapClass: 'gap-1.5',
    plateSize: 'sm',
    surfaceStandardClass:
      'bg-white border-zinc-300/90 shadow-2xs hover:border-zinc-300 hover:shadow-sm',
    surfaceReservadoClass:
      'bg-[#EFF6FF] border-[#2563EB]/40 shadow-xs hover:border-[#2563EB]/40 hover:shadow-sm',
    surfacePreasignadoClass:
      'bg-[#FDE68A] border-amber-500/40 shadow-xs hover:bg-[#FCD34D]',
    surfaceFreedClass: 'bg-[#DCFCE7] border-[#047857]/40 shadow-xs',
    slots: {
      showGrip: true,
      showMetadata: true,
      showHoverNotePreview: true,
      showPinnedHeaderMeta: false,
      showPinnedComments: false,
      showPinnedNoteInput: false,
    },
    dataDependencies: {
      fetchFullNotesOnDemand: false,
      allowNoteInputFocus: false,
    },
  },
  pinned: {
    widthPx: 344,
    heightPx: 216,
    sizeClass: 'w-[344px] h-auto p-2.5',
    headerLayoutClass: 'items-stretch gap-2.5',
    platesGroupGapClass: 'gap-1.5',
    plateSize: 'sm',
    surfaceStandardClass: 'bg-[#F1F2F4] border-zinc-300 shadow-sm',
    surfaceReservadoClass:
      'bg-[#DBEAFE] border-[#1D4ED8]/45 shadow-sm',
    surfacePreasignadoClass:
      'bg-[#FDE68A] border-amber-600/45 shadow-sm',
    surfaceFreedClass:
      'bg-[#D1FAE5] border-[#047857]/45 shadow-sm',
    slots: {
      showGrip: true,
      showMetadata: true,
      showHoverNotePreview: false,
      showPinnedHeaderMeta: true,
      showPinnedComments: true,
      showPinnedNoteInput: true,
    },
    dataDependencies: {
      fetchFullNotesOnDemand: true,
      allowNoteInputFocus: true,
    },
  },
};

export function resolveIdleDockState(deps: IdleDockStateDependencies): IdleDockState {
  if (deps.hasPinned) return 'pinned';
  if (deps.isHovered || deps.isDraggingCard) return 'hover';
  return 'zoom-out';
}

export function resolveIdleCardState(deps: IdleCardStateDependencies): IdleCardState {
  if (deps.isCardPinned) return 'pinned';
  if (deps.dockState === 'hover' || deps.dockState === 'pinned') return 'hover';
  return 'zoom-out';
}
