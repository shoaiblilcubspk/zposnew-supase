/**
 * Signed Sale Sign Utilities (Return-mode root cause fix).
 *
 * A customer return is a normal sale row with SIGNED negative quantities / total:
 *   sale_items.quantity < 0, sales.total_amount < 0, payments.amount < 0.
 * Inventory truth stays in the append-only signed `inventory_ledger`:
 *   - new sale line movement  = -qty  (positive sale consumes stock -> OUT; negative return restores -> IN)
 *   - reversal of old line    = +qty  (void / edit old / refund restores sold stock; reverses returned stock)
 *
 * Every writer must derive line validation + ledger direction from these helpers so no
 * module silently drops negative quantities or forces Math.abs() on a return.
 */

export function parseSaleLineQuantity(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return 1;
  return Number(raw);
}

export function assertValidSaleLineQuantity(qty: number, name: string): void {
  if (!Number.isFinite(qty) || qty === 0) {
    throw new Error(`Invalid quantity for "${name}".`);
  }
}

/** Ledger quantity for a NEW sale line: `-qty` (signed: negative sale qty -> positive stock IN). */
export function newSaleLedgerQuantity(qty: number): number {
  return -Number(qty || 0);
}

/** Ledger type for a NEW sale line. */
export function newSaleLedgerType(qty: number): 'INVENTORY_OUT' | 'RETURN' {
  return qty < 0 ? 'RETURN' : 'INVENTORY_OUT';
}

/** Ledger quantity that REVERSES an existing sale line: `+qty` (exact opposite of new movement). */
export function reverseSaleLedgerQuantity(qty: number): number {
  return Number(qty || 0);
}

/** Ledger type that REVERSES an existing sale line (negative original -> OUT; positive -> positiveType). */
export function reverseSaleLedgerType(qty: number, positiveType: 'RETURN' | 'INVENTORY_IN' = 'RETURN'): 'INVENTORY_OUT' | 'RETURN' | 'INVENTORY_IN' {
  return qty < 0 ? 'INVENTORY_OUT' : positiveType;
}

/**
 * Validate split payment lines against the signed sale total.
 * Return bills (total < 0) must carry negative split amounts; normal bills positive amounts.
 * The signed sum must match the signed bill total within 0.01.
 */
export function validateSplitPayments(splits: any[] | undefined, saleTotalRaw: unknown): void {
  const list = splits || [];
  if (list.length === 0) throw new Error('Split payment requires at least one payment line.');
  const saleTotal = Number(saleTotalRaw) || 0;
  const isReturn = saleTotal < 0;
  const wrongSign = list.some((p: any) => {
    const a = Number(p?.amount);
    if (!Number.isFinite(a) || a === 0) return true;
    return isReturn ? a > 0 : a < 0;
  });
  if (wrongSign) {
    throw new Error(
      isReturn
        ? 'Every split payment amount must be less than zero for a return.'
        : 'Every split payment amount must be greater than zero.'
    );
  }
  const splitSum = list.reduce((s: number, p: any) => s + Number(p?.amount || 0), 0);
  if (Math.abs(splitSum - saleTotal) > 0.01) {
    throw new Error(`Split payments total (${splitSum}) must match the bill total (${saleTotal}).`);
  }
}
