import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type { Server } from 'node:http';
import { AppModule } from '../src/app.module';
import { hashPassword } from '../src/auth/password';
import { configureApp } from '../src/bootstrap';
import { seedSystemData, systemRoleId } from '../prisma/seed-core';

const PASSWORD = 'Test-Password-123!';
const API = '/api/v1';

let app: NestExpressApplication;
let http: Server;
let admin: PrismaClient; // owner connection (fixtures only)
let appDb: PrismaClient; // restricted erp_app connection (RLS applies)

const fx = {
  companyA: '',
  companyB: '',
  branchA1: '',
  branchA2: '',
  branchB1: '',
};

async function login(email: string) {
  const r = await request(http).post(`${API}/auth/login`).send({ email, password: PASSWORD });
  expect(r.status).toBe(200);
  const cookies = r.headers['set-cookie'] as unknown as string[];
  return { token: r.body.data.accessToken as string, cookie: cookies[0]!.split(';')[0]! };
}

const get = (path: string, token: string, company?: string) => {
  const req = request(http).get(`${API}${path}`).set('Authorization', `Bearer ${token}`);
  return company ? req.set('X-Company-Id', company) : req;
};
const post = (path: string, token: string, company: string, body: object) =>
  request(http).post(`${API}${path}`).set('Authorization', `Bearer ${token}`).set('X-Company-Id', company).send(body);

beforeAll(async () => {
  admin = new PrismaClient({ datasources: { db: { url: process.env.TEST_ADMIN_DATABASE_URL } } });
  appDb = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  await seedSystemData(admin);

  const passwordHash = await hashPassword(PASSWORD, process.env.PASSWORD_PEPPER!);
  const user = (email: string, fullName: string) => admin.user.create({ data: { email, fullName, passwordHash, status: 'ACTIVE' } });
  const [ownerA, ownerB, cashierA] = await Promise.all([
    user('owner-a@test.az', 'Owner A'),
    user('owner-b@test.az', 'Owner B'),
    user('cashier-a@test.az', 'Cashier A'),
    user('lock@test.az', 'Lock Test'),
  ]);

  const a = await admin.company.create({ data: { name: 'Company A', legalName: 'Company A MMC' } });
  const b = await admin.company.create({ data: { name: 'Company B', legalName: 'Company B MMC' } });
  fx.companyA = a.id;
  fx.companyB = b.id;
  fx.branchA1 = (await admin.branch.create({ data: { companyId: a.id, code: 'A-MAIN', name: 'A əsas' } })).id;
  fx.branchA2 = (await admin.branch.create({ data: { companyId: a.id, code: 'A-SECOND', name: 'A ikinci' } })).id;
  fx.branchB1 = (await admin.branch.create({ data: { companyId: b.id, code: 'B-MAIN', name: 'B əsas' } })).id;

  const ownerRole = await systemRoleId(admin, 'company_owner');
  const cashierRole = await systemRoleId(admin, 'cashier');
  const member = async (userId: string, companyId: string, roleId: string, branchId: string | null) => {
    const m = await admin.userCompany.create({ data: { userId, companyId } });
    await admin.userRoleAssignment.create({ data: { userCompanyId: m.id, roleId, branchId } });
  };
  await member(ownerA!.id, a.id, ownerRole, null);
  await member(ownerB!.id, b.id, ownerRole, null);
  await member(cashierA!.id, a.id, cashierRole, fx.branchA1);

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
  configureApp(app);
  await app.init();
  http = app.getHttpServer() as Server;
});

afterAll(async () => {
  await app?.close();
  await admin?.$disconnect();
  await appDb?.$disconnect();
});

