import { D, type DecimalValue } from './index';

/** Inventory cost math (pure). Quantities 3 dp, unit costs 6 dp. */

export interface AvgState {
  quantity: DecimalValue;
  avgCost: DecimalValue;
}

const UC = (v: DecimalValue) => v.toDecimalPlaces(6, D.ROUND_HALF_UP);

/** Weighted average: receipt. If stock was zero/negative, the new cost replaces the average. */
export function wacReceive(s: AvgState, qty: DecimalValue, unitCost: DecimalValue): AvgState {
  const newQty = s.quantity.plus(qty);
  if (s.quantity.lte(0) || newQty.lte(0)) return { quantity: newQty, avgCost: UC(unitCost) };
  const total = s.quantity.mul(s.avgCost).plus(qty.mul(unitCost));
  return { quantity: newQty, avgCost: UC(total.div(newQty)) };
}

/** Weighted average: issue at the current average; average unchanged. */
export function wacIssue(s: AvgState, qty: DecimalValue): { state: AvgState; unitCost: DecimalValue } {
  return { state: { quantity: s.quantity.minus(qty), avgCost: s.avgCost }, unitCost: s.avgCost };
}

export interface Layer {
  id: string;
  remaining: DecimalValue;
  unitCost: DecimalValue;
}
export interface FifoResult {
  consumptions: Array<{ layerId: string; quantity: DecimalValue; unitCost: DecimalValue }>;
  /** quantity not covered by layers (only possible when negative stock is allowed) */
  shortfall: DecimalValue;
  totalCost: DecimalValue;
}

/** FIFO: consume oldest layers first; any shortfall is valued at `fallbackCost`. */
export function fifoConsume(layers: Layer[], qty: DecimalValue, fallbackCost: DecimalValue): FifoResult {
  let need = qty;
  let total = new D(0);
  const consumptions: FifoResult['consumptions'] = [];
  for (const l of layers) {
    if (need.lte(0)) break;
    if (l.remaining.lte(0)) continue;
    const take = D.min(l.remaining, need);
    consumptions.push({ layerId: l.id, quantity: take, unitCost: l.unitCost });
    total = total.plus(take.mul(l.unitCost));
    need = need.minus(take);
  }
  if (need.isPositive()) total = total.plus(need.mul(fallbackCost));
  return { consumptions, shortfall: D.max(need, 0), totalCost: total };
}

/** Remaining quantity of a new FIFO layer: an inbound first fills any negative balance. */
export function fifoLayerRemaining(previousQty: DecimalValue, qty: DecimalValue): DecimalValue {
  return previousQty.isNegative() ? D.max(new D(0), previousQty.plus(qty)) : qty;
}
