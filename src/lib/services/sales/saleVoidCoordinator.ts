/**
 * Sale Void / Delete Coordinator — Supabase-only cloud-direct (Atomic Action Bundle §1.5).
 *
 * Deletes a bill by SOFT-DELETE tombstone (`sales.deleted_at` + status 'deleted') so the
 * deletion propagates to every device via pull (§1.7.5). Nothing already refunded is ever
 * reversed twice:
 *   - completed          → reverse stock, net payments, and credit balance (full);
 *   - partially_refunded → reverse ONLY the remaining unrefunded qty + net remaining money;
 *   - refunded           → tombstone + audit only (return already restored stock & money);
 *   - draft              → tombstone + audit only (never touched stock/balances).
 * All reversal rows are append-only ledger inserts inside ONE atomic bundle with the tombstone
 * and audit row; a failure saves nothing. Stock truth = SUM(inventory_ledger.quantity).
 */

import { Product } from '../../../types';
import { localQuery, localQueryOne, atomicWrite, newOperationId, type AtomicOp } from '../../../data';
import {
  buildInventoryLedgerOp, dispatchInventoryTxEvent, type InventoryTxRecord,
} from '../inventory/inventoryLedgerRepository';
import { buildSaleAuditLogOp } from '../auditLogService';
import { reverseSaleLedgerQuantity, reverseSaleLedgerType } from './saleSignUtils';
import { getCurrentActor } from '../../auth/actor';
import { safeRandomUUID } from '../../crypto/uuid';
import { productsService } from '../productsService';
import { customersService } from '../customersService';
import { useProductsStore, useCustomersStore, useSalesStore } from '../../../stores';

const round2 = (n: number) => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;

/** Quantity already refunded per sale item index (from append-only sale_refunds history). */
async function refundedQtyByIndex(saleId: string, items: any[]): Promise<Map<number, number>> {
  const result = new Map<number, number>();
  items.forEach((_, idx) => result.set(idx, 0));
  const prior = await localQuery<any>(
    `SELECT items_json FROM sale_refunds WHERE sale_id = ? ORDER BY created_at ASC;`, [saleId]
  );
  const keyOf = (productId: any, variantId: any) => `${productId || ''}::${variantId || ''}`;
  const byKey = new Map<string, number[]>();
  items.forEach((it, idx) => {
    const key = keyOf(it.product_id, it.variant_id);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key)!.push(idx);
  });
  for (const row of prior) {
    let list: any[] = [];
    try { list = JSON.parse(row.items_json || '[]'); } catch {}
    if (!Array.isArray(list)) continue;
    for (const ret of list) {
      const qty = Math.abs(Number(ret?.qty ?? ret?.quantity) || 0);
      if (qty <= 0) continue;
      const rawIdx = Number(ret?.index);
      if (ret && ret.index !== undefined && Number.isInteger(rawIdx) && result.has(rawIdx)) {
        result.set(rawIdx, (result.get(rawIdx) || 0) + qty);
        continue;
      }
      const key = keyOf(ret?.productId ?? ret?.product_id, ret?.variantId ?? ret?.variant_id);
      const idx = byKey.get(key)?.[0];
      if (idx !== undefined) result.set(idx, (result.get(idx) || 0) + qty);
    }
  }
  return result;
}

