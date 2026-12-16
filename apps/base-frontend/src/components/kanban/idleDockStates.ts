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
    surfaceClass: 'border-slate-400 bg-white/80 shadow-2xs',
    dependsOn: [],
  },
  hover: {
    heightClass: 'h-auto',
    surfaceClass: 'border-slate-500 bg-white/90 shadow-xs',
    dependsOn: ['isHovered', 'isDraggingCard'],
  },
  pinned: {
    heightClass: 'h-auto',
    surfaceClass: 'border-slate-500 bg-white/95 shadow-xs',
    dependsOn: ['hasPinned'],
  },
};

/**
 * Declaración de estados, dimensiones fluidas (h-auto sin espacios en blanco) y bordes WCAG 2.2 SC 1.4.11
 * para cada card dentro del dock.
 */
export const IDLE_CARD_STATE_SPEC: Record<IdleCardState, IdleCardStateSpec> = {
  'zoom-out': {
    widthPx: 126,
    heightPx: 108,
    sizeClass: 'w-[126px] h-auto px-[7px] py-1.5',
    headerLayoutClass: 'items-center gap-0 justify-center',
    platesGroupGapClass: 'gap-0',
    plateSize: 'sm',
    surfaceStandardClass:
      'bg-white border-slate-400/90 shadow-card hover:border-slate-500 hover:shadow-md',
    surfaceReservadoClass:
      'bg-[#EFF6FF] border-[#2563EB]/65 shadow-card hover:bg-[#DBEAFE] hover:border-[#1D4ED8]/80 hover:shadow-md',
    surfacePreasignadoClass:
      'bg-amber-50 border-amber-600/75 border-l-[3px] border-l-amber-600 shadow-card hover:bg-amber-100/80 hover:border-amber-700/80 hover:shadow-md',
    surfaceFreedClass:
      'animate-card-freed border-[#047857]/75 shadow-card hover:border-[#047857] hover:shadow-md',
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
    widthPx: 320,
    heightPx: 148,
    sizeClass: 'w-[320px] h-auto p-2.5',
    headerLayoutClass: 'items-stretch gap-2.5',
    platesGroupGapClass: 'gap-1.5',
    plateSize: 'sm',
    surfaceStandardClass:
      'bg-white border-slate-500 shadow-card hover:shadow-md',
    surfaceReservadoClass:
      'bg-[#DBEAFE] border-[#1D4ED8]/80 shadow-card hover:shadow-md',
    surfacePreasignadoClass:
      'bg-amber-100/80 border-amber-700/80 border-l-[3px] border-l-amber-700 shadow-card hover:shadow-md',
    surfaceFreedClass:
      'bg-emerald-50 border-[#047857]/85 shadow-card hover:shadow-md',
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
    widthPx: 348,
    heightPx: 216,
    sizeClass: 'w-[348px] h-auto p-2.5',
    headerLayoutClass: 'items-stretch gap-2.5',
    platesGroupGapClass: 'gap-1.5',
    plateSize: 'sm',
    surfaceStandardClass: 'bg-slate-100 border-slate-500 shadow-sm',
    surfaceReservadoClass:
      'bg-[#DBEAFE] border-[#1D4ED8]/80 shadow-sm',
    surfacePreasignadoClass:
      'bg-amber-100/90 border-amber-700/80 border-l-[3px] border-l-amber-700 shadow-sm',
    surfaceFreedClass:
      'bg-emerald-100/90 border-[#047857] shadow-sm',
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
