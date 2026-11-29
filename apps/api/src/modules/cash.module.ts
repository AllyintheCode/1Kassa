import { Body, Controller, Get, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { CashTransactionType, Prisma } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';
import { cashAccountSchema, cashMovementSchema, cashRegisterSchema, cashTransferSchema, closeShiftSchema, openShiftSchema } from '@birkassa/contracts';
import { D, type DecimalValue } from '@birkassa/money';
import { AuditService } from '../audit/audit.service';
import type { AppCls } from '../common/context';
import { RequirePermissions } from '../common/decorators';
import { Paged } from '../common/envelope';
import { Errors } from '../common/errors';
import { ZodPipe } from '../common/zod.pipe';
import type { Tx } from '../prisma/prisma.service';
import { TenantDb } from '../prisma/tenant-db.service';
import { assertInScope, branchFilter, currentUserId, dec, isUniqueViolation, m2, m2n, mapUnique, paging, unprocessable } from './shared';

export async function cashBalances(tx: Tx, accountIds: string[]): Promise<Map<string, DecimalValue>> {
  const rows = await tx.cashTransaction.groupBy({ by: ['cashAccountId'], where: { cashAccountId: { in: accountIds } }, _sum: { amount: true } });
  const map = new Map<string, DecimalValue>(accountIds.map((id) => [id, new D(0)]));
  for (const r of rows) map.set(r.cashAccountId, dec(r._sum.amount));
  return map;
}

/**
 * Writes a cash movement. The account row is locked so concurrent withdrawals cannot overdraw
 * a cash box; bank accounts may go negative (overdraft is the bank's concern).
 */
export async function addCashTx(
  tx: Tx,
  p: {
    companyId: string;
    cashAccountId: string;
    type: CashTransactionType;
    amount: DecimalValue;
    sourceType: string;
    sourceId: string;
    userId: string;
    paymentId?: string;
    transferGroupId?: string;
    note?: string | null;
  },
) {
  const rows = await tx.$queryRaw<Array<{ id: string; type: string; status: string }>>`SELECT id, type::text, status::text FROM cash_accounts WHERE id = ${p.cashAccountId}::uuid FOR UPDATE`;
  const acc = rows[0];
  if (!acc) throw Errors.notFound('CASH_ACCOUNT_NOT_FOUND', 'Kassa/hesab tapılmadı');
  if (acc.status !== 'ACTIVE') throw unprocessable('CASH_ACCOUNT_INACTIVE', 'Kassa/hesab aktiv deyil');
  if (p.amount.isNegative() && acc.type !== 'BANK') {
    const bal = (await cashBalances(tx, [p.cashAccountId])).get(p.cashAccountId)!;
    if (bal.plus(p.amount).isNegative()) throw unprocessable('CASH_INSUFFICIENT', `Kassada kifayət qədər nağd pul yoxdur (qalıq ${bal.toFixed(2)} ₼)`);
  }
  return tx.cashTransaction.create({
    data: {
      companyId: p.companyId,
      cashAccountId: p.cashAccountId,
      type: p.type,
      amount: p.amount.toFixed(2),
      paymentId: p.paymentId ?? null,
      transferGroupId: p.transferGroupId ?? null,
      sourceType: p.sourceType,
      sourceId: p.sourceId,
      note: p.note ?? null,
      occurredAt: new Date(),
      createdById: p.userId,
    },
  });
}

const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  cashRegisterId: z.string().uuid().optional(),
});

