# 01 — Requirements Analysis, Gaps & Risks

## 1. Scope summary

A multi-tenant cloud ERP for Azerbaijani businesses: companies → branches → warehouses / cash registers; catalog, inventory (FIFO / weighted average), procurement, customers, POS & sales, payments, cash management, double-entry accounting, reporting, audit, and fiscal receipts through **SmartOne Cashbox Fiscal API v4.1** (min. app v4.17.99).

Defaults: language `az-AZ`, currency `AZN`, timezone `Asia/Baku`. Architecture: modular monolith (NestJS) + Next.js web app + a Local Fiscal Bridge agent per branch.

### 1.1 In scope for the first production release (MVP)

| Area | MVP | Later |
|------|-----|-------|
| Tenancy, auth, RBAC, audit | ✅ full | SSO, 2FA enforcement policies |
| Companies, branches, warehouses, registers | ✅ | — |
| Catalog (products, variants, barcodes, units, categories, price lists) | ✅ | Bundles/kits, serial/lot tracking |
| Inventory (movements, transfers, adjustments, stocktake, FIFO/WAC) | ✅ | Lot/expiry, bin locations |
| Procurement (PO, receiving, purchase invoice, return, supplier payments) | ✅ | Landed-cost allocation |
| Customers, credit limits, statements | ✅ | Loyalty/bonus engine |
| POS + back-office sales, returns, split payments | ✅ | Offline POS (blocked on AZ Smart answer) |
| SmartOne fiscal (all 19 endpoints) via Fiscal Bridge, LAN | ✅ | Serial transport (needs CRC/framing clarification) |
| Cash management, shifts, bank accounts | ✅ | Bank statement import |
| Accounting (CoA, journals, periods, GL, TB, BS, P&L) | ✅ | Cash-flow (indirect method), consolidation |
| Reports & dashboards, CSV/XLSX/PDF export | ✅ | Custom report builder |
| e-Qaimə, VÖEN verification | ❌ internal models + export only | After official STS API access |
| HR / payroll | ❌ data model stub only | After legal verification |

## 2. Missing or unclear business requirements

These are **not** invented in the design; each is a configurable setting or an open question (full list with owners in [06](06-roadmap-and-open-questions.md)).

1. **Sale lifecycle vs. fiscalization order** — must a POS sale be fiscalized before goods leave? (Design assumes yes for retail; B2B invoices may skip fiscalization — needs confirmation.)
2. **Which sales require a fiscal receipt** — B2B bank-transfer sales with e-Qaimə vs. retail; per-company policy needed.
3. **Discount semantics on fiscal lines** — whether SmartOne `itemAmount` is before or after `discount`.
4. **Rounding policy** — line-level vs. document-level VAT rounding; who absorbs the qəpik difference.
5. **Price inclusive/exclusive of VAT** — assumed retail prices are VAT-inclusive; must be configurable per price list.
6. **Negative stock policy** per company/warehouse, and who may override.
7. **Returns** — time window, partial returns, return to a different branch/register, refund method rules (SmartOne code 11: "cash payment only refundable as cash" — interpretation needed).
8. **Credit sales (nisyə) and installment/bank credit** (`creditContract`, `/creditpay`) — which business flows actually use them.
9. **Prepayment flow** (`/prepay` then `/sale` with `prepayDocID`) — which business scenarios.
10. **Bonus/loyalty** — SmartOne has code `B` and `saleBonusSum` but no bonus rules are specified.
11. **Correction receipts** (`/correct_period`) — when the business is allowed to issue them, who approves.
12. **Multi-currency** — is anything other than AZN needed (purchases in USD/EUR)? Affects accounting (FX revaluation).
13. **Price lists & customer-specific prices** — precedence rules when several apply.
14. **Weighed goods** — scale barcodes (EAN-13 prefix 2x) and label printers?
15. **Marked goods** — `itemQRCode` (matrix codes): which product groups, and is scanning mandatory?
16. **Hardware** — POS terminals (Windows/Linux/Android?), barcode scanners, receipt printers (SmartOne prints itself?), bank terminals (SmartOne drives them — error 23).
17. **Data residency** — must personal data be hosted inside Azerbaijan? Affects cloud provider choice.
18. **SaaS commercial model** — subscription billing, plan limits, tenant onboarding (self-service vs. sales-led)?
19. **UI languages** beyond Azerbaijani (Russian / English)?
20. **Approval workflows** — which documents (purchase orders, write-offs, journal entries, refunds above X) need second approval.
21. **Accounting periods** — monthly? Who closes? Can a closed period be reopened?
22. **Chart of accounts** — company's actual plan (national chart for commercial organisations vs. own), required financial statements format.

