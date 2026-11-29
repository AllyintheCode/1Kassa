-- =============================================================================
-- Security & integrity layer (docs/phase-1/02-architecture.md §4, 03-data-model.md §5)
--   1. Tenant context helper functions
--   2. Row-level security on every tenant-owned table
--   3. Append-only (immutable) tables
--   4. Posted-journal immutability + balance check
--   5. Fiscal single-flight index and check constraints
--   6. Grants for the restricted application role `erp_app`
-- Column names are Prisma field names (camelCase, quoted).
-- =============================================================================

-- 1. Tenant context ------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_current_company() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.company_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app_current_user() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

-- 2. Row-level security --------------------------------------------------------
-- 2a. Generic: every table with a NOT NULL "companyId" (special cases excluded).
DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_name = c.table_name AND tb.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'companyId' AND c.is_nullable = 'NO'
      AND tb.table_type = 'BASE TABLE'
      AND c.table_name NOT IN ('user_companies')
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING ("companyId" = app_current_company()) WITH CHECK ("companyId" = app_current_company())', t);
  END LOOP;
END $$;

-- 2b. companies: the active company, or companies the current user belongs to (company switcher).
ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE companies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON companies
  USING (id = app_current_company()
         OR EXISTS (SELECT 1 FROM user_companies uc WHERE uc."companyId" = companies.id AND uc."userId" = app_current_user()))
  WITH CHECK (id = app_current_company());

-- 2c. user_companies: rows of the active company, or the current user's own memberships.
ALTER TABLE user_companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_companies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON user_companies
  USING ("companyId" = app_current_company() OR "userId" = app_current_user())
  WITH CHECK ("companyId" = app_current_company());

-- 2d. Nullable companyId = shared system rows (readable by all, not writable through the app role).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['roles', 'units'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING ("companyId" IS NULL OR "companyId" = app_current_company()) WITH CHECK ("companyId" = app_current_company())', t);
  END LOOP;
END $$;

-- 2e. audit_logs: tenants read only their own; platform events (companyId NULL) may be written, never read by tenants.
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_logs
  USING ("companyId" = app_current_company())
  WITH CHECK ("companyId" IS NULL OR "companyId" = app_current_company());

-- 2f. Child tables without companyId: visible only through a visible parent row.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('sale_lines',                'saleId',              'sales'),
      ('sale_line_taxes',           'saleLineId',          'sale_lines'),
      ('stock_document_lines',      'stockDocumentId',     'stock_documents'),
      ('purchase_order_lines',      'purchaseOrderId',     'purchase_orders'),
      ('purchase_invoice_lines',    'purchaseInvoiceId',   'purchase_invoices'),
      ('price_list_items',          'priceListId',         'price_lists'),
      ('stocktake_lines',           'stocktakeId',         'stocktakes'),
      ('cost_layer_consumptions',   'costLayerId',         'cost_layers'),
      ('journal_lines',             'journalEntryId',      'journal_entries'),
      ('fiscal_transaction_events', 'fiscalTransactionId', 'fiscal_transactions'),
      ('user_role_assignments',     'userCompanyId',       'user_companies'),
      ('role_permissions',          'roleId',              'roles')
    ) AS v(child, fk, parent)
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', r.child);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', r.child);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %1$I USING (EXISTS (SELECT 1 FROM %3$I p WHERE p.id = %1$I.%2$I)) WITH CHECK (EXISTS (SELECT 1 FROM %3$I p WHERE p.id = %1$I.%2$I))',
      r.child, r.fk, r.parent);
  END LOOP;
END $$;

-- Global (non-tenant) tables without RLS: users, sessions, login_attempts, auth_tokens, permissions.

-- 3. Append-only tables ---------------------------------------------------------
CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only (% not allowed)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'P0001';
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['audit_logs', 'stock_movements', 'cost_layer_consumptions', 'fiscal_transaction_events',
                           'fiscal_receipts', 'price_history', 'login_attempts'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_mutation()',
                   t || '_append_only', t);
  END LOOP;
END $$;

-- 4. Journal integrity -----------------------------------------------------------
ALTER TABLE journal_lines ADD CONSTRAINT journal_lines_one_side
  CHECK (debit >= 0 AND credit >= 0 AND ((debit > 0) <> (credit > 0)));

CREATE OR REPLACE FUNCTION protect_journal_entry() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'Posted journal entry % cannot be deleted; use a reversal', OLD.number USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'DRAFT' THEN
    RETURN NEW;
  END IF;
  -- Only allowed change after posting: POSTED -> REVERSED, nothing else modified.
  IF OLD.status = 'POSTED' AND NEW.status = 'REVERSED'
     AND (NEW.number, NEW."entryDate", NEW.description, NEW."periodId", NEW."postedAt")
         IS NOT DISTINCT FROM (OLD.number, OLD."entryDate", OLD.description, OLD."periodId", OLD."postedAt") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Posted journal entry % is immutable', OLD.number USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER journal_entries_protect BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION protect_journal_entry();

CREATE OR REPLACE FUNCTION protect_journal_lines() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  SELECT status::text INTO s FROM journal_entries
   WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD."journalEntryId" ELSE NEW."journalEntryId" END;
  IF s IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'Lines of a posted journal entry are immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER journal_lines_protect BEFORE INSERT OR UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION protect_journal_lines();

CREATE OR REPLACE FUNCTION check_journal_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE d numeric; c numeric; n int;
BEGIN
  IF NEW.status = 'POSTED' THEN
    SELECT COALESCE(SUM(debit), 0), COALESCE(SUM(credit), 0), COUNT(*) INTO d, c, n
      FROM journal_lines WHERE "journalEntryId" = NEW.id;
    IF n < 2 OR d <> c OR d = 0 THEN
      RAISE EXCEPTION 'Journal entry % is not balanced (debit %, credit %)', NEW.number, d, c USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journal_entries_balanced
  AFTER INSERT OR UPDATE OF status ON journal_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_journal_balanced();

-- 5. Fiscal & stock integrity -----------------------------------------------------
-- At most one in-flight fiscal command per device (docs/phase-1/05 §7 rule 2).
CREATE UNIQUE INDEX fiscal_transactions_one_inflight_per_device
  ON fiscal_transactions ("deviceId")
  WHERE state IN ('DISPATCHED', 'SENT', 'UNKNOWN', 'RECONCILING');

ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_nonzero CHECK (quantity <> 0);
ALTER TABLE sale_lines ADD CONSTRAINT sale_lines_positive_qty CHECK (quantity > 0);
ALTER TABLE payments ADD CONSTRAINT payments_positive_amount CHECK (amount > 0);
ALTER TABLE companies ADD CONSTRAINT companies_voen_format CHECK (voen IS NULL OR voen ~ '^[0-9]{10}$');

-- 6. Grants for the application role ----------------------------------------------
-- The role itself is created by infrastructure (scripts/lib-db.mjs in dev, infra/ elsewhere).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_app') THEN
    GRANT USAGE ON SCHEMA public TO erp_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO erp_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO erp_app;
    GRANT EXECUTE ON FUNCTION app_current_company(), app_current_user() TO erp_app;
    REVOKE UPDATE, DELETE ON audit_logs, stock_movements, cost_layer_consumptions, fiscal_transaction_events,
                             fiscal_receipts, price_history, login_attempts FROM erp_app;
    REVOKE INSERT, UPDATE, DELETE ON permissions FROM erp_app;
    REVOKE ALL ON _prisma_migrations FROM erp_app;
  ELSE
    RAISE NOTICE 'Role erp_app does not exist; grants skipped';
  END IF;
END $$;
