/**
 * Product Repository — Supabase-only cloud-direct (Phase 4: Atomic Action Bundle).
 * Reads from the local mirror; every product create/update is ONE atomic bundle (§1.5):
 * resolve-or-create category/supplier + product row + INITIAL/adjustment inventory_ledger +
 * price_history — all commit together or not at all. Image is uploaded FIRST and linked inside
 * the bundle; on failure the orphaned blob is deleted (§1.5.5). Rows are snake_case (Rule 3),
 * mapped to the camelCase `Product` type at this boundary. No P2P, no Dexie.
 */

import { localQuery, localQueryOne, softDeleteRow, atomicWrite, newOperationId, type AtomicOp } from '../../../data';
import { Product, PurchaseRecord } from '../../../types';
import { safeRandomUUID } from '../../crypto/uuid';
import { getCurrentActor } from '../../auth/actor';
import { resolveCategoryOp, resolveSupplierOp } from './catalogResolvers';
import { mapSqliteProduct, serializeProductColumns } from './productMapper';
import { resolveImageRecord, deleteOrphanImage, isImageHash } from '../../media/localImageStore';
import { buildCreateStockOps, buildUpdateStockOps, dispatchProductStockEvents } from './productStockOps';
import { buildInventoryLedgerOp, buildVariantBaselineIfMissing, type InventoryTxRecord } from '../inventory/inventoryLedgerRepository';
import { buildPriceHistoryOp } from '../priceHistoryService';

export { mapSqliteProduct };

const PRODUCT_SELECT = `
  SELECT p.*,
         c.name AS category_name,
         s.name AS supplier_name
  FROM products p
  LEFT JOIN categories c ON (p.category_id = c.id OR p.category_id = c.name)
  LEFT JOIN suppliers s ON (p.supplier_id = s.id OR p.supplier_id = s.name)`;

export async function getAllProducts(): Promise<Product[]> {
  const rows = await localQuery<any>(`${PRODUCT_SELECT} WHERE p.active = 1 ORDER BY p.name ASC;`);
  return rows.map(mapSqliteProduct);
}

export async function getProductById(id: string): Promise<Product | null> {
  const row = await localQueryOne<any>(`${PRODUCT_SELECT} WHERE p.id = ?;`, [id]);
  return row ? mapSqliteProduct(row) : null;
}

function variantToRow(vd: any, productId: string, idx: number, fallbackPrice: number, fallbackCost: number, fallbackBarcode?: string | null) {
  const option1 = String(vd.option1 || '');
  const parsed: Record<string, string> = {};
  for (const raw of [vd.option1, vd.option2, vd.option3].filter(Boolean)) {
    const s = String(raw); const i = s.indexOf(':');
    const axis = (i >= 0 ? s.slice(0, i) : '').trim().toLowerCase();
    const val = (i >= 0 ? s.slice(i + 1) : s).trim();
    if (!val) continue;
    if (axis.includes('color') || axis.includes('colour')) parsed.color = val;
    else if (axis.includes('size') || axis.includes('age')) parsed.size = val;
    else if (axis.includes('material')) parsed.material = val;
    else if (axis) { if (!parsed.custom_option) { parsed.custom_option = axis; parsed.custom_value = val; } }
  }
  const name = String(vd.cardTitle || option1.replace(/^[^:]+:\s*/, '') || 'Default');
  const price = vd.priceOverride !== undefined && vd.priceOverride !== null ? Number(vd.priceOverride) : fallbackPrice;
  const compare = vd.comparePrice !== undefined && vd.comparePrice !== null ? Number(vd.comparePrice) : null;
  return {
    id: String(vd.id),
    product_id: productId,
    name,
    color: vd.color || parsed.color || null,
    color_hex: vd.colorHex || null,
    size: vd.size || parsed.size || null,
    material: vd.material || parsed.material || null,
    custom_option: vd.customOption || parsed.custom_option || null,
    custom_value: vd.customValue || parsed.custom_value || null,
    sku: vd.sku || null,
    barcode: (fallbackBarcode && String(fallbackBarcode).trim()) || vd.barcode || null,
    cost_price: vd.cost !== undefined && vd.cost !== null ? Number(vd.cost) : fallbackCost,
    retail_price: price,
    compare_price: compare,
    stock: Number(vd.stock) || 0,
    image_url: vd.imageUrl || null,
    show_image_swatch: vd.showImageSwatch || vd.imageUrl ? 1 : 0,
    sort_order: vd.sortOrder !== undefined ? Number(vd.sortOrder) : idx,
    inventory_threshold: vd.inventoryThreshold !== undefined ? Number(vd.inventoryThreshold) : 0,
    active: vd.active === false ? 0 : 1,
  };
}

