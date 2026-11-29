# 02 — System Architecture

## 1. System context

```mermaid
flowchart LR
  subgraph Users
    U1[Owner / Admin / Accountant<br/>browser]
    U2[Cashier<br/>POS touchscreen]
  end

  subgraph Cloud["Cloud (VPS / managed)"]
    NGINX[Nginx<br/>TLS, rate limit]
    WEB[Next.js web app<br/>apps/web]
    API[NestJS API<br/>modular monolith<br/>apps/api]
    WRK[BullMQ workers<br/>same codebase, worker entrypoint]
    GW[Bridge Gateway<br/>WSS endpoint in API]
    PG[(PostgreSQL 16<br/>RLS)]
    RD[(Redis 7<br/>queues, cache, rate limits)]
    S3[(S3-compatible<br/>files, exports, backups)]
    SEN[Sentry]
  end

  subgraph Branch["Branch LAN"]
    BR[Local Fiscal Bridge<br/>apps/fiscal-bridge<br/>Windows/Linux service]
    SO[SmartOne Cashbox<br/>Fiscal Printer Mode<br/>HTTP :8008]
  end

  STS[State Tax Service<br/>e-Qaimə / VÖEN<br/>NOT INTEGRATED]

  U1 & U2 -->|HTTPS| NGINX --> WEB
  NGINX -->|/api/v1| API
  API <--> PG
  API <--> RD
  WRK <--> PG
  WRK <--> RD
  API --> S3
  API & WRK --> SEN
  BR -->|outbound WSS + device credential| NGINX --> GW
  GW --- API
  BR -->|HTTP POST data&sign, LAN only| SO
  API -.->|future adapter| STS
```

Key properties:
- The SmartOne port is **never exposed to the internet**. The bridge dials *out* to the cloud.
- The bridge does not create fiscal commands; it relays commands that the cloud has built, signed and authorised.
- The test environment (`5.134.48.45:10155`) is reached **directly from the API in non-production environments only** through the same adapter with a `DirectHttpTransport` (no bridge), so CI and developers can exercise SmartOne without hardware.

## 2. Repository layout (monorepo)

```
birkassa/
├─ apps/
│  ├─ web/                 Next.js App Router, shadcn/ui, TanStack Query, RHF + Zod
│  ├─ api/                 NestJS (HTTP API + bridge WSS gateway + BullMQ workers via separate entrypoint)
│  └─ fiscal-bridge/       Node.js agent, packaged as Windows service / systemd unit
├─ packages/
│  ├─ contracts/           Zod schemas + inferred TS types shared by web & api (DTO source of truth)
│  ├─ money/               Decimal helpers, AZN formatting, qəpik / qty×1000 conversion, rounding
│  ├─ smartone/            Pure SmartOne v4.1 library: request/response types, payload builder, signer, error map (no I/O)
│  ├─ bridge-protocol/     Cloud⇄bridge message schemas (Zod), versioned
│  ├─ eslint-config/ tsconfig/
├─ prisma/                 schema.prisma, migrations, RLS & trigger SQL, seeds (dev-only seeds guarded)
├─ infra/                  docker-compose.*.yml, nginx, backup scripts, GitHub Actions
└─ docs/
```

Rationale: `packages/smartone` has no I/O so the signer and payload mapping are unit-tested in isolation and reused by both API and bridge (the bridge only uses its types for validation/logging).

## 3. Backend module structure (NestJS)

Layering inside each module: `controller → application service (use cases, transactions) → domain (pure logic) → repository (Prisma)`. Controllers contain no business logic.

