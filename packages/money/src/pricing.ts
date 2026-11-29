import { D, roundMoney, type DecimalInput, type DecimalValue } from './index';

/**
 * Sale/purchase line pricing. ASSUMPTIONS pending accountant confirmation (Q-A-1..4):
 *  - rounding HALF_UP to qəpik at LINE level; document total = Σ rounded lines
 *  - VAT: extracted from VAT-inclusive prices (retail) or added to exclusive prices (B2B)
 *  - SIMPLIFIED (sadə vergi): seller's turnover tax, embedded in the price, never added
 *  - TRADE_MARGIN: computed after costing, on (net − cost), see marginTax()
 */
export type TaxKindName = 'VAT' | 'VAT_EXEMPT' | 'SIMPLIFIED' | 'TRADE_MARGIN' | 'OTHER';
export type PaymentMethodName = 'CASH' | 'CARD' | 'BANK_TRANSFER' | 'CREDIT' | 'PREPAYMENT' | 'BONUS';

export class PricingError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'PricingError';
  }
}

export interface PriceLineInput {
  quantity: DecimalInput;
  unitPrice: DecimalInput;
  discountAmount?: DecimalInput;
  taxRate: DecimalInput;
  taxKind: TaxKindName;
}

export interface PriceLineResult {
  quantity: string;
  unitPrice: string;
  grossAmount: string;
  discountAmount: string;
  /** amount payable for the line */
  netAmount: string;
  taxAmount: string;
}

const d = (v: DecimalInput | undefined): DecimalValue => new D(v === undefined || v === '' ? 0 : String(v));

export function priceLine(l: PriceLineInput, pricesIncludeTax = true): PriceLineResult {
  const qty = d(l.quantity);
  const price = d(l.unitPrice);
  if (!qty.isPositive() || qty.isZero()) throw new PricingError('INVALID_QUANTITY', 'Miqdar müsbət olmalıdır');
  if (price.isNegative()) throw new PricingError('INVALID_PRICE', 'Qiymət mənfi ola bilməz');
  const gross = roundMoney(qty.mul(price));
  const discount = roundMoney(d(l.discountAmount));
  if (discount.isNegative() || discount.gt(gross)) throw new PricingError('INVALID_DISCOUNT', 'Endirim məbləği düzgün deyil');
  const base = gross.minus(discount);
  const rate = d(l.taxRate);
  let tax = new D(0);
  let payable = base;
  if (l.taxKind === 'VAT' || l.taxKind === 'OTHER') {
    if (pricesIncludeTax) tax = roundMoney(base.mul(rate).div(rate.plus(100)));
    else {
      tax = roundMoney(base.mul(rate).div(100));
      payable = base.plus(tax);
    }
  } else if (l.taxKind === 'SIMPLIFIED') {
    tax = roundMoney(base.mul(rate).div(100));
  }
  return {
    quantity: qty.toFixed(3),
    unitPrice: price.toFixed(4),
    grossAmount: gross.toFixed(2),
    discountAmount: discount.toFixed(2),
    netAmount: payable.toFixed(2),
    taxAmount: tax.toFixed(2),
  };
}

export interface PricedDocument {
  lines: PriceLineResult[];
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  total: string;
}

export function priceDocument(lines: PriceLineInput[], pricesIncludeTax = true): PricedDocument {
  if (!lines.length) throw new PricingError('EMPTY_DOCUMENT', 'Sənəddə ən azı bir sətir olmalıdır');
  const priced = lines.map((l) => priceLine(l, pricesIncludeTax));
  const sum = (k: keyof PriceLineResult) => priced.reduce((a, l) => a.plus(l[k]), new D(0)).toFixed(2);
  return { lines: priced, subtotal: sum('grossAmount'), discountTotal: sum('discountAmount'), taxTotal: sum('taxAmount'), total: sum('netAmount') };
}

/** Trade-margin tax (SmartOne code 7): tax extracted from the margin over cost. */
export function marginTax(netAmount: DecimalInput, costAmount: DecimalInput, rate: DecimalInput): { marginSum: string; taxAmount: string } {
  const margin = D.max(new D(0), d(netAmount).minus(d(costAmount)));
  const r = d(rate);
  return { marginSum: roundMoney(margin).toFixed(2), taxAmount: roundMoney(margin.mul(r).div(r.plus(100))).toFixed(2) };
}

export interface PaymentInput {
  method: PaymentMethodName;
  amount: DecimalInput;
}
export interface SettledPayments {
  applied: Array<{ method: PaymentMethodName; amount: string }>;
  change: string;
}

/**
 * Validates tendered payments against the document total.
 * Non-cash payments may not exceed the total; cash covers the remainder and may exceed it (change).
 */
export function settlePayments(total: DecimalInput, payments: PaymentInput[]): SettledPayments {
  const t = d(total);
  let nonCash = new D(0);
  let cash = new D(0);
  for (const p of payments) {
    const a = d(p.amount);
    if (!a.isPositive() || a.isZero()) throw new PricingError('INVALID_PAYMENT', 'Ödəniş məbləği müsbət olmalıdır');
    if (a.decimalPlaces() > 2) throw new PricingError('INVALID_PAYMENT', 'Ödəniş məbləği qəpiyə qədər olmalıdır');
    if (p.method === 'CASH') cash = cash.plus(a);
    else nonCash = nonCash.plus(a);
  }
  if (nonCash.gt(t)) throw new PricingError('OVERPAID', 'Nağdsız ödənişlər sənəd məbləğindən çox ola bilməz');
  const cashNeeded = t.minus(nonCash);
  if (cash.lt(cashNeeded)) throw new PricingError('UNDERPAID', `Ödəniş yetərli deyil: ${cashNeeded.minus(cash).toFixed(2)} ₼ çatmır`);
  const applied: SettledPayments['applied'] = [];
  const byMethod = new Map<PaymentMethodName, DecimalValue>();
  for (const p of payments) if (p.method !== 'CASH') byMethod.set(p.method, (byMethod.get(p.method) ?? new D(0)).plus(d(p.amount)));
  if (cashNeeded.isPositive() && !cashNeeded.isZero()) applied.push({ method: 'CASH', amount: cashNeeded.toFixed(2) });
  for (const [method, amount] of byMethod) applied.push({ method, amount: amount.toFixed(2) });
  return { applied, change: cash.minus(cashNeeded).toFixed(2) };
}
