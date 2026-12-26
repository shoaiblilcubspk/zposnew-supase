/**
 * Net reporting & signed return-mode invariants.
 * Proves the shared helpers keep Sales / Transactions / Wallet / Financial numbers aligned:
 *  - signed return-mode quantities + ledger direction (new sale vs reversal)
 *  - signed split-payment validation (return vs normal bill)
 *  - effective/net totals + net revenue (tax scaled by net, fully refunded = 0 not -tax)
 *  - one wallet-total formula netting refunds, tombstones, signed standalone payments, expenses
 *
 * Run: npx tsx tests/netReporting.test.mjs   (or: npm test)
 */

import {
  parseSaleLineQuantity,
  assertValidSaleLineQuantity,
  newSaleLedgerQuantity,
  newSaleLedgerType,
  reverseSaleLedgerQuantity,
  reverseSaleLedgerType,
  validateSplitPayments,
} from '../src/lib/services/sales/saleSignUtils.ts';
import { getEffectiveTotal, getNetRevenue } from '../src/lib/reportsUtils.ts';
import { computeWalletTotalsFromData } from '../src/lib/walletTotals.ts';

let passed = 0;
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  passed++;
  console.log(`  ok - ${msg}`);
}
function throws(fn, msg) {
  let threw = false;
  try { fn(); } catch { threw = true; }
  assert(threw, msg);
}

function testSignedLines() {
  console.log('\n[1] signed return-mode quantities + ledger direction');
  assert(parseSaleLineQuantity(undefined) === 1, 'missing quantity defaults to 1');
  assert(parseSaleLineQuantity(-2) === -2, 'negative return quantity is preserved');
  assertValidSaleLineQuantity(-2, 'Sample');
  assertValidSaleLineQuantity(3, 'Sample');
  throws(() => assertValidSaleLineQuantity(0, 'Sample'), 'zero quantity rejected');
  throws(() => assertValidSaleLineQuantity(NaN, 'Sample'), 'NaN quantity rejected');

  assert(newSaleLedgerQuantity(2) === -2 && newSaleLedgerType(2) === 'INVENTORY_OUT', 'normal sale line writes OUT -qty');
  assert(newSaleLedgerQuantity(-2) === 2 && newSaleLedgerType(-2) === 'RETURN', 'return line restores stock with RETURN +qty');
  assert(reverseSaleLedgerQuantity(2) === 2 && reverseSaleLedgerType(2) === 'RETURN', 'reversing normal line adds stock');
  assert(reverseSaleLedgerQuantity(-2) === -2 && reverseSaleLedgerType(-2) === 'INVENTORY_OUT', 'reversing return line takes stock back');
}

function testSplitValidation() {
  console.log('\n[2] signed split payment validation');
  validateSplitPayments([{ amount: 700 }, { amount: 300 }], 1000);
  assert(true, 'positive splits matching positive bill allowed');
  validateSplitPayments([{ amount: -700 }, { amount: -300 }], -1000);
  assert(true, 'negative splits matching return bill allowed');
  throws(() => validateSplitPayments([{ amount: 700 }, { amount: -300 }], 400), 'mixed signs rejected');
  throws(() => validateSplitPayments([{ amount: 700 }, { amount: 300 }], 900), 'mismatched total rejected');
  throws(() => validateSplitPayments([], 100), 'empty splits rejected');
}

function testEffectiveAndNetRevenue() {
  console.log('\n[3] effective total & tax-scaled net revenue');
  const completed = { status: 'completed', total: 1050, taxAmount: 50 };
  const partial = { status: 'partially_refunded', total: 1050, taxAmount: 50, refundedAmount: 525 };
  const refunded = { status: 'refunded', total: 1050, taxAmount: 50 };
  const deleted = { status: 'deleted', total: 1050, taxAmount: 50 };
  const returnBill = { status: 'completed', total: -1050, taxAmount: -50 };

  assert(getEffectiveTotal(completed) === 1050 && getNetRevenue(completed) === 1000, 'completed: net revenue = total - tax');
  assert(getEffectiveTotal(refunded) === 0 && getNetRevenue(refunded) === 0, 'fully refunded: revenue 0 (never -tax)');
  assert(getEffectiveTotal(deleted) === 0 && getNetRevenue(deleted) === 0, 'deleted tombstone contributes 0');
  assert(getEffectiveTotal(partial) === 525 && Math.abs(getNetRevenue(partial) - 500) < 1e-9, 'partial refund: revenue scaled to remaining half');
  assert(getEffectiveTotal(returnBill) === -1050 && Math.abs(getNetRevenue(returnBill) - (-1000)) < 1e-9, 'return bill keeps signed negative revenue');
}

function testWalletTotals() {
  console.log('\n[4] unified wallet totals (refunds, tombstones, signed payments, expenses)');
  const ts = '2026-01-01T10:00:00.000Z';
  const sales = [
    { status: 'completed', total: 2000, paymentMethod: 'cash', timestamp: ts },
    { status: 'partially_refunded', total: 1000, refundedAmount: 400, paymentMethod: 'cash', timestamp: ts },
    { status: 'refunded', total: 500, paymentMethod: 'card', timestamp: ts },
    { status: 'deleted', total: 900, paymentMethod: 'cash', timestamp: ts },
    { status: 'completed', total: 1000, refundedAmount: 0, paymentMethod: 'credit', timestamp: ts },
    { status: 'partially_refunded', total: 1000, refundedAmount: 400, paymentMethod: 'credit', timestamp: ts },
    { status: 'completed', total: -300, paymentMethod: 'cash', timestamp: ts },
  ];
  const expenses = [{ amount: 200, payment_mode: 'cash', spent_at: ts }];
  const payments = [
    { amount: 500, mode_code: 'cash', reference: 'Customer Payment: c1', created_at: ts, sale_id: null },
    { amount: -150, mode_code: 'cash', reference: 'Supplier Payment: s1', created_at: ts, sale_id: null },
  ];
  const t = computeWalletTotalsFromData(sales, expenses, payments, Date.parse('2026-01-01T00:00:00Z'), Date.parse('2026-01-01T23:59:59Z'));
  // cash: 2000 + 600 (partial) - 300 (return) - 200 (expense) + 500 (repayment) - 150 (supplier) = 2450
  assert(t.cash === 2450, `cash nets refunds/returns/expenses/repayments (got ${t.cash})`);
  assert(t.card === 0, 'fully refunded card sale contributes 0');
  assert(t.creditGiven === 1000 + 600, 'credit given nets partial credit refunds');
  assert(t.creditRecovered === 500 && t.creditReceived === 500, 'customer repayment counted as credit recovered');
  assert(t.creditGiven - t.creditRecovered === 1100, 'credit outstanding = given - recovered');

  const outOfRange = computeWalletTotalsFromData([], expenses, payments,
    Date.parse('2026-01-02T00:00:00Z'), Date.parse('2026-01-02T23:59:59Z'));
  assert(outOfRange.cash === 0 && outOfRange.creditGiven === 0 && outOfRange.creditRecovered === 0,
    'date range filters standalone expenses and payments');
}

function main() {
  console.log('Net reporting & signed return-mode invariants');
  testSignedLines();
  testSplitValidation();
  testEffectiveAndNetRevenue();
  testWalletTotals();
  console.log(`\nAll ${passed} assertions passed.`);
}

main();
