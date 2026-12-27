import React from 'react';
import { formatCurrency } from '../../lib/currencies';
import { RealIcon } from '../../shared/ui';
import { TrendingUp, Store, Package, Wallet } from 'lucide-react';

interface Props {
  totalRevenue: number;
  retailSalesTotal: number;
  wholesaleSalesTotal: number;
  totalItemsSold: number;
  walletTotals: { cash: number; card: number; online: number; creditReceived?: number; creditGiven?: number; creditRecovered?: number };
  appSettings: any;
  showRetail: boolean;
  showWholesale: boolean;
  activeCardsCount: number;
  onOpenWallet?: (wallet: 'all' | 'cash' | 'card' | 'online' | 'credit') => void;
}

export function TransactionHeaderCards({
  totalRevenue, retailSalesTotal, wholesaleSalesTotal, totalItemsSold,
  walletTotals, appSettings, showRetail, showWholesale, activeCardsCount, onOpenWallet
}: Props) {
  return (
    <div className="space-y-3">
      {/* Top Metric Strip */}
      <div className={`grid grid-cols-2 gap-3 ${activeCardsCount === 5
        ? "sm:grid-cols-3 lg:grid-cols-5"
        : activeCardsCount === 4
          ? "sm:grid-cols-2 lg:grid-cols-4"
          : "sm:grid-cols-3"
        }`}>
        <div className="bg-white dark:bg-surface border border-neutral-200 dark:border-white/[0.08] rounded-md p-3.5 shadow-none transition-colors duration-100">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold tracking-tight text-neutral-700 dark:text-neutral-300">
              Total Revenue
            </span>
            <TrendingUp className="w-4 h-4 text-neutral-500 dark:text-neutral-400" />
          </div>
          <div className="mt-1.5 text-xl sm:text-2xl font-bold tracking-tight text-neutral-900 dark:text-white font-mono tabular-nums">
            {formatCurrency(totalRevenue, appSettings.currency)}
          </div>
        </div>

        {showRetail && (
          <div className="bg-white dark:bg-surface border border-neutral-200 dark:border-white/[0.08] rounded-md p-3.5 shadow-none transition-colors duration-100">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold tracking-tight text-neutral-700 dark:text-neutral-300">
                Retail Sales
              </span>
              <Store className="w-4 h-4 text-neutral-500 dark:text-neutral-400" />
            </div>
            <div className="mt-1.5 text-xl sm:text-2xl font-bold tracking-tight text-neutral-900 dark:text-white font-mono tabular-nums">
              {formatCurrency(retailSalesTotal, appSettings.currency)}
            </div>
          </div>
        )}

        {showWholesale && (
          <div className="bg-white dark:bg-surface border border-neutral-200 dark:border-white/[0.08] rounded-md p-3.5 shadow-none transition-colors duration-100">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold tracking-tight text-neutral-700 dark:text-neutral-300">
                Wholesale Sales
              </span>
              <Package className="w-4 h-4 text-neutral-500 dark:text-neutral-400" />
            </div>
            <div className="mt-1.5 text-xl sm:text-2xl font-bold tracking-tight text-neutral-900 dark:text-white font-mono tabular-nums">
              {formatCurrency(wholesaleSalesTotal, appSettings.currency)}
            </div>
          </div>
        )}

        <div className="bg-white dark:bg-surface border border-neutral-200 dark:border-white/[0.08] rounded-md p-3.5 shadow-none transition-colors duration-100">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold tracking-tight text-neutral-700 dark:text-neutral-300">
              Items Sold
            </span>
            <Package className="w-4 h-4 text-neutral-500 dark:text-neutral-400" />
          </div>
          <div className="mt-1.5 text-xl sm:text-2xl font-bold tracking-tight text-neutral-900 dark:text-white font-mono tabular-nums">
            {totalItemsSold}
          </div>
        </div>
      </div>

      {/* Wallets & Cash Flow Breakdown */}
      <div className="bg-white dark:bg-surface p-3 sm:p-3.5 rounded-md border border-neutral-200 dark:border-white/[0.08] shadow-none space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold tracking-tight text-neutral-700 dark:text-neutral-300">
            <Wallet className="h-4 w-4 text-neutral-500 dark:text-neutral-400" />
            <span>Wallet Balances</span>
          </div>
          {onOpenWallet && (
            <button
              type="button"
              onClick={() => onOpenWallet('all')}
              className="h-7 px-2.5 rounded border border-neutral-200 dark:border-white/[0.08] text-[11px] font-semibold text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-white/[0.05]"
            >
              Timeline
            </button>
          )}
        </div>

        <div className={`grid ${(appSettings.enableCreditSales || appSettings.enable_credit_sales) ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-1 sm:grid-cols-3'} gap-2 sm:gap-3`}>
          <div role="button" tabIndex={0} onClick={() => onOpenWallet?.('cash')} className="bg-neutral-50/70 dark:bg-white/[0.02] border border-neutral-200 dark:border-white/[0.08] rounded-md p-2.5 sm:p-3 flex items-center gap-2.5 sm:gap-3 transition-colors hover:border-neutral-300 dark:hover:border-white/20 cursor-pointer">
            <div className="shrink-0 flex items-center justify-center">
              <RealIcon name="cashWallet" size={28} className="sm:hidden" />
              <RealIcon name="cashWallet" size={34} className="hidden sm:inline-block" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[10px] sm:text-[11px] font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-tight truncate">
                Cash Wallet
              </p>
              <p className="text-[13px] sm:text-[15px] font-mono font-bold tabular-nums text-neutral-900 dark:text-white leading-tight mt-0.5 truncate">
                {formatCurrency(walletTotals.cash, appSettings.currency)}
              </p>
            </div>
          </div>

          <div role="button" tabIndex={0} onClick={() => onOpenWallet?.('card')} className="bg-neutral-50/70 dark:bg-white/[0.02] border border-neutral-200 dark:border-white/[0.08] rounded-md p-2.5 sm:p-3 flex items-center gap-2.5 sm:gap-3 transition-colors hover:border-neutral-300 dark:hover:border-white/20 cursor-pointer">
            <div className="shrink-0 flex items-center justify-center">
              <RealIcon name="cardWallet" size={28} className="sm:hidden" />
              <RealIcon name="cardWallet" size={34} className="hidden sm:inline-block" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[10px] sm:text-[11px] font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-tight truncate">
                Card Wallet
              </p>
              <p className="text-[13px] sm:text-[15px] font-mono font-bold tabular-nums text-neutral-900 dark:text-white leading-tight mt-0.5 truncate">
                {formatCurrency(walletTotals.card, appSettings.currency)}
              </p>
            </div>
          </div>

          <div role="button" tabIndex={0} onClick={() => onOpenWallet?.('online')} className="bg-neutral-50/70 dark:bg-white/[0.02] border border-neutral-200 dark:border-white/[0.08] rounded-md p-2.5 sm:p-3 flex items-center gap-2.5 sm:gap-3 transition-colors hover:border-neutral-300 dark:hover:border-white/20 cursor-pointer">
            <div className="shrink-0 flex items-center justify-center">
              <RealIcon name="bankWallet" size={28} className="sm:hidden" />
              <RealIcon name="bankWallet" size={34} className="hidden sm:inline-block" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[10px] sm:text-[11px] font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-tight truncate">
                Online
              </p>
              <p className="text-[13px] sm:text-[15px] font-mono font-bold tabular-nums text-neutral-900 dark:text-white leading-tight mt-0.5 truncate">
                {formatCurrency(walletTotals.online, appSettings.currency)}
              </p>
            </div>
          </div>

          {(appSettings.enableCreditSales || appSettings.enable_credit_sales) && (
            <div role="button" tabIndex={0} onClick={() => onOpenWallet?.('credit')} className="bg-neutral-50/70 dark:bg-white/[0.02] border border-neutral-200 dark:border-white/[0.08] rounded-md p-2.5 sm:p-3 flex items-center gap-2.5 sm:gap-3 transition-colors hover:border-neutral-300 dark:hover:border-white/20 cursor-pointer">
              <div className="shrink-0 flex items-center justify-center">
                <RealIcon name="expenses" size={28} className="sm:hidden" />
                <RealIcon name="expenses" size={34} className="hidden sm:inline-block" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-[10px] sm:text-[11px] font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-tight truncate">
                  Credit Wallet
                </p>
                <p className="text-[13px] sm:text-[15px] font-mono font-bold tabular-nums text-neutral-900 dark:text-white leading-tight mt-0.5 truncate">
                  {formatCurrency((walletTotals.creditGiven || 0) - (walletTotals.creditRecovered || 0), appSettings.currency)}
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
