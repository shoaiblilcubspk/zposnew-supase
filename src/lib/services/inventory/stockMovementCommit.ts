/**
 * Stock Movement Commit — Supabase-only cloud-direct (Phase 3: Atomic Action Bundle).
 * A stock movement (or a batch stock-in of many items) is ONE atomic bundle
 * (AGENTS.md §1.5): products.stock cache (+cost) + append-only inventory_ledger rows +
 * purchase_records log + optional supplier balance/payment. A failure saves nothing —
 * stock, purchase history, and supplier balance stay consistent.
 * Stock truth = SUM(inventory_ledger.quantity) (Rule 7); products.stock is a fast cache.
 */

import { localQueryOne, atomicWrite, newOperationId, type AtomicOp } from '../../../data';
import { safeRandomUUID } from '../../crypto/uuid';
import { getCurrentActor } from '../../auth/actor';
import { buildInventoryLedgerOp, buildVariantBaselineIfMissing, dispatchInventoryTxEvent, type InventoryTxRecord } from './inventoryLedgerRepository';
import { PurchaseRecord } from '../../../types';

export interface StockMovementInput {
  productId: string;
  productName?: string;
  sku?: string;
  variantId?: string;
  variantLabel?: string;
  quantity: number;
  costPrice?: number;
  type?: 'Stock IN' | 'Adjustment' | 'Damage' | 'AUDIT' | 'Restock';
  supplier?: string;
  supplierId?: string;
  notes?: string;
  userId?: string;
  date?: Date;
  recordAsSupplierBill?: boolean;
  operationId?: string;
  retailPrice?: number;
  /** Reset an infinite-baseline product to start tracking at this stock-in. */
  resetTrackInventory?: boolean;
  resetBaselineQty?: number;
}

export interface SupplierPaymentAdjustment {
  supplierId: string;
  amount: number;
  paymentMode?: string;
  note?: string;
  userId?: string;
}

