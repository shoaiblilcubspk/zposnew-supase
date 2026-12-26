/**
 * Refund & Return Coordinator — Supabase-only cloud-direct (Phase 3: Atomic Action Bundle).
 * A return/refund is ONE atomic bundle (AGENTS.md §1.5): refund audit row + sale header
 * update + append-only stock RETURN ledger + products.stock cache + negative payment row +
 * customer credit reversal. A failure saves nothing (§1.5.6). Append-only ledgers
 * (inventory_ledger, payments, customer_ledger, sale_refunds); the sale header is a normal
 * UPDATE inside the same bundle. No P2P, no Dexie. Stock = ledger sum (Rule 7).
 *
 * Integrity guarantees:
 *  - Only completed / partially_refunded sales can be refunded (void/deleted/pending blocked).
 *  - Each line item can never be refunded beyond its purchased quantity (prior refunds are
 *    derived from the append-only sale_refunds history).
 *  - Refund amounts are ALWAYS computed from the immutable sale items (never trusted from UI).
 *  - Untracked / service products never create inventory ledger rows.
 */

import { RefundRequest } from '../../../types';
import { localQuery, localQueryOne, atomicWrite, newOperationId, type AtomicOp } from '../../../data';
import {
  buildInventoryLedgerOp, dispatchInventoryTxEvent, type InventoryTxRecord,
} from '../inventory/inventoryLedgerRepository';
import { buildSaleAuditLogOp } from '../auditLogService';
import { safeRandomUUID } from '../../crypto/uuid';
import { getCurrentActor } from '../../auth/actor';

interface LineAmounts {
  qty: number;
  subtotal: number;
  lineTotal: number;
}

function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

/** Per-unit and per-line refund value for a sale item, honoring bill discount + tax. */
function lineRefundValue(saleRow: any, item: any): { unitValue: number; itemQty: number } {
  const itemQty = Math.abs(Number(item.quantity) || 0) || 1;
  const itemSub = Number(item.total_price) || 0;
  const saleSub = Number(saleRow.subtotal) || 0;
  const disc = Number(saleRow.discount_amount) || 0;
  const discRate = saleSub > 0 ? Math.min(1, Math.max(0, disc / saleSub)) : 0;
  const netSale = Number(saleRow.total_amount) || 0;
  const tax = Number(saleRow.tax_amount) || 0;
  const taxableBase = netSale - tax;
  const billRatio = saleSub > 0 && taxableBase > 0 ? taxableBase / saleSub : (1 - discRate);
  const safeRatio = billRatio > 0 ? billRatio : Math.max(0, 1 - discRate);
  return { unitValue: (itemSub / itemQty) * safeRatio, itemQty };
}

/** Quantity already refunded per sale-item (matched by index, falling back to product+variant). */
async function priorRefundedQty(saleId: string, items: any[]): Promise<Map<number, number>> {
  const prior = await localQuery<any>(
    `SELECT items_json FROM sale_refunds WHERE sale_id = ? ORDER BY created_at ASC;`, [saleId]
  );
  const byIndex = new Map<number, number>();
  const byKey = new Map<string, Map<number, number>>();
  const keyOf = (productId: any, variantId: any) => `${productId || ''}::${variantId || ''}`;

  items.forEach((it, idx) => {
    byIndex.set(idx, 0);
    const k = keyOf(it.product_id, it.variant_id);
    if (!byKey.has(k)) byKey.set(k, new Map());
    byKey.get(k)!.set(idx, 0);
  });

  for (const row of prior) {
    let list: any[] = [];
    try { list = JSON.parse(row.items_json || '[]'); } catch {}
    if (!Array.isArray(list)) continue;
    for (const ret of list) {
      const qty = Math.abs(Number(ret?.qty ?? ret?.quantity) || 0);
      if (qty <= 0) continue;
      if (Number.isInteger(ret?.index) && byIndex.has(Number(ret.index))) {
        byIndex.set(Number(ret.index), (byIndex.get(Number(ret.index)) || 0) + qty);
        continue;
      }
      const map = byKey.get(keyOf(ret?.productId ?? ret?.product_id, ret?.variantId ?? ret?.variant_id));
      if (map) {
        for (const idx of map.keys()) {
          byIndex.set(idx, (byIndex.get(idx) || 0) + qty);
          break; // legacy rows lacked index — attribute to first matching line
        }
      }
    }
  }
  return byIndex;
}

