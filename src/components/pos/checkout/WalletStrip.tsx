import { useState, useEffect } from 'react';
import { RealIcon } from '../../../shared/icons';
import { formatCurrency } from '../../../lib/currencies';
import { localQuery } from '../../../data';
import { getStartOfDayInTimezone, getEndOfDayInTimezone } from '../../../lib/dateUtils';
import { paymentModesService } from '../../../lib/services';
import { getSalesByDateRange } from '../../../lib/services/sales/salesRepository';
import { computeWalletTotalsFromData } from '../../../lib/walletTotals';
import { useSettingsStore, useSalesStore } from '../../../stores';

export function WalletStrip({ currency, timezone }: { currency: string, timezone?: string }) {
  const appSettings = useSettingsStore(s => s.settings);
  const salesVersion = useSalesStore(s => s.sales); // recompute when sales change (reactivity)
  const [modes, setModes] = useState<any[]>([]);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      // 1. Get mode structures
      const m = await paymentModesService.getAll();
      const order = ['cash', 'card', 'online'];
      m.sort((a: any, b: any) => order.indexOf(a.id) - order.indexOf(b.id));

      // 2. Fetch today's sales (Sale[] from the mirror)
      const tz = timezone || 'Asia/Karachi';
      const start = getStartOfDayInTimezone(new Date(), tz);
      const end = getEndOfDayInTimezone(new Date(), tz);
      const todaySales = await getSalesByDateRange(start.getTime(), end.getTime()).catch(() => []);

      // 3. Fetch today's standalone payments + expenses, then compute ONE net wallet total
      //    (shared with the Transactions header so both screens always agree).
      const startIso = start.toISOString();
      const endIso = end.toISOString();
      const [todayPayments, todayExpenses] = await Promise.all([
        localQuery<any>(
          `SELECT * FROM payments WHERE sale_id IS NULL AND created_at BETWEEN ? AND ?;`,
          [startIso, endIso]
        ).catch(() => []),
        localQuery<any>(
          `SELECT * FROM expenses WHERE spent_at BETWEEN ? AND ? AND deleted_at IS NULL;`,
          [startIso, endIso]
        ).catch(() => []),
      ]);

      const totals = computeWalletTotalsFromData(todaySales, todayExpenses, todayPayments);
      const creditGivenTotal = totals.creditGiven;
      const creditReceivedTotal = totals.creditReceived;

      // 5. Merge
      const finalModes = m.map((mode: any) => ({
        ...mode,
        balance: totals[mode.id as 'cash' | 'card' | 'online'] || 0
      }));

      if (appSettings?.enableCreditSales || (appSettings as any)?.enable_credit_sales) {
        finalModes.push({
          id: 'credit',
          name: 'Credit',
          icon: 'wallet',
          color: '#f59e0b',
          balance: creditGivenTotal - creditReceivedTotal,
          creditGiven: creditGivenTotal,
          creditRecovered: creditReceivedTotal,
        } as any);
      }

      if (alive) {
        setModes(finalModes);
      }
    };
    load();
    // Reactivity: re-run on explicit data-change events (Zustand sales dep covers most).
    const onChange = () => load();
    if (typeof window !== 'undefined') {
      window.addEventListener('sales-updated', onChange);
      window.addEventListener('settings-updated', onChange);
    }
    return () => {
      alive = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener('sales-updated', onChange);
        window.removeEventListener('settings-updated', onChange);
      }
    };
  }, [timezone, appSettings, salesVersion]);

  if (!modes.length) return null;
  return (
    <div className="mb-2">
      <div className="flex items-center justify-between mb-1">
        <p className="text-[11px] font-semibold text-neutral-700 dark:text-neutral-300 uppercase tracking-wider">
          {"Today's Drawer"}
        </p>
      </div>
      <div className={`grid gap-2 pt-2.5 ${modes.length <= 3 ? 'grid-cols-3' : 'grid-cols-2 sm:grid-cols-4'}`}>
        {modes.map((mode: any) => {
          const displayName = mode.id === 'credit'
            ? 'Credit Wallet'
            : mode.name?.toLowerCase().includes('wallet')
              ? mode.name
              : `${mode.name} Wallet`;
          const iconName = mode.id === 'cash'
            ? 'cashWallet'
            : mode.id === 'card'
              ? 'cardWallet'
              : mode.id === 'online'
                ? 'bankWallet'
                : 'expenses';

          return (
            <div
              key={mode.id}
              className="relative bg-white dark:bg-surface border border-neutral-200 dark:border-white/[0.08] rounded-xl h-16 sm:h-[68px] px-2 pt-2 pb-1 flex flex-col items-center justify-center text-center shadow-none hover:border-neutral-300 dark:hover:border-white/20 transition-all overflow-visible"
            >
              <div className="-mt-5 mb-0.5 shrink-0 flex items-center justify-center drop-shadow-md">
                <RealIcon name={iconName} size="xl" />
              </div>
              <span className="text-[13.5px] sm:text-[14px] font-mono font-bold tabular-nums text-neutral-900 dark:text-white leading-none">
                {formatCurrency(mode.balance, currency)}
              </span>
              <span className="text-[10px] sm:text-[10.5px] font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-tight mt-0.5 leading-none">
                {displayName}
              </span>
              {mode.id === 'credit' && (
                <span className="text-[8.5px] font-mono text-neutral-400 mt-0.5 leading-none">
                  Rec: {formatCurrency(mode.creditRecovered || 0, currency)}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
