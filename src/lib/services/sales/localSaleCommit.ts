/**
 * Local Sale Commit — Supabase-only cloud-direct (Phase 3: Atomic Action Bundle).
 *
 * The ENTIRE sale is ONE atomic bundle (AGENTS.md §1.5): sale header + line items +
 * inventory OUT ledger + INITIAL baseline + products.stock cache + payments + (credit)
 * customer balance & ledger — all commit in a single local SQLite transaction and push to
 * the cloud as ONE idempotent `apply_bundle` RPC. A failure at any step saves NOTHING, so
 * stock can never be out of sync with the sale (§1.5.6).
 *
 * Stock truth = SUM(inventory_ledger) (Rule 7); products.stock is a fast cache recomputed
 * in-memory from the ledger deltas this sale adds. Append-only: sale_items, payments,
 * inventory_ledger, customer_ledger. No P2P, no Dexie.
 */

import { Sale } from '../../../types';
import { safeRandomUUID } from '../../crypto/uuid';
import { localQuery, localQueryOne, atomicWrite, newOperationId, type AtomicOp } from '../../../data';
import { getCurrentActor } from '../../auth/actor';
import {
  buildInventoryLedgerOp, dispatchInventoryTxEvent, type InventoryTxRecord,
} from '../inventory/inventoryLedgerRepository';
import { buildSaleAuditLogOp } from '../auditLogService';
import {
  parseSaleLineQuantity, assertValidSaleLineQuantity, newSaleLedgerQuantity, newSaleLedgerType,
  validateSplitPayments,
} from './saleSignUtils';