async function addInputOps(
  input: StockMovementInput,
  ops: AtomicOp[],
  ledgerRecords: InventoryTxRecord[],
  supplierDelta: Map<string, number>,
  now: number
): Promise<{ record: PurchaseRecord; ledgerRec: InventoryTxRecord }> {
  const actor = getCurrentActor(input.userId);
  const userId = actor.name;
  const actorId = actor.id;
  const id = safeRandomUUID();
  const delta = Number(input.quantity) || 0;
  const cost = Number(input.costPrice) || 0;
  const movementType = delta >= 0 ? 'INVENTORY_IN' : 'INVENTORY_OUT';

  // 1. Authoritative stock = SUM(inventory_ledger.quantity) (Rule 7), never the cache.
  //    If a legacy product has no ledger rows yet, seed an INITIAL baseline in the SAME
  //    bundle from its cached stock so the derived balance stays correct.
  const prodRow = await localQueryOne<{ stock: number; track_inventory: number }>(
    `SELECT stock, track_inventory FROM products WHERE id = ?;`,
    [input.productId]
  );
  if (!prodRow) throw new Error(`Product ${input.productId} not found for stock movement.`);
  const cachedStock = Number(prodRow.stock) || 0;
  const ledgerAgg = await localQueryOne<{ bal: number; cnt: number }>(
    `SELECT COALESCE(SUM(quantity), 0) AS bal, COUNT(*) AS cnt FROM inventory_ledger WHERE product_id = ?;`,
    [input.productId]
  );
  const hasLedger = (ledgerAgg?.cnt ?? 0) > 0;
  const ledgerBal = hasLedger ? (Number(ledgerAgg?.bal) || 0) : 0;
  let resultingBalance: number;
  const productPatch: Record<string, any> = {};

  if (input.resetTrackInventory) {
    // Infinite-baseline reset: fresh tracking starts at the added qty. If the product somehow
    // already had ledger rows, cancel them with an append-only ADJUSTMENT in the same bundle.
    if (hasLedger && ledgerBal !== 0) {
      ops.push(buildInventoryLedgerOp({
        id: safeRandomUUID(),
        productId: input.productId,
        variantId: input.variantId,
        type: 'ADJUSTMENT',
        quantity: -ledgerBal,
        balanceAfter: 0,
        referenceType: 'ADJUSTMENT',
        referenceId: 'RESET_INFINITE',
        deviceId: '',
        userId,
        actorId,
        notes: 'System: Reset infinite baseline to start tracking',
        createdAt: now - 1,
      }));
    }
    resultingBalance = delta;
    productPatch.track_inventory = 1;
  } else {
    const ledgerBase = hasLedger ? ledgerBal : cachedStock;
    if (!hasLedger && cachedStock !== 0) {
      const baselineRec: InventoryTxRecord = {
        id: safeRandomUUID(),
        productId: input.productId,
        variantId: input.variantId,
        type: 'INITIAL',
        quantity: cachedStock,
        balanceAfter: cachedStock,
        referenceType: 'AUDIT',
        referenceId: input.productId,
        deviceId: '',
        userId,
        actorId,
        notes: 'Initial inventory baseline (ledger seed)',
        createdAt: now - 1,
      };
      ops.push(buildInventoryLedgerOp(baselineRec));
    }
    resultingBalance = ledgerBase + delta;
  }

  // 2. Update product stock cache (+ cost price when supplied, + tracking reset flag).
  productPatch.stock = resultingBalance;
  if (cost > 0) productPatch.cost_price = cost;
  if (input.variantId) {
    const vRow = await localQueryOne<{ stock: number }>(
      `SELECT stock FROM product_variants WHERE id = ? AND product_id = ?;`, [input.variantId, input.productId]
    );
    const prodVarRow = await localQueryOne<{ variant_data_json: string | null }>(
      `SELECT variant_data_json FROM products WHERE id = ?;`, [input.productId]
    );
    let vData: Array<Record<string, unknown>> = [];
    try { if (prodVarRow?.variant_data_json) vData = JSON.parse(prodVarRow.variant_data_json); } catch {}
    const vEntry = vData.find((v) => String(v.id) === input.variantId);
    const currentVStock = Number(vRow?.stock ?? vEntry?.stock ?? 0) || 0;
    const newVStock = currentVStock + delta;
    const vBase = await buildVariantBaselineIfMissing({
      productId: input.productId, variantId: input.variantId, variantStock: currentVStock,
      userId, actorId, createdAt: now - 1,
    });
    if (vBase.op) {
      ops.push(vBase.op);
      productPatch.stock = (Number(productPatch.stock) || 0) + vBase.qty;
    }
    if (vRow) ops.push({ table: 'product_variants', op: 'update', id: input.variantId, patch: { stock: newVStock } });
    const updatedVData = vData.map((v) => String(v.id) === input.variantId ? { ...v, stock: newVStock } : v);
    if (prodVarRow) productPatch.variant_data_json = updatedVData.length > 0 ? JSON.stringify(updatedVData) : prodVarRow.variant_data_json;
  }
  ops.push({ table: 'products', op: 'update', id: input.productId, patch: productPatch });

  // 3. Append-only ledger row (Rule 7).
  const refType = input.type === 'Adjustment' || input.type === 'Damage'
    ? 'ADJUSTMENT'
    : (input.type === 'AUDIT' ? 'AUDIT' : 'PURCHASE');
  const ledgerRec: InventoryTxRecord = {
    id: safeRandomUUID(),
    productId: input.productId,
    variantId: input.variantId,
    type: movementType,
    quantity: delta,
    balanceAfter: resultingBalance,
    referenceType: refType,
    referenceId: id,
    deviceId: '',
    userId,
    actorId,
    notes: input.notes,
    createdAt: now,
  };
  ops.push(buildInventoryLedgerOp(ledgerRec));
  ledgerRecords.push(ledgerRec);

  // 4. Purchase-history log row.
  ops.push({
    table: 'purchase_records', op: 'insert',
    row: {
      id,
      type: input.type || 'Stock IN',
      product_id: input.productId || null,
      product_name: input.productName || 'Product',
      sku: input.sku || null,
      variant_id: input.variantId || null,
      variant_label: input.variantLabel || null,
      quantity: delta,
      cost_price: cost,
      retail_price: Number.isFinite(Number(input.retailPrice)) ? Number(input.retailPrice) : 0,
      total_amount: delta * cost,
      supplier: input.supplier || 'Direct',
      supplier_id: input.supplierId || null,
      added_by: userId,
      actor_id: actorId,
      notes: input.notes || null,
      purchased_at: (input.date || new Date(now)).toISOString(),
    },
  });

  // 5. Supplier balance deltas are accumulated and applied ONCE per supplier in the bundle.
  if (input.recordAsSupplierBill && input.supplierId) {
    supplierDelta.set(input.supplierId, (supplierDelta.get(input.supplierId) || 0) + delta * cost);
  }

  return {
    ledgerRec,
    record: {
      id,
      productId: input.productId,
      productName: input.productName || 'Product',
      sku: input.sku || '',
      variantId: input.variantId,
      variantLabel: input.variantLabel,
      quantity: delta,
      costPrice: cost,
      totalAmount: delta * cost,
      type: input.type || 'Stock IN',
      supplier: input.supplier || 'Direct',
      date: input.date || new Date(now),
      addedBy: userId,
      notes: input.notes || '',
      createdAt: new Date(now),
    },
  };
}

