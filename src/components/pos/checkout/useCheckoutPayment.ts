import { useRef } from 'react';
import { Sale } from '../../../types';
import { useProductsStore, useSalesStore, useCartStore, useUsersStore } from '../../../stores';
import { salesService, productsService, generateId } from '../../../lib/services';
import { sonner } from '../../../lib/sonner';
import { useAuth } from '../../../context/AuthContext';
import { useInvoiceGeneration } from '../../../hooks/useInvoice';
import { useActionGuard } from '../../../hooks/useActionGuard';
import { getCurrentActor } from '../../../lib/auth/actor';

interface UseCheckoutPaymentProps {
  appSettings: any;
  checkoutCartItems: any[];
  appSelectedCustomer: any;
  subtotal: number;
  totalDiscount: number;
  finalTax: number;
  finalTotal: number;
  appBillDiscountValue: number;
  appBillDiscountType: string;
  paymentMethod: string;
  salesmanId: string;
  saleNotes: string;
  appliedDiscounts: any[];
  freeGifts: any[];
  amountPaid: string;
  change: number;
  splitMethodA: string;
  splitAmountA: string;
  splitMethodB: string;
  splitAmountB: string;
  saleType: string;
  extraCharges: any[];
  editingSale: any;
  appEditingSaleId: string | null;
  onComplete: (sale: Sale) => void;
  setShowReceipt: (v: boolean) => void;
  setCompletedSale: (v: Sale | null) => void;
  orderType?: 'counter' | 'takeaway' | 'delivery' | 'pickup';
  deliveryAddress?: string;
  customerNotes?: string;
  courierName?: string;
  trackingNumber?: string;
  staffNotes?: string;
}

