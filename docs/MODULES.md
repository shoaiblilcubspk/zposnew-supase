# 🧱 SHARED MODULES REGISTRY — SINGLE SOURCE OF TRUTH

> **THE ONE RULE (🛡️ ANTI-AI BREAKABLE MANDATE):** Har page, har route, har component (except `src/components/pos/**`) ka har UI primitive, search/list/drag module, aur shared business logic STRICTLY SAME shared module se aata hai — **kabhi page-local copy/variant nahi banate.** POS (`src/components/pos/**`) is the ONLY exemption. NO AI OR DEVELOPER MAY BUILD CUSTOM UI COMPONENTS for standard things like popups, buttons, icons, or media selection. Use the existing ones.
>
> ⚠️ **STAY UP TO DATE (MANDATORY):** This file is the live registry. When you add a new shared module, change a shared component's API, or add a new shared helper — **update this file in the SAME commit/change.** A stale MODULES.md is a violation.

---

## 📦 1. Shared UI Library — `src/shared/ui/`

Import from barrel: `import { Button, Badge, Select } from '../../shared/ui';`

| Component | Props (highlights) | Replaces |
|-----------|--------------------|----------|
| `Button` | `variant: primary\|secondary\|danger\|ghost`, `size: sm\|md\|lg`, `icon`, `iconPosition`, `loading`, `fullWidth` | All raw `<button>` Tailwind strings |
| `Card` | `variant: default\|stat\|premium\|glass\|listRow`, `padding: none\|sm\|md\|lg` | Bespoke card divs |
| `Badge` | `tone: success\|warning\|danger\|info\|neutral`, `size: sm\|md`, `variant: soft\|solid\|outline` | Inline status pills |
| `SegmentedControl` | `options: {label,value}[]`, `value`, `onChange`, `size` | Segmented tab bars |
| `ToggleSwitch` | `checked`, `onChange`, `size: sm\|md`, `color`, `disabled`, `label` | Copy-pasted switch toggles |
| `SubTabBar` | `tabs: {id,label,icon?}[]`, `value`, `onChange` | Chip tab bars |
| `Avatar` | `src`, `name`, `size: sm\|md\|lg\|xl`, `shape: circle\|square` | Gradient-initials thumbnails |
| `Pagination` + `usePagination` | `page`, `totalPages`, `onPageChange`, `mode: numbered\|prevNext` | All pager copies |

| `DateRangePicker` | `preset`, `presets`, `startDate`, `endDate`, `onStartDateChange`, `onEndDateChange`, `label`, `icon` | Duplicate date-range filter rows |
| `EmptyState` | `icon`, `title`, `subtext`, `action`, `compact` | Bespoke empty states |
| `BottomSheet` | `open`, `onClose`, `title`, `subtitle`, `maxWidth`, `footer`, `snapPoints` | Mobile-native sheets (slides up mobile / centered desktop) |
| `Select` | `value`, `onChange`, `className`, `fullWidth`, `disabled` + all native `select` attrs | ALL native `<select>` elements |
| `PullToRefresh` | `onRefresh`, `children`, `disabled`, `threshold`, `maxPull`, `className`, `style` | Global pull-down-to-hard-refresh wrapper (mounted once in `AppContent` around the main scroll container; every page inherits it) |

**Rules:**
- Presentation + interaction only — NO Supabase/Dexie calls, NO business logic inside `src/shared/ui/*`.
- **Linear & Anti-AI Standard:** 13px base text (`text-[13px]`), 32px rows (`h-8`), -1% tracking (`tracking-[-0.01em]`).
- Flat engineered surfaces: No card drop shadows (`shadow-none`), hairline 1px borders at 8% (`border-white/[0.08]`). Hover changes surface shade, not elevation.
- Drop pastel tiles & gradients; tabs are high-density segmented controls (`SegmentedControl`) or crisp minimal underlines (`SubTabBar`).
- Status is icon + neutral label; badges must be subtle/outline, never rainbow candy pills.
- Dark mode via single `bg-surface` token — never `dark:bg-[#1C1C1C]`-style hex literals.
- Visual tweaks: `!`-prefixed `className` overrides (estore theme vars `--color-primary`, `--color-card-bg`, etc.) — NEVER new markup, NEVER page-local variants.
- New shared component? Create it in `src/shared/ui/`, export from `index.ts`, register it in this file.

---

## 🔍 2. Search / List / Drag Modules — `src/shared/modules/search-and-list/`

Import: `import { SharedSearchBar, SharedProductList, useDragDropList } from '../../shared/modules/search-and-list';`

| Module | Usage | Banned alternative |
|--------|-------|--------------------|
| `SharedSearchBar` | ALL search inputs on non-POS routes | Hand-rolled search inputs |
| `SharedProductList` + `SharedProductListItem` | ALL product/item listing rows + result lists | Bespoke list rows |
| `SharedDragDropList`, `useDragDropList`, `DragHandle`, `DRAG_ROW_CLS` | ALL reorderable lists | Local `dragIndex` / `dataTransfer` / `GripVertical` implementations |

