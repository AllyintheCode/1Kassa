import Decimal from 'decimal.js';

/**
 * Money and quantity helpers. Floating point is never used for business values.
 * Rounding mode: ROUND_HALF_UP (pending accountant confirmation, see Q-A-4).
 */
export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type DecimalValue = InstanceType<typeof D>;
export type DecimalInput = DecimalValue | string | number;

export class PrecisionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PrecisionError';
  }
}

function toDecimal(value: DecimalInput): DecimalValue {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    // Non-integer JS numbers are already imprecise; refuse them.
    throw new PrecisionError(`Refusing non-integer JS number ${value}; pass a decimal string`);
  }
  const d = new D(value);
  if (!d.isFinite()) throw new PrecisionError(`Not a finite number: ${String(value)}`);
  return d;
}

/** Round an AZN amount to qəpik (2 dp) — used by the calculation engine, never by converters. */
export function roundMoney(value: DecimalInput): DecimalValue {
  return toDecimal(value).toDecimalPlaces(2, D.ROUND_HALF_UP);
}

/** AZN -> integer qəpik. Throws if the amount has sub-qəpik precision (never rounds silently). */
export function toQepik(azn: DecimalInput): number {
  const q = toDecimal(azn).mul(100);
  if (!q.isInteger()) throw new PrecisionError(`Amount ${String(azn)} has more than 2 decimal places`);
  if (q.abs().gt(Number.MAX_SAFE_INTEGER)) throw new PrecisionError('Amount out of range');
  return q.toNumber();
}

/** Integer qəpik -> AZN decimal string with 2 dp. */
export function fromQepik(qepik: number): string {
  if (!Number.isSafeInteger(qepik)) throw new PrecisionError(`qəpik must be a safe integer, got ${qepik}`);
  return new D(qepik).div(100).toFixed(2);
}

/** Quantity -> SmartOne itemQty (quantity × 1000). Throws if more than 3 decimals. */
export function toQty1000(qty: DecimalInput): number {
  const q = toDecimal(qty).mul(1000);
  if (!q.isInteger()) throw new PrecisionError(`Quantity ${String(qty)} has more than 3 decimal places`);
  return q.toNumber();
}

export function fromQty1000(value: number): string {
  if (!Number.isSafeInteger(value)) throw new PrecisionError(`qty×1000 must be a safe integer, got ${value}`);
  return new D(value).div(1000).toFixed(3);
}

export * from './pricing';
export * from './costing';

/** Format for UI: "1 234,50 ₼" (az-AZ). */
export function formatAzn(value: DecimalInput): string {
  const fixed = toDecimal(value).toFixed(2);
  const [int = '0', frac = '00'] = fixed.split('.');
  const neg = int.startsWith('-');
  const digits = neg ? int.slice(1) : int;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${neg ? '-' : ''}${grouped},${frac} ₼`;
}
