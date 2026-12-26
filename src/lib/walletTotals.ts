/**
 * Shared wallet totals — ONE net calculation for Transactions header, POS wallet strip
 * and any wallet breakdown. Net of refunds/tombstones, driven by signed payment directions.
 */

import { getAmountByMethod } from './services/utils';
import { getEffectiveTotal } from './reportsUtils';

export type WalletMethodKey = 'cash' | 'card' | 'online';

export interface WalletTotals {
  cash: number;
  card: number;
  online: number;
  creditReceived: number;
  creditGiven: number;
  creditRecovered: number;
}

export function normaliseWalletMethod(raw: any): WalletMethodKey {
  const m = String(raw || 'cash').toLowerCase().trim();
  if (m === 'card') return 'card';
  if (m === 'online' || m === 'bank' || m === 'bank transfer' || m === 'digital' || m === 'wallet') return 'online';
  return 'cash';
}

const round2 = (n: number) => Math.round(n * 100) / 100;

const isDraftSale = (sale: any) =>
  !!sale && (sale.status === 'pending' || sale.status === 'draft' || Boolean(sale.notes?.includes('DRAFT_SALE')));

export function computeWalletTotalsFromData(
  transactions: any[],
  expenses: any[],
  payments: any[],
  startTs: number | null = null,
  endTs: number | null = null,
): WalletTotals {
  const totals: WalletTotals = {
    cash: 0,
    card: 0,
    online: 0,
    creditReceived: 0,
    creditGiven: 0,
    creditRecovered: 0,
  };

  const inRange = (raw: any): boolean => {
    if (startTs == null || endTs == null) return true;
    if (raw == null) return false;
    const t = raw instanceof Date ? raw.getTime() : new Date(raw).getTime();
    return Number.isFinite(t) && t >= startTs && t <= endTs;
  };

  (transactions || []).forEach(t => {
    if (!t || isDraftSale(t) || t.status === 'void' || t.status === 'voided' || t.status === 'deleted') return;
    const eff = getEffectiveTotal(t);
    if (eff === 0 && (t.status === 'refunded' || t.status === 'deleted')) return;
    const total = Number(t.total) || 0;
    // Signed ratio so return-mode bills (negative total) keep their sign.
    const ratio = t.status === 'partially_refunded'
      ? (total !== 0 ? eff / total : 0)
      : 1;
    const netFor = (method: string) => getAmountByMethod(t, method) * ratio;

    totals.cash = round2(totals.cash + netFor('cash'));
    totals.card = round2(totals.card + netFor('card'));
    totals.online = round2(totals.online + netFor('online'));
    const creditNet = netFor('credit');
    if (creditNet !== 0) totals.creditGiven = round2(totals.creditGiven + creditNet);
  });

  (expenses || []).forEach(e => {
    if (!e) return;
    if (!inRange(e.createdAt || e.created_at || e.spentAt || e.spent_at)) return;
    const method = normaliseWalletMethod(e.paymentMethod || e.payment_mode || e.mode_code);
    const amt = Math.abs(Number(e.amount) || 0);
    totals[method] = round2(totals[method] - amt);
  });

  (payments || []).forEach(p => {
    if (!p) return;
    // Sale-linked payments are already reflected through their sale above.
    if (p.saleId || p.sale_id) return;
    if (!inRange(p.createdAt || p.created_at || p.timestamp)) return;
    // Standalone payments are stored signed (supplier payments/customer refunds negative),
    // so direction decides +/- and Math.abs() prevents subtracting a negative.
    const amt = Math.abs(Number(p.amount) || 0);
    const method = normaliseWalletMethod(
      p.paymentMethod || p.paymentMode || p.paymentType || p.payment_type || p.method || p.mode_code
    );
    const direction = p.direction || (Number(p.amount) < 0 ? 'out' : 'in');
    if (direction === 'in') {
      totals[method] = round2(totals[method] + amt);
      const isCustomerRepayment = Boolean(p.customerId || p.customer_id) ||
        /^Customer Payment:/i.test(String(p.reference || p.note || ''));
      if (isCustomerRepayment) {
        totals.creditReceived = round2(totals.creditReceived + amt);
        totals.creditRecovered = round2(totals.creditRecovered + amt);
      }
    } else if (direction === 'out') {
      totals[method] = round2(totals[method] - amt);
    }
  });

  return totals;
}
