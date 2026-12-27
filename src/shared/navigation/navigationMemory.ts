/**
 * Shared Navigation Memory — preserves screen/route state across drill-downs.
 *
 * When a user opens a sale/expense/product detail and drills into another screen, the
 * previous screen's filters, wallet timeline state, modal open state and pagination are
 * remembered in sessionStorage and restored when they press Back/return.
 */
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';

const PREFIX = 'zpos_nav_mem_v1:';
const RETURN_KEY = `${PREFIX}return_points`;

function storage(): Storage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

export function readMemory<T>(key: string): T | undefined {
  const s = storage();
  if (!s) return undefined;
  try {
    const raw = s.getItem(PREFIX + key);
    return raw == null ? undefined : (JSON.parse(raw) as T);
  } catch {
    return undefined;
  }
}

export function writeMemory<T>(key: string, value: T): void {
  const s = storage();
  if (!s) return;
  try { s.setItem(PREFIX + key, JSON.stringify(value)); } catch { /* quota/private mode */ }
}

export function removeMemory(key: string): void {
  const s = storage();
  if (!s) return;
  try { s.removeItem(PREFIX + key); } catch { /* ignore */ }
}

export interface ReturnPoint {
  path: string;
  label?: string;
  /** Router state to restore (e.g. reopen the exact invoice/detail modal). */
  state?: Record<string, any>;
}

/** Push a return destination before drilling into another screen (LIFO stack). */
export function pushReturnPoint(point: ReturnPoint): void {
  const stack = readMemory<ReturnPoint[]>('return_points') || [];
  stack.push(point);
  if (stack.length > 30) stack.shift();
  writeMemory('return_points', stack);
  const s = storage();
  if (s) { try { s.setItem(RETURN_KEY, JSON.stringify(stack)); } catch { /* ignore */ } }
}

export function popReturnPoint(): ReturnPoint | null {
  const stack = readMemory<ReturnPoint[]>('return_points') || [];
  const point = stack.pop() || null;
  writeMemory('return_points', stack);
  return point;
}

export function peekReturnPoint(): ReturnPoint | null {
  const stack = readMemory<ReturnPoint[]>('return_points') || [];
  return stack.length ? stack[stack.length - 1] : null;
}

export function clearReturnPoints(): void {
  removeMemory('return_points');
}

/** useState that persists its value in sessionStorage under a stable key. */
export function useSessionState<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const [state, setState] = useState<T>(() => {
    const saved = readMemory<T>(key);
    if (saved !== undefined) return saved;
    return typeof initial === 'function' ? (initial as () => T)() : initial;
  });
  useEffect(() => { writeMemory(key, state); }, [key, state]);
  return [state, setState];
}
