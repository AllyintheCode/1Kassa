# BirKassa ERP — Phase 1: Requirements & Architecture

Status: **DRAFT — awaiting review.** Phase 2 (implementation) must not start until this package is approved.

| # | Document | Contents |
|---|----------|----------|
| 01 | [Requirements, gaps & risks](01-requirements-and-risks.md) | Scope, missing business requirements, technical risk register |
| 02 | [System architecture](02-architecture.md) | Context & container diagrams, monorepo layout, backend modules, multi-tenancy, security, jobs, deployment |
| 03 | [Data model & ERD](03-data-model.md) | Mermaid ERD, data-integrity rules, money/quantity precision, immutability |
| — | [schema.draft.prisma](schema.draft.prisma) | Prisma schema draft (validated with `prisma validate`) |
| 04 | [API & permissions](04-api-and-rbac.md) | `/api/v1` endpoint map, response envelope, roles and permission catalog |
| 05 | [SmartOne fiscal integration & Fiscal Bridge](05-fiscal-integration.md) | Adapter design, **verified signing algorithm**, code mappings, state machine, reconciliation, bridge agent |
| 06 | [Roadmap & open questions](06-roadmap-and-open-questions.md) | Phase plan, questions for client / accountant / AZ Smart / State Tax Service |

## Key decisions taken in this phase (for approval)

1. **Monorepo** (pnpm + Turborepo): `apps/web` (Next.js), `apps/api` (NestJS), `apps/fiscal-bridge` (Node.js agent), shared `packages/*`.
2. **Tenant isolation is enforced twice**: application-level `companyId` scoping *and* PostgreSQL Row-Level Security via a per-transaction `app.company_id` setting.
3. **Cloud signs, bridge forwards.** SmartOne payloads are built and signed in the cloud; the Local Fiscal Bridge is a thin, allow-listed transport. MerchantID never lives on branch PCs.
4. **One in-flight fiscal command per cash register.** An unknown outcome (timeout, lost connection) **locks the register's fiscal queue** until reconciliation — no blind retries.
5. **POS sale posting waits for fiscal success**: stock, payments and journal entries are posted in one DB transaction only after a confirmed SmartOne response.
6. **No floating point anywhere in money paths**: `Decimal` in DB, `decimal.js` in code, integer qəpik / qty×1000 only at the SmartOne boundary.
7. **Immutable ledgers**: stock movements, posted journal lines, fiscal events and audit logs are append-only (DB triggers + revoked privileges).

## What was verified vs. assumed

- **Verified by computation** against the PDF's §4 example: the signature is
  `sign = base64( hex_lower( SHA1( base64(json_utf8) + merchantID ) ) )` — see [05 §3](05-fiscal-integration.md#3-signing-verified).
- Everything else about SmartOne is taken literally from the PDF; the ambiguities are listed for AZ Smart in [06 §2.3](06-roadmap-and-open-questions.md#23-az-smart--smartone-cashbox).
- No Azerbaijani tax/accounting rule has been invented. Tax rates, chart of accounts and e-Qaimə are configurable/placeholder pending specialist confirmation.