/** Commit MANY stock movements as ONE atomic bundle (batch stock-in / PO admit). */
export async function commitStockMovements(
  inputs: StockMovementInput[],
  opts?: {
    operationId?: string;
    action?: string;
    supplierPayments?: SupplierPaymentAdjustment[];
  }
): Promise<PurchaseRecord[]> {
  if (!inputs || inputs.length === 0) return [];
  const now = Date.now();
  const ops: AtomicOp[] = [];
  const ledgerRecords: InventoryTxRecord[] = [];
  const supplierDelta = new Map<string, number>();
  const records: PurchaseRecord[] = [];

  for (const input of inputs) {
    if (!input || !input.productId) continue;
    const qty = Number(input.quantity);
    if (!Number.isFinite(qty) || qty === 0) {
      throw new Error(`Stock movement quantity must be a non-zero number (got ${input.quantity}).`);
    }
    if (Number(input.costPrice || 0) < 0) throw new Error('Cost price cannot be negative.');
    const res = await addInputOps(input, ops, ledgerRecords, supplierDelta, now);
    records.push(res.record);
  }

  // Optional supplier payments (paid amount on the batch) — same bundle, reduces payable and
  // records the cash outflow append-only. Sequential allocation across suppliers; never pays
  // more than the bill total for that supplier. ONE supplier balance update is emitted per
  // supplier (bill delta - paid) so the cache can never be double-applied.
  const paidBySupplier = new Map<string, number>();
  const payments = opts?.supplierPayments || [];
  for (const p of payments) {
    const amt = Number(p.amount) || 0;
    if (!Number.isFinite(amt) || amt <= 0 || !p.supplierId) continue;
    const billAmt = supplierDelta.get(p.supplierId) || 0;
    const alreadyPaid = paidBySupplier.get(p.supplierId) || 0;
    const apply = Math.min(amt, Math.max(0, billAmt - alreadyPaid));
    if (apply <= 0) continue;
    paidBySupplier.set(p.supplierId, alreadyPaid + apply);
    const payActor = getCurrentActor(p.userId);
    ops.push({
      table: 'payments', op: 'insert',
      row: {
        id: safeRandomUUID(),
        sale_id: null,
        mode_code: p.paymentMode || 'cash',
        amount: -apply,
        reference: `Supplier Payment: ${p.supplierId}`,
        user_id: payActor.name,
        actor_id: payActor.id,
      },
    });
  }

  // Emit ONE supplier balance delta (bill amount - paid amount) per supplier.
  const supplierIds = new Set<string>([...supplierDelta.keys(), ...paidBySupplier.keys()]);
  for (const supplierId of supplierIds) {
    const netDelta = (supplierDelta.get(supplierId) || 0) - (paidBySupplier.get(supplierId) || 0);
    if (!netDelta) continue;
    const sup = await localQueryOne<{ balance: number }>(
      `SELECT balance FROM suppliers WHERE id = ?;`, [supplierId]
    );
    const next = (sup ? Number(sup.balance) || 0 : 0) + netDelta;
    ops.push({ table: 'suppliers', op: 'update', id: supplierId, patch: { balance: next } });
  }

  if (ops.length === 0) return records;
  await atomicWrite(ops, {
    operation_id: opts?.operationId ?? newOperationId(),
    action: opts?.action || 'stock_adjust',
  });
  for (const rec of ledgerRecords) dispatchInventoryTxEvent(rec);
  return records;
}

export async function commitStockMovement(input: StockMovementInput): Promise<PurchaseRecord> {
  const records = await commitStockMovements([input], {
    operationId: input.operationId,
    action: 'stock_adjust',
  });
  return records[0];
}
