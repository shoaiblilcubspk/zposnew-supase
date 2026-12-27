/**
 * Global Click-Response & Click-Origin Tracker (Shared UI/UX Rule).
 *
 * 1. Tracks exact pointer coordinates `(clientX, clientY)` on every `pointerdown` so any
 *    Modal or Dialog opened in response animates out from the user's click point.
 * 2. Automatically attaches a tactile `.ui-ripple` wave + press feel to EVERY interactive
 *    element across the entire app (all `<button>`, `<a>`, `[role="button"]`, `[role="tab"]`,
 *    `.click-respond`, `[data-click-respond]`, and `.cursor-pointer` cards) — including any
 *    new tabs, pages, or components added in the future. Opt out with `data-no-ripple`.
 */

let lastClick: { x: number; y: number } | null = null;
let initialized = false;

const INTERACTIVE_SELECTOR = [
  '.click-respond',
  '[data-click-respond]',
  '[data-modal-title]',
  'button',
  'a[href]',
  '[role="button"]',
  '[role="tab"]',
  '.cursor-pointer',
].join(', ');

export function initClickOriginSystem(): void {
  if (initialized || typeof document === 'undefined') return;
  initialized = true;

  document.addEventListener(
    'pointerdown',
    (e: PointerEvent) => {
      if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
        lastClick = { x: e.clientX, y: e.clientY };
      }

      const raw = e.target as HTMLElement | null;
      if (!raw) return;

      const target = raw.closest(INTERACTIVE_SELECTOR) as HTMLElement | null;
      if (
        !target ||
        target.dataset.noRipple !== undefined ||
        target.hasAttribute('disabled') ||
        target.getAttribute('aria-disabled') === 'true'
      ) {
        return;
      }

      const rect = target.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || rect.width > 900 || rect.height > 700) return;

      // Table rows cannot contain a <span> child — flash the row instead of injecting invalid DOM.
      if (target.tagName === 'TR') {
        target.classList.add('click-respond-row-active');
        const releaseRow = () => target.classList.remove('click-respond-row-active');
        setTimeout(releaseRow, 160);
        return;
      }

      // Ensure positioning context without altering layout or clipping external badges/tooltips
      const computedPos = window.getComputedStyle(target).position;
      if (computedPos === 'static') {
        target.style.position = 'relative';
      }

      const wrap = document.createElement('span');
      wrap.className = 'ui-ripple-wrap';
      wrap.setAttribute('aria-hidden', 'true');

      const size = Math.max(rect.width, rect.height) * 1.15;
      const ripple = document.createElement('span');
      ripple.className = 'ui-ripple';
      ripple.style.width = `${size}px`;
      ripple.style.height = `${size}px`;
      ripple.style.left = `${e.clientX - rect.left - size / 2}px`;
      ripple.style.top = `${e.clientY - rect.top - size / 2}px`;

      wrap.appendChild(ripple);
      target.appendChild(wrap);

      // Subtle tactile press scale if element doesn't already opt into .click-respond
      if (!target.classList.contains('click-respond')) {
        target.classList.add('click-respond-active');
        const release = () => target.classList.remove('click-respond-active');
        window.addEventListener('pointerup', release, { once: true });
        window.addEventListener('pointercancel', release, { once: true });
        setTimeout(release, 220);
      }

      const cleanup = () => wrap.remove();
      ripple.addEventListener('animationend', cleanup, { once: true });
      setTimeout(cleanup, 520);
    },
    { passive: true, capture: true }
  );
}

/**
 * Returns the offset from viewport center to the most recent click point,
 * clamped so off-screen/extreme coordinates remain smooth.
 */
export function getClickOriginOffset(): { x: number; y: number } {
  if (typeof window === 'undefined' || !lastClick) return { x: 0, y: 20 };
  const cx = window.innerWidth / 2;
  const cy = window.innerHeight / 2;
  const maxX = Math.max(140, cx * 0.85);
  const maxY = Math.max(140, cy * 0.85);
  const dx = Math.max(-maxX, Math.min(maxX, lastClick.x - cx));
  const dy = Math.max(-maxY, Math.min(maxY, lastClick.y - cy));
  return { x: Math.round(dx), y: Math.round(dy) };
}
