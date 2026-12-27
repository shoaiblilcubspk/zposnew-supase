/**
 * Wallet timeline — unified IN/OUT movements for every wallet (cash/card/online/credit).
 * Derived from the same data + net rules as computeWalletTotalsFromData so the timeline
 * reconciles with the wallet cards. UI caps visible rows; the underlying ledgers stay
 * append-only (never auto-deleted).
 */

import { getAmountByMethod } from './services/utils';
import { getEffectiveTotal } from './reportsUtils';
import { normaliseWalletMethod, type WalletMethodKey } from './walletTotals';
import { getCurrentActor } from './auth/actor';

export type WalletTimelineWallet = WalletMethodKey | 'credit' | 'all';

export interface WalletTimelineEntry {
  id: string;
  timestamp: number;
  date: Date;
  wallet: WalletMethodKey | 'credit';
  direction: 'IN' | 'OUT';
  amount: number;
  signedAmount: number;
  kind: string;
  title: string;
  reference: string;
  reason: string;
  user: string;
  saleId?: string;
}

export interface WalletTimelineLookup {
  users?: any[];
  customers?: any[];
  suppliers?: any[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const isDraftSale = (sale: any) =>
  !!sale && (sale.status === 'pending' || sale.status === 'draft' || Boolean(sale.notes?.includes('DRAFT_SALE')));

function inRange(raw: any, startTs: number | null, endTs: number | null): boolean {
  if (startTs == null || endTs == null) return true;
  if (raw == null) return false;
  const t = raw instanceof Date ? raw.getTime() : new Date(raw).getTime();
  return Number.isFinite(t) && t >= startTs && t <= endTs;
}

function tsOf(raw: any): number {
  const t = raw instanceof Date ? raw.getTime() : new Date(raw).getTime();
  return Number.isFinite(t) ? t : Date.now();
}

function lookupName(list: any[] | undefined, id: string): string {
  if (!id || !Array.isArray(list)) return '';
  const row = list.find((x) => x && (String(x.id) === id || String(x.user_id) === id || String(x.supplier_id) === id));
  return row?.name || row?.fullName || row?.storeName || '';
}

export function buildWalletTimeline(params: {
  transactions: any[];
  expenses: any[];
  payments: any[];
  startTs: number | null;
  endTs: number | null;
  lookup?: WalletTimelineLookup;
}): WalletTimelineEntry[] {
  const { transactions, expenses, payments, startTs, endTs, lookup } = params;
  const entries: WalletTimelineEntry[] = [];
  const push = (e: Omit<WalletTimelineEntry, 'date' | 'direction' | 'amount' | 'signedAmount'> & { signedAmount: number }) => {
    const signed = round2(e.signedAmount);
    if (Math.abs(signed) < 0.005) return;
    entries.push({
      ...e,
      date: new Date(e.timestamp),
      direction: signed >= 0 ? 'IN' : 'OUT',
      amount: Math.abs(signed),
      signedAmount: signed,
    });
  };

  const userName = (id?: string) => {
    if (!id) return '';
    const u = (lookup?.users || []).find((x) => String(x.id) === String(id));
    return u?.name || u?.fullName || u?.username || u?.email || '';
  };

  (transactions || []).forEach((t) => {
    if (!t || isDraftSale(t) || t.status === 'void' || t.status === 'voided' || t.status === 'deleted') return;
    const eff = getEffectiveTotal(t);
    if (eff === 0 && (t.status === 'refunded' || t.status === 'deleted')) return;
    const total = Number(t.total) || 0;
    const ratio = t.status === 'partially_refunded' ? (total !== 0 ? eff / total : 0) : 1;
    const timestamp = tsOf(t.timestamp || t.soldAt || t.createdAt);
    if (!inRange(timestamp, startTs, endTs)) return;
    const reference = String(t.invoiceNumber || t.receiptNumber || t.id);
    const party = t.customerName ? ` — ${t.customerName}` : '';
    const user = t.cashier || t.cashierName || userName(t.cashierId) || t.salesmanName || getCurrentActor().name;
    const kind = total < 0 ? 'Return' : (t.status === 'partially_refunded' ? 'Sale (net refund)' : 'Sale');
    const reason = t.status === 'partially_refunded'
      ? `Partially refunded${t.refundedAmount ? ` (Rs ${round2(Number(t.refundedAmount) || 0)} refunded)` : ''}`
      : (total < 0 ? 'POS Return' : 'POS Sale');

    (['cash', 'card', 'online'] as const).forEach((wallet) => {
      const net = getAmountByMethod(t, wallet) * ratio;
      if (Math.abs(net) >= 0.005) {
        push({
          id: `${t.id}:${wallet}`,
          timestamp,
          wallet,
          signedAmount: net,
          kind,
          title: `${kind} ${reference}${party}`,
          reference,
          reason,
          user,
          saleId: String(t.id),
        });
      }
    });

    const creditNet = getAmountByMethod(t, 'credit') * ratio;
    if (Math.abs(creditNet) >= 0.005) {
      push({
        id: `${t.id}:credit`,
        timestamp,
        wallet: 'credit',
        signedAmount: creditNet,
        kind: total < 0 ? 'Credit Return' : 'Credit Sale',
        title: `${total < 0 ? 'Credit Return' : 'Credit Sale'} ${reference}${party}`,
        reference,
        reason: total < 0 ? 'Credit balance reduced' : 'Credit given to customer',
        user,
        saleId: String(t.id),
      });
    }
  });

  (expenses || []).forEach((e) => {
    if (!e) return;
    const rawDate = e.createdAt || e.created_at || e.spentAt || e.spent_at || e.date;
    if (!inRange(rawDate, startTs, endTs)) return;
    const timestamp = tsOf(rawDate);
    const wallet = normaliseWalletMethod(e.paymentMethod || e.payment_mode || e.mode_code);
    const amt = Math.abs(Number(e.amount) || 0);
    const desc = e.description || e.title || 'Expense';
    const category = e.category ? `${e.category}` : '';
    const notes = e.notes ? String(e.notes) : '';
    const actor = e.addedBy || userName(e.actorId || e.actor_id) || getCurrentActor().name;
    push({
      id: `expense:${e.id}`,
      timestamp,
      wallet,
      signedAmount: -amt,
      kind: 'Expense',
      title: `Expense: ${desc}`,
      reference: String(e.id || ''),
      reason: [category, notes].filter(Boolean).join(' — ') || 'Business expense',
      user: actor,
    });
  });

  (payments || []).forEach((p) => {
    if (!p || p.saleId || p.sale_id) return;
    const rawDate = p.createdAt || p.created_at || p.timestamp;
    if (!inRange(rawDate, startTs, endTs)) return;
    const timestamp = tsOf(rawDate);
    const amt = Math.abs(Number(p.amount) || 0);
    const method = normaliseWalletMethod(
      p.paymentMethod || p.paymentMode || p.paymentType || p.payment_type || p.method || p.mode_code
    );
    const referenceText = String(p.reference || p.note || '');
    const supplierId = p.supplierId || p.supplier_id || (referenceText.match(/^Supplier Payment:\s*(.+)$/i)?.[1] || '').trim();
    const customerId = p.customerId || p.customer_id || (referenceText.match(/^Customer (?:Payment|Refund):\s*(.+)$/i)?.[1] || '').trim();
    const isSupplier = /^Supplier Payment:/i.test(referenceText) || Boolean(p.supplierId || p.supplier_id);
    const isCustomerPayment = /^Customer Payment:/i.test(referenceText) || (Boolean(customerId) && !/^Customer Refund:/i.test(referenceText));
    const isCustomerRefund = /^Customer Refund:/i.test(referenceText);
    const direction = p.direction || (Number(p.amount) < 0 ? 'out' : 'in');
    const signed = direction === 'in' ? amt : -amt;
    const supplierName = lookupName(lookup?.suppliers, supplierId);
    const customerName = lookupName(lookup?.customers, customerId);
    const party = isSupplier ? (supplierName || supplierId) : (customerName || customerId);
    const kind = isSupplier ? 'Supplier Payment' : isCustomerRefund ? 'Customer Refund' : isCustomerPayment ? 'Customer Payment' : 'Wallet Movement';
    const user = p.user || p.user_id || userName(p.actorId || p.actor_id) || getCurrentActor().name;
    push({
      id: `payment:${p.id}`,
      timestamp,
      wallet: method,
      signedAmount: signed,
      kind,
      title: `${kind}${party ? ` — ${party}` : ''}`,
      reference: referenceText || String(p.id || ''),
      reason: isSupplier ? 'Supplier payable paid' : isCustomerRefund ? 'Customer refund paid' : isCustomerPayment ? 'Customer credit repayment' : 'Standalone wallet movement',
      user,
    });
    // Customer credit repayment also reduces the credit receivable (credit wallet OUT).
    if (isCustomerPayment && direction === 'in' && amt > 0) {
      push({
        id: `payment:${p.id}:credit`,
        timestamp,
        wallet: 'credit',
        signedAmount: -amt,
        kind: 'Credit Recovered',
        title: `Credit Recovered${customerName ? ` — ${customerName}` : ''}`,
        reference: referenceText || String(p.id || ''),
        reason: 'Customer credit repayment',
        user,
      });
    }
  });

  return entries.sort((a, b) => b.timestamp - a.timestamp);
}
