import { D, priceLine, priceDocument, settlePayments, marginTax, PricingError, wacReceive, wacIssue, fifoConsume, fifoLayerRemaining, toQepik } from '../src';

describe('pricing', () => {
  it('extracts VAT 18% from an inclusive price', () => {
    const l = priceLine({ quantity: '2', unitPrice: '5.90', taxRate: '18', taxKind: 'VAT' });
    expect(l).toMatchObject({ grossAmount: '11.80', netAmount: '11.80', taxAmount: '1.80' });
  });

  it('adds VAT to an exclusive price', () => {
    const l = priceLine({ quantity: '1', unitPrice: '100', taxRate: '18', taxKind: 'VAT' }, false);
    expect(l).toMatchObject({ netAmount: '118.00', taxAmount: '18.00' });
  });

  it('applies discounts before tax', () => {
    const l = priceLine({ quantity: '1', unitPrice: '118', discountAmount: '18', taxRate: '18', taxKind: 'VAT' });
    expect(l).toMatchObject({ netAmount: '100.00', taxAmount: '15.25' });
  });

  it('VAT-exempt and simplified tax are not added to the price', () => {
    expect(priceLine({ quantity: '1', unitPrice: '10', taxRate: '0', taxKind: 'VAT_EXEMPT' }).taxAmount).toBe('0.00');
    const s = priceLine({ quantity: '1', unitPrice: '10', taxRate: '2', taxKind: 'SIMPLIFIED' });
    expect(s).toMatchObject({ netAmount: '10.00', taxAmount: '0.20' });
  });

  it('handles weighed goods (3 dp quantity) with line rounding', () => {
    const l = priceLine({ quantity: '1.235', unitPrice: '3.49', taxRate: '18', taxKind: 'VAT' });
    expect(l.grossAmount).toBe('4.31');
    expect(() => toQepik(l.netAmount)).not.toThrow();
  });

  it('rejects invalid input', () => {
    expect(() => priceLine({ quantity: '0', unitPrice: '1', taxRate: '18', taxKind: 'VAT' })).toThrow(PricingError);
    expect(() => priceLine({ quantity: '1', unitPrice: '1', discountAmount: '2', taxRate: '18', taxKind: 'VAT' })).toThrow(PricingError);
  });

  it('document total equals the sum of rounded lines (fiscal code 4 safety)', () => {
    const doc = priceDocument([
      { quantity: '3', unitPrice: '0.333', taxRate: '18', taxKind: 'VAT' },
      { quantity: '1', unitPrice: '2.50', taxRate: '0', taxKind: 'VAT_EXEMPT' },
    ]);
    const sum = doc.lines.reduce((a, l) => a + toQepik(l.netAmount), 0);
    expect(toQepik(doc.total)).toBe(sum);
  });

  it('trade margin tax is extracted from the margin', () => {
    expect(marginTax('118', '0', '18')).toEqual({ marginSum: '118.00', taxAmount: '18.00' });
    expect(marginTax('100', '120', '18')).toEqual({ marginSum: '0.00', taxAmount: '0.00' });
  });
});

describe('payment settlement', () => {
  it('returns change for cash overpayment', () => {
    expect(settlePayments('7.40', [{ method: 'CASH', amount: '10' }])).toEqual({ applied: [{ method: 'CASH', amount: '7.40' }], change: '2.60' });
  });
  it('supports split payments', () => {
    const r = settlePayments('50', [{ method: 'CARD', amount: '30' }, { method: 'CASH', amount: '20' }]);
    expect(r.change).toBe('0.00');
    expect(r.applied).toEqual(expect.arrayContaining([{ method: 'CASH', amount: '20.00' }, { method: 'CARD', amount: '30.00' }]));
  });
  it('rejects underpayment and non-cash overpayment', () => {
    expect(() => settlePayments('50', [{ method: 'CASH', amount: '49.99' }])).toThrow(/çatmır/);
    expect(() => settlePayments('50', [{ method: 'CARD', amount: '60' }])).toThrow(PricingError);
  });
});

describe('weighted average cost', () => {
  it('averages receipts and issues at average', () => {
    let s = { quantity: new D(0), avgCost: new D(0) };
    s = wacReceive(s, new D(10), new D('2.00'));
    s = wacReceive(s, new D(10), new D('3.00'));
    expect(s.avgCost.toFixed(2)).toBe('2.50');
    const out = wacIssue(s, new D(4));
    expect(out.unitCost.toFixed(2)).toBe('2.50');
    expect(out.state.quantity.toFixed(0)).toBe('16');
  });
  it('resets the average when stock was negative', () => {
    const s = wacReceive({ quantity: new D(-2), avgCost: new D(5) }, new D(10), new D(4));
    expect(s.avgCost.toFixed(2)).toBe('4.00');
    expect(s.quantity.toFixed(0)).toBe('8');
  });
});

describe('FIFO', () => {
  const layers = [
    { id: 'a', remaining: new D(5), unitCost: new D(2) },
    { id: 'b', remaining: new D(10), unitCost: new D(3) },
  ];
  it('consumes oldest layers first', () => {
    const r = fifoConsume(layers, new D(7), new D(0));
    expect(r.consumptions.map((c) => [c.layerId, c.quantity.toNumber()])).toEqual([['a', 5], ['b', 2]]);
    expect(r.totalCost.toFixed(2)).toBe('16.00');
    expect(r.shortfall.toNumber()).toBe(0);
  });
  it('values a shortfall at the fallback cost', () => {
    const r = fifoConsume(layers, new D(17), new D(3));
    expect(r.shortfall.toNumber()).toBe(2);
    expect(r.totalCost.toFixed(2)).toBe('46.00');
  });
  it('new layer first fills negative stock', () => {
    expect(fifoLayerRemaining(new D(-3), new D(10)).toNumber()).toBe(7);
    expect(fifoLayerRemaining(new D(-12), new D(10)).toNumber()).toBe(0);
  });
});
