import { useCustomersStore, useExpensesStore, useInventoryStore, usePaymentsStore, useSalesStore, useSettingsStore, useUiStore, useUsersStore } from '../../stores';
import React, { useState, useMemo, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import { useApp } from '../../context/SupabaseAppContext';
import { useAuth } from '../../context/AuthContext';
import { getTimezone } from '../../lib/dateUtils';
import { can } from '../../lib/permissions';
import { getCurrencySymbol } from '../../lib/currencies';
import { Sale } from '../../types';
import { ReceiptPrint } from '../pos/ReceiptPrint';
import { normalizePaymentMethod, salesService } from '../../lib/services';
import { TransactionDetailModal } from './TransactionDetailModal';
import { ExportButton } from '../../shared/export';
import { Button, RealIcon } from '../../shared/ui';
import { TransactionTable, computeWalletTotals, buildExportColumns, buildExportRows } from './TransactionTable';
import { TransactionFilters } from './TransactionFilters';
import { TransactionHeaderCards } from './TransactionHeaderCards';
import { WalletTimelineModal } from './WalletTimelineModal';
import type { WalletTimelineWallet } from '../../lib/walletTimeline';
import { useSessionState, readMemory } from '../../shared/navigation/navigationMemory';
import { isDraftSale, computeDateRange } from './TransactionsManager.utils';
import { getEffectiveTotal } from '../../lib/reportsUtils';
import { useCloudSearch } from './TransactionsManager.cloudSearch';

export function TransactionsManager() {
  const navigate = useNavigate();
  const location = useLocation();
  const appSettings = useSettingsStore(s => s.settings);
  const appSales = useSalesStore(s => s.sales);
  const appPendingReturnSaleId = useUiStore(s => s.pendingReturnSaleId);
  const appPendingSearch = useUiStore(s => s.pendingSearch);
  const appUsers = useUsersStore(s => s.users);
  const appExpenses = useExpensesStore(s => s.expenses);
  const appPayments = usePaymentsStore(s => s.payments);
  const appCustomers = useCustomersStore(s => s.customers);
  const appSuppliers = useInventoryStore(s => s.suppliers);
  const { loadMoreSales } = useApp();
  const { profile } = useAuth();
  // Profit/cost columns + export require view_profit (admin/manager by default, overridable per user)
  const isAdmin = can(profile, 'view_profit');
  const timezone = getTimezone(appSettings.country);
  const { retailEnabled, wholesaleEnabled } = appSettings;
  const showRetail = retailEnabled !== false;
  const showWholesale = !!wholesaleEnabled;
  const activeCardsCount = 2 + (showRetail ? 1 : 0) + (showWholesale ? 1 : 0);

  const [searchTerm, setSearchTerm] = useSessionState('tx:searchTerm', '');
  const [paymentFilter, setPaymentFilter] = useSessionState('tx:paymentFilter', 'all');
  const [dateFilter, setDateFilter] = useSessionState('tx:dateFilter', 'today');
  const [startDateInput, setStartDateInput] = useSessionState('tx:startDateInput', '');
  const [endDateInput, setEndDateInput] = useSessionState('tx:endDateInput', '');
  const [saleTypeFilter, setSaleTypeFilter] = useSessionState<'all' | 'retail' | 'wholesale'>('tx:saleTypeFilter', 'all');
  const [statusFilter, setStatusFilter] = useSessionState<'all' | 'sales' | 'refunds'>('tx:statusFilter', 'all');
  const [selectedCashier, setSelectedCashier] = useSessionState('tx:selectedCashier', 'all');
  const [selectedSalesman, setSelectedSalesman] = useSessionState('tx:selectedSalesman', 'all');
  const [_isLoadingMore, setIsLoadingMore] = useState(false);
  const [refreshKey, _setRefreshKey] = useState(0);
  const [isInitialLoading, setIsInitialLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    const fetchSales = async () => {
      try {
        const sales = await salesService.getAll();
        if (mounted && sales) {
          useSalesStore.getState().setSales(sales);
        }
      } catch (err) {
        console.error('[TransactionsManager] Failed to load sales:', err);
      } finally {
        if (mounted) setIsInitialLoading(false);
      }
    };

    fetchSales();

    const handleFocus = () => fetchSales();
    window.addEventListener('focus', handleFocus);

    const handleStorage = (e: StorageEvent) => {
      if (e.key === 'pos_last_sale_event') {
        fetchSales();
      }
    };
    window.addEventListener('storage', handleStorage);

    return () => {
      mounted = false;
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('storage', handleStorage);
    };
  }, [refreshKey]);

  const { isSearchingRemote } = useCloudSearch({
    searchTerm,
    paymentFilter,
    saleTypeFilter,
    selectedCashier,
    selectedSalesman,
    dateFilter,
    startDateInput,
    endDateInput,
    timezone,
    refreshKey,
    loadMoreSales,
  });

  const _handleLoadMore = async () => {
    setIsLoadingMore(true);
    await loadMoreSales(appSales.length, 100);
    setIsLoadingMore(false);
  };

  const [selectedTransaction, setSelectedTransaction] = useState<Sale | null>(null);
  const [reprintSale, setReprintSale] = useState<Sale | null>(null);
  const [walletTimeline, setWalletTimeline] = useState<WalletTimelineWallet | null>(() => {
    const saved = readMemory<{ open?: boolean; wallet?: WalletTimelineWallet }>(`walletTimeline:${location.pathname}`);
    return saved?.open ? (saved.wallet || 'all') : null;
  });
  const reopenSaleId = (location.state as any)?.reopenSaleId || null;
  const reopenConsumedRef = React.useRef<string | null>(null);
  useEffect(() => {
    if (!reopenSaleId || walletTimeline) return;
    if (reopenConsumedRef.current === reopenSaleId) return;
    const sale = (appSales || []).find((s: any) => String(s.id) === String(reopenSaleId));
    if (sale) {
      reopenConsumedRef.current = reopenSaleId;
      setSelectedTransaction(sale);
      try { window.history.replaceState({ ...(window.history.state || {}), usr: null }, ''); } catch {}
    }
  }, [reopenSaleId, walletTimeline, appSales]);

  React.useEffect(() => {
    if (appPendingReturnSaleId) {
      const saleToOpen = appSales.find(s => s.id === appPendingReturnSaleId);
      if (saleToOpen) {
        setSelectedTransaction(saleToOpen);
      }
      useUiStore.getState().setPendingReturnSaleId(null);
    }
  }, [appPendingReturnSaleId, appSales]);

  const [currentPage, setCurrentPage] = useSessionState('tx:currentPage', 1);
  const [ITEMS_PER_PAGE, setPageSize] = useSessionState('tx:pageSize', 15);

  React.useEffect(() => {
    if (appPendingSearch) {
      setSearchTerm(appPendingSearch);
      setCurrentPage(1);
      useUiStore.getState().setPendingSearch(null);
    }
  }, [appPendingSearch]);

  const { startTs, endTs } = useMemo(() => computeDateRange(dateFilter, startDateInput, endDateInput, timezone), [dateFilter, startDateInput, endDateInput, timezone]);

  const filteredTransactions = useMemo(() => {
    return (appSales || []).filter(sale => {
      if (isDraftSale(sale)) return false;
      if (sale.status === 'pending' || sale.status === 'deleted' || sale.status === 'void') return false;
      const inv = sale.invoiceNumber ? String(sale.invoiceNumber).trim() : '';
      const rec = sale.receiptNumber ? String(sale.receiptNumber).trim() : '';
      if ((!inv || inv === 'undefined') && (!rec || rec === 'undefined')) return false;

      const saleTs = new Date(sale.timestamp).getTime();
      if (saleTs < startTs || saleTs > endTs) return false;

      const matchesSearch = !searchTerm.trim() || (
        (sale.receiptNumber ?? '').toLowerCase().includes(searchTerm.toLowerCase()) ||
        (sale.invoiceNumber ?? '').toLowerCase().includes(searchTerm.toLowerCase()) ||
        (sale.customerName ?? '').toLowerCase().includes(searchTerm.toLowerCase()) ||
        (sale.cashier ?? '').toLowerCase().includes(searchTerm.toLowerCase())
      );
      const matchesPayment = paymentFilter === 'all' ||
        sale.paymentMethod === paymentFilter ||
        (sale.paymentMethod === 'split' && (sale.splitPayments || []).some((sp: any) => sp.method === paymentFilter || normalizePaymentMethod(sp.method) === paymentFilter));
      const matchesSaleType = saleTypeFilter === 'all' || sale.saleType === saleTypeFilter || (!sale.saleType && saleTypeFilter === 'retail');
      const matchesCashier = selectedCashier === 'all' || sale.cashier === selectedCashier;
      const matchesSalesman = selectedSalesman === 'all' || sale.salesmanName === selectedSalesman;
      const matchesStatus =
        statusFilter === 'all' ||
        (statusFilter === 'sales'
          ? (sale.status !== 'refunded' && sale.status !== 'partially_refunded')
          : (sale.status === 'refunded' || sale.status === 'partially_refunded'));
      return matchesSearch && matchesPayment && matchesSaleType && matchesCashier && matchesSalesman && matchesStatus;
    }).sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }, [appSales, startTs, endTs, searchTerm, paymentFilter, saleTypeFilter, selectedCashier, selectedSalesman, statusFilter]);

  const totalRevenue = filteredTransactions.reduce((s, x) => s + getEffectiveTotal(x), 0);
  const totalItemsSold = filteredTransactions.reduce((s, x) => s + (x.items || []).reduce((i, item) => i + item.quantity, 0), 0);
  const retailSalesTotal = useMemo(() => {
    return filteredTransactions
      .filter(t => t.saleType === 'retail' || !t.saleType)
      .reduce((sum, t) => sum + getEffectiveTotal(t), 0);
  }, [filteredTransactions]);
  const wholesaleSalesTotal = useMemo(() => {
    return filteredTransactions
      .filter(t => t.saleType === 'wholesale')
      .reduce((sum, t) => sum + getEffectiveTotal(t), 0);
  }, [filteredTransactions]);
  const walletTotals = computeWalletTotals(filteredTransactions, appExpenses, appPayments, startTs, endTs);

  const totalPages = Math.ceil(filteredTransactions.length / ITEMS_PER_PAGE);
  const paginatedTransactions = filteredTransactions.slice(
    (currentPage - 1) * ITEMS_PER_PAGE,
    currentPage * ITEMS_PER_PAGE
  );

  const canEditSale = can(profile, 'edit_sale');
  const canDeleteSale = can(profile, 'delete_sale');

  const exportColumns = useMemo(() => buildExportColumns(isAdmin), [isAdmin]);
  const exportRows = useMemo(() => buildExportRows(filteredTransactions, appCustomers, appUsers, isAdmin, appSettings.country, appSettings.timezone), [filteredTransactions, appCustomers, appUsers, isAdmin, appSettings.country, appSettings.timezone]);

  return (
    <div className="main-content-scroll p-1 sm:p-4 lg:p-6 space-y-3 lg:space-y-4 max-w-[1400px] mx-auto">
      <div className="flex items-center justify-between gap-2 sm:gap-3 pb-1 border-b border-neutral-200 dark:border-white/[0.08]">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <Button
            variant="ghost"
            type="button"
            onClick={() => navigate('/pos')}
            icon={<ChevronLeft className="h-4 w-4" />}
            className="h-8 px-2.5 rounded text-neutral-500 hover:text-neutral-900 dark:hover:text-white border border-transparent hover:border-neutral-200 dark:hover:border-white/[0.08] shrink-0"
          >
            <span className="hidden sm:inline text-[12px] font-medium">POS</span>
          </Button>

          <div className="h-4 w-px bg-neutral-200 dark:bg-white/[0.08] hidden sm:block shrink-0" />

          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
            <RealIcon name="sales" size="sm" />
            <div className="min-w-0">
              <h1 className="text-[14px] sm:text-base font-semibold text-neutral-900 dark:text-white tracking-[-0.01em] leading-tight truncate">
                Sales & Transactions
              </h1>
              <p className="text-[11px] sm:text-[12px] text-neutral-500 font-normal tracking-tight mt-0.5">
                {isSearchingRemote ? "Searching all records..." : (
                  <>
                    <span className="font-mono font-medium text-neutral-700 dark:text-neutral-300">{filteredTransactions.length}</span> records
                  </>
                )}
              </p>
            </div>
          </div>
        </div>

        {isAdmin && (
          <ExportButton
            data={exportRows}
            columns={exportColumns}
            title="Sales Detailed Report"
            filtersSummary={`${appSettings.currency} • ${filteredTransactions.length} records`}
            currencySymbol={getCurrencySymbol(appSettings.currency)}
            className="h-8 !px-2.5 sm:!px-3 !text-[11px] sm:!text-[12px] !font-medium !rounded !shadow-none shrink-0"
          />
        )}
      </div>

      <TransactionHeaderCards
        totalRevenue={totalRevenue}
        retailSalesTotal={retailSalesTotal}
        wholesaleSalesTotal={wholesaleSalesTotal}
        totalItemsSold={totalItemsSold}
        walletTotals={walletTotals}
        appSettings={appSettings}
        showRetail={showRetail}
        showWholesale={showWholesale}
        activeCardsCount={activeCardsCount}
        onOpenWallet={(wallet) => setWalletTimeline(wallet)}
      />

      <TransactionFilters
        searchTerm={searchTerm}
        setSearchTerm={setSearchTerm}
        saleTypeFilter={saleTypeFilter}
        setSaleTypeFilter={setSaleTypeFilter}
        statusFilter={statusFilter}
        setStatusFilter={setStatusFilter}
        paymentFilter={paymentFilter}
        setPaymentFilter={setPaymentFilter}
        selectedCashier={selectedCashier}
        setSelectedCashier={setSelectedCashier}
        selectedSalesman={selectedSalesman}
        setSelectedSalesman={setSelectedSalesman}
        dateFilter={dateFilter}
        setDateFilter={setDateFilter}
        startDateInput={startDateInput}
        setStartDateInput={setStartDateInput}
        endDateInput={endDateInput}
        setEndDateInput={setEndDateInput}
        setCurrentPage={setCurrentPage}
      />

      <TransactionTable
        transactions={paginatedTransactions}
        filteredCount={filteredTransactions.length}
        isSearchingRemote={isSearchingRemote}
        isLoading={isInitialLoading}
        currency={appSettings.currency}
        country={appSettings.country}
        canEditSale={!!canEditSale}
        canDeleteSale={!!canDeleteSale}
        onView={setSelectedTransaction}
        onReprint={setReprintSale}
        currentPage={currentPage}
        totalPages={totalPages}
        onPageChange={setCurrentPage}
        pageSize={ITEMS_PER_PAGE}
        onPageSizeChange={setPageSize}
      />

      {selectedTransaction && (
        <TransactionDetailModal
          transaction={selectedTransaction}
          allTransactions={filteredTransactions}
          onNavigate={setSelectedTransaction}
          onClose={() => setSelectedTransaction(null)}
          onReprint={sale => setReprintSale(sale)}
        />
      )}
      {reprintSale && <ReceiptPrint sale={reprintSale} onClose={() => setReprintSale(null)} />}
      {walletTimeline && (
        <WalletTimelineModal
          initialWallet={walletTimeline}
          initialSaleId={reopenSaleId}
          onClose={() => setWalletTimeline(null)}
          transactions={filteredTransactions}
          expenses={appExpenses}
          payments={appPayments}
          startTs={startTs}
          endTs={endTs}
          currency={appSettings.currency}
          users={appUsers}
          customers={appCustomers}
          suppliers={appSuppliers}
        />
      )}
    </div>
  );
}
