/**
 * Suppliers Service
 * Local-First supplier directory and accounts payable ledger.
 */

import { Supplier, SupplierTransaction } from '../../types';
import { getCurrentActor } from '../auth/actor';
import {
  getAllSuppliers,
  getSupplierById,
  createSupplier,
  updateSupplier,
  deleteSupplier,
} from './suppliers/supplierRepository';
import {
  recordSupplierBill,
  recordSupplierPayment,
  getSupplierBalance,
  getSupplierTransactions,
} from './suppliers/supplierLedgerCoordinator';

export const suppliersService = {
  async getAll(): Promise<Supplier[]> {
    return getAllSuppliers();
  },

  async getById(id: string): Promise<Supplier | null> {
    return getSupplierById(id);
  },

  async fetchRemote(_lastSyncTime?: Date): Promise<Supplier[]> {
    return getAllSuppliers();
  },

  async create(data: Omit<Supplier, 'id' | 'createdAt'>): Promise<Supplier> {
    return createSupplier(data);
  },

  async update(id: string, updates: Partial<Supplier>): Promise<Supplier> {
    return updateSupplier(id, updates);
  },

  async delete(id: string): Promise<void> {
    await deleteSupplier(id);
  },

  async getBalance(supplierId: string): Promise<number> {
    return getSupplierBalance(supplierId);
  },

  async recordBill(params: any): Promise<string> {
    const supplierId = params.supplierId || params.supplier_id || '';
    const amount = Number(params.amount) || 0;
    const note = params.note || params.notes || '';
    const referenceId = params.referenceId || params.billId || params.id;
    const date = params.date;
    const userId = params.userId || params.overrideBy || getCurrentActor().name;
    return recordSupplierBill({ supplierId, amount, note, referenceId, date, userId });
  },

  async recordPayment(params: any): Promise<string> {
    const supplierId = params.supplierId || params.supplier_id || '';
    const amount = Number(params.amount) || 0;
    const paymentMode = params.paymentMode || params.payment_type || params.paymentMethod || 'cash';
    const note = params.note || params.notes || '';
    const referenceId = params.referenceId || params.expenseId || params.id;
    const userId = params.userId || params.overrideBy || getCurrentActor().name;
    return recordSupplierPayment({ supplierId, amount, paymentMode, note, referenceId, userId });
  },

  async getTransactions(supplierId: string): Promise<SupplierTransaction[]> {
    return getSupplierTransactions(supplierId);
  },

  async getLedger(supplierId: string, _limit?: number, _offset?: number, _includeBills?: boolean): Promise<any[]> {
    return getSupplierTransactions(supplierId);
  },

  /** Delete a supplier bill/transaction through the purchase-records reversal bundle. */
  async deleteTransaction(transactionId: string): Promise<void> {
    const { purchaseRecordsService } = await import('./purchaseRecordsService');
    await purchaseRecordsService.delete(transactionId);
  },

  /** Update a supplier bill note/amount safely by reversing the old bill and posting the new one. */
  async updateBill(billId: string, updates: { amount?: number; note?: string; date?: Date; userId?: string }): Promise<string> {
    const { purchaseRecordsService } = await import('./purchaseRecordsService');
    const { localQueryOne } = await import('../../data');
    const record = await localQueryOne<any>(
      `SELECT * FROM purchase_records WHERE id = ? AND deleted_at IS NULL;`, [billId]
    );
    if (!record || !record.supplier_id) throw new Error('Supplier bill not found.');
    await purchaseRecordsService.delete(billId);
    return this.recordBill({
      supplierId: record.supplier_id,
      amount: updates.amount !== undefined ? Number(updates.amount) : Number(record.total_amount) || 0,
      note: updates.note !== undefined ? updates.note : record.notes,
      date: updates.date || (record.purchased_at ? new Date(record.purchased_at) : new Date()),
      userId: updates.userId || getCurrentActor().name,
    });
  },
};
