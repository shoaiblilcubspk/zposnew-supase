/**
 * Reconciliation Service — real integrity auditor over the local mirror.
 * Checks ledger-derived truth vs cached balances, over-refunds, orphan sales items,
 * and wallet/payment consistency. Returns findings + a health score (0-100).
 */

import { localQuery } from '../../data';

export interface ReconciliationResult {
  stockDrift: any[];
  walletDrift: any[];
  overRefunds: any[];
  orphanSales: any[];
  healthScore: number;
  isClean: boolean;
}

export async function runReconciliation(): Promise<ReconciliationResult> {
  const stockDrift: any[] = [];
  const walletDrift: any[] = [];
  const overRefunds: any[] = [];
  const orphanSales: any[] = [];

  // 1. Stock cache vs authoritative ledger sum (Rule 7). Only tracked, non-service products.
  const products = await localQuery<any>(
    `SELECT id, name, stock, track_inventory, is_service FROM products WHERE active = 1;`
  ).catch(() => []);
  for (const p of products) {
    if (Number(p.track_inventory) === 0 || Number(p.is_service) === 1) continue;
    const agg = await localQuery<any>(
      `SELECT COALESCE(SUM(quantity), 0) AS bal, COUNT(*) AS cnt FROM inventory_ledger WHERE product_id = ?;`,
      [p.id]
    );
    const row = agg?.[0];
    if (!row || Number(row.cnt) === 0) continue; // legacy product with no ledger yet
    const ledgerBal = Number(row.bal) || 0;
    const cached = Number(p.stock) || 0;
    if (Math.abs(ledgerBal - cached) > 0.0001) {
      stockDrift.push({ productId: p.id, name: p.name, cachedStock: cached, ledgerStock: ledgerBal });
    }
  }

  // 2. Sale payment total vs sale total (ignore drafts/pending/void/deleted).
  const sales = await localQuery<any>(
    `SELECT id, invoice_number, total_amount, payment_method, status FROM sales
     WHERE status NOT IN ('pending', 'void', 'deleted', 'draft');`
  ).catch(() => []);
  for (const s of sales) {
    const payAgg = await localQuery<any>(
      `SELECT COALESCE(SUM(amount), 0) AS total,
              COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0) AS gross
       FROM payments WHERE sale_id = ?;`, [s.id]
    );
    const paid = Number(payAgg?.[0]?.total) || 0;
    const paidGross = Number(payAgg?.[0]?.gross) || 0;
    const total = Number(s.total_amount) || 0;
    const refundedAgg = await localQuery<any>(
      `SELECT COALESCE(SUM(amount), 0) AS total FROM sale_refunds WHERE sale_id = ?;`, [s.id]
    );
    const refunded = Number(refundedAgg?.[0]?.total) || 0;
    // Legacy credit sales may have no positive tender row (debt lives in customer_ledger).
    // For those, the only expected payment rows are refund payouts (negative).
    if (s.payment_method === 'credit' && paidGross <= 0 && Math.abs(paid + refunded) <= 0.05) continue;
    if (Math.abs(paid - (total - refunded)) > 0.05) {
      walletDrift.push({ saleId: s.id, invoiceNumber: s.invoice_number, billTotal: total, paymentsNet: paid, refunded });
    }
  }

  // 3. Refund history total must never exceed the sale total.
  const refundsBySale = await localQuery<any>(
    `SELECT sale_id, COALESCE(SUM(amount), 0) AS refunded FROM sale_refunds GROUP BY sale_id;`
  ).catch(() => []);
  for (const r of refundsBySale) {
    const saleAgg = await localQuery<any>(
      `SELECT id, invoice_number, total_amount, refunded_amount FROM sales WHERE id = ?;`, [r.sale_id]
    );
    const sale = saleAgg?.[0];
    if (!sale) continue;
    const refunded = Number(r.refunded) || 0;
    if (refunded > (Number(sale.total_amount) || 0) + 0.05) {
      overRefunds.push({ saleId: r.sale_id, invoiceNumber: sale.invoice_number, total: Number(sale.total_amount) || 0, refunded });
    }
  }

  // 4. Sale items whose parent sale does not exist.
  const orphans = await localQuery<any>(
    `SELECT si.id, si.sale_id, si.name FROM sale_items si
     LEFT JOIN sales s ON s.id = si.sale_id WHERE s.id IS NULL;`
  ).catch(() => []);
  for (const o of orphans) orphanSales.push(o);

  const issues = stockDrift.length + walletDrift.length + overRefunds.length + orphanSales.length;
  const healthScore = issues === 0 ? 100 : Math.max(0, Math.round(100 - issues * 5));
  return { stockDrift, walletDrift, overRefunds, orphanSales, healthScore, isClean: issues === 0 };
}
