/**
 * Unified Inventory Stock Timeline — every stock movement (IN / OUT / RETURN / ADJUST /
 * reversal) in one shared view with filters, user/date/category/supplier search and shared
 * pagination. Mirrors the per-product Movement History; state is remembered across drill-downs.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Ban, History, Plus } from 'lucide-react';
import { Button, DateRangePicker, EmptyState, Pagination } from '../../shared/ui';
import { SearchableSelect } from '../../shared/ui/SearchableSelect';
import { SharedSearchBar } from '../../shared/modules/search-and-list';
import { formatAppDate, formatAppTime } from '../../lib/dateUtils';
import { useSettingsStore } from '../../stores';
import { getInventoryStockTimeline, type InventoryTimelineRow } from '../../lib/services/inventory/inventoryLedgerRepository';
import { computeDateBoundaries } from './purchaseHistoryUtils';
import { useSessionState } from '../../shared/navigation/navigationMemory';
import { getSaleById } from '../../lib/services/sales/salesRepository';
import { TransactionDetailModal } from '../transactions/TransactionDetailModal';
import { ReceiptPrint } from '../pos/ReceiptPrint';
import { getCurrentActor } from '../../lib/auth/actor';

type FilterType = 'ALL' | 'IN' | 'OUT' | 'ADJUST' | 'RETURN';

function classify(row: InventoryTimelineRow) {
  const rawQty = Number(row.quantity) || 0;
  const typeUpper = String(row.type || '').toUpperCase();
  const refUpper = String(row.referenceType || '').toUpperCase();
  const note = String(row.notes || '').toLowerCase();
  const isOut = rawQty < 0 || typeUpper === 'INVENTORY_OUT';
  let label = 'Stock Movement';
  if (note.includes('edit')) label = 'Sale Edited';
  else if (note.includes('delet') || note.includes('void')) label = 'Sale Deleted / Reversal';
  else if (refUpper === 'RETURN' || typeUpper === 'RETURN' || note.includes('return') || note.includes('refund')) label = note.includes('partial') ? 'Partial Refund' : 'POS Return';
  else if (refUpper === 'PURCHASE' || typeUpper === 'RESTOCK' || typeUpper === 'STOCK_IN' || note.includes('purchase')) label = 'Restock / Purchase';
  else if (typeUpper === 'INITIAL' || note.includes('initial')) label = 'Initial Stock';
  else if (refUpper === 'AUDIT' || typeUpper === 'AUDIT' || note.includes('audit')) label = 'Stock Audit';
  else if (typeUpper === 'ADJUSTMENT' || refUpper === 'ADJUSTMENT' || note.includes('adjust')) label = 'Adjustment';
  else if (refUpper === 'SALE' || typeUpper === 'SALE' || note.includes('sale')) label = 'POS Sale';
  return {
    rawQty,
    qty: Math.abs(rawQty),
    direction: isOut ? 'OUT' as const : 'IN' as const,
    label,
    isOut,
    date: row.createdAt ? new Date(row.createdAt) : new Date(),
    user: row.userId || getCurrentActor().name,
  };
}

interface Props {
  onNewStockIn: () => void;
  onShowProcurement: () => void;
}

export function InventoryStockTimeline({ onNewStockIn, onShowProcurement }: Props) {
  const appSettings = useSettingsStore((s) => s.settings);
  const [rows, setRows] = useState<InventoryTimelineRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useSessionState('inventoryStockTimeline:search', '');
  const [typeFilter, setTypeFilter] = useSessionState<FilterType>('inventoryStockTimeline:type', 'ALL');
  const [userFilter, setUserFilter] = useSessionState('inventoryStockTimeline:user', 'All');
  const [categoryFilter, setCategoryFilter] = useSessionState('inventoryStockTimeline:category', 'All');
  const [supplierFilter, setSupplierFilter] = useSessionState('inventoryStockTimeline:supplier', 'All');
  const [dateRange, setDateRange] = useSessionState('inventoryStockTimeline:range', 'last30');
  const [startDateInput, setStartDateInput] = useSessionState('inventoryStockTimeline:start', '');
  const [endDateInput, setEndDateInput] = useSessionState('inventoryStockTimeline:end', '');
  const [page, setPage] = useSessionState('inventoryStockTimeline:page', 1);
  const [pageSize, setPageSize] = useSessionState('inventoryStockTimeline:pageSize', 25);
  const [selectedSale, setSelectedSale] = useState<any | null>(null);
  const [reprintSale, setReprintSale] = useState<any | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const data = await getInventoryStockTimeline();
        if (active) setRows(data || []);
      } catch (err) {
        console.error('[InventoryStockTimeline] load failed', err);
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    const onChange = () => void load();
    window.addEventListener('inventory-tx-created', onChange);
    window.addEventListener('sales-updated', onChange);
    return () => {
      active = false;
      window.removeEventListener('inventory-tx-created', onChange);
      window.removeEventListener('sales-updated', onChange);
    };
  }, []);

  const classified = useMemo(() => rows.map((r) => ({ row: r, c: classify(r) })), [rows]);
  const usersList = useMemo(() => ['All', ...Array.from(new Set(classified.map(({ c }) => c.user).filter(Boolean)))], [classified]);
  const categories = useMemo(() => ['All', ...Array.from(new Set(rows.map((r) => r.category).filter(Boolean)))], [rows]);
  const suppliers = useMemo(() => ['All', ...Array.from(new Set(rows.map((r) => r.supplierName).filter(Boolean)))], [rows]);
  const boundaries = useMemo(
    () => computeDateBoundaries(dateRange, startDateInput, endDateInput, appSettings?.country || 'PK'),
    [dateRange, startDateInput, endDateInput, appSettings?.country]
  );

  const filtered = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return classified.filter(({ row, c }) => {
      if (typeFilter === 'IN' && c.direction !== 'IN') return false;
      if (typeFilter === 'OUT' && c.direction !== 'OUT') return false;
      if (typeFilter === 'ADJUST' && !/adjust|audit|initial/i.test(c.label)) return false;
      if (typeFilter === 'RETURN' && !/return|refund/i.test(c.label)) return false;
      if (userFilter !== 'All' && c.user !== userFilter) return false;
      if (categoryFilter !== 'All' && row.category !== categoryFilter) return false;
      if (supplierFilter !== 'All' && row.supplierName !== supplierFilter) return false;
      if (c.date < boundaries.start || c.date > boundaries.end) return false;
      if (q && ![row.productName, row.sku, row.category, row.supplierName, row.notes, row.referenceId, c.label, c.user].some((v) => String(v || '').toLowerCase().includes(q))) return false;
      return true;
    });
  }, [classified, typeFilter, userFilter, categoryFilter, supplierFilter, boundaries, searchTerm]);

  const totalIn = useMemo(() => filtered.filter(x => x.c.direction === 'IN').reduce((s, x) => s + x.c.qty, 0), [filtered]);
  const totalOut = useMemo(() => filtered.filter(x => x.c.direction === 'OUT').reduce((s, x) => s + x.c.qty, 0), [filtered]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageRows = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  const openRow = async ({ row }: { row: InventoryTimelineRow; c: ReturnType<typeof classify> }) => {
    if (row.referenceType === 'SALE' || row.referenceType === 'RETURN') {
      const sale = await getSaleById(row.referenceId);
      if (sale) { setSelectedSale(sale); return; }
    }
    if (row.productId) {
      window.dispatchEvent(new CustomEvent('open-product-hub', { detail: row.productId }));
    }
  };

  const filterOptions: Array<{ id: FilterType; label: string }> = [
    { id: 'ALL', label: 'All' }, { id: 'IN', label: 'IN' }, { id: 'OUT', label: 'OUT' },
    { id: 'ADJUST', label: 'Adjust' }, { id: 'RETURN', label: 'Return' },
  ];

  return (
    <div className="space-y-4 animate-in fade-in duration-300">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { label: 'Total Stock In', value: totalIn.toLocaleString(), icon: <ArrowDownLeft className="h-4 w-4 text-emerald-500" /> },
          { label: 'Total Stock Out', value: totalOut.toLocaleString(), icon: <ArrowUpRight className="h-4 w-4 text-rose-500" /> },
          { label: 'Net Movement', value: (totalIn - totalOut).toLocaleString(), icon: <History className="h-4 w-4 text-primary" /> },
          { label: 'Total Entries', value: filtered.length.toLocaleString(), icon: <Ban className="h-4 w-4 text-neutral-400" /> },
        ].map((s) => (
          <div key={s.label} className="bg-white dark:bg-surface border border-neutral-200 dark:border-white/[0.08] rounded-md p-3.5 shadow-none">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium uppercase tracking-wider text-neutral-500 dark:text-neutral-400">{s.label}</span>
              {s.icon}
            </div>
            <div className="mt-1.5 text-xl sm:text-2xl font-bold font-mono tabular-nums text-neutral-900 dark:text-white">{s.value}</div>
          </div>
        ))}
      </div>

      <div className="bg-white dark:bg-surface p-2.5 rounded-md border border-neutral-200 dark:border-white/[0.08] shadow-none space-y-2.5">
        <div className="flex flex-col lg:flex-row gap-2.5">
          <div className="flex-1 min-w-[200px]">
            <SharedSearchBar value={searchTerm} onChange={(v) => { setSearchTerm(v); setPage(1); }} placeholder="Search product, SKU, user, reference..." />
          </div>
          <div className="flex flex-wrap gap-1 bg-neutral-100 dark:bg-white/[0.04] p-0.5 rounded-md border border-neutral-200 dark:border-white/[0.08] w-fit">
            {filterOptions.map((f) => (
              <button key={f.id} type="button" onClick={() => { setTypeFilter(f.id); setPage(1); }} className={`px-2.5 py-1 rounded text-[12px] font-semibold uppercase tracking-wider ${typeFilter === f.id ? 'bg-white dark:bg-surface text-neutral-900 dark:text-white border border-neutral-200 dark:border-white/[0.08]' : 'text-neutral-600 dark:text-neutral-400'}`}>{f.label}</button>
            ))}
          </div>
          <div className="flex gap-2 shrink-0">
            <Button type="button" variant="secondary" size="sm" onClick={onShowProcurement} className="whitespace-nowrap">Procurement</Button>
            <Button type="button" variant="primary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={onNewStockIn} className="whitespace-nowrap">New Stock In</Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex-1 min-w-[140px]"><SearchableSelect label="USER" options={usersList.map(u => ({ id: u, label: u === 'All' ? 'All' : u }))} value={userFilter} onChange={(v) => { setUserFilter(v); setPage(1); }} /></div>
          <div className="flex-1 min-w-[140px]"><SearchableSelect label="CATEGORY" options={categories.map(c => ({ id: c, label: c === 'All' ? 'All' : c }))} value={categoryFilter} onChange={(v) => { setCategoryFilter(v); setPage(1); }} /></div>
          <div className="flex-1 min-w-[140px]"><SearchableSelect label="SUPPLIER" options={suppliers.map(s => ({ id: s, label: s === 'All' ? 'All' : s }))} value={supplierFilter} onChange={(v) => { setSupplierFilter(v); setPage(1); }} /></div>
          <DateRangePicker
            preset={dateRange}
            presets={[{ id: 'today', label: 'TODAY' }, { id: 'yesterday', label: 'YESTERDAY' }, { id: 'last7', label: 'LAST 7 DAYS' }, { id: 'last30', label: 'LAST 30 DAYS' }, { id: 'thisMonth', label: 'THIS MONTH' }, { id: 'lastMonth', label: 'PREVIOUS MONTH' }, { id: 'custom', label: 'CUSTOM RANGE' }]}
            onPresetChange={(v) => { setDateRange(v); setPage(1); }}
            startDate={startDateInput}
            endDate={endDateInput}
            onStartDateChange={setStartDateInput}
            onEndDateChange={setEndDateInput}
            label="RANGE"
            className="flex-1 min-w-[160px]"
          />
        </div>
      </div>

      <div className="bg-white dark:bg-surface rounded-md border border-neutral-200 dark:border-white/[0.08] overflow-hidden shadow-none">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-neutral-50 dark:bg-white/[0.02] border-b border-neutral-200 dark:border-white/[0.08]">
                <th className="px-3.5 py-2 text-[11px] font-medium text-neutral-500 uppercase tracking-wider">Date / Time</th>
                <th className="px-3.5 py-2 text-[11px] font-medium text-neutral-500 uppercase tracking-wider">Product</th>
                <th className="px-3.5 py-2 text-[11px] font-medium text-neutral-500 uppercase tracking-wider">Movement</th>
                <th className="px-3.5 py-2 text-[11px] font-medium text-neutral-500 uppercase tracking-wider">User</th>
                <th className="px-3.5 py-2 text-[11px] font-medium text-neutral-500 uppercase tracking-wider">Reference / Notes</th>
                <th className="px-3.5 py-2 text-[11px] font-medium text-neutral-500 uppercase tracking-wider text-right">Qty Change</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={6} className="px-4 py-10 text-center text-[13px] text-neutral-500">Loading stock timeline...</td></tr>
              ) : pageRows.length === 0 ? (
                <tr><td colSpan={6} className="px-4 py-10"><EmptyState compact icon={<History className="h-6 w-6 text-neutral-400" />} title="No stock movements found" subtext="Adjust filters or record a stock action" /></td></tr>
              ) : pageRows.map(({ row, c }) => (
                <tr key={row.id} onClick={() => void openRow({ row, c })} className="border-b border-neutral-200/70 dark:border-white/[0.06] last:border-b-0 hover:bg-neutral-50 dark:hover:bg-white/[0.02] cursor-pointer click-respond active:scale-[0.99]" title="Open product / invoice">
                  <td className="px-3.5 py-2.5 text-[12px] font-mono text-neutral-700 dark:text-neutral-300 whitespace-nowrap">
                    <div>{formatAppDate(c.date, appSettings?.country)}</div>
                    <div className="text-[11px] text-neutral-500">{formatAppTime(c.date, appSettings?.country)}</div>
                  </td>
                  <td className="px-3.5 py-2.5">
                    <div className="text-[12.5px] font-semibold text-neutral-900 dark:text-white">{row.productName}</div>
                    <div className="text-[11px] font-mono text-neutral-500">{row.sku || '—'}{row.category ? ` • ${row.category}` : ''}</div>
                  </td>
                  <td className="px-3.5 py-2.5">
                    <div className="text-[12px] font-medium text-neutral-800 dark:text-neutral-200">{c.label}</div>
                    {row.notes && <div className="text-[11px] text-neutral-500 truncate max-w-[220px]">{row.notes}</div>}
                  </td>
                  <td className="px-3.5 py-2.5 text-[12px] text-neutral-700 dark:text-neutral-300">{c.user}</td>
                  <td className="px-3.5 py-2.5 text-[11px] font-mono text-neutral-500">{row.supplierName || row.referenceId || '—'}</td>
                  <td className={`px-3.5 py-2.5 text-right text-[12px] font-mono font-bold ${c.direction === 'IN' ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                    {c.direction === 'IN' ? '+' : '-'}{c.qty} <span className="text-[10px] font-semibold">{c.direction}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="px-3.5 py-2.5 bg-neutral-50 dark:bg-white/[0.02] border-t border-neutral-200 dark:border-white/[0.08] flex items-center justify-between">
          <span className="text-[11px] text-neutral-500 font-mono">{filtered.length} movements</span>
          <Pagination page={safePage} totalPages={totalPages} onPageChange={setPage} totalItems={filtered.length} pageSize={pageSize} onPageSizeChange={(s) => { setPageSize(s); setPage(1); }} />
        </div>
      </div>

      {selectedSale && (
        <TransactionDetailModal
          transaction={selectedSale}
          allTransactions={[]}
          onNavigate={setSelectedSale}
          onClose={() => setSelectedSale(null)}
          onBack={() => setSelectedSale(null)}
          onReprint={(sale) => setReprintSale(sale)}
        />
      )}
      {reprintSale && <ReceiptPrint sale={reprintSale} onClose={() => setReprintSale(null)} />}
    </div>
  );
}
