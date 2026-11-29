import { PERMISSION_CODES, SYSTEM_ROLES, createBranchSchema, voenSchema } from '../src';

const role = (code: string) => SYSTEM_ROLES.find((r) => r.code === code)!;

describe('permission catalog', () => {
  it('system roles only reference catalog permissions, without duplicates', () => {
    const known = new Set(PERMISSION_CODES);
    for (const r of SYSTEM_ROLES) {
      for (const p of r.permissions) expect(known.has(p)).toBe(true);
      expect(new Set(r.permissions).size).toBe(r.permissions.length);
    }
  });

  it('fiscal reconciliation approval is limited to owner and company admin', () => {
    const holders = SYSTEM_ROLES.filter((r) => r.permissions.includes('fiscal.reconcile.approve')).map((r) => r.code);
    expect(holders.sort()).toEqual(['company_admin', 'company_owner']);
  });

  it('tax approval is limited to owner and accountant', () => {
    const holders = SYSTEM_ROLES.filter((r) => r.permissions.includes('tax.approve')).map((r) => r.code);
    expect(holders.sort()).toEqual(['accountant', 'company_owner']);
  });

  it('cashier cannot refund, configure fiscal devices or manage users', () => {
    const cashier = role('cashier');
    expect(cashier.permissions).not.toContain('sales.refund');
    expect(cashier.permissions).not.toContain('fiscal.configure');
    expect(cashier.permissions).not.toContain('users.manage');
  });

  it('read-only role has no write permissions', () => {
    expect(role('read_only').permissions.every((p) => p.endsWith('.read'))).toBe(true);
  });
});

describe('schemas', () => {
  it('validates VÖEN format', () => {
    expect(voenSchema.safeParse('1234567890').success).toBe(true);
    expect(voenSchema.safeParse('123456789').success).toBe(false);
    expect(voenSchema.safeParse('12345678AB').success).toBe(false);
  });

  it('validates branch codes', () => {
    expect(createBranchSchema.safeParse({ code: 'BAKU-01', name: 'Bakı mərkəz' }).success).toBe(true);
    expect(createBranchSchema.safeParse({ code: 'bad code', name: 'X filial' }).success).toBe(false);
  });
});
