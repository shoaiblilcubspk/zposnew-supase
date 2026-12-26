import { Sale } from '../../types';
import { getAmountByMethod } from '../../lib/services';
import { getEffectiveTotal } from '../../lib/reportsUtils';
import { getCurrentActor } from '../../lib/auth/actor';
import { formatAppDate, formatAppTime } from '../../lib/dateUtils';
import { formatNumberWithPrecision } from '../../lib/currencies';
import { BadgeTone } from '../../shared/ui';
import { computeWalletTotalsFromData } from '../../lib/walletTotals';

export const getStatusTone = (status: string): BadgeTone => {
  switch (status) {
    case 'completed':
    case 'draft': return 'success';
    case 'pending':
    case 'partially_refunded': return 'warning';
    case 'refunded': return 'danger';
    default: return 'neutral';
  }
};

const getSaleTypeLabel = (type?: string) => {
  switch (type) {
    case 'wholesale': return 'Wholesale';
    default: return 'Retail';
  }
};

const getStatusLabel = (status?: string) => {
  switch (status) {
    case 'refunded': return 'Refunded';
    case 'partially_refunded': return 'Partially Refunded';
    case 'voided': return 'Voided';
    case 'pending': return 'Pending';
    default: return 'Completed';
  }
};

export const computeWalletTotals = (
  filteredTransactions: Sale[],
  appExpenses: any[],
  appPayments: any[],
  startTs: number,
  endTs: number,
) => computeWalletTotalsFromData(filteredTransactions, appExpenses, appPayments, startTs, endTs);

export const buildExportColumns = (isAdmin: boolean) => {
  const cols: any[] = [
    { key: 'date', label: "Date" },
    { key: 'time', label: "Time" },
    { key: 'invoiceNumber', label: "Invoice Number" },
    { key: 'receiptNumber', label: "Receipt Number" },
    { key: 'customerName', label: "Customer Name" },
    { key: 'customerPhone', label: "Customer Phone" },
    { key: 'cashier', label: "Cashier" },
    { key: 'cashierAt', label: "Cashier @Username" },
    { key: 'salesmanName', label: "Salesman" },
    { key: 'itemsList', label: "Items List" },
    { key: 'totalItemsQty', label: "Items Qty", format: 'number' as const },
    { key: 'saleType', label: "Sale Type" },
    { key: 'paymentMethod', label: "Payment Method" },
    { key: 'subtotal', label: "Subtotal", format: 'currency' as const },
    { key: 'discountAmount', label: "Discount", format: 'currency' as const },
    { key: 'taxAmount', label: "Tax", format: 'currency' as const },
    { key: 'refundedAmount', label: "Refunded", format: 'currency' as const },
    { key: 'total', label: "Net Revenue", format: 'currency' as const },
    { key: 'status', label: "Status" },
  ];
  if (isAdmin) {
    cols.push(
      { key: 'costOfGoods', label: "Cost of Goods", format: 'currency' as const },
      { key: 'grossProfit', label: "Gross Profit", format: 'currency' as const },
    );
  }
  return cols;
};

export const buildExportRows = (
  filteredTransactions: Sale[],
  appCustomers: any[],
  appUsers: any[],
  isAdmin: boolean,
  country: string,
  timezone: string,
) => {
  return filteredTransactions.map(sale => {
    const customer = sale.customerId ? appCustomers.find(c => c.id === sale.customerId) : null;
    const customerName = customer?.name || sale.customerName || 'Walk-in';
    const customerPhone = customer?.phone || '';
    const cashierUser = appUsers.find(u => u.name === sale.cashier || u.email === sale.cashier);
    const cashierName = sale.cashier || getCurrentActor().name;
    const cashierAt = cashierUser?.username ? `@${cashierUser.username}` : '';

    const saleItems = sale.items || [];
    const itemsList = saleItems.map(item => {
      const sku = item.product?.sku ? ` [${item.product.sku}]` : '';
      return `${item.product?.name || 'Item'}${sku} x ${item.quantity} @ ${formatNumberWithPrecision(item.price || 0)}`;
    }).join('; ');

    const totalItemsQty = saleItems.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
    const dateObj = new Date(sale.timestamp);

    const totalCostLocal = saleItems.reduce((sum, item) => {
      return sum + (item.purchaseCost ?? (item.product?.cost || 0) * item.quantity);
    }, 0);

    // Match the Sales Report / on-screen figures: revenue is NET of refunds so a
    // refunded/partially-refunded sale is never overstated. Fully refunded → 0 (goods back
    // → COGS 0 too); partial → total minus the refunded portion.
    const refundedAmount = Number(sale.refundedAmount) || 0;
    const isRefunded = sale.status === 'refunded' || sale.status === 'deleted' || (sale as any).isDeleted;
    const netTotal = isRefunded ? 0 : getEffectiveTotal(sale);
    const grossTotal = Number(sale.total) || 0;
    const netRatio = grossTotal !== 0 ? netTotal / grossTotal : 1;
    const netCogs = isRefunded ? 0 : totalCostLocal * netRatio;

    return {
      date: formatAppDate(dateObj, country),
      time: formatAppTime(dateObj, timezone),
      invoiceNumber: sale.invoiceNumber || '',
      receiptNumber: sale.receiptNumber || '',
      customerName,
      customerPhone,
      cashier: cashierName,
      cashierAt,
      salesmanName: sale.salesmanName || '',
      itemsList,
      totalItemsQty,
      saleType: getSaleTypeLabel(sale.saleType),
      paymentMethod: sale.paymentMethod || '',
      subtotal: sale.subtotal,
      discountAmount: sale.discountAmount,
      taxAmount: sale.taxAmount,
      refundedAmount,
      total: netTotal,
      status: getStatusLabel(sale.status),
      ...(isAdmin ? { costOfGoods: netCogs, grossProfit: netTotal - netCogs } : {}),
    };
  });
};
