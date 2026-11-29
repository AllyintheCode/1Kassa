# 04 — API Specification & Roles/Permissions

## 1. Conventions

- Base path `/api/v1`. JSON, UTF-8. OpenAPI generated from Zod contracts (`@nestjs/swagger` + `nestjs-zod`), served at `/api/docs` (non-prod) and exported to `docs/openapi.json` in CI.
- Headers: `Authorization: Bearer <access>`, `X-Company-Id: <uuid>` (required on tenant routes), `Idempotency-Key` (required on document-creating POSTs), `X-Correlation-Id` (optional; generated if absent).
- Money in API payloads is a **decimal string** (`"12.50"`), quantities likewise (`"1.250"`). Never JSON numbers for money.
- Dates: ISO-8601 with offset; business dates (`saleDate`, `entryDate`) are `YYYY-MM-DD` in company timezone.

### Response envelope
```json
// success (single)
{ "data": { ... }, "meta": { "correlationId": "..." } }
// success (list)
{ "data": [ ... ], "meta": { "page": 1, "pageSize": 50, "total": 1234, "correlationId": "..." } }
// error
{ "error": { "code": "STOCK_INSUFFICIENT", "message": "Anbarda kifayət qədər qalıq yoxdur",
             "details": [{ "path": "lines[2].quantity", "issue": "..." }] },
  "meta": { "correlationId": "..." } }
```
Error `code`s are stable English identifiers; `message` is localised (az default). HTTP: 400 validation, 401, 403, 404 (also for cross-tenant), 409 conflict/idempotency mismatch/state transition, 422 business rule, 423 register locked (fiscal UNKNOWN), 429, 502/504 fiscal device errors.

### Lists
`?page=1&pageSize=50&sort=-createdAt,name&q=search&filter[status]=ACTIVE&filter[branchId]=...&dateFrom=&dateTo=`. Max pageSize 200. Cursor pagination for very large ledgers (`/stock-movements`, `/audit-logs`, `/journal-lines`): `?cursor=…&limit=…`.

## 2. Endpoint map

Permission shown in brackets. `:id` routes are tenant-checked.

### Auth & session (`/auth`)
| Method | Path | Notes |
|---|---|---|
| POST | /auth/login | email+password (+totp); returns access token, sets refresh cookie |
| POST | /auth/refresh | rotates refresh token |
| POST | /auth/logout | revokes session |
| POST | /auth/logout-all | revokes all sessions |
| POST | /auth/password/forgot · /auth/password/reset | |
| POST | /auth/email/verify · /auth/email/resend | |
| POST | /auth/2fa/setup · /auth/2fa/enable · /auth/2fa/disable | |
| GET | /auth/me | user + memberships (companies) |
| GET | /auth/me/permissions | effective permissions in active company |
| GET | /auth/sessions · DELETE /auth/sessions/:id | session management |

### Organisation
| Method | Path | Permission |
|---|---|---|
| GET/POST | /companies | list mine / create [platform or self-signup policy] |
| GET/PATCH | /companies/current | [company.read] / [company.manage] |
| GET/POST/PATCH | /branches, /branches/:id | [branches.read] / [branches.manage] |
| GET/POST/PATCH | /warehouses, /warehouses/:id | [warehouses.read] / [warehouses.manage] |
| GET/POST/PATCH | /cash-registers, /cash-registers/:id | [registers.read] / [registers.manage] |
| GET/POST/PATCH/DELETE | /users (company members), /users/:id, /users/invite | [users.manage] |
| GET/POST/PATCH/DELETE | /roles, /roles/:id | [roles.manage] |
| GET | /permissions | catalog |
| GET/PATCH | /settings/:section | [settings.manage] |

### Catalog
| Method | Path | Permission |
|---|---|---|
| CRUD | /products, /products/:id | products.* |
| CRUD | /products/:id/variants | products.* |
| GET | /products/lookup?barcode= | products.read (POS hot path) |
| POST | /products/import (CSV/XLSX, async job) · GET /products/export | products.import / reports.export |
| GET | /products/:id/price-history | products.read |
| CRUD | /categories (tree) , /brands, /units | products.* |
| CRUD | /price-lists, /price-lists/:id/items | prices.manage |
| CRUD | /tax/categories, /tax/rates (versioned; POST creates new version) | tax.read / tax.manage |
| POST | /tax/rates/:id/approve | tax.approve |

### Inventory
| Method | Path | Permission |
|---|---|---|
| GET | /inventory/balances?warehouseId=&variantId= | inventory.read |
| GET | /inventory/movements (cursor) | inventory.read |
| CRUD | /stock-documents (receipt, issue, transfer, adjustment, write-off) | inventory.* by type |
| POST | /stock-documents/:id/post · /reverse | inventory.post / inventory.reverse |
| CRUD | /stocktakes, POST /stocktakes/:id/complete | inventory.stocktake |
| GET | /inventory/valuation?date= | inventory.valuation |

