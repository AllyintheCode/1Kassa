# 06 — Development Roadmap & Open Questions

## 1. Roadmap

Each phase ends with: what was built, files changed, test results, open issues, prerequisites for the next phase → **review gate**.

| Phase | Scope | Exit criteria | Blocked by |
|---|---|---|---|
| **1 — Architecture** (this) | Requirements, risks, architecture, ERD, Prisma draft, API map, RBAC, fiscal + bridge design | Package approved; answers to 🔴 questions below | — |
| **2 — Infrastructure & core** | Monorepo, Docker Compose (PG16, Redis 7), NestJS skeleton, Next.js shell (az-AZ, sidebar), Prisma migrations + RLS/trigger SQL, auth (Argon2, JWT, refresh rotation, rate limit, email flows), tenancy guard + CLS, RBAC with seeded catalog, audit log, CI pipeline | Tenant-isolation test suite green; auth e2e green; CI green | Hosting choice (Q-C-17) |
| **3 — Company & catalog** | Companies, branches, users/invites, roles UI, products/variants/barcodes/units/categories/brands, price lists + history, tax categories/versioned rates with approval, CSV/XLSX import | Catalog CRUD e2e; tax approval flow | Tax configuration sign-off (Q-A-1..4) |
| **4 — Inventory & procurement** | Warehouses, posting engine (WAC + FIFO), stock documents, transfers, stocktake, suppliers, PO → partial receipts → purchase invoice → returns, supplier payments | Concurrency tests (parallel posting), FIFO/WAC unit tests vs. accountant-provided worked examples | Costing examples from accountant |
| **5 — Sales, POS, cash** | Customers, sale calc engine (discounts, tax, rounding), back-office sales, POS UI (keyboard/touch, barcode, split pay), returns, payments & allocation, cash shifts, cash accounts | Payment/sale reconciliation tests; POS Playwright flows with fiscal **fake** | Q-C-1..9 |
| **6 — Fiscal integration** | `packages/smartone`, adapter, state machine, device queue, bridge gateway, bridge agent + installer, all 19 endpoints, reconciliation UI, fiscal reports | Contract suite green on SmartOne test env; failure-injection scenarios pass; no duplicate receipt in chaos tests | 🔴 AZ Smart answers Q-AZS-1..6; test env access; physical device for LAN test |
| **7 — Accounting & finance** | CoA, mappings, posting engine (from sales/purchases/payments/stock), journals, periods, GL, TB, BS, P&L, AR/AP, statements, expenses | Σdebit = Σcredit invariant tests; reports reconcile with sub-ledgers | Chart of accounts + posting rules (Q-A-5..10) |
| **8 — Reporting** | Dashboards per role, report catalogue, exports (XLSX/CSV/PDF) via jobs, performance (indexes, materialised views where needed) | Report totals == source transactions (automated) | — |
| **9 — QA & production** | Security review (OWASP ASVS L2 checklist), pen test, load test, backup/restore drill, staging soak, deployment runbooks, user docs (az) | Acceptance criteria in master prompt §30 | — |

Suggested sequencing note: a **fiscal spike** (2–3 days) against the test environment is recommended **during Phase 2**, only to confirm signing/URL-encoding and payment field usage. Discovering a mismatch late would force changes to the sale model.

## 2. Open questions

🔴 = blocks a phase · 🟡 = needed before production · ⚪ = nice to know

