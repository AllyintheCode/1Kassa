-- AlterTable
ALTER TABLE "stock_documents" ADD COLUMN     "purchaseInvoiceId" UUID;

-- AlterTable
ALTER TABLE "purchase_invoices" ADD COLUMN     "warehouseId" UUID;

-- AddForeignKey
ALTER TABLE "stock_documents" ADD CONSTRAINT "stock_documents_purchaseInvoiceId_fkey" FOREIGN KEY ("purchaseInvoiceId") REFERENCES "purchase_invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Atomic document numbering: one counter per (company, branch|none, docType, year).
-- NULL branchId is folded to a sentinel so ON CONFLICT works for company-level sequences.
CREATE UNIQUE INDEX number_sequences_key ON number_sequences
  ("companyId", (COALESCE("branchId", '00000000-0000-0000-0000-000000000000'::uuid)), "docType", year);

-- At most one open cash shift per cash register.
CREATE UNIQUE INDEX cash_shifts_one_open_per_register ON cash_shifts ("cashRegisterId") WHERE status = 'OPEN';

-- Quantities that must be positive on document lines.
ALTER TABLE stock_document_lines ADD CONSTRAINT stock_document_lines_nonzero CHECK (quantity <> 0);
ALTER TABLE purchase_order_lines ADD CONSTRAINT purchase_order_lines_positive CHECK (quantity > 0 AND "receivedQty" >= 0 AND "receivedQty" <= quantity);
