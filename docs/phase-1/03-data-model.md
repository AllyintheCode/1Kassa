# 03 — Data Model & ERD

Full field-level definitions: [schema.draft.prisma](schema.draft.prisma). This page shows relationships and the integrity rules the schema alone cannot express.

## 1. ERD — organisation, identity, access

```mermaid
erDiagram
  Company ||--o{ Branch : has
  Company ||--o{ UserCompany : "members"
  User ||--o{ UserCompany : "belongs to"
  UserCompany ||--o{ UserRoleAssignment : "granted"
  Role ||--o{ UserRoleAssignment : ""
  Branch |o--o{ UserRoleAssignment : "optional branch scope"
  Role ||--o{ RolePermission : ""
  Permission ||--o{ RolePermission : ""
  Company |o--o{ Role : "custom roles (null = system)"
  User ||--o{ Session : ""
  Branch ||--o{ Warehouse : ""
  Branch ||--o{ CashRegister : ""
  CashRegister ||--o| FiscalDevice : "SmartOne cashbox"
  FiscalBridge ||--o{ FiscalDevice : "serves"
  Branch ||--o{ FiscalBridge : ""
  Company ||--o{ IntegrationConfig : ""
  Company ||--o{ AuditLog : ""
```

## 2. ERD — catalog & inventory

```mermaid
erDiagram
  ProductCategory ||--o{ ProductCategory : parent
  ProductCategory ||--o{ Product : ""
  Brand ||--o{ Product : ""
  Unit ||--o{ Product : "base unit"
  TaxCategory ||--o{ Product : ""
  TaxCategory ||--o{ TaxRate : "versioned rates"
  Product ||--|{ ProductVariant : "≥1 (default variant)"
  ProductVariant ||--o{ ProductBarcode : ""
  ProductVariant ||--o{ PriceListItem : ""
  PriceList ||--o{ PriceListItem : ""
  ProductVariant ||--o{ PriceHistory : ""
  Warehouse ||--o{ StockBalance : ""
  ProductVariant ||--o{ StockBalance : ""
  StockDocument ||--|{ StockDocumentLine : ""
  StockDocument ||--o{ StockMovement : "posts"
  StockMovement }o--|| ProductVariant : ""
  StockMovement }o--|| Warehouse : ""
  CostLayer }o--|| StockBalance : "FIFO layers"
  StockMovement ||--o{ CostLayerConsumption : ""
  CostLayer ||--o{ CostLayerConsumption : ""
  Stocktake ||--|{ StocktakeLine : ""
```

Stock is tracked per **ProductVariant** (every product has a default variant). `StockMovement` is the single source of truth; `StockBalance` is a materialised, lock-protected projection.

## 3. ERD — trade, payments, fiscal

```mermaid
erDiagram
  Supplier ||--o{ PurchaseOrder : ""
  PurchaseOrder ||--|{ PurchaseOrderLine : ""
  PurchaseOrder ||--o{ StockDocument : "goods receipts (partial)"
  Supplier ||--o{ PurchaseInvoice : ""
  PurchaseInvoice ||--|{ PurchaseInvoiceLine : ""
  Customer ||--o{ Sale : ""
  CustomerGroup ||--o{ Customer : ""
  Sale ||--|{ SaleLine : ""
  SaleLine ||--o{ SaleLineTax : "tax snapshot"
  Sale |o--o{ Sale : "returns (parentSaleId)"
  Sale ||--o{ Payment : ""
  PurchaseInvoice ||--o{ Payment : ""
  Payment ||--o{ PaymentAllocation : ""
  CashRegister ||--o{ CashShift : ""
  CashShift ||--o{ Sale : ""
  CashAccount ||--o{ CashTransaction : ""
  Payment |o--o{ CashTransaction : ""
  FiscalDevice ||--o{ FiscalTransaction : "single-flight queue"
  FiscalTransaction ||--o{ FiscalTransactionEvent : "state history"
  FiscalTransaction ||--o| FiscalReceipt : ""
  Sale ||--o{ FiscalTransaction : ""
  FiscalDevice ||--o{ FiscalShift : ""
```

