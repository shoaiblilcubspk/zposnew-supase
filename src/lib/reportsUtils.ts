import { Sale } from '../types';

export const getItemCOGS = (item: any): { cost: number; isEstimated: boolean } => {
  if (item.purchaseCost !== undefined && item.purchaseCost !== 0) {
    const baseQty = item.weight ? Number(item.weight) : (Number(item.quantity) || 0);
    const sign = baseQty < 0 ? -1 : 1;
    return { cost: sign * Math.abs(item.purchaseCost), isEstimated: false };
  }
  if (item.product?.cost && item.product.cost > 0) {
    const qty = item.weight ? item.weight : (item.quantity || 1);
    return { cost: item.product.cost * qty, isEstimated: true };
  }
  return { cost: 0, isEstimated: true };
};

function num(v: any): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export function getEffectiveTotal(sale: any): number {
  if (!sale) return 0;
  if (sale.status === 'refunded' || sale.status === 'deleted') return 0;
  if (sale.status === 'partially_refunded') return num(sale.total) - num(sale.refundedAmount);
  return num(sale.total);
}

/**
 * Revenue net of tax AND net of refunds. Tax is scaled by the net (after-refund)
 * portion so a fully refunded sale contributes 0 (never -tax) and a partial refund
 * keeps only its remaining share. Return-mode bills keep their signed total/tax.
 */
export function getNetRevenue(sale: any): number {
  const eff = getEffectiveTotal(sale);
  const total = num(sale?.total);
  const tax = num(sale?.taxAmount);
  const taxNet = total !== 0 ? tax * (eff / total) : (eff === 0 ? 0 : tax);
  return eff - taxNet;
}

export function netItemQty(item: any): number {
  const base = item?.weight ? num(item.weight) : num(item?.quantity);
  return base - num(item?.refundedQuantity);
}

export function getItemRevenue(item: any, sale: Sale): number {
  const extraChargesTotal = (sale.extraCharges || []).reduce((sum: number, c: any) => sum + num(c.amount), 0);
  const netBillTotal = getEffectiveTotal(sale) - num(sale.taxAmount) - extraChargesTotal;
  const saleItemsSubtotal = sale.items?.reduce((sum: number, i: any) => sum + num(i.subtotal), 0) || 0;
  const distributionRatio = Math.abs(saleItemsSubtotal) > 0 ? netBillTotal / saleItemsSubtotal : 0;
  const lineSubtotal = num(item.subtotal);
  const refundedRatio = num(item.quantity) > 0
    ? Math.max(0, num(item.quantity) - num(item.refundedQuantity)) / num(item.quantity)
    : 1;
  return lineSubtotal * distributionRatio * refundedRatio;
}

export const isDraftSale = (sale: any) =>
  sale.status === 'pending' ||
  sale.invoiceNumber?.startsWith('DRAFT-') ||
  sale.notes?.includes('Draft sale') ||
  sale.notes?.includes('DRAFT_SALE');
