/**
 * Wallet timeline — unified IN/OUT ledger view matches signed wallet rules.
 * Run: npx tsx tests/walletTimeline.test.mjs
 */
import assert from 'node:assert/strict';
import { buildWalletTimeline } from '../src/lib/walletTimeline.ts';

const ts = new Date('2026-12-27T05:00:00Z').getTime();
const sale = (over = {}) => ({
  id: 's1', invoiceNumber: 'INV-1', timestamp: new Date(ts), total: 200, status: 'completed',
  paymentMethod: 'cash', cashier: 'Taha', ...over,
});
const entries = buildWalletTimeline({
  transactions: [
    sale(),
    sale({ id: 's2', invoiceNumber: 'INV-2', total: -100, paymentMethod: 'cash', cashier: 'Taha' }),
    sale({ id: 's3', invoiceNumber: 'INV-3', total: 50, paymentMethod: 'card', cashier: 'Admin' }),
  ],
  expenses: [{ id: 'e1', description: 'Rent', category: 'Shop', amount: 30, paymentMethod: 'cash', addedBy: 'Admin', createdAt: new Date(ts) }],
  payments: [
    { id: 'p1', amount: -100, method: 'online', direction: 'out', note: 'Supplier Payment: sup1', user: 'Admin', createdAt: new Date(ts) },
    { id: 'p2', amount: 80, method: 'cash', direction: 'in', note: 'Customer Payment: c1', user: 'Taha', createdAt: new Date(ts) },
  ],
  startTs: ts - 1000, endTs: ts + 1000,
  lookup: { customers: [{ id: 'c1', name: 'Ali' }], suppliers: [{ id: 'sup1', name: 'Wholesaler' }] },
});

const sum = (wallet) => entries.filter(e => e.wallet === wallet).reduce((s, e) => s + e.signedAmount, 0);
assert.equal(sum('cash'), 200 - 100 - 30 + 80);
assert.equal(sum('card'), 50);
assert.equal(sum('online'), -100);
assert.equal(sum('credit'), -80);
assert.ok(entries.some(e => e.kind === 'Return' && e.direction === 'OUT'));
assert.ok(entries.some(e => e.kind === 'Supplier Payment' && e.title.includes('Wholesaler') && e.user === 'Admin'));
assert.ok(entries.some(e => e.kind === 'Credit Recovered' && e.wallet === 'credit' && e.direction === 'OUT'));
console.log('Wallet timeline tests passed.');
