/**
 * Wallet Timeline — who moved money IN/OUT of which wallet, when, for what and with which
 * reference/user. Mirrors product Movement History; all history is paginated (shared UI).
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Modal } from '../../shared/ui/Modal';
import { Pagination } from '../../shared/ui';
import { formatCurrency } from '../../lib/currencies';
import { formatAppDate, formatAppTime } from '../../lib/dateUtils';
import { buildWalletTimeline, type WalletTimelineWallet } from '../../lib/walletTimeline';
import { TransactionDetailModal } from './TransactionDetailModal';
import { ReceiptPrint } from '../pos/ReceiptPrint';
import { getSaleById } from '../../lib/services/sales/salesRepository';
import { readMemory, writeMemory, removeMemory } from '../../shared/navigation/navigationMemory';

const WALLETS: Array<{ id: WalletTimelineWallet; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'cash', label: 'Cash' },
  { id: 'card', label: 'Card' },
  { id: 'online', label: 'Online' },
  { id: 'credit', label: 'Credit' },
];
const PAGE_SIZE = 20;

interface Props {
  onClose: () => void;
  initialWallet?: WalletTimelineWallet;
  initialSaleId?: string | null;
  transactions: any[];
  expenses: any[];
  payments: any[];
  startTs: number | null;
  endTs: number | null;
  currency: string;
  users?: any[];
  customers?: any[];
  suppliers?: any[];
}

export function WalletTimelineModal({
  onClose, initialWallet = 'all', initialSaleId = null, transactions, expenses, payments, startTs, endTs, currency,
  users, customers, suppliers,
}: Props) {
  const location = useLocation();
  const memoryKey = `walletTimeline:${location.pathname}`;
  const saved = readMemory<{ open?: boolean; wallet?: WalletTimelineWallet; direction?: 'ALL' | 'IN' | 'OUT'; search?: string; page?: number; selectedSaleId?: string | null }>(memoryKey);
  const [wallet, setWallet] = useState<WalletTimelineWallet>(saved?.wallet || initialWallet);
  const [direction, setDirection] = useState<'ALL' | 'IN' | 'OUT'>(saved?.direction || 'ALL');
  const [search, setSearch] = useState(saved?.search || '');
  const [page, setPage] = useState(saved?.page || 1);
  const [selectedSale, setSelectedSale] = useState<any | null>(null);
  const [reprintSale, setReprintSale] = useState<any | null>(null);
  const restoredSaleRef = React.useRef<string | null>(null);

  useEffect(() => {
    const wantId = initialSaleId || saved?.selectedSaleId;
    if (!wantId || restoredSaleRef.current === String(wantId)) return;
    let active = true;
    const local = (transactions || []).find((s) => String(s.id) === String(wantId));
    if (local) {
      restoredSaleRef.current = String(wantId);
      setSelectedSale(local);
      try { window.history.replaceState({ ...(window.history.state || {}), usr: null }, ''); } catch {}
      return;
    }
    void getSaleById(wantId).then((sale) => {
      if (active && sale) {
        restoredSaleRef.current = String(wantId);
        setSelectedSale(sale);
        try { window.history.replaceState({ ...(window.history.state || {}), usr: null }, ''); } catch {}
      }
    });
    return () => { active = false; };
  }, [initialSaleId, transactions]);

  useEffect(() => { writeMemory(memoryKey, { wallet, direction, search, page, selectedSaleId: selectedSale?.id || null }); }, [memoryKey, wallet, direction, search, page, selectedSale?.id]);

  const handleClose = () => { removeMemory(memoryKey); onClose(); };

  const allEntries = useMemo(() => buildWalletTimeline({
    transactions, expenses, payments, startTs, endTs, lookup: { users, customers, suppliers },
  }), [transactions, expenses, payments, startTs, endTs, users, customers, suppliers]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allEntries.filter((e) => {
      if (wallet !== 'all' && e.wallet !== wallet) return false;
      if (direction !== 'ALL' && e.direction !== direction) return false;
      if (q && ![e.title, e.reason, e.reference, e.user, e.kind, e.wallet].some((v) => String(v || '').toLowerCase().includes(q))) return false;
      return true;
    });
  }, [allEntries, wallet, direction, search]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const rows = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const openSale = async (entry: any) => {
    if (!entry?.saleId) return;
    const local = (transactions || []).find((s) => String(s.id) === String(entry.saleId));
    if (local) { setSelectedSale(local); return; }
    const fetched = await getSaleById(entry.saleId);
    if (fetched) setSelectedSale(fetched);
  };

  return (
    <>
    <Modal
      isOpen
      onClose={handleClose}
      title="Wallet Timeline"
      subtitle={`Money IN / OUT per wallet • ${filtered.length} movements`}
      maxWidth="xl"
    >
      <div className="space-y-3">
        <div className="flex flex-col sm:flex-row gap-2 sm:items-center justify-between">
          <div className="flex flex-wrap gap-1 bg-neutral-100 dark:bg-white/[0.04] p-0.5 rounded-md border border-neutral-200 dark:border-white/[0.08] w-fit">
            {WALLETS.map((w) => (
              <button
                key={w.id}
                type="button"
                onClick={() => { setWallet(w.id); setPage(1); }}
                className={`px-2.5 py-1 rounded text-[12px] font-semibold uppercase tracking-wider transition-colors ${wallet === w.id ? 'bg-white dark:bg-surface text-neutral-900 dark:text-white border border-neutral-200 dark:border-white/[0.08]' : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white'}`}
              >
                {w.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <div className="flex gap-1 bg-neutral-100 dark:bg-white/[0.04] p-0.5 rounded-md border border-neutral-200 dark:border-white/[0.08]">
              {(['ALL', 'IN', 'OUT'] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => { setDirection(d); setPage(1); }}
                  className={`px-2.5 py-1 rounded text-[12px] font-semibold ${direction === d ? 'bg-white dark:bg-surface text-neutral-900 dark:text-white border border-neutral-200 dark:border-white/[0.08]' : 'text-neutral-600 dark:text-neutral-400'}`}
                >
                  {d === 'ALL' ? 'All' : d}
                </button>
              ))}
            </div>
            <input
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
              placeholder="Search reference / user..."
              className="h-8 w-44 rounded border border-neutral-200 dark:border-white/[0.08] bg-white dark:bg-surface px-2.5 text-[12px] text-neutral-900 dark:text-white outline-none focus:border-primary"
            />
          </div>
        </div>

        <div className="border border-neutral-200 dark:border-white/[0.08] rounded-md overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-neutral-100/80 dark:bg-white/[0.04] border-b border-neutral-200 dark:border-white/[0.08]">
                  <th className="px-3 py-2.5 text-[11px] font-semibold text-neutral-700 dark:text-neutral-300 uppercase tracking-wider">Date / Time</th>
                  <th className="px-3 py-2.5 text-[11px] font-semibold text-neutral-700 dark:text-neutral-300 uppercase tracking-wider">Wallet</th>
                  <th className="px-3 py-2.5 text-[11px] font-semibold text-neutral-700 dark:text-neutral-300 uppercase tracking-wider">Purpose / Source</th>
                  <th className="px-3 py-2.5 text-[11px] font-semibold text-neutral-700 dark:text-neutral-300 uppercase tracking-wider">Reference</th>
                  <th className="px-3 py-2.5 text-[11px] font-semibold text-neutral-700 dark:text-neutral-300 uppercase tracking-wider">User</th>
                  <th className="px-3 py-2.5 text-[11px] font-semibold text-neutral-700 dark:text-neutral-300 uppercase tracking-wider text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-[13px] text-neutral-500 dark:text-neutral-400">
                      No wallet movements in this date range/filter.
                    </td>
                  </tr>
                ) : rows.map((e) => (
                  <tr key={e.id} onClick={() => void openSale(e)} className={`border-b border-neutral-200/70 dark:border-white/[0.06] last:border-b-0 hover:bg-neutral-50 dark:hover:bg-white/[0.02] ${e.saleId ? 'cursor-pointer click-respond active:scale-[0.99]' : ''}`} title={e.saleId ? 'Open invoice' : undefined}>
                    <td className="px-3 py-2.5 text-[12px] font-mono text-neutral-700 dark:text-neutral-300 whitespace-nowrap">
                      <div>{formatAppDate(e.date)}</div>
                      <div className="text-[11px] text-neutral-500">{formatAppTime(e.date)}</div>
                    </td>
                    <td className="px-3 py-2.5 text-[12px] font-semibold uppercase text-neutral-700 dark:text-neutral-300">{e.wallet}</td>
                    <td className="px-3 py-2.5 min-w-[180px]">
                      <div className="text-[12px] font-medium text-neutral-900 dark:text-white">{e.title}</div>
                      <div className="text-[11px] text-neutral-500">{e.reason}</div>
                    </td>
                    <td className="px-3 py-2.5 text-[12px] font-mono text-neutral-700 dark:text-neutral-300 max-w-[180px] truncate">{e.reference}</td>
                    <td className="px-3 py-2.5 text-[12px] text-neutral-700 dark:text-neutral-300">{e.user}</td>
                    <td className={`px-3 py-2.5 text-[12px] font-mono font-bold tabular-nums text-right whitespace-nowrap ${e.direction === 'IN' ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                      {e.direction === 'IN' ? '+' : '-'}{formatCurrency(e.amount, currency)} <span className="text-[10px] font-semibold">{e.direction}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {totalPages > 1 && (
          <Pagination
            page={safePage}
            totalPages={totalPages}
            onPageChange={setPage}
            totalItems={filtered.length}
            pageSize={PAGE_SIZE}
          />
        )}
      </div>
    </Modal>
    {selectedSale && (
      <TransactionDetailModal
        transaction={selectedSale}
        allTransactions={transactions}
        onNavigate={setSelectedSale}
        onClose={() => setSelectedSale(null)}
        onBack={() => setSelectedSale(null)}
        onReprint={(sale) => setReprintSale(sale)}
      />
    )}
    {reprintSale && <ReceiptPrint sale={reprintSale} onClose={() => setReprintSale(null)} />}
    </>
  );
}
