import { useMemo } from 'react';
import { getAmountByMethod } from '../../../lib/services';

export function useFinancialStats(filteredSales: any[], filteredExpenses: any[], filteredPayments: any[] = [], appSettings?: any) {
  const walletStats = useMemo(() => {
    const methods = ['cash', 'card', 'online'];
    if (appSettings?.enableCreditSales) {
      methods.push('credit');
    }
    return methods.map(method => {
      const validSales = filteredSales.filter(s => s.status === 'completed' || s.status === 'partially_refunded' || s.status === 'refunded');
      const sales = validSales.reduce((a, x) => a + getAmountByMethod(x, method), 0);
      const retailSales = validSales.filter(s => (!s.saleType || s.saleType === 'retail')).reduce((a, x) => a + getAmountByMethod(x, method), 0);
      const wholesaleSales = validSales.filter(s => s.saleType === 'wholesale').reduce((a, x) => a + getAmountByMethod(x, method), 0);
      const expenses = filteredExpenses.filter(e => e.paymentMethod === method).reduce((a, x) => a + Number(x.amount), 0);
      const refunds = filteredSales.reduce((a, x) => {
        if (x.status === 'refunded') return a + getAmountByMethod(x, method);
        if (x.status === 'partially_refunded') {
          if (x.paymentMethod === 'split') {
            const ratio = getAmountByMethod(x, method) / (x.total || 1);
            return a + (x.refundedAmount || 0) * ratio;
          } else if (x.paymentMethod === method || (!x.paymentMethod && method === 'cash')) {
            return a + (x.refundedAmount || 0);
          }
        }
        return a;
      }, 0);

      // Customer payments received via this payment method (udhar wapas aaya — sale_id IS NULL)
      // Credit wallet shows nothing here — it shows the pending debt amount from sales above
      const customerPayments = method === 'credit'
        ? 0  // Credit wallet = outstanding debt from sales, not cash inflows
        : filteredPayments
            .filter(p => p.direction === 'in' && p.customerId &&
              (p.method === method || p.paymentType === method || p.paymentMode === method))
            .reduce((a, x) => a + Number(x.amount || 0), 0);

      // Credit wallet = outstanding credit given (sales − credit refunds). Cash/card/online =
      // net sales + customer repayments − refunds − expenses (one formula for every view).
      const net = sales + customerPayments - refunds - expenses;

      return { method, sales, expenses, refunds, customerPayments, net, retailSales, wholesaleSales };
    });
  }, [filteredSales, filteredExpenses, filteredPayments, appSettings]);

  return { walletStats };
}
