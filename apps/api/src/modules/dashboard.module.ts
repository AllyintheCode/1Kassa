import { Controller, Get, Module } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { D, type DecimalValue } from '@birkassa/money';
import { RequirePermissions } from '../common/decorators';
import { TenantDb } from '../prisma/tenant-db.service';
import { customerBalances, supplierBalances } from './parties.module';
import { bakuToday, m2 } from './shared';

/** Real-time KPIs computed from posted transactions (no cached or invented figures). */
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly db: TenantDb) {}

  @Get('summary')
  @RequirePermissions('dashboard.read')
  summary() {
    const scope = this.db.branchScope;
    const branchSql = scope ? Prisma.sql`AND s."branchId" = ANY(${scope}::uuid[])` : Prisma.empty;
    return this.db.run(async (tx) => {
      const daily = await tx.$queryRaw<Array<{ d: string; kind: string; total: Prisma.Decimal; cnt: bigint }>>`
        SELECT to_char(((s."saleDate" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Baku')::date, 'YYYY-MM-DD') AS d,
               s.kind::text AS kind, SUM(s.total) AS total, COUNT(*) AS cnt
        FROM sales s
        WHERE s.status = 'COMPLETED' AND s."saleDate" >= now() - interval '31 days' ${branchSql}
        GROUP BY 1, 2`;
      const top = await tx.$queryRaw<Array<{ name: string; qty: Prisma.Decimal; amount: Prisma.Decimal }>>`
        SELECT sl."nameSnapshot" AS name, SUM(sl.quantity) AS qty, SUM(sl."netAmount") AS amount
        FROM sale_lines sl JOIN sales s ON s.id = sl."saleId"
        WHERE s.kind = 'SALE' AND s.status = 'COMPLETED' AND s."saleDate" >= now() - interval '30 days' ${branchSql}
        GROUP BY 1 ORDER BY 3 DESC LIMIT 5`;
      const [stock] = await tx.$queryRaw<Array<{ v: Prisma.Decimal | null }>>`SELECT SUM("totalCost") AS v FROM stock_balances`;
      const [low] = await tx.$queryRaw<Array<{ c: bigint }>>`
        SELECT COUNT(*) AS c FROM (
          SELECT p.id FROM products p
          JOIN product_variants v ON v."productId" = p.id
          LEFT JOIN stock_balances b ON b."variantId" = v.id
          WHERE p."minStock" IS NOT NULL AND p.status = 'ACTIVE' AND p."trackStock"
          GROUP BY p.id, p."minStock" HAVING COALESCE(SUM(b.quantity), 0) < p."minStock") x`;
      const [customers, suppliers, openShifts, pendingTax, unfiscalized, recent] = await Promise.all([
        tx.customer.findMany({ select: { id: true } }),
        tx.supplier.findMany({ select: { id: true } }),
        tx.cashShift.count({ where: { status: 'OPEN', ...(scope ? { cashRegister: { branchId: { in: scope } } } : {}) } }),
        tx.taxRate.count({ where: { approvedAt: null } }),
        tx.sale.count({ where: { status: 'COMPLETED', fiscalStatus: 'PENDING', ...(scope ? { branchId: { in: scope } } : {}) } }),
        tx.sale.findMany({ where: { status: 'COMPLETED', ...(scope ? { branchId: { in: scope } } : {}) }, orderBy: { saleDate: 'desc' }, take: 6, include: { customer: true } }),
      ]);
      const cb = await customerBalances(tx, customers.map((c) => c.id));
      const sb = await supplierBalances(tx, suppliers.map((s) => s.id));
      const positive = (m: Map<string, DecimalValue>) => [...m.values()].filter((v) => v.isPositive()).reduce((a, v) => a.plus(v), new D(0));

      const today = bakuToday();
      const days: Array<{ date: string; sales: string; returns: string; count: number }> = [];
      for (let i = 13; i >= 0; i--) {
        const d = new Date(`${today}T12:00:00Z`);
        d.setUTCDate(d.getUTCDate() - i);
        const key = d.toISOString().slice(0, 10);
        const s = daily.find((x) => x.d === key && x.kind === 'SALE');
        const r = daily.find((x) => x.d === key && x.kind === 'RETURN');
        days.push({ date: key, sales: m2(s?.total ?? 0), returns: m2(r?.total ?? 0), count: Number(s?.cnt ?? 0) });
      }
      const month = today.slice(0, 7);
      const net = (rows: typeof daily) => rows.reduce((a, x) => (x.kind === 'SALE' ? a.plus(x.total.toString()) : a.minus(x.total.toString())), new D(0));
      const todayRows = daily.filter((x) => x.d === today);
      return {
        today: { date: today, netSales: net(todayRows).toFixed(2), count: Number(todayRows.find((x) => x.kind === 'SALE')?.cnt ?? 0) },
        month: { netSales: net(daily.filter((x) => x.d.startsWith(month))).toFixed(2) },
        series: days,
        stockValue: m2(stock?.v ?? 0),
        lowStockCount: Number(low?.c ?? 0),
        customerDebt: positive(cb).toFixed(2),
        supplierDebt: positive(sb).toFixed(2),
        openShifts,
        pendingTaxApprovals: pendingTax,
        unfiscalizedSales: unfiscalized,
        topProducts: top.map((t) => ({ name: t.name, quantity: new D(t.qty.toString()).toFixed(3), amount: m2(t.amount) })),
        recentSales: recent.map((s) => ({ id: s.id, number: s.number, kind: s.kind, total: m2(s.total), date: s.saleDate.toISOString(), customer: s.customer?.name ?? null })),
      };
    });
  }
}

@Module({ controllers: [DashboardController] })
export class DashboardModule {}
