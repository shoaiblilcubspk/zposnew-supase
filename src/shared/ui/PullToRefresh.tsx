import React, { useCallback, useRef, useState } from 'react';
import { cn } from '../../lib/utils';
import { RealIcon } from '../icons/realIcons';

/**
 * PullToRefresh — the SINGLE shared pull-down gesture trigger for the Hard Refresh system.
 *
 * Mounted once around the app's main scroll container (src/app/AppContent.tsx) so EVERY page
 * gets the same gesture automatically (no per-page pull handlers — see docs/UI_RULES.md §39).
 * Pulling down at the top of the scroll container past the threshold invokes `onRefresh`
 * (wired to `executeHardRefresh(forceSync)`: push pending bundles → full cloud re-pull →
 * store hydration → flush local SQLite → reload).
 *
 * Flat Linear styling: neutral hairline text only, no gradients, no colored gimmicks.
 */
export interface PullToRefreshProps {
  onRefresh: () => Promise<void> | void;
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  disabled?: boolean;
  /** Damped visual distance (px) needed to arm the refresh. */
  threshold?: number;
  /** Maximum visual pull distance (px). */
  maxPull?: number;
}

type Mode = 'idle' | 'pulling' | 'ready' | 'refreshing';

function hasScrolledInnerAncestor(start: EventTarget | null, boundary: HTMLElement | null): boolean {
  let node = start as HTMLElement | null;
  while (node && node !== boundary) {
    if (node.scrollTop > 0 && node.scrollHeight > node.clientHeight) {
      const oy = typeof window !== 'undefined' ? window.getComputedStyle(node).overflowY : '';
      if (oy === 'auto' || oy === 'scroll') return true;
    }
    node = node.parentElement;
  }
  return false;
}

export function PullToRefresh({
  onRefresh,
  children,
  className,
  style,
  disabled = false,
  threshold = 64,
  maxPull = 96,
}: PullToRefreshProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const trackingRef = useRef(false);
  const axisRef = useRef<'x' | 'y' | null>(null);
  const pullRef = useRef(0);
  const modeRef = useRef<Mode>('idle');
  const refreshingRef = useRef(false);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  const [pull, setPullState] = useState(0);
  const [mode, setModeState] = useState<Mode>('idle');
  const [dragging, setDragging] = useState(false);

  const setPull = useCallback((value: number) => {
    pullRef.current = value;
    setPullState(value);
  }, []);

  const setMode = useCallback((value: Mode) => {
    modeRef.current = value;
    setModeState(value);
  }, []);

  const reset = useCallback(() => {
    trackingRef.current = false;
    axisRef.current = null;
    setDragging(false);
    setMode('idle');
    setPull(0);
  }, [setMode, setPull]);

  const onTouchStart = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (disabled || refreshingRef.current) return;
    if (e.touches.length !== 1) return;
    const el = scrollRef.current;
    if (!el || el.scrollTop > 0) return;
    if (hasScrolledInnerAncestor(e.target, el)) return;
    const t = e.touches[0];
    startXRef.current = t.clientX;
    startYRef.current = t.clientY;
    trackingRef.current = true;
    axisRef.current = null;
  }, [disabled]);

  const onTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (!trackingRef.current || disabled || refreshingRef.current) return;
    const t = e.touches[0];
    if (!t) return;
    const dy = t.clientY - startYRef.current;
    const dx = t.clientX - startXRef.current;

    // Decide gesture axis once so horizontal tab/carousel swipes are never hijacked.
    if (axisRef.current === null) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      axisRef.current = Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x';
      if (axisRef.current === 'x') {
        trackingRef.current = false;
        return;
      }
      setDragging(true);
    }

    const el = scrollRef.current;
    if (!el || el.scrollTop > 0 || dy <= 0) {
      if (pullRef.current !== 0) {
        setPull(0);
        setMode('idle');
      }
      return;
    }

    const next = Math.min(maxPull, dy * 0.5);
    setPull(next);
    setMode(next >= threshold ? 'ready' : 'pulling');
  }, [disabled, maxPull, setMode, setPull, threshold]);

  const finish = useCallback(async () => {
    if (!trackingRef.current) return;
    trackingRef.current = false;
    axisRef.current = null;
    setDragging(false);

    if (modeRef.current !== 'ready' || disabled) {
      reset();
      return;
    }

    refreshingRef.current = true;
    setMode('refreshing');
    setPull(threshold);
    try {
      await onRefreshRef.current();
    } catch (err) {
      console.warn('[PullToRefresh] refresh failed:', err);
    } finally {
      refreshingRef.current = false;
      // If the hard refresh reload did not unload the page (e.g. failure), snap back cleanly.
      reset();
    }
  }, [disabled, reset, setMode, setPull, threshold]);

  const label =
    mode === 'refreshing'
      ? 'Syncing with cloud…'
      : mode === 'ready'
        ? 'Release to refresh & sync'
        : 'Pull down to refresh';

  const visible = pull > 0;
  const progress = Math.min(1, pull / threshold);

  return (
    <div
      ref={scrollRef}
      className={cn('relative', className)}
      style={style}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={() => { void finish(); }}
      onTouchCancel={() => { void finish(); }}
    >
      <div
        aria-hidden={!visible}
        className={cn(
          'flex items-center justify-center overflow-hidden select-none',
          'text-[12px] font-medium tracking-tight text-neutral-600 dark:text-neutral-300',
          visible && 'border-b border-neutral-200 dark:border-white/[0.08]'
        )}
        style={{
          height: pull,
          transition: dragging ? 'none' : 'height 180ms ease-out',
        }}
      >
        <div className="flex items-center gap-1.5 whitespace-nowrap">
          <RealIcon
            name="refresh"
            size={14}
            className={mode === 'refreshing' ? 'animate-spin' : 'transition-transform duration-150'}
            style={mode === 'refreshing' ? undefined : { transform: `rotate(${progress * 180}deg)` }}
          />
          <span>{label}</span>
        </div>
      </div>
      {children}
    </div>
  );
}