export function calculateRefundAmount(sale: any, items: Array<{ index: number; qty: number }>): number {
  if (!items?.length) return 0;
  let total = 0;
  for (const req of items) {
    const item = sale.items?.[req.index];
    if (!item) continue;
    const qty = Math.abs(Number(req.qty) || 0);
    if (!qty) continue;
    const { unitValue } = lineRefundValue(
      {
        subtotal: sale.subtotal,
        discount_amount: sale.billDiscountAmount ?? sale.discountAmount,
        total_amount: sale.total,
        tax_amount: sale.taxAmount,
      },
      { total_price: item.total_price ?? item.subtotal, quantity: item.quantity }
    );
    total += unitValue * qty;
  }
  return round2(total);
}

export async function processSaleRefund(
  saleId: string,
  request?: RefundRequest,
  cashierName?: string,
  operationId?: string
): Promise<boolean> {
  const now = Date.now();
  const operation_id = operationId ?? newOperationId();
  const actor = getCurrentActor(cashierName);
  const actorName = actor.name;
  const actorId = actor.id;

  const saleRow = await localQueryOne<any>(`SELECT * FROM sales WHERE id = ?;`, [saleId]);
  if (!saleRow) throw new Error(`Sale ${saleId} not found.`);

  const status = String(saleRow.status || '');
  if (status === 'refunded') {
    console.warn(`[processSaleRefund] Sale ${saleId} is already fully refunded.`);
    return true;
  }
  if (status === 'void' || status === 'deleted' || status === 'pending' || status === 'draft') {
    throw new Error(`Cannot refund a ${status} sale.`);
  }
  if (status !== 'completed' && status !== 'partially_refunded') {
    throw new Error(`Cannot refund sale in status "${status}".`);
  }
  // A return receipt (negative total) is already a reversal of a sale; void it if it must
  // be reversed, never run the positive-sale refund payout flow on it.
  if ((Number(saleRow.total_amount) || 0) < 0) {
    throw new Error('Cannot refund a return receipt.');
  }

  const saleItems = await localQuery<any>(
    `SELECT * FROM sale_items WHERE sale_id = ? ORDER BY created_at ASC, id ASC;`, [saleId]
  );
  if (saleItems.length === 0) throw new Error('Sale has no items to refund.');

  const priorQty = await priorRefundedQty(saleId, saleItems);
  const remainingQty = (idx: number) => Math.max(0, (Number(saleItems[idx]?.quantity) || 0) - (priorQty.get(idx) || 0));
  const isFullRefund = !request || request.type === 'full';

  const returnList: Array<{
    index: number; productId: string | null; variantId?: string; qty: number; refundPrice: number;
  }> = [];
  let calculatedAmount = 0;

  if (isFullRefund) {
    saleItems.forEach((item, idx) => {
      const qty = remainingQty(idx);
      if (qty <= 0) return;
      const { unitValue } = lineRefundValue(saleRow, item);
      const lineAmount = round2(unitValue * qty);
      returnList.push({
        index: idx,
        productId: item.product_id || null,
        variantId: item.variant_id || undefined,
        qty,
        refundPrice: lineAmount,
      });
      calculatedAmount += lineAmount;
    });
    const remainingSale = round2((Number(saleRow.total_amount) || 0) - (Number(saleRow.refunded_amount) || 0));
    calculatedAmount = Math.min(round2(calculatedAmount), Math.max(0, remainingSale));
    if (calculatedAmount <= 0) calculatedAmount = Math.max(0, remainingSale);
  } else {
    if (!request || !Array.isArray(request.items) || request.items.length === 0) {
      throw new Error('Partial refund requires at least one item.');
    }
    const seen = new Map<number, number>();
    for (const req of request.items) {
      const idx = Number(req.index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= saleItems.length) {
        throw new Error(`Invalid refund item index: ${req.index}`);
      }
      const item = saleItems[idx];
      if (req.productId && item.product_id && String(req.productId) !== String(item.product_id)) {
        throw new Error('Refund item does not match the original sale line.');
      }
      const qty = Math.abs(Number(req.qty) || 0);
      if (!Number.isFinite(qty) || qty <= 0) throw new Error('Refund quantity must be positive.');
      const alreadyRequested = seen.get(idx) || 0;
      if (alreadyRequested + qty > remainingQty(idx) + 1e-9) {
        throw new Error(`Cannot refund ${alreadyRequested + qty} of "${item.name}" — only ${remainingQty(idx)} remaining.`);
      }
      seen.set(idx, alreadyRequested + qty);
      const { unitValue } = lineRefundValue(saleRow, item);
      const lineAmount = round2(unitValue * qty);
      returnList.push({
        index: idx,
        productId: item.product_id || null,
        variantId: item.variant_id || undefined,
        qty,
        refundPrice: lineAmount,
      });
      calculatedAmount += lineAmount;
    }
  }
  if (returnList.length === 0) return true;

  const maxRefundable = Math.max(0, round2((Number(saleRow.total_amount) || 0) - (Number(saleRow.refunded_amount) || 0)));
  const refundToApply = Math.min(round2(calculatedAmount), maxRefundable);
  if (refundToApply <= 0) return true;

  const currentRefunded = Number(saleRow.refunded_amount) || 0;
  const newRefundedTotal = round2(currentRefunded + refundToApply);
  const newStatus = newRefundedTotal >= round2(Number(saleRow.total_amount) || 0) - 0.005
    ? 'refunded'
    : 'partially_refunded';

  const ops: AtomicOp[] = [];
  const ledgerRecords: InventoryTxRecord[] = [];

  // 0. Refund audit row (append-only).
  ops.push({
    table: 'sale_refunds',
    op: 'insert',
    row: {
      id: safeRandomUUID(),
      sale_id: saleId,
      amount: refundToApply,
      reason: request?.reason || null,
      refunded_by: actorName,
      refunded_by_id: actorId || null,
      device_id: saleRow.device_id || null,
      items_json: JSON.stringify(returnList),
    },
  });

  // 1. Sale header update.
  ops.push({
    table: 'sales', op: 'update', id: saleId,
    patch: { refunded_amount: newRefundedTotal, status: newStatus },
  });

  // 2. Restore inventory ONLY for tracked, non-service products.
  const stockDelta = new Map<string, number>();
  const touchedProducts = new Set<string>();
  for (const ret of returnList) {
    if (!ret.productId || ret.qty <= 0) continue;
    touchedProducts.add(ret.productId);
    const prod = await localQueryOne<{ track_inventory: number; is_service: number }>(
      `SELECT track_inventory, is_service FROM products WHERE id = ?;`, [ret.productId]
    );
    if (!prod || Number(prod.track_inventory) === 0 || Number(prod.is_service) === 1) continue;
    const rec: InventoryTxRecord = {
      id: safeRandomUUID(),
      productId: ret.productId,
      variantId: ret.variantId,
      type: 'RETURN',
      quantity: ret.qty,
      referenceType: 'RETURN',
      referenceId: saleId,
      deviceId: saleRow.device_id || '',
      userId: actorName,
      actorId,
      notes: `Return: ${saleRow.invoice_number}`,
      createdAt: now,
    };
    ops.push(buildInventoryLedgerOp(rec));
    ledgerRecords.push(rec);
    stockDelta.set(ret.productId, (stockDelta.get(ret.productId) ?? 0) + ret.qty);
  }
  for (const [prodId, delta] of stockDelta) {
    const balRow = await localQueryOne<{ bal: number }>(
      `SELECT COALESCE(SUM(quantity), 0) as bal FROM inventory_ledger WHERE product_id = ?;`, [prodId]
    );
    const existingSum = balRow ? Number(balRow.bal) : 0;
    ops.push({ table: 'products', op: 'update', id: prodId, patch: { stock: existingSum + delta } });
  }

  // 3. Payment reversal (append-only negative rows). Use the chosen refund wallet, or for a
  //    split sale without a chosen wallet reverse proportionally across the original tenders.
  const refundMethod = request?.method ? String(request.method) : '';
  const origPayments = await localQuery<any>(
    `SELECT mode_code, SUM(amount) AS total FROM payments WHERE sale_id = ? AND amount > 0 GROUP BY mode_code;`,
    [saleId]
  );
  if (refundMethod) {
    ops.push({
      table: 'payments', op: 'insert',
      row: {
        id: safeRandomUUID(),
        sale_id: saleId,
        mode_code: refundMethod,
        amount: -refundToApply,
        reference: `Refund payout (${saleRow.invoice_number})`,
        device_id: saleRow.device_id || null,
        user_id: actorName,
        actor_id: actorId || null,
      },
    });
  } else if (saleRow.payment_method === 'split' && origPayments.length > 0) {
    const ratio = (Number(saleRow.total_amount) || 0) > 0
      ? refundToApply / (Number(saleRow.total_amount) || 1)
      : 1;
    let allocated = 0;
    origPayments.forEach((p: any, i: number) => {
      const isLast = i === origPayments.length - 1;
      const share = isLast ? round2(refundToApply - allocated) : round2((Number(p.total) || 0) * ratio);
      allocated = round2(allocated + share);
      if (share === 0) return;
      ops.push({
        table: 'payments', op: 'insert',
        row: {
          id: safeRandomUUID(),
          sale_id: saleId,
          mode_code: p.mode_code,
          amount: -Math.abs(share),
          reference: `Refund payout (${saleRow.invoice_number})`,
          device_id: saleRow.device_id || null,
          user_id: actorName,
          actor_id: actorId || null,
        },
      });
    });
  } else {
    ops.push({
      table: 'payments', op: 'insert',
      row: {
        id: safeRandomUUID(),
        sale_id: saleId,
        mode_code: saleRow.payment_method || 'cash',
        amount: -refundToApply,
        reference: `Refund payout (${saleRow.invoice_number})`,
        device_id: saleRow.device_id || null,
        user_id: actorName,
        actor_id: actorId || null,
      },
    });
  }

  // 4. Customer credit reversal (ONLY for credit sales with a linked customer).
  if (saleRow.customer_id && saleRow.payment_method === 'credit') {
    const cust = await localQueryOne<{ current_balance: number }>(
      `SELECT current_balance FROM customers WHERE id = ?;`, [saleRow.customer_id]
    );
    const curBal = cust ? Number(cust.current_balance) : 0;
    ops.push({
      table: 'customers', op: 'update', id: saleRow.customer_id,
      patch: { current_balance: round2(curBal - refundToApply) },
    });
    ops.push({
      table: 'customer_ledger', op: 'insert',
      row: {
        customer_id: saleRow.customer_id,
        type: 'reversal',
        amount: -refundToApply,
        sale_id: saleId,
        payment_mode: 'credit',
        notes: `Refund: ${saleRow.invoice_number}`,
        device_id: saleRow.device_id || null,
        user_id: actorName,
        actor_id: actorId || null,
      },
    });
  }

  // ── ONE atomic bundle ─────────────────────────────────────────────────────────
  ops.push(buildSaleAuditLogOp({
    saleId,
    invoiceNumber: saleRow.invoice_number,
    action: newStatus === 'refunded' ? 'refunded' : 'partially_refunded',
    performedByName: actorName,
    performedById: actorId,
    note: `Refund ${refundToApply}${request?.reason ? ' — ' + request.reason : ''}`,
  }));
  await atomicWrite(ops, { operation_id, action: 'refund_sale' });
  for (const rec of ledgerRecords) dispatchInventoryTxEvent(rec);

  // Reactive store refresh (0ms UI — Rule 2.10).
  try {
    const { useProductsStore, useCustomersStore } = await import('../../../stores');
    const { getProductById } = await import('../catalog/productRepository');
    for (const prodId of touchedProducts) {
      const fresh = await getProductById(prodId);
      if (fresh) useProductsStore.getState().updateProduct(fresh);
    }
    if (saleRow.customer_id && saleRow.payment_method === 'credit') {
      const { customersService } = await import('../customersService');
      const freshCust = await customersService.getById(saleRow.customer_id);
      if (freshCust) useCustomersStore.getState().updateCustomer(freshCust);
    }
  } catch (e) {
    console.warn('[processSaleRefund] store refresh warning:', e);
  }

  return true;
}
