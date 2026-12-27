/**
 * Sale Delete & Void Service
 * Executes atomic sale deletion (soft-delete tombstone + safe remaining reversal).
 */

import { Product } from '../../types';
import { voidSale } from './sales/saleEditCoordinator';
import { getCurrentActor } from '../auth/actor';

export async function deleteSale(
  id: string,
  currentCashierName?: string,
  _editInfo?: any,
  _overrideToken?: any
): Promise<Product[]> {
  const actor = getCurrentActor(currentCashierName);
  return await voidSale(id, `Deleted by ${actor.name}`, actor.name);
}