@Injectable()
export class CashService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cls: ClsService<AppCls>,
  ) {}

  private requirePerm(p: string) {
    if (!this.cls.get('permissions')?.has(p)) throw Errors.forbidden('FORBIDDEN_PERMISSION', `Bu əməliyyat üçün icazəniz yoxdur (${p})`);
  }

  async registers() {
    return this.db.run(async (tx) => {
      const rows = await tx.cashRegister.findMany({
        where: branchFilter(this.db.branchScope),
        orderBy: { code: 'asc' },
        include: { branch: true, warehouse: true, fiscalDevice: true, shifts: { where: { status: 'OPEN' }, take: 1 } },
      });
      const bal = await cashBalances(tx, rows.map((r) => r.cashAccountId).filter((x): x is string => !!x));
      return rows.map((r) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        status: r.status,
        branch: { id: r.branch.id, name: r.branch.name },
        warehouse: { id: r.warehouse.id, name: r.warehouse.name },
        cashAccountId: r.cashAccountId,
        cashBalance: r.cashAccountId ? bal.get(r.cashAccountId)!.toFixed(2) : '0.00',
        fiscalDevice: r.fiscalDevice ? { id: r.fiscalDevice.id, provider: r.fiscalDevice.provider } : null,
        openShift: r.shifts[0] ? { id: r.shifts[0].id, openedAt: r.shifts[0].openedAt.toISOString(), openingCash: m2(r.shifts[0].openingCash) } : null,
      }));
    });
  }

  createRegister(input: z.infer<typeof cashRegisterSchema>) {
    assertInScope(this.db.branchScope, input.branchId, 'Filial');
    return mapUnique(
      () =>
        this.db.run(async (tx) => {
          const wh = await tx.warehouse.findFirst({ where: { id: input.warehouseId } });
          if (!wh || wh.branchId !== input.branchId) throw Errors.badRequest('INVALID_WAREHOUSE', 'Anbar seçilmiş filiala aid deyil');
          const account = await tx.cashAccount.create({ data: { companyId: this.db.companyId, branchId: input.branchId, type: 'CASH_REGISTER', name: `Kassa ${input.code}` } });
          const r = await tx.cashRegister.create({
            data: { companyId: this.db.companyId, branchId: input.branchId, warehouseId: input.warehouseId, code: input.code, name: input.name, cashAccountId: account.id },
          });
          await this.audit.record(tx, { action: 'cash_register.created', module: 'cash', entityType: 'CashRegister', entityId: r.id, after: input });
          return r;
        }),
      'REGISTER_CODE_EXISTS',
      'Bu kodla kassa artıq mövcuddur',
    );
  }

  updateRegister(id: string, input: Partial<z.infer<typeof cashRegisterSchema>>) {
    return this.db.run(async (tx) => {
      const before = await tx.cashRegister.findFirst({ where: { id, ...branchFilter(this.db.branchScope) } });
      if (!before) throw Errors.notFound('REGISTER_NOT_FOUND', 'Kassa tapılmadı');
      if (input.warehouseId) {
        const wh = await tx.warehouse.findFirst({ where: { id: input.warehouseId } });
        if (!wh || wh.branchId !== before.branchId) throw Errors.badRequest('INVALID_WAREHOUSE', 'Anbar kassanın filialına aid deyil');
      }
      const r = await tx.cashRegister.update({ where: { id }, data: { name: input.name, warehouseId: input.warehouseId, status: input.status } });
      await this.audit.record(tx, { action: 'cash_register.updated', module: 'cash', entityType: 'CashRegister', entityId: id, before, after: input });
      return r;
    });
  }

  async accounts() {
    return this.db.run(async (tx) => {
      const scope = this.db.branchScope;
      const rows = await tx.cashAccount.findMany({
        where: scope ? { branchId: { in: scope } } : {},
        orderBy: [{ type: 'asc' }, { name: 'asc' }],
        include: { cashRegister: true },
      });
      const bal = await cashBalances(tx, rows.map((r) => r.id));
      return rows.map((a) => ({
        id: a.id,
        type: a.type,
        name: a.name,
        bankName: a.bankName,
        iban: a.iban,
        status: a.status,
        branchId: a.branchId,
        registerCode: a.cashRegister?.code ?? null,
        balance: bal.get(a.id)!.toFixed(2),
      }));
    });
  }

  createAccount(input: z.infer<typeof cashAccountSchema>) {
    if (input.branchId) assertInScope(this.db.branchScope, input.branchId, 'Filial');
    return this.db.run(async (tx) => {
      const a = await tx.cashAccount.create({ data: { companyId: this.db.companyId, type: input.type, name: input.name, branchId: input.branchId ?? null, bankName: input.bankName ?? null, iban: input.iban ?? null } });
      await this.audit.record(tx, { action: 'cash_account.created', module: 'cash', entityType: 'CashAccount', entityId: a.id, after: input });
      return a;
    });
  }

  async transactions(accountId: string, q: z.infer<typeof pageQuery>) {
    return this.db.run(async (tx) => {
      const acc = await tx.cashAccount.findFirst({ where: { id: accountId } });
      if (!acc) throw Errors.notFound('CASH_ACCOUNT_NOT_FOUND', 'Kassa/hesab tapılmadı');
      if (acc.branchId) assertInScope(this.db.branchScope, acc.branchId, 'Kassa');
      const [total, rows] = await Promise.all([
        tx.cashTransaction.count({ where: { cashAccountId: accountId } }),
        tx.cashTransaction.findMany({ where: { cashAccountId: accountId }, orderBy: { occurredAt: 'desc' }, ...paging(q) }),
      ]);
      return new Paged(
        rows.map((t) => ({ id: t.id, type: t.type, amount: m2(t.amount), note: t.note, sourceType: t.sourceType, sourceId: t.sourceId, occurredAt: t.occurredAt.toISOString() })),
        q.page,
        q.pageSize,
        total,
      );
    });
  }

  movement(accountId: string, input: z.infer<typeof cashMovementSchema>) {
    const inbound = input.type === 'DEPOSIT' || input.type === 'OTHER_INCOME';
    this.requirePerm(inbound ? 'cash.deposit' : 'cash.withdraw');
    return this.db.run(async (tx) => {
      const acc = await tx.cashAccount.findFirst({ where: { id: accountId } });
      if (!acc) throw Errors.notFound('CASH_ACCOUNT_NOT_FOUND', 'Kassa/hesab tapılmadı');
      if (acc.branchId) assertInScope(this.db.branchScope, acc.branchId, 'Kassa');
      const amount = dec(input.amount);
      const t = await addCashTx(tx, {
        companyId: this.db.companyId,
        cashAccountId: accountId,
        type: input.type,
        amount: inbound ? amount : amount.neg(),
        sourceType: 'MANUAL',
        sourceId: accountId,
        userId: currentUserId(this.cls),
        note: input.note,
      });
      await this.audit.record(tx, { action: `cash.${input.type.toLowerCase()}`, module: 'cash', entityType: 'CashTransaction', entityId: t.id, after: input });
      return { id: t.id, amount: m2(t.amount) };
    });
  }

  transfer(input: z.infer<typeof cashTransferSchema>) {
    if (input.fromAccountId === input.toAccountId) throw Errors.badRequest('SAME_ACCOUNT', 'Eyni hesaba köçürmə mümkün deyil');
    return this.db.run(async (tx) => {
      const group = crypto.randomUUID();
      const userId = currentUserId(this.cls);
      const amount = dec(input.amount);
      // lock in id order to avoid deadlocks between opposite transfers
      const [a, b] = [input.fromAccountId, input.toAccountId].sort();
      await tx.$queryRaw`SELECT id FROM cash_accounts WHERE id IN (${a}::uuid, ${b}::uuid) ORDER BY id FOR UPDATE`;
      await addCashTx(tx, { companyId: this.db.companyId, cashAccountId: input.fromAccountId, type: 'TRANSFER_OUT', amount: amount.neg(), sourceType: 'TRANSFER', sourceId: group, transferGroupId: group, userId, note: input.note });
      await addCashTx(tx, { companyId: this.db.companyId, cashAccountId: input.toAccountId, type: 'TRANSFER_IN', amount, sourceType: 'TRANSFER', sourceId: group, transferGroupId: group, userId, note: input.note });
      await this.audit.record(tx, { action: 'cash.transfer', module: 'cash', entityType: 'CashTransfer', entityId: group, after: input });
      return { transferId: group };
    });
  }

  async shifts(q: z.infer<typeof pageQuery>) {
    return this.db.run(async (tx) => {
      const where: Prisma.CashShiftWhereInput = {
        ...(q.cashRegisterId ? { cashRegisterId: q.cashRegisterId } : {}),
        ...(this.db.branchScope ? { cashRegister: { branchId: { in: this.db.branchScope } } } : {}),
      };
      const [total, rows] = await Promise.all([
        tx.cashShift.count({ where }),
        tx.cashShift.findMany({ where, orderBy: { openedAt: 'desc' }, ...paging(q), include: { cashRegister: true } }),
      ]);
      return new Paged(
        rows.map((s) => ({
          id: s.id,
          register: { id: s.cashRegister.id, code: s.cashRegister.code, name: s.cashRegister.name },
          status: s.status,
          openedAt: s.openedAt.toISOString(),
          closedAt: s.closedAt?.toISOString() ?? null,
          openingCash: m2(s.openingCash),
          expectedCash: m2n(s.expectedCash),
          countedCash: m2n(s.countedCash),
          difference: m2n(s.difference),
        })),
        q.page,
        q.pageSize,
        total,
      );
    });
  }

  async openShift(input: z.infer<typeof openShiftSchema>) {
    try {
      return await this.db.run(async (tx) => {
        const r = await tx.cashRegister.findFirst({ where: { id: input.cashRegisterId, ...branchFilter(this.db.branchScope) } });
        if (!r) throw Errors.notFound('REGISTER_NOT_FOUND', 'Kassa tapılmadı');
        if (r.status !== 'ACTIVE') throw unprocessable('REGISTER_INACTIVE', 'Kassa aktiv deyil');
        const s = await tx.cashShift.create({ data: { companyId: this.db.companyId, cashRegisterId: r.id, openedById: currentUserId(this.cls), openedAt: new Date(), openingCash: input.openingCash } });
        const balance = r.cashAccountId ? (await cashBalances(tx, [r.cashAccountId])).get(r.cashAccountId)! : new D(0);
        await this.audit.record(tx, {
          action: 'cash.shift_opened',
          module: 'cash',
          entityType: 'CashShift',
          entityId: s.id,
          after: { register: r.code, openingCash: input.openingCash, systemBalance: balance.toFixed(2) },
        });
        return { id: s.id, openingCash: m2(s.openingCash), systemBalance: balance.toFixed(2) };
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw Errors.conflict('SHIFT_ALREADY_OPEN', 'Bu kassada artıq açıq növbə var');
      throw e;
    }
  }

  async shiftSummary(id: string) {
    return this.db.run(async (tx) => {
      const s = await tx.cashShift.findFirst({ where: { id }, include: { cashRegister: true } });
      if (!s) throw Errors.notFound('SHIFT_NOT_FOUND', 'Növbə tapılmadı');
      assertInScope(this.db.branchScope, s.cashRegister.branchId, 'Növbə');
      const payments = await tx.payment.groupBy({ by: ['method', 'direction'], where: { sale: { cashShiftId: id } }, _sum: { amount: true }, _count: true });
      const sales = await tx.sale.groupBy({ by: ['kind'], where: { cashShiftId: id, status: 'COMPLETED' }, _sum: { total: true }, _count: true });
      const cash = s.cashRegister.cashAccountId
        ? await tx.cashTransaction.groupBy({
            by: ['type'],
            where: { cashAccountId: s.cashRegister.cashAccountId, occurredAt: { gte: s.openedAt, ...(s.closedAt ? { lte: s.closedAt } : {}) } },
            _sum: { amount: true },
          })
        : [];
      const balance = s.cashRegister.cashAccountId ? (await cashBalances(tx, [s.cashRegister.cashAccountId])).get(s.cashRegister.cashAccountId)! : new D(0);
      return {
        id: s.id,
        register: { id: s.cashRegister.id, code: s.cashRegister.code, name: s.cashRegister.name },
        status: s.status,
        openedAt: s.openedAt.toISOString(),
        closedAt: s.closedAt?.toISOString() ?? null,
        openingCash: m2(s.openingCash),
        expectedCash: s.status === 'OPEN' ? balance.toFixed(2) : m2n(s.expectedCash),
        countedCash: m2n(s.countedCash),
        difference: m2n(s.difference),
        sales: sales.map((x) => ({ kind: x.kind, count: x._count, total: m2(x._sum.total) })),
        payments: payments.map((x) => ({ method: x.method, direction: x.direction, count: x._count, amount: m2(x._sum.amount) })),
        cashMovements: cash.map((x) => ({ type: x.type, amount: m2(x._sum.amount) })),
      };
    });
  }

  closeShift(id: string, input: z.infer<typeof closeShiftSchema>) {
    return this.db.run(async (tx) => {
      const s = await tx.cashShift.findFirst({ where: { id }, include: { cashRegister: true } });
      if (!s) throw Errors.notFound('SHIFT_NOT_FOUND', 'Növbə tapılmadı');
      assertInScope(this.db.branchScope, s.cashRegister.branchId, 'Növbə');
      if (s.status !== 'OPEN') throw Errors.conflict('SHIFT_CLOSED', 'Növbə artıq bağlanıb');
      const expected = s.cashRegister.cashAccountId ? (await cashBalances(tx, [s.cashRegister.cashAccountId])).get(s.cashRegister.cashAccountId)! : new D(0);
      const counted = dec(input.countedCash);
      const difference = counted.minus(expected);
      await tx.cashShift.update({
        where: { id },
        data: { status: 'CLOSED', closedAt: new Date(), closedById: currentUserId(this.cls), expectedCash: expected.toFixed(2), countedCash: counted.toFixed(2), difference: difference.toFixed(2) },
      });
      await this.audit.record(tx, {
        action: difference.isZero() ? 'cash.shift_closed' : 'cash.shift_closed_with_difference',
        module: 'cash',
        entityType: 'CashShift',
        entityId: id,
        after: { expected: expected.toFixed(2), counted: counted.toFixed(2), difference: difference.toFixed(2) },
      });
      return { id, expectedCash: expected.toFixed(2), countedCash: counted.toFixed(2), difference: difference.toFixed(2) };
    });
  }
}

@Controller()
export class CashController {
  constructor(private readonly cash: CashService) {}

  @Get('cash-registers')
  @RequirePermissions('registers.read')
  registers() {
    return this.cash.registers();
  }

  @Post('cash-registers')
  @RequirePermissions('registers.manage')
  createRegister(@Body(new ZodPipe(cashRegisterSchema)) body: z.infer<typeof cashRegisterSchema>) {
    return this.cash.createRegister(body);
  }

  @Patch('cash-registers/:id')
  @RequirePermissions('registers.manage')
  updateRegister(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(cashRegisterSchema.partial())) body: Partial<z.infer<typeof cashRegisterSchema>>) {
    return this.cash.updateRegister(id, body);
  }

  @Get('cash-accounts')
  @RequirePermissions('cash.read')
  accounts() {
    return this.cash.accounts();
  }

  @Post('cash-accounts')
  @RequirePermissions('finance.manage')
  createAccount(@Body(new ZodPipe(cashAccountSchema)) body: z.infer<typeof cashAccountSchema>) {
    return this.cash.createAccount(body);
  }

  @Get('cash-accounts/:id/transactions')
  @RequirePermissions('cash.read')
  transactions(@Param('id', new ParseUUIDPipe()) id: string, @Query(new ZodPipe(pageQuery)) q: z.infer<typeof pageQuery>) {
    return this.cash.transactions(id, q);
  }

  /** Deposit/other income needs cash.deposit; withdrawal/expense needs cash.withdraw (checked in service). */
  @Post('cash-accounts/:id/movements')
  @RequirePermissions('cash.read')
  movement(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(cashMovementSchema)) body: z.infer<typeof cashMovementSchema>) {
    return this.cash.movement(id, body);
  }

  @Post('cash-transfers')
  @RequirePermissions('finance.manage')
  transfer(@Body(new ZodPipe(cashTransferSchema)) body: z.infer<typeof cashTransferSchema>) {
    return this.cash.transfer(body);
  }

  @Get('cash-shifts')
  @RequirePermissions('cash.read')
  shifts(@Query(new ZodPipe(pageQuery)) q: z.infer<typeof pageQuery>) {
    return this.cash.shifts(q);
  }

  @Get('cash-shifts/:id')
  @RequirePermissions('cash.read')
  shift(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.cash.shiftSummary(id);
  }

  @Post('cash-shifts/open')
  @RequirePermissions('cash.shift')
  open(@Body(new ZodPipe(openShiftSchema)) body: z.infer<typeof openShiftSchema>) {
    return this.cash.openShift(body);
  }

  @Post('cash-shifts/:id/close')
  @RequirePermissions('cash.shift')
  close(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(closeShiftSchema)) body: z.infer<typeof closeShiftSchema>) {
    return this.cash.closeShift(id, body);
  }
}

@Module({ controllers: [CashController], providers: [CashService] })
export class CashModule {}