export function useCheckoutPayment({
  appSettings,
  checkoutCartItems,
  appSelectedCustomer,
  subtotal,
  totalDiscount,
  finalTax,
  finalTotal,
  appBillDiscountValue,
  appBillDiscountType,
  paymentMethod,
  salesmanId,
  saleNotes,
  appliedDiscounts,
  freeGifts,
  amountPaid,
  change,
  splitMethodA,
  splitAmountA,
  splitMethodB,
  splitAmountB,
  saleType,
  extraCharges,
  editingSale,
  appEditingSaleId,
  onComplete,
  setShowReceipt,
  setCompletedSale,
  orderType,
  deliveryAddress,
  customerNotes,
  courierName,
  trackingNumber,
  staffNotes,
}: UseCheckoutPaymentProps) {
  const editNewIdRef = useRef<{ oldId: string; newId: string } | null>(null);
  
  const appProducts = useProductsStore(s => s.products);
  const appSalesmen = useUsersStore(s => s.salesmen);
  const appUsers = useUsersStore(s => s.users);
  
  const { profile } = useAuth();
  const generateInvoice = useInvoiceGeneration();

  const refreshAffectedProducts = async (sales: (Sale | undefined)[]) => {
    const ids = new Set<string>();
    for (const sale of sales) {
      if (!sale) continue;
      for (const it of sale.items || []) {
        const pid = (it as any).product?.id || (it as any).productId;
        if (pid) ids.add(pid);
        const addons = (it as any).addonItems || [];
        for (const a of addons) {
          const aid = a.addon?.addonProductId || a.addon?.productId || a.productId;
          if (aid) ids.add(aid);
        }
      }
    }
    if (ids.size === 0) return;
    for (const id of ids) {
      try {
        const p = await productsService.getById(id);
        if (p) {
          useProductsStore.getState().updateProduct(p);
        }
      } catch (e) {
        console.warn('[checkout] product store refresh failed for', id, e);
      }
    }
  };

  const { isProcessing, guardedAction: handlePayment } = useActionGuard(async () => {
    try {
      if (!checkoutCartItems || checkoutCartItems.length === 0) {
        throw new Error('Cart is empty — add at least one item.');
      }

      // ── Payment validations (fail BEFORE any write) ──────────────────────────
      // Payment inputs stay positive magnitudes (cashier enters the refunded/received amount);
      // the sale total is signed negative on returns, so compare against its magnitude.
      const billMagnitude = Math.abs(finalTotal);
      if (paymentMethod === 'split') {
        const a = parseFloat(splitAmountA) || 0;
        const b = parseFloat(splitAmountB) || 0;
        if (!(a > 0) || !(b > 0)) {
          throw new Error('Both split payment amounts must be greater than zero.');
        }
        if (Math.abs((a + b) - billMagnitude) > 0.01) {
          throw new Error(`Split payment total (${(a + b).toFixed(2)}) must equal the bill total (${billMagnitude.toFixed(2)}).`);
        }
      }
      if (paymentMethod === 'cash') {
        const paid = parseFloat(amountPaid) || 0;
        if (paid + 0.001 < billMagnitude) {
          throw new Error(finalTotal < 0
            ? 'Cash refund is less than the return total.'
            : 'Cash received is less than the bill total.');
        }
      }
      if (paymentMethod === 'credit') {
        if (!appSettings.enableCreditSales) {
          throw new Error('Credit sales are disabled in settings.');
        }
        if (!appSelectedCustomer?.id) {
          throw new Error('Select a customer before recording a credit sale.');
        }
        const role = profile?.role || 'cashier';
        if (role === 'cashier' && !appSettings.cashierCanCredit) {
          throw new Error('Cashier credit sales are disabled in settings.');
        }
        const limit = Number(appSelectedCustomer.creditLimit) || 0;
        const balance = Number(appSelectedCustomer.balance ?? appSelectedCustomer.creditUsed ?? 0) || 0;
        if (limit > 0 && !appSettings.allowCreditOverLimit && balance + finalTotal > limit + 0.01) {
          throw new Error(`Credit limit exceeded: limit ${limit}, outstanding ${balance}, this bill ${finalTotal}.`);
        }
      }

      // ── Stock ceiling (signed per product: sales consume, returns restore) ──
      if (!appSettings.allowNegativeStock) {
        const liveById = new Map(appProducts.map(p => [p.id, p]));
        const needed = new Map<string, { qty: number; name: string }>();
        const track = (prodId: string, qty: number, name: string) => {
          if (!prodId || !Number.isFinite(qty) || qty === 0) return;
          const live = liveById.get(prodId);
          if (live && (live.trackInventory === false || live.isService)) return;
          const cur = needed.get(prodId) || { qty: 0, name };
          cur.qty += qty;
          needed.set(prodId, cur);
        };
        for (const item of checkoutCartItems) {
          const prod = item.product || {};
          const pid = prod.id || item.productId;
          const signedQty = Number(item.quantity) || 0;
          track(pid, signedQty, prod.name || item.name || 'Item');
          for (const a of (item.addonItems || [])) {
            const aid = a.addon?.addonProductId || a.addon?.id || a.productId;
            const aQty = (Number(a.quantity) || 0) * signedQty;
            track(aid, aQty, a.addon?.name || a.name || prod.name || 'Add-on');
          }
        }
        for (const [pid, info] of needed) {
          const live = liveById.get(pid);
          const avail = live ? Number(live.stock) || 0 : undefined;
          if (avail === undefined) continue;
          // Only a net stock consumption can exceed availability; a return increases stock.
          if (info.qty > 0 && info.qty > avail + 1e-9) {
            throw new Error(`Cannot save: ${info.name} has only ${avail} in stock but cart needs ${info.qty}.`);
          }
        }
      }

      const selectedSalesman = salesmanId ?
        (appSalesmen.find(s => s.id === salesmanId)?.name || appUsers.find(u => u.id === salesmanId)?.name)
        : undefined;

      const invoiceNumber = await generateInvoice();
      const rawPaid = parseFloat(amountPaid) || 0;
      const isReturnBill = finalTotal < 0;
      const signedTender = rawPaid ? (isReturnBill ? -Math.abs(rawPaid) : Math.abs(rawPaid)) : undefined;
      // Split inputs are magnitudes in the UI; persisted payments carry the sale's sign
      // (negative on a return receipt => wallet OUT). Validated by saleSignUtils in the service.
      const signedSplitAmount = (raw: string) => {
        const magnitude = Math.abs(parseFloat(raw) || 0);
        return isReturnBill ? -magnitude : magnitude;
      };
      const sale: Sale = {
        id: generateId(), invoiceNumber,
        customerId: appSelectedCustomer?.id,
        customerName: appSelectedCustomer?.name,
        customerPhone: appSelectedCustomer?.phone,
        items: checkoutCartItems, subtotal,
        discountAmount: totalDiscount, taxAmount: finalTax, total: finalTotal,
        billDiscountValue: appBillDiscountValue,
        billDiscountType: appBillDiscountType,
        paymentMethod: paymentMethod as any,
        cardDetails: undefined,
        status: 'completed',
        cashier: profile?.name || getCurrentActor().name,
        cashierRole: (profile?.role as string) || 'cashier',
        salesmanId: salesmanId || undefined,
        salesmanName: selectedSalesman,
        timestamp: new Date(), receiptNumber: invoiceNumber,
        notes: saleNotes,
        appliedDiscounts,
        freeGifts: freeGifts.length > 0 ? freeGifts : undefined,
        receivedAmount: paymentMethod === 'cash' ? signedTender
          : paymentMethod === 'split' ? finalTotal
            : undefined,
        changeAmount: paymentMethod === 'cash' ? change || undefined
          : paymentMethod === 'split' ? 0
            : undefined,
        splitPayments: paymentMethod === 'split' ? [
          { method: splitMethodA, amount: signedSplitAmount(splitAmountA) },
          { method: splitMethodB, amount: signedSplitAmount(splitAmountB) },
        ] : undefined,
        saleType: (editingSale?.saleType as any) || saleType,
        saleDate: new Date().toLocaleDateString('en-CA'),
        extraCharges: extraCharges.filter(c => parseFloat(c.amount) > 0),
        deliveryFee: editingSale?.deliveryFee ?? (Number(extraCharges.find(c => c.name === 'DC')?.amount) || undefined),
        deliveryAddress: deliveryAddress || editingSale?.deliveryAddress || undefined,
        deliveryLocationLat: editingSale?.deliveryLocationLat || undefined,
        deliveryLocationLng: editingSale?.deliveryLocationLng || undefined,
        customerNotes: customerNotes || editingSale?.customerNotes || undefined,
        orderType: orderType || editingSale?.orderType || (deliveryAddress ? 'delivery' : 'counter'),
        courierName: courierName || editingSale?.courierName || undefined,
        trackingNumber: trackingNumber || editingSale?.trackingNumber || undefined,
        staffNotes: staffNotes || editingSale?.staffNotes || undefined,
      };

      let savedSale;

      if (appEditingSaleId) {
        const oldSaleId = appEditingSaleId;
        if (editNewIdRef.current?.oldId !== appEditingSaleId) {
          editNewIdRef.current = { oldId: appEditingSaleId, newId: sale.id };
        }
        sale.id = editNewIdRef.current.newId;
        sale.editedFromInvoice = (editingSale as any)?.invoiceNumber ?? undefined;
        try {
          savedSale = await salesService.editSaleAtomic(editingSale, sale, getCurrentActor().name);
          useSalesStore.getState().deleteSale(oldSaleId);
        } catch (error) {
          console.error('BILL EDIT FAILED', error);
          sonner.error('⚠️ Bill Edit Failed', 'The original bill is intact. Please retry saving the edited bill.');
          return;
        }
        useCartStore.getState().setEditingSaleId(null);
        editNewIdRef.current = null;
      } else {
        savedSale = await salesService.create(sale);
      }

      if ((savedSale as any).wasOversold) {
        sonner.warning('Stock Oversold', 'Some items were sold beyond available stock. Inventory may show negative quantities.');
      }

      await refreshAffectedProducts([savedSale, editingSale]);

      useSalesStore.getState().addSale(savedSale);
      useCartStore.getState().clearCart();
      setCompletedSale(savedSale);
      onComplete(savedSale);
      setShowReceipt(true);
    } catch (error: any) {
      console.error('[checkout] payment/confirm failed:', error);
      sonner.error(error?.message || 'Payment processing failed. Please try again.');
    }
  });

  return { handlePayment, isProcessing };
}