```mermaid
flowchart TB
  subgraph Platform
    Auth[AuthModule] --> Users[UsersModule]
    Tenancy[TenancyModule<br/>CLS context, RLS] 
    Roles[RolesModule] --> Perms[PermissionsModule]
    Audit[AuditModule]
    Settings[SettingsModule]
    Notif[NotificationsModule]
    Integr[IntegrationsModule<br/>secrets, provider configs]
  end
  subgraph Org
    Companies[CompaniesModule] --> Branches[BranchesModule]
  end
  subgraph Catalog
    Products[ProductsModule] --> Categories[CategoriesModule]
    Products --> Units[UnitsModule]
    Products --> Barcodes[BarcodesModule]
    Products --> Tax[TaxModule]
  end
  subgraph Stock
    Warehouses[WarehousesModule]
    Inventory[InventoryModule<br/>posting engine, costing] --> StockMov[StockMovementsModule]
  end
  subgraph Trade
    Suppliers[SuppliersModule]
    Customers[CustomersModule]
    Procurement[ProcurementModule]
    Sales[SalesModule]
    POS[POSModule]
    Payments[PaymentsModule]
  end
  subgraph Money
    Cash[CashManagementModule]
    Fiscal[FiscalModule<br/>adapters, state machine, bridge gateway]
    Accounting[AccountingModule<br/>journal posting engine]
    Finance[FinanceModule]
  end
  Reports[ReportsModule]

  Procurement --> Inventory
  Procurement --> Payments
  Sales --> Inventory
  Sales --> Payments
  POS --> Sales
  POS --> Fiscal
  Sales -. domain events .-> Accounting
  Procurement -. domain events .-> Accounting
  Payments -. domain events .-> Accounting
  Cash --> Fiscal
```

### Dependency rules (enforced with `eslint-plugin-boundaries`)
- Lower layers never import higher ones: Catalog ← Stock ← Trade ← Money/Reports.
- **Accounting never imports Sales/Procurement.** Source modules call `AccountingPostingService.post(postingRequest)` with a neutral `PostingRequest` (source type, source id, lines by *mapping key*), resolved to accounts through `AccountMapping`. This avoids circular dependencies.
- `FiscalModule` depends only on `contracts`, `smartone`, `money`, Tenancy, Audit, Integrations. Sales/POS/Cash call it through a `FiscalPort` interface.
- Cross-module side effects that must be atomic (stock + payment + journal on sale completion) run in **one Prisma interactive transaction** passed explicitly (`tx`) to each service — not via async events. Async domain events (outbox table → BullMQ) are used only for non-critical consequences (notifications, low-stock alerts, report cache invalidation).

### Standard module contents
`*.controller.ts`, `*.service.ts`, `dto/*.ts` (from `packages/contracts` Zod via `nestjs-zod`), `*.repository.ts`, `*.policy.ts` (permission checks), `*.spec.ts`, `test/*.e2e-spec.ts`.

## 4. Multi-tenancy

**Model:** shared database, shared schema, `company_id` on every tenant-owned table.

Request flow:
1. JWT access token carries `sub` (userId) and `sid` (session). **It does not carry roles** — roles/permissions are loaded server-side (cached in Redis 60 s, invalidated on change).
2. Client sends `X-Company-Id` (active company). `TenantGuard` verifies an active `UserCompany` membership; otherwise 403. Branch scope from the membership's role assignments is loaded into the request context (AsyncLocalStorage via `nestjs-cls`).
3. Every DB access goes through `TenantPrismaService`, a Prisma client extension that opens an interactive transaction and executes
   `SELECT set_config('app.company_id', $1, true)` (transaction-local), then runs the query.
4. PostgreSQL RLS policy on each tenant table:
   ```sql
   ALTER TABLE sales ENABLE ROW LEVEL SECURITY;
   ALTER TABLE sales FORCE ROW LEVEL SECURITY;
   CREATE POLICY tenant_isolation ON sales
     USING (company_id = current_setting('app.company_id', true)::uuid)
     WITH CHECK (company_id = current_setting('app.company_id', true)::uuid);
   ```
   The application connects as role `erp_app` (no `BYPASSRLS`, no DDL). Migrations run as `erp_owner`. Super-admin cross-tenant operations use a separate, audited `PlatformPrismaService` connecting as `erp_platform` with explicit policies.
5. Application code *also* filters by `companyId` (defence in depth; also helps query plans). Composite unique keys and FKs include `company_id` where cross-tenant references would otherwise be possible (e.g. `(company_id, id)` referenced from child rows).
6. **Background jobs** carry `companyId` in the payload; the worker sets the same CLS context before touching the DB. Jobs without `companyId` are rejected unless explicitly marked platform-level.
7. **Exports/reports** run inside tenant context; generated files are stored under `s3://bucket/{companyId}/…` with short-lived pre-signed URLs.

