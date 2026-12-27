/**
 * Sales Repository — Supabase-only cloud-direct (Phase 10i).
 * Authoritative sales reads from the local mirror (snake_case). No P2P, no Dexie.
 * Maps mirror rows to the camelCase `Sale`/`CartItem` domain types at this boundary.
 */

import { localQuery, localQueryOne } from '../../../data';
import { Sale, CartItem } from '../../../types';

export function mapSqliteSale(row: any, items: CartItem[] = [], splitPayments?: any[]): Sale {
  let finalSplit = splitPayments;
  if (!finalSplit && row.split_payments) {
    try {
      finalSplit = typeof row.split_payments === 'string' ? JSON.parse(row.split_payments) : row.split_payments;
    } catch {}
  }

  const invoiceNum = row.invoice_number;
  const editedFromInv = row.edited_from_invoice || (row.notes?.match(/EDITED FROM INV #([A-Za-z0-9-_]+)/i)?.[1] || undefined);
  const extraVal = Number(row.extra_charges) || Number(row.delivery_fee) || 0;
  const extraList = extraVal > 0 ? [{ name: 'Delivery Charges (DC)', amount: extraVal }] : undefined;

  return {
    id: row.id,
    invoiceNumber: invoiceNum,
    deviceId: row.device_id,
    customerId: row.customer_id || undefined,
    customerName: row.customer_name || undefined,
    cashier: row.user_id,
    salesmanId: row.salesman_id || undefined,
    salesmanName: row.salesman_name || undefined,
    subtotal: Number(row.subtotal) || 0,
    discountAmount: Number(row.discount_amount) || 0,
    taxAmount: Number(row.tax_amount) || 0,
    total: Number(row.total_amount) || 0,
    receivedAmount: Number(row.tendered_amount) || 0,
    changeAmount: Number(row.change_amount) || 0,
    paymentMethod: (row.payment_method || 'cash') as any,
    status: (row.status || 'completed') as any,
    saleType: (row.sale_type || undefined) as any,
    refundedAmount: Number(row.refunded_amount) || 0,
    notes: row.notes || undefined,
    editedFromInvoice: editedFromInv,
    // Cloud-direct schema uses ISO `sold_at` (server clock), not an epoch `timestamp`.
    timestamp: row.sold_at ? new Date(row.sold_at) : (row.created_at ? new Date(row.created_at) : new Date()),
    receiptNumber: invoiceNum,
    items,
    extraCharges: extraList,
    deliveryFee: extraVal > 0 ? extraVal : undefined,
    splitPayments: finalSplit && finalSplit.length > 0 ? finalSplit : undefined,
    channel: row.channel || 'pos',
    orderType: row.order_type || undefined,
    fulfillmentStatus: row.fulfillment_status || undefined,
    paymentStatus: row.payment_status || undefined,
    courierName: row.courier_name || undefined,
    trackingNumber: row.tracking_number || undefined,
    trackingUrl: row.tracking_url || undefined,
    staffNotes: row.staff_notes || undefined,
    customerNotes: row.customer_notes || undefined,
    discountCode: row.discount_code || undefined,
    deliveryAddress: (() => {
      const a = row.shipping_address_json;
      if (!a) return undefined;
      try {
        const parsed = typeof a === 'string' ? JSON.parse(a) : a;
        return parsed?.address_line1 || undefined;
      } catch { return undefined; }
    })(),
    deliveryLocationLat: (() => {
      const a = row.shipping_address_json;
      if (!a) return undefined;
      try {
        const parsed = typeof a === 'string' ? JSON.parse(a) : a;
        return parsed?.latitude ?? undefined;
      } catch { return undefined; }
    })(),
    deliveryLocationLng: (() => {
      const a = row.shipping_address_json;
      if (!a) return undefined;
      try {
        const parsed = typeof a === 'string' ? JSON.parse(a) : a;
        return parsed?.longitude ?? undefined;
      } catch { return undefined; }
    })(),
  };
}

function mapItemRow(r: any): CartItem {
  return {
    product: {
      id: r.product_id,
      name: r.name,
      price: Number(r.unit_price) || 0,
      cost: Number(r.unit_cost) || 0,
      stock: 0,
      minStock: 0,
      category: r.product_category || '',
      image: r.product_image || undefined,
      description: '',
      taxable: true,
      active: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    quantity: Number(r.quantity) || 1,
    discount: Number(r.discount) || 0,
    discountType: 'fixed',
    subtotal: Number(r.total_price) || 0,
    selectedVariantId: r.variant_id || undefined,
    selectedVariantLabel: r.variant_label || undefined,
    selectedVariant: r.variant_label || undefined,
    refundedQuantity: 0,
  };
}

const ITEM_SELECT = `
  SELECT si.*, p.image_hash as product_image, c.name as product_category
  FROM sale_items si
  LEFT JOIN products p ON si.product_id = p.id
  LEFT JOIN categories c ON p.category_id = c.id`;

const PAYMENT_SELECT = `
  SELECT p.*, pm.name as mode_name
  FROM payments p
  LEFT JOIN payment_modes pm ON p.mode_code = pm.code`;

export async function getSaleById(id: string): Promise<Sale | null> {
  const saleRow = await localQueryOne<any>(`SELECT * FROM sales WHERE id = ? AND deleted_at IS NULL;`, [id]);
  if (!saleRow) return null;

  const [itemRows, paymentRows] = await Promise.all([
    localQuery<any>(`${ITEM_SELECT} WHERE si.sale_id = ? ORDER BY si.created_at ASC, si.id ASC;`, [id]),
    localQuery<any>(`${PAYMENT_SELECT} WHERE p.sale_id = ?;`, [id]),
  ]);

  const items = itemRows.map(mapItemRow);
  const splitPayments = paymentRows.length > 0
    ? paymentRows.map((p: any) => ({ method: p.mode_name || p.mode_code, amount: Number(p.amount) || 0, reference: p.reference || undefined }))
    : undefined;

  return mapSqliteSale(saleRow, items, splitPayments);
}

export async function batchHydrateSaleItems(saleRows: any[]): Promise<Sale[]> {
  if (saleRows.length === 0) return [];
  const saleIds = saleRows.map((r) => r.id);
  const placeholders = saleIds.map(() => '?').join(',');

  const [itemRows, paymentRows] = await Promise.all([
    localQuery<any>(`${ITEM_SELECT} WHERE si.sale_id IN (${placeholders}) ORDER BY si.created_at ASC, si.id ASC;`, saleIds),
    localQuery<any>(`${PAYMENT_SELECT} WHERE p.sale_id IN (${placeholders});`, saleIds),
  ]);

  const itemsBySaleId = new Map<string, CartItem[]>();
  for (const r of itemRows) {
    if (!itemsBySaleId.has(r.sale_id)) itemsBySaleId.set(r.sale_id, []);
    itemsBySaleId.get(r.sale_id)!.push(mapItemRow(r));
  }

  const paymentsBySaleId = new Map<string, any[]>();
  for (const p of paymentRows) {
    if (!paymentsBySaleId.has(p.sale_id)) paymentsBySaleId.set(p.sale_id, []);
    paymentsBySaleId.get(p.sale_id)!.push({ method: p.mode_name || p.mode_code, amount: Number(p.amount) || 0, reference: p.reference || undefined });
  }

  return saleRows.map((r: any) => mapSqliteSale(r, itemsBySaleId.get(r.id) || [], paymentsBySaleId.get(r.id)));
}

/**
 * Hydrate each item's refundedQuantity from the append-only sale_refunds ledger.
 * Refund rows store items_json (index, productId/variantId, qty); legacy rows without an
 * index fall back to the first matching product+variant line (same rule as refundCoordinator).
 */
export async function hydrateRefundedQuantities(sales: Sale[]): Promise<Sale[]> {
  if (sales.length === 0) return sales;
  const withItems = sales.filter((s) => Array.isArray(s.items) && s.items.length > 0);
  if (withItems.length === 0) return sales;

  const placeholders = withItems.map(() => '?').join(',');
  const refundRows = await localQuery<any>(
    `SELECT sale_id, items_json FROM sale_refunds
     WHERE sale_id IN (${placeholders}) ORDER BY created_at ASC, id ASC;`,
    withItems.map((s) => s.id)
  );

  const refundsBySale = new Map<string, any[]>();
  for (const row of refundRows) {
    let list: any; 
    try { list = JSON.parse(row.items_json || '[]'); } catch { continue; }
    const saleId = String(row.sale_id);
    const bucket = refundsBySale.get(saleId) || [];
    bucket.push(list);
    refundsBySale.set(saleId, bucket);
  }

  return sales.map((sale) => {
    const refundLists = refundsBySale.get(sale.id);
    if (!refundLists || !sale.items || sale.items.length === 0) return sale;

    const items = sale.items;
    const byIndex = new Map<number, number>();
    const byKey = new Map<string, number[]>();
    const keyOf = (productId: any, variantId: any) => `${productId || ''}::${variantId || ''}`;
    items.forEach((item, idx) => {
      byIndex.set(idx, 0);
      const key = keyOf(item.product?.id, item.selectedVariantId);
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key)!.push(idx);
    });

    for (const list of refundLists) {
      if (!Array.isArray(list)) continue;
      for (const ret of list) {
        const qty = Math.abs(Number(ret?.qty ?? ret?.quantity) || 0);
        if (qty <= 0) continue;
        const rawIdx = Number(ret?.index);
        if (ret && ret.index !== undefined && Number.isInteger(rawIdx) && byIndex.has(rawIdx)) {
          byIndex.set(rawIdx, (byIndex.get(rawIdx) || 0) + qty);
          continue;
        }
        const key = keyOf(ret?.productId ?? ret?.product_id, ret?.variantId ?? ret?.variant_id);
        const matchIdx = byKey.get(key)?.[0];
        if (matchIdx !== undefined) {
          byIndex.set(matchIdx, (byIndex.get(matchIdx) || 0) + qty);
        }
      }
    }

    return {
      ...sale,
      items: items.map((item, idx) => ({
        ...item,
        refundedQuantity: Math.min(Math.abs(Number(item.quantity) || 0), byIndex.get(idx) || 0),
      })),
    };
  });
}

export async function getRecentSales(limit = 100): Promise<Sale[]> {
  const rows = await localQuery<any>(
    `SELECT * FROM sales WHERE status NOT IN ('deleted', 'void') AND deleted_at IS NULL ORDER BY sold_at DESC LIMIT ?;`,
    [limit]
  );
  return batchHydrateSaleItems(rows);
}

export async function getSalesByDateRange(startDate: number, endDate: number): Promise<Sale[]> {
  const rows = await localQuery<any>(
    `SELECT * FROM sales
     WHERE sold_at >= ? AND sold_at <= ? AND status NOT IN ('deleted', 'void') AND deleted_at IS NULL
     ORDER BY sold_at DESC;`,
    [new Date(startDate).toISOString(), new Date(endDate).toISOString()]
  );
  return batchHydrateSaleItems(rows);
}