describe('authentication', () => {
  it('rejects a wrong password without revealing whether the user exists', async () => {
    const wrong = await request(http).post(`${API}/auth/login`).send({ email: 'owner-a@test.az', password: 'nope' });
    const unknown = await request(http).post(`${API}/auth/login`).send({ email: 'nobody@test.az', password: 'nope' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.code).toBe(unknown.body.error.code);
  });

  it('logs in, sets an HttpOnly SameSite=Strict refresh cookie and returns memberships', async () => {
    const r = await request(http).post(`${API}/auth/login`).send({ email: 'OWNER-A@test.az', password: PASSWORD });
    expect(r.status).toBe(200);
    expect(r.body.data.user.memberships.map((m: { companyId: string }) => m.companyId)).toEqual([fx.companyA]);
    const cookie = (r.headers['set-cookie'] as unknown as string[])[0]!;
    expect(cookie).toMatch(/^bk_rt=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
  });

  it('rotates refresh tokens and revokes the whole family on reuse', async () => {
    const { cookie, token } = await login('owner-a@test.az');
    const first = await request(http).post(`${API}/auth/refresh`).set('Cookie', cookie);
    expect(first.status).toBe(200);
    const rotated = (first.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;

    const reuse = await request(http).post(`${API}/auth/refresh`).set('Cookie', cookie);
    expect(reuse.status).toBe(401);

    const afterReuse = await request(http).post(`${API}/auth/refresh`).set('Cookie', rotated);
    expect(afterReuse.status).toBe(401);
    // access tokens of the revoked family stop working too
    expect((await get('/auth/me', token)).status).toBe(401);
  });

  it('logout revokes the session', async () => {
    const { cookie, token } = await login('owner-a@test.az');
    expect((await request(http).post(`${API}/auth/logout`).set('Cookie', cookie)).status).toBe(200);
    expect((await get('/auth/me', token)).status).toBe(401);
    expect((await request(http).post(`${API}/auth/refresh`).set('Cookie', cookie)).status).toBe(401);
  });

  it('rejects cookie endpoints called from a foreign origin', async () => {
    const { cookie } = await login('owner-a@test.az');
    const r = await request(http).post(`${API}/auth/refresh`).set('Cookie', cookie).set('Origin', 'https://evil.example');
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
  });

  it('locks the account after 5 failed attempts', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await request(http).post(`${API}/auth/login`).send({ email: 'lock@test.az', password: 'bad' })).status).toBe(401);
    }
    const locked = await request(http).post(`${API}/auth/login`).send({ email: 'lock@test.az', password: PASSWORD });
    expect(locked.status).toBe(423);
    expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');
  });

  it('records login attempts', async () => {
    const attempts = await admin.loginAttempt.count({ where: { email: 'lock@test.az', success: false } });
    expect(attempts).toBeGreaterThanOrEqual(6);
  });
});