export async function voidSale(
  saleId: string,
  reason = 'Cancelled by user',
  cashierName?: string,
  operationId?: string
): Promise<Product[]> {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const operation_id = operationId ?? newOperationId();
  const actor = getCurrentActor(cashierName);
  const actorName = actor.name;
  const actorId = actor.id;

  const saleRow = await localQueryOne<any>(`SELECT * FROM sales WHERE id = ?;`, [saleId]);
  if (!saleRow) throw new Error(`Sale ${saleId} not found.`);
  // Idempotent double-reversal guard: deleting twice reverses nothing and never errors.
  if (saleRow.status === 'deleted' || saleRow.deleted_at || saleRow.status === 'void') return [];

  const status = String(saleRow.status || '');
  const isDraft = status === 'pending' || status === 'draft' || Boolean(saleRow.notes?.includes('DRAFT_SALE'));
  const isRefunded = status === 'refunded';
  const isPartial = status === 'partially_refunded';
  const totalAmount = Number(saleRow.total_amount) || 0;
  const refundedAmount = Number(saleRow.refunded_amount) || 0;
  // Signed remaining obligation: positive for normal bills, negative for return-mode bills.
  const remainingAmount = isRefunded ? 0 : round2(totalAmount - refundedAmount);

  if (!isDraft && !isRefunded && !isPartial && status !== 'completed') {
    throw new Error(`Cannot delete sale in status "${status}".`);
  }

  const voidNotes = `${saleRow.notes ? saleRow.notes + ' | ' : ''}DELETED: ${reason}`;
  const ops: AtomicOp[] = [];
  const ledgerRecords: InventoryTxRecord[] = [];

  // Always: append-only void row + tombstone sale header + tamper-evident audit row.
  ops.push({
    table: 'sale_voids',
    op: 'insert',
    row: {
      id: safeRandomUUID(),
      sale_id: saleId,
      reason,
      voided_by: actorName,
      voided_by_id: actorId || null,
      device_id: saleRow.device_id || null,
    },
  });
  ops.push({
    table: 'sales',
    op: 'update',
    id: saleId,
    patch: { status: 'deleted', deleted_at: nowIso, notes: voidNotes },
  });
  ops.push(buildSaleAuditLogOp({
    saleId,
    invoiceNumber: saleRow.invoice_number,
    action: 'deleted',
    performedByName: actorName,
    performedById: actorId,
    note: isRefunded
      ? `Delete (already refunded; no reversal): ${reason}`
      : `Delete: ${reason}${isPartial ? ` (partial — reversing remaining ${remainingAmount})` : ''}`,
  }));

  if (isDraft || isRefunded) {
    // Nothing left to reverse: drafts never touched stock/balances; refunded bills already
    // restored stock and reversed money when the refund was committed.
    await atomicWrite(ops, { operation_id, action: 'void_sale' });
    useSalesStore.getState().deleteSale(saleId);
    return [];
  }

  const saleItems = await localQuery<any>(
    `SELECT * FROM sale_items WHERE sale_id = ? ORDER BY created_at ASC, id ASC;`, [saleId]
  );

  // 1. Stock reversal — full for completed, remaining unrefunded qty for partial refunds.
  const refundedByIndex = isPartial ? await refundedQtyByIndex(saleId, saleItems) : new Map<number, number>();
  const stockDelta = new Map<string, number>();
  for (let idx = 0; idx < saleItems.length; idx++) {
    const it = saleItems[idx];
    if (!it.product_id) continue;
    const rawQty = Number(it.quantity) || 0;
    if (rawQty === 0) continue;
    const remainingQty = isPartial
      ? Math.max(0, Math.abs(rawQty) - (refundedByIndex.get(idx) || 0))
      : Math.abs(rawQty);
    if (remainingQty <= 0) continue;
    // Signed reversal: normal sold qty (+) restores stock IN; return line (-) reverses OUT.
    const signedOriginal = rawQty < 0 ? -remainingQty : remainingQty;
    const prod = await localQueryOne<{ track_inventory: number; is_service: number }>(
      `SELECT track_inventory, is_service FROM products WHERE id = ?;`, [it.product_id]
    );
    if (!prod || Number(prod.track_inventory) === 0 || Number(prod.is_service) === 1) continue;
    const reversalQty = reverseSaleLedgerQuantity(signedOriginal);
    const rec: InventoryTxRecord = {
      id: safeRandomUUID(),
      productId: it.product_id,
      variantId: it.variant_id || undefined,
      type: reverseSaleLedgerType(signedOriginal, 'RETURN'),
      quantity: reversalQty,
      referenceType: 'SALE',
      referenceId: saleId,
      deviceId: saleRow.device_id || '',
      userId: actorName,
      actorId,
      notes: `Delete: ${saleRow.invoice_number} (${reason})`,
      createdAt: now,
    };
    ops.push(buildInventoryLedgerOp(rec));
    ledgerRecords.push(rec);
    stockDelta.set(it.product_id, (stockDelta.get(it.product_id) ?? 0) + reversalQty);
  }
  for (const [prodId, delta] of stockDelta) {
    const balRow = await localQueryOne<{ bal: number }>(
      `SELECT COALESCE(SUM(quantity), 0) as bal FROM inventory_ledger WHERE product_id = ?;`,
      [prodId]
    );
    const existingSum = balRow ? Number(balRow.bal) : 0;
    ops.push({ table: 'products', op: 'update', id: prodId, patch: { stock: existingSum + delta } });
  }

  // 2. Payment reversal — reverse the NET money still held per mode (existing sale rows +
  //    prior refund payouts netted). Append-only opposite rows; never delete or double-reverse.
  const netByMode = await localQuery<any>(
    `SELECT mode_code, SUM(amount) AS net FROM payments WHERE sale_id = ? GROUP BY mode_code;`,
    [saleId]
  );
  for (const row of netByMode) {
    const net = round2(Number(row.net) || 0);
    if (net === 0) continue;
    ops.push({
      table: 'payments',
      op: 'insert',
      row: {
        id: safeRandomUUID(),
        sale_id: saleId,
        mode_code: row.mode_code,
        amount: -net,
        reference: `delete ${saleRow.invoice_number}`,
        device_id: saleRow.device_id || null,
        user_id: actorName,
        actor_id: actorId || null,
      },
    });
  }

  // 3. Customer credit reversal — only the remaining unrefunded credit for partial sales.
  if (saleRow.customer_id && saleRow.payment_method === 'credit' && remainingAmount !== 0) {
    const cust = await localQueryOne<{ current_balance: number }>(
      `SELECT current_balance FROM customers WHERE id = ?;`,
      [saleRow.customer_id]
    );
    const curBal = cust ? Number(cust.current_balance) : 0;
    ops.push({
      table: 'customers', op: 'update', id: saleRow.customer_id,
      patch: { current_balance: round2(curBal - remainingAmount) },
    });
    ops.push({
      table: 'customer_ledger',
      op: 'insert',
      row: {
        customer_id: saleRow.customer_id,
        type: 'reversal',
        amount: -remainingAmount,
        sale_id: saleId,
        payment_mode: 'credit',
        notes: `Delete: ${saleRow.invoice_number}`,
        device_id: saleRow.device_id || null,
        user_id: actorName,
        actor_id: actorId || null,
      },
    });
  }

  await atomicWrite(ops, { operation_id, action: 'void_sale' });
  for (const rec of ledgerRecords) dispatchInventoryTxEvent(rec);

  // Reactive store refresh (0ms UI — Rule 2.10).
  const restoredProducts: Product[] = [];
  try {
    for (const prodId of stockDelta.keys()) {
      const freshProd = await productsService.getById(prodId);
      if (freshProd) {
        restoredProducts.push(freshProd);
        useProductsStore.getState().updateProduct(freshProd);
      }
    }
    if (saleRow.customer_id && saleRow.payment_method === 'credit' && remainingAmount !== 0) {
      const freshCust = await customersService.getById(saleRow.customer_id);
      if (freshCust) useCustomersStore.getState().updateCustomer(freshCust);
    }
    useSalesStore.getState().deleteSale(saleId);
  } catch (syncErr) {
    console.warn('[voidSale] store sync warning:', syncErr);
  }

  return restoredProducts;
}