Tenant isolation tests: for every route, an automated test creates data in company A and asserts 404/403 from company B (generated from the route registry).

## 5. Security architecture

| Concern | Design |
|---------|--------|
| Passwords | Argon2id (m=64 MiB, t=3, p=1), pepper from secret store |
| Tokens | Access JWT 10 min (EdDSA); refresh token opaque, 30 days, stored hashed, **rotated on every use**, reuse detection revokes the whole session family |
| Web transport | Refresh token in `HttpOnly; Secure; SameSite=Strict` cookie scoped to `/api/v1/auth`; access token in memory; CSRF double-submit token on cookie-authenticated endpoints |
| 2FA | Optional TOTP; enforceable per company/role |
| Brute force | Per-IP and per-account rate limits (Redis), progressive lockout, login history |
| RBAC | Permission codes checked by `@RequirePermission('sales.refund')` guard + resource-level policies (branch scope) |
| Validation | Zod at the edge (contracts package); Prisma parameterised queries; no raw SQL with interpolation (lint rule) |
| Secrets | Env vars for platform secrets; tenant secrets (MerchantID, integration keys) in `integration_secrets` encrypted with AES-256-GCM, data key wrapped by a master key from KMS / env (rotation supported) |
| Logging | Pino structured logs, redaction list (`password`, `token`, `merchantId`, `sign`, `pincode`, `cardNum`); correlation ID per request propagated to jobs and bridge |
| Headers | Helmet: HSTS, CSP (nonce-based for Next.js), frame-ancestors none, referrer-policy |
| Uploads | Pre-signed S3 PUT, content-type & size allow-list, image re-encoding, AV scan hook (ClamAV) optional |
| Card data | Only RRN, auth code, terminal ref, **masked** PAN (first 6 / last 4 max). Never full PAN, CVV, PIN |
| Audit | Append-only `audit_logs` (trigger blocks UPDATE/DELETE; `erp_app` has INSERT/SELECT only) |
| Network | DB/Redis on private network only; bridge WSS is the only inbound non-browser channel |

## 6. Background jobs (BullMQ)

| Queue | Jobs | Notes |
|-------|------|-------|
| `outbox` | Dispatch domain events from `outbox_events` | Idempotent by event id |
| `notifications` | Email (password reset, verification), in-app | Bounded retries (5, exp. backoff), DLQ |
| `reports` | Heavy reports, XLSX/PDF exports | Tenant-scoped, results to S3 |
| `inventory` | Low-stock alerts, nightly balance-vs-movements check | Integrity check alerts on mismatch |
| `fiscal-reconcile` | Investigate `UNKNOWN` fiscal transactions, bridge health | **Never sends a new fiscal sale**; only read-type commands (`/x_report`, `/check_shift`, `/check_copy`) and only through the register queue |
| `maintenance` | Session cleanup, expired idempotency keys, partition creation | Platform-level |

Fiscal commands themselves are **not** BullMQ jobs; they go through the `FiscalCommandQueue` (DB-backed, one row lock per register) so ordering and single-flight are guaranteed by PostgreSQL, not by Redis.

## 7. Deployment (target)

- Docker images: `api`, `worker` (same image, different command), `web`, `nginx`. Bridge distributed as signed installer (Windows MSI via `node-sea`/pkg) and `.deb`.
- Environments: `dev` (docker-compose, seed data), `staging` (SmartOne test env), `prod`. Seeds refuse to run when `NODE_ENV=production`.
- PostgreSQL: daily base backup + WAL archiving to S3 (pgBackRest), encrypted; monthly automated restore test.
- CI (GitHub Actions): lint, typecheck, unit, integration (Testcontainers Postgres+Redis), e2e (Playwright against compose stack, fiscal mocked), image build, migration dry-run.
- Observability: Sentry (web+api+bridge), Prometheus metrics endpoint (queue depth, fiscal state counts, bridge connections), log shipping.