### 2.1 Client / business owner
| ID | Question | Pri |
|---|---|---|
| Q-C-1 | Must every retail sale be fiscalized before goods are handed over? Which sales (B2B bank-transfer with e-Qaimə, internal transfers) are **not** fiscalized? | 🔴 |
| Q-C-2 | Return policy: time window, partial returns, return at a different branch/register, refund method rules. | 🔴 |
| Q-C-3 | Are credit (nisyə), bank-credit (`creditContract`/`/creditpay`), prepayment (`/prepay`) and bonus flows actually needed in MVP? | 🔴 |
| Q-C-4 | Discount rules: max cashier discount, manager approval thresholds, line vs. receipt discounts, promotions? | 🟡 |
| Q-C-5 | Are prices VAT-inclusive at retail? Any VAT-exclusive wholesale price lists? | 🔴 |
| Q-C-6 | Weighed goods (scale barcodes), label printing, marked goods (QR/matrix codes)? | 🟡 |
| Q-C-7 | POS hardware: OS of POS terminals, scanners; is SmartOne device the only receipt printer? Bank terminal connected via SmartOne (error 23 implies yes)? | 🔴 |
| Q-C-8 | Is offline selling required when internet is down? (Depends on AZ Smart answer.) | 🔴 |
| Q-C-9 | Negative stock: allowed for which companies/warehouses? | 🟡 |
| Q-C-10 | Multi-currency purchases (USD/EUR)? | 🟡 |
| Q-C-11 | Expected scale: tenants, branches, registers, receipts/day, SKUs per tenant. | 🟡 |
| Q-C-12 | SaaS model: self-service signup? subscription billing in scope? | 🟡 |
| Q-C-13 | UI languages besides Azerbaijani (Russian, English)? | 🟡 |
| Q-C-14 | Approval workflows (PO approval, write-offs, refunds above X)? | 🟡 |
| Q-C-15 | Loyalty/bonus program rules? | ⚪ |
| Q-C-16 | HR module priority and scope. | ⚪ |
| Q-C-17 | Hosting: provider, region, any **data-residency** requirement (personal data inside Azerbaijan)? — legal advice recommended. | 🔴 |
| Q-C-18 | Document numbering format and whether numbers must be gap-free. | 🟡 |

### 2.2 Accountant / tax specialist
| ID | Question | Pri |
|---|---|---|
| Q-A-1 | Which tax regimes do target clients use (VAT payer, simplified 2 % / 8 %, VAT-exempt), and can a company mix them per product? | 🔴 |
| Q-A-2 | Confirm mapping of each company tax category to SmartOne tax codes 4/6/1/3/7; can one item carry several tax codes (e.g. VAT + trade margin)? | 🔴 |
| Q-A-3 | Trade margin (code 7): how is `itemMarginSum` computed (sale − purchase cost per line? which cost — FIFO/WAC/last purchase?) | 🔴 |
| Q-A-4 | VAT rounding: per line or per document; treatment of discounts in the VAT base. | 🔴 |
| Q-A-5 | Chart of accounts to use (national plan for commercial organisations or company-specific); provide the account list. | 🔴 (Phase 7) |
| Q-A-6 | Posting rules for: retail sale, card sale, credit sale, prepayment, return, purchase, purchase return, stock write-off, stocktake difference, cash deposit/withdrawal, correction receipts. | 🔴 (Phase 7) |
| Q-A-7 | Costing method default (WAC vs FIFO) and worked examples for test cases. | 🔴 (Phase 4) |
| Q-A-8 | Period closing: monthly? Who may reopen? Year-end closing entries? | 🟡 |
| Q-A-9 | Required statutory reports/formats (balance sheet, P&L format), and retention periods for financial and fiscal records. | 🟡 |
| Q-A-10 | Accounting treatment when a return happens in a later (closed) period. | 🟡 |