## 3. Technical risk register

| # | Risk | Impact | Likelihood | Mitigation |
|---|------|--------|-----------|------------|
| R1 | **Duplicate fiscal receipt** after a timeout and retry | Tax/legal exposure, cash discrepancy | High without design | Per-register serial queue, state machine with `UNKNOWN` state, register lock, reconciliation via `/x_report` deltas + operator confirmation; never auto-retry `/sale`, `/refund`, `/prepay`, `/creditpay`, `/rollback`, `/deposit`, `/withdraw`, `/correct_period`, `/rollback_correction` |
| R2 | **No documented way to look up a receipt by our `docNumber`** after an unknown outcome | Cannot prove whether a sale was fiscalized | Certain (per v4.1 PDF) | Question to AZ Smart (Q-AZS-3); interim: x_report count/sum delta + printed receipt fiscal ID entered by cashier + `/check_copy` verification |
| R3 | URL-encoding ambiguity (`+` not encoded in PDF example) | Signature/decoding failures | Medium | Test both variants against test env (5.134.48.45:10155) in Phase 6 spike; make encoding strategy a config flag until confirmed |
| R4 | Cloud ↔ branch connectivity loss | POS cannot fiscalize | Medium–High in some regions | Bridge auto-reconnect; POS shows clear "fiscal offline" state; offline fiscalization only after AZ Smart confirms procedure |
| R5 | Tenant data leak via a missed `where companyId` | Severe | Medium | RLS as second wall, Prisma extension that injects tenant context, integration tests that attempt cross-tenant access on every endpoint |
| R6 | Float rounding errors in money | Wrong totals / error code 4 from SmartOne | High if unchecked | `Decimal` everywhere, single conversion layer, property-based tests for sum(lines) == total in qəpik |
| R7 | Concurrency on stock balances (two POS sales of last unit) | Negative/incorrect stock | High | `SELECT … FOR UPDATE` on `stock_balances` rows in deterministic order (deadlock avoidance) inside the posting transaction |
| R8 | Tax rules change or misconfigured | Wrong receipts | Medium | Versioned tax rates with effective dates; snapshot tax on each line; accountant sign-off workflow for tax config changes |
| R9 | MerchantID / audit PIN leakage | Fraudulent receipts | Medium | Secrets encrypted at rest (envelope encryption, KMS/age key), never sent to frontend, redacted in logs; `/audit` PIN entered per call, never stored |
| R10 | Fiscal Bridge host is an untrusted shop PC | Command tampering | Medium | Bridge only forwards cloud-signed commands from an allow-list; device credential per bridge; revocation; bridge cannot originate fiscal commands |
| R11 | SmartOne device processes requests slowly or serially | POS latency, timeouts mistaken for failures | Medium | Generous per-endpoint timeouts (configurable), single-flight queue, UI progress states |
| R12 | Undocumented response shapes (deposit, withdraw, prepay, audit, …) | Parsing failures | Certain | Tolerant parsing (`code` required, rest stored raw), questions to AZ Smart, contract tests against test env |
| R13 | Scope size vs. timeline | Delivery risk | High | Strict phase gates, MVP scope table above |
| R14 | Legal/tax requirements we do not know (e-Qaimə, data residency, record retention) | Compliance | Medium | Explicit open questions; nothing simulated as "submitted" |

## 4. Non-functional requirements (proposed targets — confirm)

| NFR | Target |
|-----|--------|
| POS scan-to-cart latency | < 150 ms p95 (local cache of catalog in browser) |
| Sale submit to fiscal result | < 5 s p95 when device online (device-bound) |
| API p95 (CRUD) | < 300 ms |
| Availability | 99.5 % monthly (single region, MVP) |
| RPO / RTO | 15 min (WAL archiving) / 4 h |
| Data retention | Financial & fiscal records ≥ statutory period (confirm with accountant); audit log ≥ 5 years (confirm) |
| Scale (initial) | 200 tenants, 1 000 registers, 50 k receipts/day — **confirm with client** |