export async function commitLocalSale(
  saleInput: Omit<Sale, 'id'>,
  operationId?: string
): Promise<Sale> {
  const id = safeRandomUUID();
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const operation_id = operationId ?? newOperationId();
  const isDraft = saleInput.status === 'pending' || Boolean(saleInput.notes?.includes('DRAFT_SALE'));
  const currentActor = getCurrentActor();
  const actorName = saleInput.cashier?.trim() || currentActor.name;
  const actorId = (saleInput as any).createdById || currentActor.id;

  // Validation BEFORE any write — a malformed sale fails with zero partial state.
  const isSplit = saleInput.paymentMethod === 'split';
  if (isSplit) {
    validateSplitPayments(saleInput.splitPayments, saleInput.total);
  }
  if (saleInput.paymentMethod === 'credit' && !saleInput.customerId) {
    throw new Error('Credit sales require a selected customer.');
  }

  const sale: Sale = {
    ...saleInput,
    id,
    cashier: actorName,
    timestamp: new Date(now),
    receiptNumber: saleInput.invoiceNumber,
  } as Sale;

  const saleItems = (sale.items || []).map((rawItem) => {
    const item = rawItem as any;
    const prodId = item.product?.id || item.productId || item.id;
    const prodName = item.product?.name || item.name || item.productName || 'Item';
    const prodPrice = Number(item.product?.price ?? item.unitPrice ?? item.price ?? 0);
    const prodCost = Number(item.product?.cost ?? item.unitCost ?? item.cost ?? 0);
    const qty = parseSaleLineQuantity(item.quantity);
    const discount = Number(item.discount) || 0;
    const subtotal = Number(item.subtotal ?? (prodPrice * qty));
    const variantId = item.selectedVariantId || item.variantId || null;
    return {
      id: safeRandomUUID(),
      productId: prodId,
      variantId,
      name: prodName,
      quantity: qty,
      unitPrice: prodPrice,
      unitCost: prodCost,
      discount,
      totalPrice: subtotal,
      sku: item.product?.sku || item.sku || null,
      variantLabel: item.selectedVariantLabel || item.selectedVariant || item.variantLabel || null,
      imageUrl: item.product?.image || null,
    };
  });

  const totalExtra = (sale.extraCharges && sale.extraCharges.length > 0)
    ? sale.extraCharges.reduce((acc, c) => acc + (Number(c.amount) || 0), 0)
    : (Number(sale.deliveryFee) || 0);

  const ops: AtomicOp[] = [];
  const ledgerRecords: InventoryTxRecord[] = []; // for post-commit reactive events

  // 1. Sale header.
  ops.push({
    table: 'sales',
    op: 'insert',
    row: {
      id,
      invoice_number: sale.invoiceNumber,
      device_id: sale.deviceId || null,
      customer_id: sale.customerId || null,
      customer_name: sale.customerName || null,
      user_id: actorName,
      created_by_id: actorId || null,
      salesman_id: sale.salesmanId || null,
      salesman_name: sale.salesmanName || null,
      subtotal: sale.subtotal || 0,
      discount_amount: sale.discountAmount || 0,
      tax_amount: sale.taxAmount || 0,
      extra_charges: totalExtra,
      total_amount: sale.total || 0,
      tendered_amount: sale.receivedAmount ?? sale.total ?? 0,
      change_amount: sale.changeAmount ?? 0,
      payment_method: sale.paymentMethod || 'cash',
      status: sale.status || 'completed',
      refunded_amount: 0,
      sale_type: sale.saleType || 'retail',
      notes: sale.notes || null,
      sold_at: nowIso,
      channel: sale.channel || 'pos',
      order_type: sale.orderType || (sale.deliveryAddress ? 'delivery' : 'counter'),
      fulfillment_status: sale.fulfillmentStatus || (sale.status === 'pending' ? 'pending' : 'fulfilled'),
      payment_status: sale.paymentStatus || (sale.paymentMethod === 'credit' ? 'unpaid' : 'paid'),
      due_amount: sale.paymentMethod === 'credit' ? Number(sale.total) || 0 : 0,
      shipping_amount: sale.deliveryFee || 0,
      discount_code: sale.discountCode || null,
      customer_notes: sale.customerNotes || null,
      staff_notes: sale.staffNotes || null,
      courier_name: sale.courierName || null,
      tracking_number: sale.trackingNumber || null,
      tracking_url: sale.trackingUrl || null,
      shipping_address_json: sale.deliveryAddress
        ? JSON.stringify({
            address_line1: sale.deliveryAddress,
            latitude: sale.deliveryLocationLat ?? null,
            longitude: sale.deliveryLocationLng ?? null,
          })
        : null,
    },
  });

  // 2. Line items + inventory OUT ledger (append-only). Read current ledger state UP FRONT
  //    (before any write) and compute the new stock cache in-memory from the deltas.
  const stockDelta = new Map<string, number>();     // productId -> net qty change this sale
  const variantDelta = new Map<string, { productId: string; variantId: string; delta: number }>();
  const baselineByProduct = new Map<string, number>();
  const productMeta = new Map<string, { tracked: boolean; name: string }>();
  const loadMeta = async (productId: string, fallbackName: string) => {
    if (productMeta.has(productId)) return productMeta.get(productId)!;
    const p = await localQueryOne<{ track_inventory: number; is_service: number; name: string }>(
      `SELECT track_inventory, is_service, name FROM products WHERE id = ?;`, [productId]
    );
    const meta = {
      tracked: Boolean(p) && Number(p!.track_inventory) !== 0 && Number(p!.is_service) !== 1,
      name: p?.name || fallbackName,
    };
    productMeta.set(productId, meta);
    return meta;
  };

  for (const item of saleItems) {
    assertValidSaleLineQuantity(item.quantity, item.name);
    ops.push({
      table: 'sale_items',
      op: 'insert',
      row: {
        id: item.id,
        sale_id: id,
        product_id: item.productId || null,
        variant_id: item.variantId,
        name: item.name,
        quantity: item.quantity,
        unit_price: item.unitPrice,
        unit_cost: item.unitCost,
        discount: item.discount,
        total_price: item.totalPrice,
        sku: (item as { sku?: string | null }).sku || null,
        variant_label: (item as { variantLabel?: string | null }).variantLabel || null,
        image_url: (item as { imageUrl?: string | null }).imageUrl || null,
      },
    });

    if (!isDraft && item.productId) {
      const meta = await loadMeta(item.productId, item.name);
      if (!meta.tracked) continue; // services / non-inventory items never move stock

      // Seed an INITIAL baseline the first time a product is touched by the ledger so the
      // computed stock stays correct for products whose stock was set directly (e.g. import).
      if (!baselineByProduct.has(item.productId)) {
        const cntRow = await localQueryOne<{ cnt: number }>(
          `SELECT COUNT(*) as cnt FROM inventory_ledger WHERE product_id = ?;`,
          [item.productId]
        );
        if (!cntRow || Number(cntRow.cnt) === 0) {
          const prodRow = await localQueryOne<{ stock: number }>(
            `SELECT stock FROM products WHERE id = ?;`,
            [item.productId]
          );
          const baseline = prodRow ? Number(prodRow.stock) : 0;
          baselineByProduct.set(item.productId, baseline);
          if (baseline > 0) {
            const initRec: InventoryTxRecord = {
              id: safeRandomUUID(),
              productId: item.productId,
              variantId: item.variantId || undefined,
              type: 'INITIAL',
              quantity: baseline,
              referenceType: 'AUDIT',
              referenceId: item.productId,
              deviceId: sale.deviceId || '',
              userId: actorName,
              actorId,
              notes: 'Initial inventory baseline',
              createdAt: now - 1000,
            };
            ops.push(buildInventoryLedgerOp(initRec));
            ledgerRecords.push(initRec);
            stockDelta.set(item.productId, (stockDelta.get(item.productId) ?? 0) + baseline);
          }
        } else {
          baselineByProduct.set(item.productId, 0);
        }
      }

      // Signed stock movement: normal sale qty (+) -> negative OUT; return qty (-) -> positive RETURN.
      const ledgerQty = newSaleLedgerQuantity(item.quantity);
      const isReturnLine = item.quantity < 0;
      const outRec: InventoryTxRecord = {
        id: safeRandomUUID(),
        productId: item.productId,
        variantId: item.variantId || undefined,
        type: newSaleLedgerType(item.quantity),
        quantity: ledgerQty,
        referenceType: 'SALE',
        referenceId: id,
        deviceId: sale.deviceId || '',
        userId: actorName,
        actorId,
        notes: `${isReturnLine ? 'Return' : 'Sale'}: ${sale.invoiceNumber}`,
        createdAt: now,
      };
      ops.push(buildInventoryLedgerOp(outRec));
      ledgerRecords.push(outRec);
      stockDelta.set(item.productId, (stockDelta.get(item.productId) ?? 0) + ledgerQty);
      if (item.variantId) {
        const vkey = `${item.productId}|${item.variantId}`;
        const cur = variantDelta.get(vkey) || { productId: item.productId, variantId: item.variantId, delta: 0 };
        cur.delta += ledgerQty;
        variantDelta.set(vkey, cur);
      }
    }
  }

  // Recompute authoritative stock cache from ledger truth (existing sum + this sale's deltas).
  // Also enforce the no-negative-stock rule (same as checkout) at the service boundary.
  const allowNegativeRow = await localQueryOne<{ allow_negative_stock: number }>(
    `SELECT allow_negative_stock FROM store_settings LIMIT 1;`
  );
  const allowNegativeStock = Number(allowNegativeRow?.allow_negative_stock) === 1;
  for (const [prodId, delta] of stockDelta) {
    const balRow = await localQueryOne<{ bal: number }>(
      `SELECT COALESCE(SUM(quantity), 0) as bal FROM inventory_ledger WHERE product_id = ?;`,
      [prodId]
    );
    const existingSum = balRow ? Number(balRow.bal) : 0;
    const nextStock = existingSum + delta;
    if (!isDraft && !allowNegativeStock && nextStock < 0) {
      const name = productMeta.get(prodId)?.name || prodId;
      throw new Error(`Insufficient stock for "${name}" (available ${existingSum}).`);
    }
    ops.push({ table: 'products', op: 'update', id: prodId, patch: { stock: nextStock } });
  }

  // 2b. Variant-level stock cache + history (variant_data_json, product_variants, variant_stock_history).
  if (variantDelta.size > 0) {
    const variantProductIds = [...new Set([...variantDelta.values()].map(v => v.productId))];
    const variantRows = await localQuery<{ id: string; variant_data_json?: string | null }>(
      `SELECT id, variant_data_json FROM products WHERE id IN (${variantProductIds.map(() => '?').join(',')});`,
      variantProductIds
    );
    const variantRowById = new Map<string, { variant_data_json?: string | null }>(
      (variantRows || []).map((r) => [String(r.id), r])
    );
    const updatedVariantDataByProduct = new Map<string, Array<Record<string, unknown>>>();
    const variantBalanceByKey = new Map<string, number>();

    for (const v of variantDelta.values()) {
      const row = variantRowById.get(v.productId);
      let list: Array<Record<string, unknown>> = updatedVariantDataByProduct.get(v.productId) || [];
      if (!list.length) {
        try { list = row?.variant_data_json ? JSON.parse(String(row.variant_data_json)) : []; }
        catch { list = []; }
      }
      const idx = list.findIndex((vd) => String(vd?.id) === v.variantId);
      const pvRow = await localQueryOne<{ stock: number }>(
        `SELECT stock FROM product_variants WHERE id = ? AND product_id = ?;`,
        [v.variantId, v.productId]
      );
      const prevStock = idx >= 0 ? Number(list[idx].stock ?? pvRow?.stock ?? 0) : Number(pvRow?.stock ?? 0);
      const nextStock = prevStock + v.delta;
      if (!isDraft && !allowNegativeStock && nextStock < 0) {
        const vLabel = idx >= 0 ? String(list[idx].cardTitle || list[idx].option1 || v.variantId) : v.variantId;
        throw new Error(`Insufficient stock for variant "${vLabel}" (available ${Math.max(prevStock, 0)}).`);
      }
      variantBalanceByKey.set(`${v.productId}|${v.variantId}`, nextStock);
      if (idx >= 0) {
        list[idx] = { ...list[idx], stock: nextStock };
      }
      updatedVariantDataByProduct.set(v.productId, list);
    }

    for (const [productId, list] of updatedVariantDataByProduct) {
      ops.push({
        table: 'products', op: 'update', id: productId,
        patch: { variant_data_json: list.length > 0 ? JSON.stringify(list) : null },
      });
    }

    for (const v of variantDelta.values()) {
      const balance = variantBalanceByKey.get(`${v.productId}|${v.variantId}`) ?? 0;
      const pv = await localQueryOne<{ stock: number }>(
        `SELECT stock FROM product_variants WHERE id = ? AND product_id = ?;`,
        [v.variantId, v.productId]
      );
      if (pv) {
        ops.push({
          table: 'product_variants', op: 'update', id: v.variantId,
          patch: { stock: balance, updated_at: new Date(now).toISOString() },
        });
      }
      ops.push({
        table: 'variant_stock_history', op: 'insert',
        row: {
          id: safeRandomUUID(),
          operation_id: safeRandomUUID(),
          product_id: v.productId,
          variant_id: v.variantId,
          variant_label: saleItems.find((si) => si.variantId === v.variantId)?.variantLabel || null,
          change_qty: v.delta,
          type: v.delta < 0 ? 'sale' : 'return',
          reference_id: id,
          note: `Sale: ${sale.invoiceNumber}`,
          balance_after: balance,
          cashier_name: actorName,
          cashier_id: actorId || null,
          created_at: new Date(now).toISOString(),
        },
      });
    }
  }

  // 3. Payment record(s) (append-only). Per-mode totals derive from SUM(payments.amount).
  if (isSplit && sale.splitPayments && sale.splitPayments.length > 0) {
    for (const sp of sale.splitPayments) {
      ops.push({
        table: 'payments',
        op: 'insert',
        row: {
          sale_id: id,
          mode_code: sp.method,
          amount: sp.amount,
          reference: sp.reference || null,
          device_id: sale.deviceId || null,
          user_id: actorName,
          actor_id: actorId || null,
        },
      });
    }
  } else {
    const pm = sale.paymentMethod === 'split' ? 'cash' : (sale.paymentMethod || 'cash');
    ops.push({
      table: 'payments',
      op: 'insert',
      row: {
        sale_id: id,
        mode_code: pm,
        amount: sale.total || 0,
        reference: null,
        device_id: sale.deviceId || null,
        user_id: actorName,
        actor_id: actorId || null,
      },
    });
  }

  // 4. Credit sale -> customer balance (non-additive) + append-only ledger entry.
  if (sale.customerId && !isDraft && sale.paymentMethod === 'credit') {
    const custRow = await localQueryOne<{ current_balance: number }>(
      `SELECT current_balance FROM customers WHERE id = ?;`,
      [sale.customerId]
    );
    const currentBal = custRow ? Number(custRow.current_balance) : 0;
    const newBal = currentBal + (sale.total || 0);

    ops.push({ table: 'customers', op: 'update', id: sale.customerId, patch: { current_balance: newBal } });
    ops.push({
      table: 'customer_ledger',
      op: 'insert',
      row: {
        customer_id: sale.customerId,
        type: 'sale',
        amount: sale.total || 0,
        sale_id: id,
        payment_mode: 'credit',
        notes: `Sale: ${sale.invoiceNumber}`,
        device_id: sale.deviceId || null,
        user_id: actorName,
        actor_id: actorId || null,
      },
    });
  }

  // ── ONE atomic bundle: all-or-nothing (§1.5.3) ────────────────────────────────
  // 5. Tamper-evident sale audit row (append-only, inside the same bundle — §1.5.6).
  if (!isDraft) {
    ops.push(buildSaleAuditLogOp({
      saleId: id,
      invoiceNumber: sale.invoiceNumber,
      action: 'created',
      performedByName: actorName,
      performedById: actorId,
      note: `Sale ${sale.invoiceNumber} — total ${sale.total ?? 0}`,
    }));
  }

  await atomicWrite(ops, { operation_id, action: 'create_sale' });

  // Post-commit reactive events (0ms UI — Rule 2.10). Safe: the bundle already committed.
  for (const rec of ledgerRecords) dispatchInventoryTxEvent(rec);
  try { localStorage.setItem('pos_last_sale_event', String(now)); } catch {}

  return sale;
}