export async function createProduct(
  product: Omit<Product, 'id'>,
  userId?: string,
  operationId?: string
): Promise<Product> {
  const actor = getCurrentActor(userId);
  const actorName = actor.name;
  // Friendly duplicate guards run BEFORE any write (§1.5 — clear error, zero partial state).
  const existing = await localQueryOne<{ id: string; name: string; sku: string | null; stock: number }>(
    `SELECT id, name, sku, stock FROM products WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND active = 1;`,
    [product.name]
  );
  if (existing) {
    const identifier = existing.sku ? `SKU: ${existing.sku}, ` : '';
    throw new Error(
      `Product "${product.name}" already exists (${identifier}Stock: ${existing.stock}). Update its stock instead of creating a duplicate.`
    );
  }
  if (product.barcode && product.barcode.trim()) {
    const dupBarcode = await localQueryOne<{ id: string; name: string }>(
      `SELECT id, name FROM products WHERE LOWER(TRIM(barcode)) = LOWER(TRIM(?)) AND active = 1;`,
      [product.barcode.trim()]
    );
    if (dupBarcode) {
      throw new Error(`Barcode "${product.barcode}" is already assigned to product "${dupBarcode.name}".`);
    }
  }

  const id = safeRandomUUID();
  const now = Date.now();
  const operation_id = operationId ?? newOperationId();
  const barcode = (product.barcode || product.barcodeValue || id).trim();
  const cat = await resolveCategoryOp(product.category);
  const sup = await resolveSupplierOp(product.supplier);
  const initialStock = product.stock !== undefined ? Number(product.stock) : (product.trackInventory ? 0 : 999999);

  // Image FIRST (upload + content-address). Track whether THIS call created a new blob so a
  // failed bundle can delete the orphan (§1.5.5).
  const img = await resolveImageRecord(product.image);
  const imageHash = img.value;
  const cols = serializeProductColumns({ ...product, image: imageHash });

  const ops: AtomicOp[] = [];
  if (cat.op) ops.push(cat.op);
  if (sup.op) ops.push(sup.op);

  const productRow = {
    id,
    name: product.name,
    barcode: barcode || null,
    sku: product.sku || null,
    category_id: cat.id || null,
    supplier_id: sup.id || null,
    cost_price: product.cost || 0,
    retail_price: product.price || 0,
    description: product.description || null,
    short_description: product.shortDescription || null,
    compare_price: product.comparePrice ?? null,
    tags_json: product.tags && product.tags.length > 0 ? JSON.stringify(product.tags) : null,
    store_slug: product.storeSlug || null,
    enable_swatches: product.enableSwatches === false ? 0 : 1,
    show_swatches_on_archive: product.showSwatchesOnArchive === false ? 0 : 1,
    is_featured: product.isFeatured ? 1 : 0,
    stock: initialStock,
    min_stock_alert: product.minStock || 5,
    track_inventory: product.trackInventory ? 1 : 0,
    image_hash: imageHash || null,
    active: 1,
    version: 1,
    is_service: cols.isService,
    require_serial: cols.requireSerial,
    product_type: cols.productType,
    variants_json: cols.variantsJson,
    variant_data_json: cols.variantDataJson,
    product_addons_json: cols.productAddonsJson,
    topping_ids_json: Array.isArray((product as any).toppingIds) ? JSON.stringify((product as any).toppingIds) : null,
    expiry_date: cols.expiryDate,
    expiry_alert_days: cols.expiryAlertDays,
  };
  ops.push({ table: 'products', op: 'insert', row: productRow });

  // Link the image inside the SAME bundle (synced product_images row) — never a separate write.
  if (img.isHash && img.value) {
    ops.push({
      table: 'product_images', op: 'insert',
      row: {
        product_id: id,
        image_hash: img.value,
        storage_path: `${img.value}.webp`,
        mime_type: img.mimeType,
        file_size: img.size,
      },
    });
  }

  // Variants: create product_variants rows + per-variant INITIAL ledger baselines (variant stock = truth).
  const createVariants = (product.variantData || []) as any[];
  let stockBundle: ReturnType<typeof buildCreateStockOps> = { ops: [], ledgerRec: null, purchaseRec: null };
  if (createVariants.length > 0) {
    let totalVariantStock = 0;
    createVariants.forEach((vd, idx) => {
      if (!vd?.id) return;
      const row = variantToRow(vd, id, idx, product.price || 0, product.cost || 0, product.barcode || null);
      totalVariantStock += Number(row.stock) || 0;
      ops.push({ table: 'product_variants', op: 'insert', row: { ...row, operation_id: safeRandomUUID(), created_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString() } });
      if (Number(row.stock) !== 0 && product.trackInventory) {
        ops.push(buildInventoryLedgerOp({
          id: safeRandomUUID(), productId: id, variantId: row.id, type: 'INITIAL', quantity: Number(row.stock),
          balanceAfter: Number(row.stock), referenceType: 'AUDIT', referenceId: id, deviceId: '',
          userId: actorName, actorId: actor.id || null, notes: `Variant initial baseline (${row.name})`, createdAt: now,
        }));
      }
    });
    ops.push({ table: 'products', op: 'update', id, patch: { stock: product.trackInventory ? totalVariantStock : initialStock } });
  } else {
    // Append-only INITIAL stock ledger row (Rule 7) + purchase_records log, inside the bundle (§1.5.6).
    stockBundle = buildCreateStockOps({
      productId: id,
      productName: product.name,
      sku: product.sku,
      initialStock,
      cost: product.cost || 0,
      price: product.price || 0,
      supplierName: sup.created?.name || product.supplier,
      supplierId: sup.id,
      trackInventory: Boolean(product.trackInventory),
      userId: actorName,
      now,
    });
    ops.push(...stockBundle.ops);
  }

  try {
    await atomicWrite(ops, { operation_id, action: 'create_product' });
  } catch (err) {
    if (img.uploaded && img.value) { try { await deleteOrphanImage(img.value); } catch {} }
    throw err;
  }

  // Post-commit reactive side effects (bundle already durable).
  await dispatchProductStockEvents(stockBundle.ledgerRec, stockBundle.purchaseRec);
  if (baselineRec) {
    try {
      const { dispatchInventoryTxEvent } = await import('../inventory/inventoryLedgerRepository');
      dispatchInventoryTxEvent(baselineRec);
    } catch {}
  }
  if (variantPurchaseRecs.length > 0) {
    try {
      const { useInventoryStore } = await import('../../../stores');
      for (const rec of variantPurchaseRecs) useInventoryStore.getState().addPurchaseRecord(rec);
    } catch {}
  }
  try {
    const { useInventoryStore } = await import('../../../stores');
    if (cat.created) useInventoryStore.getState().addCategory({ id: cat.created.id, name: cat.created.name, active: true, createdAt: new Date(now) });
    if (sup.created) useInventoryStore.getState().addSupplier({
      id: sup.created.id, name: sup.created.name, email: '', phone: '', address: '', openingBalance: 0,
      createdAt: new Date(now), updatedAt: new Date(now),
    });
  } catch {}

  return mapSqliteProduct({ ...productRow, category_name: product.category, supplier_name: product.supplier });
}

