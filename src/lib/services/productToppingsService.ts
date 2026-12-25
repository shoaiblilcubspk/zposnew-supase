/**
 * Product Toppings Service — Supabase-only cloud-direct.
 * Associations persist in the synced `products.topping_ids_json` column (written inside the
 * product bundle), so they survive reinstall and reach every device. Legacy localStorage
 * values are only read as a migration fallback when the column is still null.
 */

import { localQueryOne, updateRow } from '../../data';

function parseIds(raw: any): string[] | null {
  if (raw === null || raw === undefined) return null;
  try {
    const v = JSON.parse(String(raw));
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

export const productToppingsService = {
  async getByProduct(productId: string): Promise<string[]> {
    try {
      const row = await localQueryOne<{ topping_ids_json: string | null }>(
        `SELECT topping_ids_json FROM products WHERE id = ?;`, [productId]
      );
      const stored = parseIds(row?.topping_ids_json);
      if (stored !== null) return stored;
      // Legacy fallback (pre-0029 local-only data) — read once, persisted on next save.
      const legacy = localStorage.getItem(`product_toppings_${productId}`);
      return legacy ? JSON.parse(legacy) : [];
    } catch {
      return [];
    }
  },

  async setByProduct(productId: string, toppingIds: string[]): Promise<void> {
    const ids = Array.isArray(toppingIds) ? toppingIds.map(String) : [];
    await updateRow('products', productId, { topping_ids_json: JSON.stringify(ids) });
    try { localStorage.removeItem(`product_toppings_${productId}`); } catch {}
  },
};