### 2.3 AZ Smart — SmartOne Cashbox
| ID | Question | Pri |
|---|---|---|
| Q-AZS-1 | **URL encoding**: the PDF example encodes `=` as `%3D` but leaves `+` unencoded. Should `+` and `/` also be percent-encoded? What Content-Type should be sent? | 🔴 |
| Q-AZS-2 | What is the "static API key" mentioned on page 2 used for? It does not appear in any request or in the signature. | 🔴 |
| Q-AZS-3 | **Idempotency/lookup**: if the response is lost after the device fiscalized a sale, how do we find the receipt? Does SmartOne reject a repeated `docNumber`? Is there a query by `docNumber`? | 🔴 |
| Q-AZS-4 | `payments` object vs. `extraPayments` array: when is each used, and may they be combined? `N` (nağdsız) vs `V` (kart): when is each used? `trxParams` when an external bank terminal was used? | 🔴 |
| Q-AZS-5 | `itemAmount` before or after `discount`? Is unit price derived as `itemAmount / itemQty`? | 🔴 |
| Q-AZS-6 | Response schemas for /deposit, /withdraw, /prepay, /correct_period, /rollback_correction, /control_tape, /audit, /reprint, /get_info. | 🔴 |
| Q-AZS-7 | `printError` code list; meaning of `code=0` with `printError≠0`. Close-shift codes 24, 26, 27. Withdraw code 9 vs. generic code 9. | 🟡 |
| Q-AZS-8 | "Kassa olmadan" (working without the cashbox) mode in /rollback and /creditpay: what is it, and does it apply to us? | 🟡 |
| Q-AZS-9 | `itemCodeType` allowed values; `itemCode` meaning (which classifier?); `itemQRCode` (array vs. the `""` string in the example); `itemAttr` and `documentExtID` in /prepay. | 🟡 |
| Q-AZS-10 | Can an item have multiple `itemTaxes` entries? The §4 example uses `taxName`/`taxPrc` instead of `taxCode`; which is current? | 🟡 |
| Q-AZS-11 | Partial refunds: must `itemId`s match the original sale (codes 18/19)? Rollback time window (same shift only?). | 🟡 |
| Q-AZS-12 | Shift hour limit (code 22) — value, and whether the device auto-closes the shift. | 🟡 |
| Q-AZS-13 | Does the device accept concurrent requests? Typical/maximum processing time per endpoint (esp. with bank terminal)? | 🟡 |
| Q-AZS-14 | Time format `hh` — 12-hour or 24-hour? Device timezone? | 🟡 |
| Q-AZS-15 | Serial protocol details: CRC32 encoding (binary/hex, byte order), escaping rule, `Command` parameter framing, response framing. | ⚪ (serial deferred) |
| Q-AZS-16 | Supported OS/hardware for our bridge agent; may it run on the SmartOne device itself? Recommended network setup (static IP)? | 🟡 |
| Q-AZS-17 | Offline operation: officially supported procedure when the cloud is unreachable. | 🔴 if Q-C-8 = yes |
| Q-AZS-18 | Test environment: is it a simulator? May we use it for automated nightly tests? Rate limits? A physical test device for LAN tests? | 🔴 (Phase 6) |
| Q-AZS-19 | Field length limits (`itemName`, `employeeName`, `docNumber`), allowed characters (Azerbaijani letters OK?). | 🟡 |
| Q-AZS-20 | How to obtain MerchantID and credentials per production cashbox; is MerchantID unique per device or per merchant? | 🔴 (Phase 6) |

### 2.4 State Tax Service (DVX) / e-Qaimə
| ID | Question | Pri |
|---|---|---|
| Q-STS-1 | Official API access, documentation, XML/XSD schemas, e-signature requirements for e-Qaimə. Until obtained, e-Qaimə is limited to internal documents and export and is clearly marked **"not integrated"**. | 🟡 |
| Q-STS-2 | Is there an official VÖEN verification API, and what are its terms of use? (Until then: format validation only.) | ⚪ |

## 3. Decisions requested from the reviewer
1. Approve the monorepo/stack and the **cloud-signs / bridge-forwards** model.
2. Approve the **POS posts only after fiscal SUCCEEDED** rule and the **register lock on UNKNOWN** policy.
3. Approve the MVP scope table ([01 §1.1](01-requirements-and-risks.md#11-in-scope-for-the-first-production-release-mvp)), especially deferring offline fiscalization, serial transport, e-Qaimə and payroll.
4. Approve sending the questions in §2.3 to `integrations@azsmart.az` (I can draft the email).
5. Approve an early fiscal spike during Phase 2.
