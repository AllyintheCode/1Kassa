'use client';

import type { ComponentType } from 'react';
import type { PermissionCode } from '@birkassa/contracts';
import { CatalogSettingsPage, ProductsPage, TaxPage } from './catalog';
import { StockDocumentsPage, StockPage, StocktakesPage, WarehousesPage } from './inventory';
import { PosPage } from './pos';
import { PurchaseInvoicesPage, PurchaseOrdersPage, SuppliersPage } from './procurement';
import { CashPage, CustomersPage, SalesPage } from './sales';

/** URL path (without leading slash) → screen + required permission. Served by app/(app)/[...slug]. */
export const ROUTES: Record<string, { component: ComponentType; permission: PermissionCode }> = {
  pos: { component: PosPage, permission: 'pos.sell' },
  sales: { component: SalesPage, permission: 'sales.read' },
  'sales/customers': { component: CustomersPage, permission: 'customers.read' },
  'catalog/products': { component: ProductsPage, permission: 'products.read' },
  'catalog/settings': { component: CatalogSettingsPage, permission: 'products.read' },
  'catalog/tax': { component: TaxPage, permission: 'tax.read' },
  'inventory/stock': { component: StockPage, permission: 'inventory.read' },
  'inventory/documents': { component: StockDocumentsPage, permission: 'inventory.read' },
  'inventory/stocktakes': { component: StocktakesPage, permission: 'inventory.read' },
  'inventory/warehouses': { component: WarehousesPage, permission: 'warehouses.read' },
  'procurement/suppliers': { component: SuppliersPage, permission: 'suppliers.read' },
  'procurement/orders': { component: PurchaseOrdersPage, permission: 'procurement.read' },
  'procurement/invoices': { component: PurchaseInvoicesPage, permission: 'procurement.read' },
  'finance/cash': { component: CashPage, permission: 'cash.read' },
};