### Procurement & parties
| Method | Path | Permission |
|---|---|---|
| CRUD | /suppliers, /suppliers/:id/statement | suppliers.* |
| CRUD | /purchase-orders, POST /:id/approve, /:id/cancel | procurement.* |
| POST | /purchase-orders/:id/receipts (partial receipt → stock document) | inventory.receive |
| CRUD | /purchase-invoices, POST /:id/post, /:id/return | procurement.invoice |
| CRUD | /customers, /customers/:id/statement, /customer-groups | customers.* |

### Sales, POS, payments
| Method | Path | Permission |
|---|---|---|
| GET/POST | /sales, GET /sales/:id | sales.read / sales.create |
| POST | /sales/:id/complete | sales.create (back-office, may require fiscal) |
| POST | /sales/:id/cancel | sales.cancel (only before fiscalization) |
| POST | /sales/:id/returns | sales.refund |
| POST | /pos/checkout | pos.sell — creates sale + payments + triggers fiscalization, returns `fiscalTransactionId` |
| GET | /pos/session | register, shift, device status for current cashier |
| GET | /pos/catalog-snapshot?since= | delta sync for POS local cache |
| POST/GET | /payments, /payments/:id | payments.* |
| POST | /payments/:id/allocate | payments.allocate |

### Cash & finance
| Method | Path | Permission |
|---|---|---|
| POST | /cash-shifts/open · /cash-shifts/:id/close | cash.shift |
| GET | /cash-shifts, /cash-shifts/:id/x-report | cash.read |
| POST | /cash-registers/:id/deposit · /withdraw | cash.deposit / cash.withdraw (→ SmartOne /deposit, /withdraw) |
| CRUD | /cash-accounts, /cash-transactions, /cash-transfers | finance.* |
| CRUD | /expenses, /expense-categories | finance.expenses |

### Fiscal (`/fiscal`)
| Method | Path | Permission | SmartOne |
|---|---|---|---|
| CRUD | /fiscal/bridges, POST /fiscal/bridges/:id/enrollment-code, /revoke | fiscal.configure | — |
| CRUD | /fiscal/devices, POST /fiscal/devices/:id/test | fiscal.configure | /check_shift |
| GET | /fiscal/transactions, /fiscal/transactions/:id | fiscal.read | — |
| POST | /fiscal/sales/:saleId/fiscalize | fiscal.sale | /sale, /prepay |
| POST | /fiscal/sales/:saleId/refund | fiscal.refund | /refund |
| POST | /fiscal/sales/:saleId/rollback | fiscal.rollback | /rollback |
| POST | /fiscal/credit-payments | fiscal.sale | /creditpay |
| POST | /fiscal/devices/:id/shift/open · /close · GET /shift | fiscal.shift | /open_shift, /close_shift, /check_shift |
| POST | /fiscal/devices/:id/x-report | fiscal.reports | /x_report |
| POST | /fiscal/devices/:id/period-report | fiscal.reports | /dates_report |
| POST | /fiscal/devices/:id/control-tape | fiscal.reports | /control_tape |
| POST | /fiscal/devices/:id/info | fiscal.read | /get_info |
| POST | /fiscal/receipts/:fiscalId/copy | fiscal.reprint | /check_copy |
| POST | /fiscal/devices/:id/reprint-last | fiscal.reprint | /reprint |
| POST | /fiscal/devices/:id/corrections · /corrections/:id/rollback | fiscal.correction | /correct_period, /rollback_correction |
| POST | /fiscal/devices/:id/audit (PIN in body, never stored) | fiscal.audit | /audit |
| POST | /fiscal/transactions/:id/reconcile | fiscal.reconcile | read-only probes |
| POST | /fiscal/transactions/:id/resolve `{ outcome: SUCCEEDED\|FAILED, fiscalId?, note }` | fiscal.reconcile.approve | — (manual decision, 4-eyes) |