**Exception:** `SearchableSelect` (`src/shared/ui/SearchableSelect.tsx`) is an allowed select primitive (supplier/category pickers).

---

## ⚙️ 3. Shared Business Logic Modules — `src/lib/`

| `src/lib/services/` | Local SQLite domain services (`products`, `sales`, `inventory`, `customers`, `expenses`, `users`, `settings`) | Every data mutation and read — strictly local SQLite in <10ms |
| `src/lib/db/` | Local SQLite storage engine adapter (`ElectronSqliteDriver` on desktop, `CapacitorSqliteDriver` on mobile, `WasmSqliteDriver` in browser) | Single authoritative local database persistence |
| `src/data/syncWorker.ts` | Cloud sync worker and write-through queue (device ↔ Supabase) | Idempotent cloud replication and pull synchronization |
| `stockInCommit.ts` | `commitStockInToInventory()` — THE single stock-in commit path (PO bulk + Quick Restock) | ANY stock-in operation |
| `sonner.ts` | `sonner.toast / confirm / loading / success / error` | ALL toasts + confirmations |
| `currencies.ts` | `formatCurrency`, `getCurrencySymbol`, `formatNumberWithPrecision` | ALL money formatting |
| `icons.ts` | `AppIcons` registry — THE icon source of truth | ALL icons on headers/nav/drawers/menus |
| `imageCompression.ts` | `compressImage` (WebP, 20-50KB target) | ALL image compression |
| `translations.ts` + `hooks/useTranslation.ts` | `t(key, fallback)` i18n | ALL UI strings |
| `dialog.tsx` + `src/shared/ui/DialogProvider.tsx` | `sonner.confirm/alert/prompt` dialogs | Simple confirmations |

---

## 📤 4. Unified Export & Reporting — `src/shared/export/`

**THE only export path for all reports/actions app-wide.** Hand-rolled CSV/print/Excel/PDF code, direct `window.print()`, raw `jsPDF`/`XLSX` calls, or bespoke `<a download>` anchors are **STRICTLY BANNED** everywhere except `src/components/pos/**` (receipts/KOT stay self-contained) and full DB backup (see exclusions).

Import: `import { ExportButton, exportToCSV, exportToPDF, printReport } from '../../shared/export';`

| Module | Purpose |
|--------|---------|
| `exportEngine.ts` | Single authoritative engine for `exportToCSV` (UTF-8 BOM), `exportToExcel` (SheetJS array buffer), `exportToPDF` (jsPDF v4 + autotable with A4 full-page or dynamic thermal slip height, auto-scaled fonts & column fit), `triggerDownload`, `defaultFilename`, `safeFilename`, `formatValue`/`excelValue`, `DEFAULT_BRAND`. |
| `ExportButton.tsx` | Universal export trigger: `data`, `columns` (`{key,label,format?}`), `title`, `subtitle?`, `filtersSummary?`, `formats?` (`csv\|excel\|pdf\|print`), `compact?` (icon-only), `maxRows?`, `currencySymbol?`, `brand?`, `paperSize?`. Desktop labeled dropdown & mobile `BottomSheet`. PDF export offers A4 Document vs Receipt Roll choice; Print runs automatically with the selected printer size. |
| `PdfLayoutPicker.tsx` | Sub-picker component inside `ExportButton` allowing user to choose between A4 Document (Recommended for wide multi-column tables) or Receipt Roll (80mm/58mm thermal slip). |
| `thermalColumns.ts` | Semantic column extractor (`getThermalColumns`): filters wide >5 column reports down to the 4-5 primary columns (`id`, `date`, `entity`, `net_revenue/total`, `status`) for 80mm/58mm slips, preventing unreadable 1-letter-wide vertical column wrapping. |
| `saveFile.ts` | Universal cross-platform delivery: writes to Documents + opens OS Share sheet on Capacitor native (Android/iOS), uses Web Share API on PWA where supported, and clean hidden anchor click (without popup-blocking `target="_blank"`) on desktop/Electron. |
| `printReport.ts` | Branded HTML print layout with `@page` sizing (`80mm auto`, `58mm auto`, or A4) matching Settings, falling back to PDF/AirPrint on mobile WebView. |

**Mandatory Architectural Rules (Strictly Enforced):**
1. **PDF Export Layout Choice vs Automatic Print:**
   - **PDF Export Choice:** When user taps "Export as PDF", the UI presents a 2-option layout picker:
     1. **A4 Document (Recommended):** Full table with all columns intact, automatically rendering in landscape (if >5 cols) or portrait with clean margins and auto-wrapped table cells.
     2. **Receipt Roll (80mm / 58mm):** Thermal slip layout matching the store/hardware printer configured in Settings.
   - **Automatic Print:** When user taps "Print", it immediately routes to `printReport` using the active printer size from Settings (`80mm`, `58mm`, or `A4`) without interrupting the user with prompts.
   - **Thermal Column Protection (`thermalColumns.ts`):** On 80mm/58mm slips, tables with >5 columns must never squeeze 21 columns into 3mm slivers. Instead, `getThermalColumns()` extracts the 4-5 primary semantic columns (`id`, `date`, `entity`, `total`, `status`), adding a footnote: `* Showing primary columns for 80mm slip. Export as A4 for full N columns.`
