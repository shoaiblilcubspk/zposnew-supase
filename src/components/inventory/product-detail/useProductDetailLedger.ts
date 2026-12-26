import { useMemo } from 'react';
import { Product, PurchaseRecord, Sale } from '../../../types';

/**
 * Product ledger KPIs derived from the append-only `inventory_ledger` (stock truth).
 *
 * Every sale-related movement carries a signed quantity (`INVENTORY_OUT` = negative,
 * `RETURN` = positive). Net sold units = `-SUM(quantity)`; revenue/COGS are the signed
 * quantity multiplied by the matching sale line's unit revenue / unit cost. That makes
 * sales, refunds, edited-bill reversals and return bills all net out naturally.
 */
export function useProductDetailLedger({
  product,
  appSales,
  appPurchaseRecords,
  productStockHistory,
  saleById,
  isInfinite,
}: {
  product: Product;
  appSales: any[];
  appPurchaseRecords: any[];
  productStockHistory: any[];
  saleById: Map<string, any>;
  isInfinite: boolean;
}) {
  const productSales = useMemo(() => {
    return (appSales || []).filter((s: Sale) =>
      (s.status === 'completed' || s.status === 'partially_refunded' || s.status === 'refunded') &&
      s.items?.some(item => item.product?.id === product.id)
    );
  }, [appSales, product.id]);

  const productPurchases = useMemo(() => {
    return (appPurchaseRecords || []).filter((r: PurchaseRecord) => {
      const isDuplicateSale = r.type === 'Sale' ||
        r.type === 'Return' ||
        r.notes?.includes('Invoice #') ||
        r.supplier === 'Sale' ||
        r.supplier === 'SALE';

      return r.productId === product.id && !isDuplicateSale;
    });
  }, [appPurchaseRecords, product.id]);

  const ledgerKpis = useMemo(() => {
    let sold = 0;
    let revenue = 0;
    let cogs = 0;
    const fallbackUnitCost = Number(product.cost) || 0;

    for (const h of productStockHistory) {
      // Authoritative ledger row quantity is signed (`quantity`), newer shape than old changeQty.
      const signedQty = Number(h.quantity !== undefined ? h.quantity : h.changeQty) || 0;
      if (!signedQty) continue;

      const refType = String(h.referenceType || '').toUpperCase();
      const moveType = String(h.type || '').toUpperCase();
      const isSaleMovement = refType === 'SALE' || refType === 'RETURN' ||
        moveType === 'INVENTORY_OUT' || moveType === 'RETURN' || moveType === 'OUT' || moveType === 'SALE';
      if (!isSaleMovement) continue;

      // Sale OUT is negative ledger qty → positive sold; return/refund/reversal is positive → negative sold.
      const soldDelta = -signedQty;
      sold += soldDelta;

      const sale = saleById.get(h.referenceId || '');
      let unitRevenue = 0;
      let unitCost = fallbackUnitCost;

      let item: any = sale?.items?.find((i: any) =>
        i.product?.id === product.id || i.productId === product.id
      );
      if (!item && sale) {
        for (const it of sale.items || []) {
          const a = (it.addonItems || []).find((ad: any) => ad.addon?.addonProductId === product.id);
          if (a) { item = { ...a, subtotal: undefined, isAddon: true }; break; }
        }
      }

      if (item) {
        const itemQty = Number(item.weight ? item.weight : item.quantity) || 0;
        if (item.isAddon) {
          unitRevenue = Number(item.price) || 0;
          unitCost = Number(item.purchaseCost) || Number(item.product?.cost) || fallbackUnitCost;
        } else {
          // Signed line total / signed line qty = positive per-unit selling price for both
          // normal lines (+) and return lines (−).
          if (itemQty !== 0) unitRevenue = (Number(item.subtotal) || 0) / itemQty;
          unitCost = Number(item.purchaseCost) || Number(item.product?.cost) || Number(item.unitCost) || fallbackUnitCost;
        }
      } else {
        // No line left (deleted sale): use the current product cost so the reversal pairs
        // with the original movement and nets to zero.
        const prodCost = Number(sale?.items?.find?.((i: any) => i.product?.id === product.id)?.product?.cost) || fallbackUnitCost;
        unitCost = prodCost;
      }

      revenue += soldDelta * unitRevenue;
      cogs += soldDelta * unitCost;
    }

    return { sold, revenue, cogs };
  }, [productStockHistory, saleById, product.id, product.cost]);

  const totalSoldUnits = ledgerKpis.sold;
  const totalRevenue = ledgerKpis.revenue;
  const totalCOGS = ledgerKpis.cogs;
  const grossProfit = totalRevenue - totalCOGS;
  const profitMargin = totalRevenue > 0 ? (grossProfit / totalRevenue) * 100 : 0;

  const sellingPrice = product.isWeightBased ? (product.pricePerUnit || 0) : product.price;

  const stockValueCost = isInfinite ? 0 : product.stock * (product.cost || 0);
  const stockValueSale = isInfinite ? 0 : product.stock * sellingPrice;

  const isLow = !isInfinite && product.stock <= (product.minStock || 0) && product.stock > 0;
  const isOut = !isInfinite && product.stock <= 0;
  const maxStock = product.targetStock || Math.max(product.stock, (product.minStock || 0) * 3, 50);
  const stockPct = Math.max(0, Math.min(100, maxStock > 0 ? (product.stock / maxStock) * 100 : 0));

  return {
    productSales, productPurchases, ledgerKpis,
    totalSoldUnits, totalRevenue, totalCOGS, grossProfit, profitMargin,
    sellingPrice, stockValueCost, stockValueSale,
    isLow, isOut, maxStock, stockPct,
  };
}
