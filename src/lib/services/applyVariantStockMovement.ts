/**
 * Apply Variant Stock Movement — Supabase-only cloud-direct (Phase 10m).
 * Updates the variant's cached stock inside products.variant_data_json and appends a
 * variant_stock_history row. No Dexie. Reads/writes go through the local mirror.
 */

import { Product } from '../../types';
import { localQueryOne, atomicWrite, newOperationId, type AtomicOp } from '../../data';
import { buildInventoryLedgerOp, buildVariantBaselineIfMissing } from './inventory/inventoryLedgerRepository';
import { safeRandomUUID } from '../crypto/uuid';
import { getCurrentActor } from '../auth/actor';

export async function applyVariantStockMovement(params: {
  product: Product;
  variantId: string;
  variantLabel?: string;
  changeQty: number;
  type: 'sale' | 'return' | 'adjustment' | 'initial' | 'purchase';
  referenceId?: string;
  note?: string;
  cashierName?: string;
  createdAt?: Date;
}): Promise<void> {
  const { product, variantId, changeQty } = params;
  const actor = getCurrentActor(params.cashierName);
  const actorName = actor.name;

  const variant = (product.variantData || []).find((v) => v.id === variantId);
  if (!variant) return;

  const newVariantStock = (variant.stock || 0) + changeQty;

  // Read the fresh row so we never clobber concurrent field edits.
  const row = await localQueryOne<any>(`SELECT variant_data_json FROM products WHERE id = ?;`, [product.id]);
  let variantData: any[] = product.variantData || [];
  try {
    if (row?.variant_data_json) variantData = JSON.parse(row.variant_data_json);
  } catch {}
  const updatedVariantData = variantData.map((v) =>
    v.id === variantId ? { ...v, stock: newVariantStock } : v
  );

  // Aggregate product stock from ledger (variant rows carry product_id + variant_id).
  const ledgerAgg = await localQueryOne<{ bal: number }>(
    `SELECT COALESCE(SUM(quantity), 0) AS bal FROM inventory_ledger WHERE product_id = ?;`, [product.id]
  );
  const baseline = await buildVariantBaselineIfMissing({
    productId: product.id, variantId, variantStock: Number(variant.stock) || 0,
    userId: actorName, actorId: actor.id || null, createdAt: (params.createdAt ? params.createdAt.getTime() : Date.now()) - 1,
  });
  const newProductStock = (Number(ledgerAgg?.bal) || 0) + baseline.qty + Number(changeQty || 0);
  const ledgerId = safeRandomUUID();
  const label = params.variantLabel || variant.cardTitle || variant.option1 || '';
  const ops: AtomicOp[] = [
    ...(baseline.op ? [baseline.op] : []),
    {
      table: 'products', op: 'update', id: product.id,
      patch: {
        variant_data_json: updatedVariantData.length > 0 ? JSON.stringify(updatedVariantData) : null,
        stock: newProductStock,
      },
    },
    { table: 'product_variants', op: 'update', id: variantId, patch: { stock: newVariantStock } },
    buildInventoryLedgerOp({
      id: safeRandomUUID(),
      productId: product.id,
      variantId,
      type: changeQty > 0 ? 'RESTOCK' : 'ADJUSTMENT',
      quantity: Number(changeQty) || 0,
      balanceAfter: newVariantStock,
      referenceType: params.type === 'sale' || params.type === 'return' ? 'SALE' : 'ADJUSTMENT',
      referenceId: params.referenceId || 'VARIANT_ADJUST',
      deviceId: '',
      userId: actorName,
      actorId: actor.id || null,
      notes: params.note || `${changeQty > 0 ? 'Variant stock IN' : 'Variant stock OUT'} (${label || 'variant'})`,
      createdAt: params.createdAt ? params.createdAt.getTime() : Date.now(),
    }),
    {
      table: 'variant_stock_history', op: 'insert',
      row: {
        id: ledgerId,
        product_id: product.id,
        variant_id: variantId,
        variant_label: label || null,
        change_qty: Number(changeQty) || 0,
        type: params.type,
        reference_id: params.referenceId || null,
        note: params.note || null,
        balance_after: newVariantStock,
        cashier_name: actorName,
        cashier_id: actor.id,
      },
    },
  ];

  let purchaseId: string | null = null;
  let nowIso = '';
  const vCost = variant.cost || product.cost || 0;
  const vPrice = variant.price || product.price || 0;
  if (changeQty !== 0 && (params.type === 'adjustment' || params.type === 'initial' || params.type === 'purchase')) {
    purchaseId = safeRandomUUID();
    nowIso = (params.createdAt || new Date()).toISOString();
    const recordType = changeQty > 0 ? 'Stock IN' : 'Adjustment';
    ops.push({
      table: 'purchase_records', op: 'insert',
      row: {
        id: purchaseId,
        type: recordType,
        product_id: product.id,
        product_name: product.name,
        sku: variant.sku || product.sku || null,
        variant_id: variantId,
        variant_label: label || null,
        quantity: changeQty,
        cost_price: vCost,
        retail_price: vPrice,
        total_amount: Math.abs(changeQty) * vCost,
        supplier: product.supplier || (changeQty > 0 ? 'Direct Stock In' : 'Manual Adjustment'),
        added_by: actorName,
        actor_id: actor.id,
        notes: params.note || (changeQty > 0 ? `Variant Stock Added (${label})` : `Variant Stock Reduced (${label})`),
        purchased_at: nowIso,
        created_at: nowIso,
        updated_at: nowIso,
      },
    });
  }

  await atomicWrite(ops, { operation_id: newOperationId(), action: 'variant_stock_adjust' });

  if (purchaseId) {
    try {
      const recordType = changeQty > 0 ? 'Stock IN' : 'Adjustment';
      const { useInventoryStore } = await import('../../stores');
      useInventoryStore.getState().addPurchaseRecord({
        id: purchaseId,
        productId: product.id,
        productName: product.name,
        sku: variant.sku || product.sku || '',
        variantId,
        variantLabel: label,
        quantity: changeQty,
        costPrice: vCost,
        retailPrice: vPrice,
        totalAmount: Math.abs(changeQty) * vCost,
        supplier: product.supplier || (changeQty > 0 ? 'Direct Stock In' : 'Manual Adjustment'),
        addedBy: actorName,
        notes: params.note || (changeQty > 0 ? `Variant Stock Added (${label})` : `Variant Stock Reduced (${label})`),
        date: new Date(nowIso),
        type: recordType as any,
      });
    } catch {}
  }
}