2. **Mobile & Portal Safety (Anti-Unmount Bug Rule):**
   - On mobile/small screens (<768px), `ExportButton` displays a `BottomSheet` portaled to `document.body`.
   - Any `onClickOutside` or document-level `mousedown` listener MUST be scoped to desktop only (`if (!isOpen || isMobile) return;`). A document-level `mousedown` listener must NEVER run when a portaled modal is open, otherwise `mousedown` destroys the modal before the browser fires the button's `click` event, leaving the user with zero response.
3. **Cross-Platform Delivery via `saveFile.ts`:**
   - Every file download MUST route through `saveFile(blob, filename, mime)` in `src/shared/export/saveFile.ts`.
   - Never attach `target="_blank"` to download anchors (triggers popup blockers and empty `about:blank` tabs in Chrome/Safari).
4. **Always Filtered:**
   - ALWAYS export the **currently filtered dataset** — never the full unfiltered table. Pass active search/date filter summaries via `filtersSummary`.
5. **Reports Migrated & Covered:**
   - Sales/Expenses/Customers/Suppliers/Financial tabs, TransactionsManager, PurchaseHistory, InventoryReportManager, PurchaseOrderSystem, UserManager, CustomerLedgerTab, DiscountManager.
6. ❌ **Excluded:** full DB backup (JSON) — `BackupTab`/`DatabaseTools`/`InventoryManager` stay separate; POS receipt/KOT print — `pos/ReceiptPrint.tsx`, `pos/KOTPrint.tsx`; barcode label printing.

---

## 🧩 5. Shared UI Components — `src/shared/ui/`

These are app-level shared components (NOT page-local). Reuse them; never re-implement.

| Component | Purpose |
|-----------|---------|
| `Modal` | THE only overlay implementation (mobile slide-up / desktop centered, `maxWidth` lg/xl for forms, 2-col grid `md:grid-cols-2`) |
| `BottomSheet` (shared/ui) | wraps `Modal` — use for action panels |
| `DialogProvider` | confirm/alert/prompt system |
| `SkeletonLoader` | THE only primary loader (shimmer) — generic spinners banned |
| `MediaLibrary` | THE only image upload/selection path (compress + reuse) — direct file triggers banned |
| `SearchableSelect` | Searchable dropdown primitive (allowed exception) |
| `CameraScanner` | Barcode/QR camera scan |
| `StickyFormFooter` | Sticky save/cancel footers on long forms |
| `TouchKeyboard` | Custom on-screen keyboard |
| `HelpTooltip` | Info tooltips |
| `ToppingAssignmentPanel`, `ExtraToppingSelector`, `BarcodePreview`, `HighlightBadge` | Niche helpers |

---

## 🚫 6. Hard Bans (everywhere except `src/components/pos/**`)

- ❌ Raw `<button className="...">` Tailwind strings → use shared `Button`
- ❌ Native `<select>` → use shared `Select` (or `SearchableSelect` exception)
- ❌ Bespoke card divs / inline badge pills → `Card` / `Badge`
- ❌ Copy-pasted toggle / tab / avatar / pager / date-range markup → shared primitives
- ❌ Hand-rolled `fixed inset-0` overlays → `Modal` / `BottomSheet` only
- ❌ Generic spinner loaders for primary routes → `SkeletonLoader`
- ❌ Direct file upload triggers → `MediaLibrary` only
- ❌ Raw Lucide imports where an `AppIcons` mapping exists → `AppIcons` first
- ❌ Page-local variants of ANY shared module — visual tweaks ONLY via `!`-prefixed className overrides
- ❌ Second parallel implementation of shared business logic (e.g. stock-in) — `stockInCommit` is the only path
- ❌ Hand-rolled CSV/Excel/PDF/print code (Blob + `download` attr, `window.print`) → `src/shared/export/` only
- ❌ **Anti-AI Bans:** Purple-to-blue gradients, pastel icon square tiles, decorative drop shadows on cards/inputs (`shadow-md`/`shadow-lg` banned), bloated `rounded-2xl` corners on small elements, candy-colored pills, centering data/numbers.

---

## ✅ 7. New Shared Module Checklist

When adding any new shared module/component/helper:
1. Create under the correct `src/shared/**` (UI → `shared/ui`, search/list/drag → `shared/modules/search-and-list/`, export → `shared/export/`, logic → `src/lib/`)
2. Export from the barrel (`src/shared/ui/index.ts` or module `index.ts`)
3. **Register it in this MODULES.md registry (SAME change — mandatory)**
4. Update `docs/UI_RULES.md` if it affects design rules
5. No business logic in `shared/ui` components; no page-specific naming
