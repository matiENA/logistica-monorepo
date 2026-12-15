import React from 'react';
import type { CatalogUnitItem } from '../../hooks/usePlaneacionKanban';
import { CardFlightPortal } from '../common/CardFlightPortal';
import { IDLE_CARD_STATE_SPEC } from './idleDockStates';
import type { OriginRect } from './NewIngresoModal';

interface FlyingCardTransitionProps {
  unit: CatalogUnitItem;
  originRect: OriginRect;
  getTargetRect: () => OriginRect | null;
  onComplete: () => void;
}

const { widthPx: CARD_W, heightPx: CARD_H } = IDLE_CARD_STATE_SPEC['zoom-out'];

export const FlyingCardTransition: React.FC<FlyingCardTransitionProps> = ({
  unit,
  originRect,
  getTargetRect,
  onComplete,
}) => (
  <CardFlightPortal
    tractorPlate={unit.tractor_plate}
    semiPlate={unit.semi_plate}
    fallbackLabel={unit.n_ute ? `UTE ${unit.n_ute}` : 'Unidad'}
    originRect={originRect}
    getTargetRect={getTargetRect}
    theme="light"
    mode="craft-and-fly"
    cardWidth={CARD_W}
    cardHeight={CARD_H}
    accent="emerald"
    onComplete={onComplete}
  />
);