export async function updateProduct(
  id: string,
  updates: Partial<Product>,
  userId?: string,
  operationId?: string
): Promise<Product> {
  const existing = await getProductById(id);
  if (!existing) throw new Error(`Product ${id} not found.`);
  const actor = getCurrentActor(userId);
  const actorName = actor.name;

  const now = Date.now();
  const operation_id = operationId ?? newOperationId();
  const cat = updates.category !== undefined
    ? await resolveCategoryOp(updates.category)
    : (existing.category ? await resolveCategoryOp(existing.category) : { id: null } as const);
  const sup = updates.supplier !== undefined
    ? await resolveSupplierOp(updates.supplier)
    : (existing.supplier ? await resolveSupplierOp(existing.supplier) : { id: null } as const);
  const newStock = updates.stock !== undefined ? Number(updates.stock) : existing.stock;

  const img = updates.image !== undefined
    ? await resolveImageRecord(updates.image)
    : { value: existing.image, isHash: isImageHash(existing.image || ''), mimeType: 'image/webp', size: 0, uploaded: false };
  const imageHash = img.value;

  const merged: Product = { ...existing, ...updates, image: imageHash };
  const cols = serializeProductColumns(merged);

  const ops: AtomicOp[] = [];
  if (cat.op) ops.push(cat.op);
  if (sup.op) ops.push(sup.op);
  ops.push({
    table: 'products', op: 'update', id,
    patch: {
      name: merged.name,
      barcode: merged.barcode || null,
      sku: merged.sku || null,
      category_id: cat.id || null,
      supplier_id: sup.id || null,
      cost_price: merged.cost || 0,
      retail_price: merged.price || 0,
      description: merged.description || null,
      short_description: merged.shortDescription || null,
      compare_price: merged.comparePrice ?? null,
      tags_json: merged.tags && merged.tags.length > 0 ? JSON.stringify(merged.tags) : null,
      store_slug: merged.storeSlug || null,
      enable_swatches: merged.enableSwatches === false ? 0 : 1,
      show_swatches_on_archive: merged.showSwatchesOnArchive === false ? 0 : 1,
      is_featured: merged.isFeatured ? 1 : 0,
      stock: newStock,
      min_stock_alert: merged.minStock || 5,
      track_inventory: merged.trackInventory ? 1 : 0,
      image_hash: imageHash || null,
      active: merged.active ? 1 : 0,
      is_service: cols.isService,
      require_serial: cols.requireSerial,
      product_type: cols.productType,
      variants_json: cols.variantsJson,
      variant_data_json: cols.variantDataJson,
      product_addons_json: cols.productAddonsJson,
      ...((updates as any).toppingIds !== undefined
        ? { topping_ids_json: JSON.stringify((updates as any).toppingIds || []) }
        : {}),
      expiry_date: cols.expiryDate,
      expiry_alert_days: cols.expiryAlertDays,
    },
  });

  // Link a NEW image inside the SAME bundle (only if it's a hash not already linked).
  if (updates.image !== undefined && img.isHash && img.value) {
    const alreadyLinked = await localQueryOne<{ id: string }>(
      `SELECT id FROM product_images WHERE product_id = ? AND image_hash = ? LIMIT 1;`,
      [id, img.value]
    );
    if (!alreadyLinked) {
      ops.push({
        table: 'product_images', op: 'insert',
        row: {
          product_id: id,
          image_hash: img.value,
          storage_path: `${img.value}.webp`,
          mime_type: img.mimeType,
          file_size: img.size,
        },
      });
    }
  }

  // Append-only stock adjustment (Rule 7) + purchase_records log, inside the bundle (§1.5.6).
  // Stock truth = SUM(inventory_ledger.quantity); the cached products.stock is never trusted
  // as the base. A legacy tracked product with no ledger rows gets an INITIAL baseline op in
  // the SAME bundle so the derived balance equals what the UI showed before the edit.
  const cachedStock = Number(existing.stock) || 0;
  const ledgerAgg = await localQueryOne<{ bal: number; cnt: number }>(
    `SELECT COALESCE(SUM(quantity), 0) AS bal, COUNT(*) AS cnt FROM inventory_ledger WHERE product_id = ?;`,
    [id]
  );
  const hasLedger = (ledgerAgg?.cnt ?? 0) > 0;
  const ledgerStock = hasLedger ? (Number(ledgerAgg?.bal) || 0) : cachedStock;
  const wasTracked = existing.trackInventory !== false && cachedStock < 990000;
  const isTracked = merged.trackInventory !== false && newStock < 990000;

  let baselineRec: InventoryTxRecord | null = null;
  if (wasTracked && !hasLedger && cachedStock !== 0) {
    baselineRec = {
      id: safeRandomUUID(),
      productId: id,
      type: 'INITIAL',
      quantity: cachedStock,
      balanceAfter: cachedStock,
      referenceType: 'AUDIT',
      referenceId: id,
      deviceId: '',
      userId: actorName,
      actorId: actor.id,
      notes: 'Initial inventory baseline (ledger seed)',
      createdAt: now - 1,
    };
    ops.push(buildInventoryLedgerOp(baselineRec));
  }

  const stockBundle = buildUpdateStockOps({
    productId: id,
    productName: merged.name,
    sku: merged.sku,
    existingStock: ledgerStock,
    newStock,
    wasTracked,
    isTracked,
    cost: merged.cost || 0,
    price: merged.price || 0,
    supplierName: sup.created?.name || merged.supplier,
    supplierId: sup.id,
    userId: actorName,
    now,
  });
  ops.push(...stockBundle.ops);

  // Variant stock changes are recorded inside the SAME product bundle (append-only
  // variant_stock_history + purchase_records) so a variant edit can never half-save.
  const variantPurchaseRecs: PurchaseRecord[] = [];
  const oldVariants = existing.variantData || [];
  const newVariants = merged.variantData || [];
  const existingVariantRows = await localQuery<{ id: string }>(`SELECT id FROM product_variants WHERE product_id = ?;`, [id]);
  const existingVariantIds = new Set((existingVariantRows || []).map((r) => String(r.id)));
  // Keep product_variants rows (and e-store sync payload) aligned with the editor fields.
  (newVariants as any[]).forEach((nv, idx) => {
    if (!nv?.id) return;
    const row = variantToRow(nv, id, idx, merged.price || 0, merged.cost || 0, merged.barcode || null);
    if (existingVariantIds.has(String(nv.id))) {
      ops.push({ table: 'product_variants', op: 'update', id: String(nv.id), patch: {
        name: row.name, color: row.color, color_hex: row.color_hex, size: row.size, material: row.material,
        custom_option: row.custom_option, custom_value: row.custom_value, sku: row.sku, barcode: row.barcode,
        cost_price: row.cost_price, retail_price: row.retail_price, compare_price: row.compare_price,
        image_url: row.image_url, show_image_swatch: row.show_image_swatch, sort_order: row.sort_order,
        inventory_threshold: row.inventory_threshold, active: row.active, stock: row.stock,
      } });
    } else {
      ops.push({ table: 'product_variants', op: 'insert', row: { ...row, operation_id: safeRandomUUID(), created_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString() } });
      existingVariantIds.add(String(nv.id));
    }
  });
  const ledgerAggForVariants = await localQueryOne<{ bal: number }>(
    `SELECT COALESCE(SUM(quantity), 0) AS bal FROM inventory_ledger WHERE product_id = ?;`, [id]
  );
  let runningLedgerStock = (Number(ledgerAggForVariants?.bal) || 0) + (Number(stockBundle.ledgerRec?.quantity) || 0);
  let variantLedgerTouched = false;
  for (const nv of newVariants as any[]) {
    if (!nv?.id) continue;
    const ov = (oldVariants as any[]).find((v: any) => v.id === nv.id);
    const oldVStock = Number(ov?.stock) || 0;
    const newVStock = Number(nv.stock) || 0;
    const diff = newVStock - oldVStock;
    if (diff === 0) continue;
    const label = `${nv.option1 || ''}${nv.option2 ? ` / ${nv.option2}` : ''}`.trim() || nv.name || '';
    const nowIso = new Date(now).toISOString();
    ops.push({
      table: 'variant_stock_history', op: 'insert',
      row: {
        id: safeRandomUUID(),
        product_id: id,
        variant_id: nv.id,
        variant_label: label || null,
        change_qty: diff,
        type: 'adjustment',
        reference_id: 'MANUAL_EDIT',
        note: `Direct Variant Stock Edit (${oldVStock} -> ${newVStock})`,
        balance_after: newVStock,
        cashier_name: actorName,
        cashier_id: actor.id,
      },
    });
    // Seed variant INITIAL baseline if this variant has no ledger rows yet.
    const vBase = await buildVariantBaselineIfMissing({
      productId: id, variantId: nv.id, variantStock: oldVStock,
      userId: actorName, actorId: actor.id || null, createdAt: now - 1,
    });
    if (vBase.op) { ops.push(vBase.op); runningLedgerStock += vBase.qty; }
    // Link variant stock change to central inventory_ledger + product_variants cache.
    ops.push(buildInventoryLedgerOp({
      id: safeRandomUUID(),
      productId: id,
      variantId: nv.id,
      type: diff > 0 ? 'RESTOCK' : 'ADJUSTMENT',
      quantity: diff,
      balanceAfter: newVStock,
      referenceType: 'ADJUSTMENT',
      referenceId: 'MANUAL_EDIT',
      deviceId: '',
      userId: actorName,
      actorId: actor.id || null,
      notes: `Variant Stock Edit (${label || 'variant'}: ${oldVStock} -> ${newVStock})`,
      createdAt: now,
    }));
    ops.push({ table: 'product_variants', op: 'update', id: nv.id, patch: { stock: newVStock } });
    runningLedgerStock += diff;
    variantLedgerTouched = true;
    const purchaseId = safeRandomUUID();
    const recordType = diff > 0 ? 'Stock IN' : 'Adjustment';
    ops.push({
      table: 'purchase_records', op: 'insert',
      row: {
        id: purchaseId,
        type: recordType,
        product_id: id,
        product_name: merged.name,
        sku: nv.sku || merged.sku || null,
        variant_id: nv.id,
        variant_label: label || null,
        quantity: diff,
        cost_price: Number(nv.cost) || Number(merged.cost) || 0,
        retail_price: Number(nv.price) || Number(merged.price) || 0,
        total_amount: Math.abs(diff) * (Number(nv.cost) || Number(merged.cost) || 0),
        supplier: merged.supplier || (diff > 0 ? 'Direct Stock In' : 'Manual Adjustment'),
        added_by: actorName,
        actor_id: actor.id,
        notes: `Direct Variant Stock Edit (${oldVStock} -> ${newVStock})`,
        purchased_at: nowIso,
        created_at: nowIso,
        updated_at: nowIso,
      },
    });
    variantPurchaseRecs.push({
      id: purchaseId,
      productId: id,
      productName: merged.name,
      sku: nv.sku || merged.sku || '',
      variantId: nv.id,
      variantLabel: label,
      quantity: diff,
      costPrice: Number(nv.cost) || Number(merged.cost) || 0,
      retailPrice: Number(nv.price) || Number(merged.price) || 0,
      totalAmount: Math.abs(diff) * (Number(nv.cost) || Number(merged.cost) || 0),
      supplier: merged.supplier || (diff > 0 ? 'Direct Stock In' : 'Manual Adjustment'),
      addedBy: actorName,
      notes: `Direct Variant Stock Edit (${oldVStock} -> ${newVStock})`,
      date: new Date(now),
      type: recordType as any,
    });
  }

  if (variantLedgerTouched) {
    ops.push({ table: 'products', op: 'update', id, patch: { stock: runningLedgerStock } });
  }

  // Price/cost change audit (append-only), inside the SAME bundle so it can never half-save.
  const priceChanged = updates.price !== undefined && Number(existing.price || 0) !== Number(merged.price || 0);
  const costChanged = updates.cost !== undefined && Number(existing.cost || 0) !== Number(merged.cost || 0);
  if (priceChanged || costChanged) {
    ops.push(buildPriceHistoryOp({
      productId: id,
      oldPrice: priceChanged ? Number(existing.price || 0) : null,
      newPrice: priceChanged ? Number(merged.price || 0) : null,
      oldCost: costChanged ? Number(existing.cost || 0) : null,
      newCost: costChanged ? Number(merged.cost || 0) : null,
      note: priceChanged && costChanged ? 'Price & cost updated' : (priceChanged ? 'Product price updated' : 'Product cost updated'),
    }));
  }

  try {
    await atomicWrite(ops, { operation_id, action: 'update_product' });
  } catch (err) {
    if (img.uploaded && img.value && img.value !== existing.image) { try { await deleteOrphanImage(img.value); } catch {} }
    throw err;
  }

  await dispatchProductStockEvents(stockBundle.ledgerRec, stockBundle.purchaseRec);
  if (baselineRec) {
    try {
      const { dispatchInventoryTxEvent } = await import('../inventory/inventoryLedgerRepository');
      dispatchInventoryTxEvent(baselineRec);
    } catch {}
  }
  if (variantPurchaseRecs.length > 0) {
    try {
      const { useInventoryStore } = await import('../../../stores');
      for (const rec of variantPurchaseRecs) useInventoryStore.getState().addPurchaseRecord(rec);
    } catch {}
  }
  try {
    const { useInventoryStore } = await import('../../../stores');
    if (cat.created) useInventoryStore.getState().addCategory({ id: cat.created.id, name: cat.created.name, active: true, createdAt: new Date(now) });
    if (sup.created) useInventoryStore.getState().addSupplier({
      id: sup.created.id, name: sup.created.name, email: '', phone: '', address: '', openingBalance: 0,
      createdAt: new Date(now), updatedAt: new Date(now),
    });
  } catch {}

  return { ...merged, id, stock: newStock, updatedAt: new Date(now) };
}

export async function deleteProduct(id: string, _userId?: string): Promise<void> {
  let hashes: string[] = [];
  try {
    const rows = await localQuery<{ image_hash: string }>(
      `SELECT image_hash FROM products WHERE id = ? AND image_hash IS NOT NULL
       UNION
       SELECT image_hash FROM product_images WHERE product_id = ? AND image_hash IS NOT NULL;`,
      [id, id]
    );
    hashes = Array.from(new Set((rows || []).map((r) => r.image_hash).filter((h) => isImageHash(h))));
  } catch {}
  await softDeleteRow('products', id, 'active');
  for (const hash of hashes) {
    try { await deleteOrphanImage(hash); } catch {}
  }
}

export { bulkDeleteProducts, bulkUpdateProducts } from './productBulkOps';