Bridge channel (not under `/api/v1`, not user-facing): `wss://…/bridge/v1` — see [05 §8](05-fiscal-integration.md#8-local-fiscal-bridge).

### Accounting
| Method | Path | Permission |
|---|---|---|
| CRUD | /accounting/accounts (tree), /accounting/mappings | accounting.configure |
| CRUD | /accounting/journal-entries | accounting.create |
| POST | /accounting/journal-entries/:id/post · /reverse | accounting.post / accounting.reverse |
| CRUD | /accounting/periods, POST /:id/close · /:id/reopen | accounting.close / accounting.reopen |
| GET | /accounting/ledger?accountId=, /trial-balance, /balance-sheet, /profit-and-loss, /cash-flow, /receivables, /payables | accounting.read |

### Reports, audit, notifications
| Method | Path | Permission |
|---|---|---|
| GET | /reports/{sales,purchases,inventory,stock-movements,product-profitability,cash,payments,tax,fiscal,customer-debts,supplier-debts} | reports.read (+ module read) |
| POST | /reports/:type/export `{format: xlsx\|csv\|pdf}` → job id; GET /exports/:id | reports.export |
| GET | /dashboard/:role | dashboard.read |
| GET | /audit-logs (cursor) | audit.read |
| GET/PATCH | /notifications, /notifications/:id/read | self |

## 3. Roles & permissions

Permission codes are `module.action`. Super Admin is a **platform flag** (`users.isPlatformAdmin`), not a company role, and uses separate `/platform/*` routes (tenant list, suspend, support impersonation with audit + reason).

### 3.1 Permission catalog (MVP)
```
company.read company.manage branches.read branches.manage warehouses.read warehouses.manage
registers.read registers.manage users.manage roles.manage settings.manage
products.read products.create products.update products.delete products.import prices.manage
tax.read tax.manage tax.approve
inventory.read inventory.receive inventory.issue inventory.transfer inventory.adjust inventory.writeoff
inventory.stocktake inventory.post inventory.reverse inventory.valuation inventory.negative_override
suppliers.read suppliers.manage procurement.read procurement.create procurement.approve procurement.invoice
customers.read customers.manage customers.credit_limit
sales.read sales.create sales.cancel sales.refund sales.discount sales.discount_override sales.price_override
pos.sell payments.read payments.create payments.allocate
cash.read cash.shift cash.deposit cash.withdraw finance.read finance.manage finance.expenses
fiscal.read fiscal.sale fiscal.refund fiscal.rollback fiscal.shift fiscal.reports fiscal.reprint
fiscal.correction fiscal.audit fiscal.configure fiscal.reconcile fiscal.reconcile.approve
accounting.read accounting.create accounting.post accounting.reverse accounting.configure accounting.close accounting.reopen
reports.read reports.export dashboard.read audit.read
```

### 3.2 Default role matrix
Legend: ● full, ◐ read/limited, — none. Branch-scoped roles apply only to assigned branches.

| Permission group | Owner | Co. Admin | Gen. Mgr | Branch Mgr* | Accountant | Cashier* | Warehouse Mgr* | Sales Mgr | Procurement Mgr | Auditor | Read-only |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Company/settings/users/roles | ● | ● | ◐ | ◐ users of branch | — | — | — | — | — | ◐ | ◐ |
| Catalog & prices | ● | ● | ● | ◐ | ◐ | ◐ read | ◐ | ● | ◐ | ◐ | ◐ |
| Tax config | ● | ◐ | ◐ | — | ● (+approve) | — | — | — | — | ◐ | — |
| Inventory | ● | ● | ● | ● | ◐ valuation | ◐ read | ● | ◐ | ◐ receive | ◐ | ◐ |
| Procurement & suppliers | ● | ● | ● | ◐ | ◐ invoice | — | ◐ receive | — | ● | ◐ | ◐ |
| Customers | ● | ● | ● | ● | ◐ | ◐ create | — | ● | — | ◐ | ◐ |
| Sales/POS | ● | ● | ● | ● | ◐ | pos.sell, sales.create, discount (limit) | — | ● | — | ◐ | ◐ |
| Refund / cancel | ● | ● | ● | ● | — | — (manager PIN approval) | — | ◐ | — | — | — |
| Cash & finance | ● | ● | ● | ◐ branch | ● | cash.shift, deposit | — | — | — | ◐ | ◐ |
| Fiscal ops | ● | ● | ◐ | ● (no configure) | ◐ reports | sale, shift, reprint, x-report | — | — | — | ◐ | — |
| Fiscal configure / reconcile approve | ● | ● | — | — | — | — | — | — | — | — | — |
| Accounting | ◐ | ◐ | ◐ | — | ● | — | — | — | — | ◐ | ◐ |
| Reports/export | ● | ● | ● | ◐ branch | ● | — | ◐ stock | ◐ sales | ◐ purchases | ● read | ◐ read |
| Audit log | ● | ● | — | — | ◐ | — | — | — | — | ● | — |

\* branch-scoped. Custom roles: company admins can clone/compose roles from the catalog; they cannot grant permissions they do not hold themselves (privilege-escalation guard), and `fiscal.configure` / `roles.manage` changes are audited with before/after.

### 3.3 Supervisor approval at POS
Actions such as refunds, price overrides and discount above a threshold accept an `approval` object (`{ approverUserId, approverPin }`). The PIN is verified server-side against a hashed per-user POS PIN; the approval is recorded in the audit log.