describe('tenant isolation', () => {
  it('requires X-Company-Id on tenant routes', async () => {
    const { token } = await login('owner-a@test.az');
    const r = await get('/branches', token);
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('COMPANY_HEADER_REQUIRED');
  });

  it('forbids a company the user is not a member of', async () => {
    const { token } = await login('owner-a@test.az');
    const r = await get('/branches', token, fx.companyB);
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('NOT_A_MEMBER');
  });

  it('lists only the active company branches', async () => {
    const { token } = await login('owner-a@test.az');
    const r = await get('/branches', token, fx.companyA);
    expect(r.status).toBe(200);
    expect(r.body.data.map((b: { code: string }) => b.code).sort()).toEqual(['A-MAIN', 'A-SECOND']);
  });

  it('returns 404 for another company branch id', async () => {
    const { token } = await login('owner-a@test.az');
    const r = await get(`/branches/${fx.branchB1}`, token, fx.companyA);
    expect(r.status).toBe(404);
  });

  it('cannot update another company branch', async () => {
    const { token } = await login('owner-a@test.az');
    const r = await request(http)
      .patch(`${API}/branches/${fx.branchB1}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Company-Id', fx.companyA)
      .send({ name: 'Hacked' });
    expect(r.status).toBe(404);
    expect((await admin.branch.findUniqueOrThrow({ where: { id: fx.branchB1 } })).name).toBe('B əsas');
  });

  it('audit log of company B is not visible to company A', async () => {
    const b = await login('owner-b@test.az');
    expect((await post('/branches', b.token, fx.companyB, { code: 'B-NEW', name: 'B yeni' })).status).toBe(201);
    const a = await login('owner-a@test.az');
    const r = await get('/audit-logs?pageSize=200', a.token, fx.companyA);
    expect(r.status).toBe(200);
    expect(r.body.data.some((x: { action: string; after: { code?: string } }) => x.after?.code === 'B-NEW')).toBe(false);
  });
});

describe('RBAC', () => {
  it('cashier sees only the assigned branch', async () => {
    const { token } = await login('cashier-a@test.az');
    const r = await get('/branches', token, fx.companyA);
    expect(r.status).toBe(200);
    expect(r.body.data.map((b: { id: string }) => b.id)).toEqual([fx.branchA1]);
    expect((await get(`/branches/${fx.branchA2}`, token, fx.companyA)).status).toBe(404);
  });

  it('cashier cannot create branches or read the audit log', async () => {
    const { token } = await login('cashier-a@test.az');
    const create = await post('/branches', token, fx.companyA, { code: 'X1', name: 'Xxx' });
    expect(create.status).toBe(403);
    expect(create.body.error.code).toBe('FORBIDDEN_PERMISSION');
    expect((await get('/audit-logs', token, fx.companyA)).status).toBe(403);
  });

  it('permissions endpoint reflects server-side roles', async () => {
    const { token } = await login('cashier-a@test.az');
    const r = await get('/auth/me/permissions', token, fx.companyA);
    expect(r.body.data.permissions).toContain('pos.sell');
    expect(r.body.data.permissions).not.toContain('sales.refund');
    expect(r.body.data.branchIds).toEqual([fx.branchA1]);
  });

  it('owner creates a branch; duplicates and invalid input are rejected; action is audited', async () => {
    const { token } = await login('owner-a@test.az');
    const ok = await post('/branches', token, fx.companyA, { code: 'A-NEW', name: 'Şəki filialı' });
    expect(ok.status).toBe(201);
    expect(ok.body.data.name).toBe('Şəki filialı');
    const dup = await post('/branches', token, fx.companyA, { code: 'A-NEW', name: 'Təkrar' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('BRANCH_CODE_EXISTS');
    const bad = await post('/branches', token, fx.companyA, { code: 'bad code', name: 'x' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');

    const audit = await admin.auditLog.findFirst({ where: { action: 'branch.created', entityId: ok.body.data.id } });
    expect(audit?.companyId).toBe(fx.companyA);
    expect(audit?.correlationId).toBeTruthy();
  });

  it('company update validates VÖEN format', async () => {
    const { token } = await login('owner-a@test.az');
    const patch = (voen: string) =>
      request(http).patch(`${API}/companies/current`).set('Authorization', `Bearer ${token}`).set('X-Company-Id', fx.companyA).send({ voen });
    expect((await patch('12345')).status).toBe(400);
    const ok = await patch('1234567890');
    expect(ok.status).toBe(200);
    expect(ok.body.data.voen).toBe('1234567890');
  });
});

describe('database-level guarantees (restricted app role)', () => {
  const inContext = <T>(companyId: string | null, fn: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<T>) =>
    appDb.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.company_id', ${companyId ?? ''}, true) AS c`;
      return fn(tx);
    });

  it('RLS hides all tenant rows when no company context is set', async () => {
    expect(await appDb.branch.count()).toBe(0);
  });

  it('RLS shows only the context company even without a WHERE clause', async () => {
    const rows = await inContext(fx.companyA, (tx) => tx.branch.findMany());
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.companyId === fx.companyA)).toBe(true);
  });

  it('RLS rejects writing a row for another company', async () => {
    await expect(inContext(fx.companyA, (tx) => tx.branch.create({ data: { companyId: fx.companyB, code: 'SNEAK', name: 'Sneak' } }))).rejects.toThrow();
  });

  it('audit_logs are append-only for the app role', async () => {
    await expect(appDb.$executeRawUnsafe(`UPDATE audit_logs SET action = 'tampered'`)).rejects.toThrow();
    await expect(appDb.$executeRawUnsafe(`DELETE FROM audit_logs`)).rejects.toThrow();
  });

  it('audit_logs cannot be modified even by the owner (trigger)', async () => {
    await expect(admin.$executeRawUnsafe(`UPDATE audit_logs SET action = 'tampered'`)).rejects.toThrow(/append-only/);
  });

  it('an unbalanced journal entry cannot be posted', async () => {
    const period = await admin.accountingPeriod.create({
      data: { companyId: fx.companyA, startDate: new Date('2026-11-01'), endDate: new Date('2026-11-30') },
    });
    const cash = await admin.account.create({ data: { companyId: fx.companyA, code: 'T-CASH', name: 'Test cash', type: 'ASSET', normalBalance: 'DEBIT' } });
    const entry = await admin.journalEntry.create({
      data: {
        companyId: fx.companyA,
        number: 'T-1',
        periodId: period.id,
        entryDate: new Date('2026-11-15'),
        description: 'unbalanced',
        createdById: fx.companyA,
        lines: { create: [{ lineNo: 1, accountId: cash.id, debit: '10.00' }] },
      },
    });
    await expect(admin.journalEntry.update({ where: { id: entry.id }, data: { status: 'POSTED' } })).rejects.toThrow(/not balanced/);
  });
});