## 4. ERD — accounting

```mermaid
erDiagram
  Account ||--o{ Account : parent
  Account ||--o{ JournalLine : ""
  AccountMapping }o--|| Account : "mapping key → account"
  AccountingPeriod ||--o{ JournalEntry : ""
  JournalEntry ||--|{ JournalLine : "Σdebit = Σcredit"
  JournalEntry |o--o| JournalEntry : "reversal of"
  ExpenseCategory ||--o{ Expense : ""
```

## 5. Integrity rules

### 5.1 Numeric precision
| Kind | DB type | Rationale |
|------|---------|-----------|
| Document/line totals, payments | `numeric(19,2)` | AZN has 2 minor digits (qəpik) |
| Unit prices | `numeric(19,4)` | Allows fractional unit prices for weighed goods |
| Unit cost / avg cost | `numeric(19,6)` | Costing precision; rounded only on posting value |
| Quantities | `numeric(19,3)` | Matches SmartOne qty × 1000 exactly |
| Tax rates | `numeric(7,4)` (e.g. 18.0000) | — |

All arithmetic in `decimal.js` (`packages/money`) with explicit rounding mode `ROUND_HALF_UP` (confirm with accountant). SmartOne conversion (`toQepik`, `toQty1000`) **throws** if the value has more precision than representable — it never silently rounds.

### 5.2 Immutability (append-only tables)
`stock_movements`, `cost_layer_consumptions`, `journal_lines` & `journal_entries` once `POSTED`, `fiscal_transaction_events`, `fiscal_receipts`, `audit_logs`, `price_history`.
Enforced by PostgreSQL triggers (`BEFORE UPDATE OR DELETE … RAISE EXCEPTION`, with the narrow exception of `journal_entries.status` DRAFT→POSTED and `reversed_by_id`) plus revoked UPDATE/DELETE grants for `erp_app` on pure-log tables. Corrections are new rows (reversal movements / reversal journal entries).

### 5.3 No soft deletion of financial records
Master data (products, customers, suppliers, warehouses) uses `status = ARCHIVED`. Financial documents use status transitions (`CANCELLED`, `REVERSED`) — never deletion.

### 5.4 Concurrency
- `StockBalance` updates: `SELECT … FOR UPDATE` ordered by `(warehouse_id, variant_id)` inside the posting transaction; `version` column for optimistic checks from non-posting reads.
- Document numbers: `number_sequences` row locked `FOR UPDATE` per `(company, branch, docType, year)`; gap-free within a sequence (confirm requirement).
- Fiscal queue: at most one `fiscal_transactions` row per device in states `DISPATCHED | SENT | UNKNOWN | RECONCILING` — enforced by a **partial unique index**:
  ```sql
  CREATE UNIQUE INDEX one_inflight_per_device ON fiscal_transactions(device_id)
    WHERE state IN ('DISPATCHED','SENT','UNKNOWN','RECONCILING');
  ```
- API idempotency: `Idempotency-Key` header on all document-creating POSTs, stored in `idempotency_records (company_id, key, request_hash, response)`.

### 5.5 Tax snapshot
`SaleLineTax` / `PurchaseInvoiceLineTax` copy `taxRateId`, `rate`, `fiscalTaxCode`, `taxableBase`, `taxAmount`, `marginSum` at posting time. Reports read snapshots, never current tax config.

### 5.6 Separate statuses on `Sale`
`status` (DRAFT, AWAITING_FISCAL, COMPLETED, CANCELLED), `paymentStatus` (UNPAID, PARTIAL, PAID, REFUNDED), `inventoryStatus` (NOT_POSTED, POSTED, REVERSED), `fiscalStatus` (NOT_REQUIRED, PENDING, IN_PROGRESS, UNKNOWN, FISCALIZED, FAILED, ROLLED_BACK).

### 5.7 Row-level security
Every model with `companyId` gets the RLS policy from [02 §4](02-architecture.md#4-multi-tenancy) in a raw-SQL migration. Global tables without RLS: `users`, `permissions`, system `roles` (companyId null), `units` (system units), `fiscal_bridges` lookup by credential (platform service only).
