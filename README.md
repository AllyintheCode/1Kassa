# BirKassa ERP

Cloud ERP for businesses in Azerbaijan (multi-tenant, AZN, az-AZ, Asia/Baku) with SmartOne Cashbox fiscal integration.

- Architecture & decisions: [docs/phase-1/](docs/phase-1/README.md)
- Current status: **Phases 2–5 done, awaiting review** — core platform, catalog & tax, inventory & procurement, POS/sales/cash. Phase 6 (SmartOne fiscal) has not started; POS receipts are marked "fiskal deyil" until then.

### First steps in the demo (Demo MMC)
1. **Vergilər** → approve the "ƏDV 18%" rate (sales are blocked until a rate is approved — accountant workflow).
2. **Anbar sənədləri** → *Mədaxil* → add demo products with cost → **Keçir**.
3. **Kassa və hesablar** → open the shift on a register.
4. **POS kassa** → scan/tap products, pay (cash/card/credit/split), print the receipt.

Assumptions awaiting accountant confirmation (Q-A-1..7): retail prices include VAT; rounding HALF_UP per line; purchase prices entered without VAT; trade-margin tax computed on (net − cost).

## Run locally (Windows / macOS / Linux, no Docker required)

Requirements: Node.js ≥ 22.

```bash
npm install
npm run setup     # once: creates .env with random secrets, embedded PostgreSQL (UTF-8), migrations, dev seed
npm run dev       # database + API (http://127.0.0.1:4000) + web (http://localhost:3000)
```

Open http://localhost:3000 and sign in with the dev accounts printed by `npm run setup`:

| E-mail | Role | Password |
|---|---|---|
| `owner@demo.az` | Company owner in both demo companies | `SEED_OWNER_PASSWORD` in `.env` |
| `kassir@demo.az` | Cashier, only the MAIN branch of "Demo MMC" | same |

Demo companies are named "(test məlumatı)" and exist only in development. The seed refuses to run when `NODE_ENV=production`.

Docker alternative for the database: `docker compose -f infra/docker-compose.dev.yml --env-file .env up -d`.

## Workspace layout

| Path | Contents |
|---|---|
| `apps/api` | NestJS API (`/api/v1`, Swagger at `/api/docs` outside production), Prisma schema & migrations |
| `apps/web` | Next.js (App Router) web app, Azerbaijani UI |
| `packages/contracts` | Shared Zod schemas, DTO types, permission catalog and default roles |
| `packages/money` | Exact AZN/qəpik and qty×1000 conversion (no floating point) |
| `packages/smartone` | SmartOne v4.1 signer (verified against the PDF example) and code tables — no I/O |
| `scripts/` | Dev database, setup and Prisma-as-owner helpers |
| `infra/` | docker-compose for dev, PostgreSQL role init |

## Tests

```bash
npm test                            # unit tests (money, signer, contracts, rbac)
npm run db:start                    # in another terminal, then:
npm run test:e2e -w @birkassa/api   # e2e against a fresh `birkassa_test` database
npm run typecheck
```

## Security model (short)

- The API connects as `erp_app` (no superuser, no BYPASSRLS). Every tenant table has PostgreSQL Row-Level Security keyed on a per-transaction `app.company_id`; the application also filters by company (defence in depth).
- Roles and permissions are always loaded server-side; the `X-Company-Id` header only selects a company the user is a member of.
- Access token (10 min) in memory; refresh token in an HttpOnly, SameSite=Strict cookie, rotated on every use; re-use revokes the whole session family.
- Audit log, stock movements, fiscal events and posted journals are append-only (triggers + revoked grants).
