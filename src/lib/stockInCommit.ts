import { productsService } from './services';
import { commitStockMovements, type StockMovementInput } from './services/inventory/stockMovementCommit';
import { useInventoryStore } from '../stores/inventoryStore';
import { useProductsStore } from '../stores/productsStore';
import { resolveActorName } from './auth/actor';

/**
 * Shared single source of truth for committing stock-in entries to inventory.
 *
 * ALL items in the batch are committed as ONE atomic bundle (AGENTS.md §1.5): every product's
 * stock ledger/cache, purchase record, supplier bill balance and optional paid amount either
 * all save or none do. No half-applied batch is ever possible.
 */

export interface StockInCommitItem {
  id: string;
  name: string;
  sku?: string;
  quantity: number;
  costPrice: number;
  retailPrice?: number;
  supplier?: string;
  type?: string;
  notes?: string;
  variantId?: string;
  variantLabel?: string;
  resetTrackInventory?: boolean;
  resetBaselineQty?: number;
}

interface StockInCommitParams {
  items: StockInCommitItem[];
  recordAsSupplierBill?: boolean;
  suppliers: { id: string; name: string }[];
  profile?: { name?: string | null; username?: string | null; email?: string | null } | null;
  date?: Date;
  paidAmount?: number;
  paymentMethod?: string;
  operationId?: string;
}

export async function commitStockInToInventory({
  items,
  recordAsSupplierBill = true,
  suppliers,
  profile,
  date = new Date(),
  paidAmount = 0,
  paymentMethod = 'cash',
  operationId,
}: StockInCommitParams) {
  const actor = resolveActorName(profile);
  const inputs: StockMovementInput[] = [];
  const billTotals = new Map<string, number>();

  for (const item of items || []) {
    if (!item || !item.quantity || item.quantity <= 0) continue;
    const supplier = item.supplier || 'PO TRANSIT';
    let supplierId: string | undefined;
    if (recordAsSupplierBill && supplier !== 'PO TRANSIT' && supplier !== 'DIRECT ENTRY') {
      const matched = suppliers.find(
        s => s.id === supplier || s.name.toLowerCase() === supplier.toLowerCase()
      );
      if (matched) {
        supplierId = matched.id;
        billTotals.set(supplierId, (billTotals.get(supplierId) || 0) + item.quantity * (item.costPrice || 0));
      }
    }
    inputs.push({
      productId: item.id,
      productName: item.name,
      sku: item.sku || '',
      variantId: item.variantId,
      variantLabel: item.variantLabel,
      quantity: item.quantity,
      costPrice: item.costPrice || 0,
      retailPrice: item.retailPrice,
      type: (item.type as any) || 'Stock IN',
      supplier,
      supplierId,
      recordAsSupplierBill: Boolean(supplierId),
      notes: item.notes || `Stock In | ${date.toLocaleDateString()}`,
      date,
      userId: actor,
      resetTrackInventory: Boolean(item.resetTrackInventory),
      resetBaselineQty: item.resetBaselineQty,
    });
  }

  if (inputs.length === 0) return null;

  // Allocate the paid amount ONCE across suppliers (sequentially up to each bill total) —
  // never apply the full paid amount to every supplier.
  const supplierPayments: Array<{ supplierId: string; amount: number; paymentMode: string; note: string; userId: string }> = [];
  let remainingPaid = Math.max(0, Number(paidAmount) || 0);
  for (const [supplierId, total] of billTotals) {
    if (remainingPaid <= 0) break;
    const apply = Math.min(total, remainingPaid);
    if (apply <= 0) continue;
    remainingPaid -= apply;
    supplierPayments.push({
      supplierId,
      amount: apply,
      paymentMode: paymentMethod,
      note: 'Batch stock-in paid amount',
      userId: actor,
    });
  }

  const records = await commitStockMovements(inputs, {
    operationId,
    action: 'stock_in_batch',
    supplierPayments,
  });

  const invStore = useInventoryStore.getState();
  for (const rec of records) invStore.addPurchaseRecord(rec);

  let lastProduct: any = null;
  const refreshed = new Set<string>();
  for (const rec of records) {
    if (!rec.productId || refreshed.has(rec.productId)) continue;
    refreshed.add(rec.productId);
    try {
      const freshProduct = await productsService.getById(rec.productId);
      if (freshProduct) {
        lastProduct = freshProduct;
        useProductsStore.getState().updateProduct(freshProduct);
      }
    } catch (e) {
      console.warn('[stockInCommit] product store refresh failed for', rec.productId, e);
    }
  }

  return lastProduct;
}
