import { toQepik, fromQepik, toQty1000, fromQty1000, roundMoney, formatAzn, PrecisionError, D } from '../src';

describe('money conversions', () => {
  it('converts AZN to qəpik exactly', () => {
    expect(toQepik('150.00')).toBe(15000);
    expect(toQepik('0.01')).toBe(1);
    expect(toQepik('45')).toBe(4500);
    expect(toQepik('-12.30')).toBe(-1230);
  });

  it('refuses sub-qəpik amounts instead of rounding', () => {
    expect(() => toQepik('1.005')).toThrow(PrecisionError);
  });

  it('refuses non-integer JS numbers (float input)', () => {
    expect(() => toQepik(0.1 + 0.2)).toThrow(PrecisionError);
  });

  it('round-trips qəpik', () => {
    expect(fromQepik(15000)).toBe('150.00');
    expect(fromQepik(1)).toBe('0.01');
  });

  it('converts quantities to ×1000', () => {
    expect(toQty1000('2')).toBe(2000);
    expect(toQty1000('1.250')).toBe(1250);
    expect(() => toQty1000('0.0005')).toThrow(PrecisionError);
    expect(fromQty1000(1250)).toBe('1.250');
  });

  it('rounds half up to qəpik', () => {
    expect(roundMoney('1.005').toFixed(2)).toBe('1.01');
    expect(roundMoney('1.004').toFixed(2)).toBe('1.00');
  });

  it('sums many lines without float drift', () => {
    let total = new D(0);
    for (let i = 0; i < 1000; i++) total = total.plus('0.10');
    expect(toQepik(total)).toBe(10000);
  });

  it('formats AZN for az-AZ', () => {
    expect(formatAzn('1234.5')).toBe('1 234,50 ₼');
    expect(formatAzn('-0.5')).toBe('-0,50 ₼');
  });
});
