import { Product, ProductVariant, CartAddonItem, ProductAddon } from '../../types';
import { Plus, Minus } from 'lucide-react';
import { formatCurrency } from '../../lib/currencies';
import { ProductThumb } from '../../shared/ui/ProductThumb';

interface ProductOptionsBodyProps {
  product: Product;
  appProducts: any[];
  appSettings: any;
  childVariations: Product[];
  selectedVariationChildId: string;
  setSelectedVariationChildId: (id: string) => void;
  selectedVariants: Record<string, string>;
  setSelectedVariants: (v: Record<string, string>) => void;
  addonItems: CartAddonItem[];
  updateAddonQuantity: (addon: ProductAddon, delta: number) => void;
  serialNumber: string;
  setSerialNumber: (v: string) => void;
}

const COLOR_SWATCHES: Array<[string, string]> = [
  ['navy blue', '#1e3a8a'], ['navy', '#1e3a8a'], ['royal blue', '#2563eb'], ['sky blue', '#38bdf8'],
  ['light blue', '#60a5fa'], ['blue', '#3b82f6'], ['dark blue', '#1d4ed8'], ['black', '#111827'],
  ['white', '#f9fafb'], ['cream', '#f5f0e1'], ['ivory', '#fffff0'], ['grey', '#9ca3af'],
  ['gray', '#9ca3af'], ['charcoal', '#374151'], ['silver', '#c0c0c0'], ['red', '#dc2626'],
  ['maroon', '#7f1d1d'], ['burgundy', '#800020'], ['wine', '#722f37'], ['pink', '#ec4899'],
  ['fuchsia', '#d946ef'], ['purple', '#7c3aed'], ['violet', '#8b5cf6'], ['lavender', '#c4b5fd'],
  ['green', '#16a34a'], ['forest green', '#166534'], ['emerald', '#059669'], ['mint', '#a7f3d0'],
  ['olive', '#65734b'], ['yellow', '#eab308'], ['mustard', '#d4a017'], ['gold', '#d4af37'],
  ['orange', '#f97316'], ['brown', '#78350f'], ['espresso', '#3e2723'], ['beige', '#d8c3a5'],
  ['khaki', '#c3b091'], ['tan', '#d2b48c'], ['peach', '#fdba74'], ['coral', '#fb7185'],
  ['teal', '#0d9488'], ['turquoise', '#06b6d4'], ['mint green', '#6ee7b7'],
];

function swatchColorFor(name: string): string | null {
  const n = name.toLowerCase().trim();
  for (const [key, hex] of COLOR_SWATCHES) if (n === key) return hex;
  for (const [key, hex] of COLOR_SWATCHES) if (n.includes(key)) return hex;
  return null;
}

function normLabel(v: unknown): string { return String(v || '').toLowerCase().replace(/\s+/g, ' ').trim(); }
function isColorDimension(dimName: string, options: string[]): boolean {
  if (/colou?r/i.test(dimName)) return true;
  return options.length > 0 && options.every((o) => swatchColorFor(o) !== null);
}

function VariantOptionsSelector({
  product,
  selectedVariants,
  setSelectedVariants,
}: {
  product: Product;
  selectedVariants: Record<string, string>;
  setSelectedVariants: (v: Record<string, string>) => void;
}) {
  const variantData = product.variantData || [];
  const dims = (() => {
    const base = (product.variants || []).filter((d) => d && d.name && Array.isArray(d.options) && d.options.length > 0);
    if (base.length > 0) return base;
    // Fallback: derive option axes from variant_data_json labels ("Size: 20 in")
    const map = new Map<string, string[]>();
    for (const vd of variantData) {
      const r = vd as unknown as Record<string, unknown>;
      for (const key of ['option1', 'option2', 'option3']) {
        const raw = String(r[key] || ''); const i = raw.indexOf(':');
        if (i <= 0) continue;
        const name = raw.slice(0, i).trim(); const val = raw.slice(i + 1).trim();
        if (!name || !val) continue;
        if (!map.has(name)) map.set(name, []);
        if (!map.get(name)!.includes(val)) map.get(name)!.push(val);
      }
    }
    return Array.from(map.entries()).map(([name, options]) => ({ name, options }));
  })();

  const optionAvailability = (dimIndex: number, dimName: string, option: string): boolean => {
    if (variantData.length === 0) return true;
    const wanted = normLabel(`${dimName}: ${option}`);
    const optNorm = normLabel(option);
    const dimNorm = normLabel(dimName);
    return variantData.some((vd) => {
      const vdRecord = vd as unknown as Record<string, unknown>;
      const thisValue = normLabel(vdRecord[`option${dimIndex + 1}`]);
      const directField = dimNorm.includes('color') || dimNorm.includes('colour') ? normLabel(vd.color)
        : dimNorm.includes('size') || dimNorm.includes('age') ? normLabel(vd.size)
        : dimNorm.includes('material') ? normLabel(vd.material) : '';
      if (thisValue !== wanted && !thisValue.endsWith(`: ${optNorm}`) && directField !== optNorm) return false;
      for (let i = 0; i < dims.length; i++) {
        if (i === dimIndex) continue;
        const otherSelected = selectedVariants[dims[i].name];
        if (!otherSelected) continue;
        const otherWanted = normLabel(`${dims[i].name}: ${otherSelected}`);
        const ov = normLabel(vdRecord[`option${i + 1}`]);
        const on = normLabel(dims[i].name);
        const otherField = on.includes('color') || on.includes('colour') ? normLabel(vd.color)
          : on.includes('size') || on.includes('age') ? normLabel(vd.size)
          : on.includes('material') ? normLabel(vd.material) : '';
        if (ov !== otherWanted && !ov.endsWith(`: ${normLabel(otherSelected)}`) && otherField !== normLabel(otherSelected)) return false;
      }
      if (vd.active === false) return false;
      if (!product.isService && Number.isFinite(Number(vd.stock)) && Number(vd.stock) <= 0) return false;
      return true;
    });
  };

  const optionMeta = (dimIndex: number, dimName: string, option: string): { hex?: string; imageUrl?: string } => {
    const wanted = normLabel(`${dimName}: ${option}`);
    const optNorm = normLabel(option);
    const dimNorm = normLabel(dimName);
    const matches = variantData.filter((vd) => {
      const r = vd as unknown as Record<string, unknown>;
      const v = normLabel(r[`option${dimIndex + 1}`]);
      const directField = dimNorm.includes('color') || dimNorm.includes('colour') ? normLabel(vd.color)
        : dimNorm.includes('size') || dimNorm.includes('age') ? normLabel(vd.size)
        : dimNorm.includes('material') ? normLabel(vd.material) : '';
      return v === wanted || v.endsWith(`: ${optNorm}`) || directField === optNorm;
    });
    const withImg = matches.find((m) => m.imageUrl);
    const withHex = matches.find((m) => m.colorHex);
    return { hex: withHex?.colorHex || undefined, imageUrl: withImg?.imageUrl || undefined };
  };

  // Selected variant preview (mirrors storefront PDP summary)
  const selectedLabels = dims.map((d) => selectedVariants[d.name] ? `${d.name}: ${selectedVariants[d.name]}` : '').filter(Boolean);
  const selectedRow = selectedLabels.length === dims.length && variantData.length > 0
    ? variantData.find((vd) => {
        const r = vd as unknown as Record<string, unknown>;
        return dims.every((d, i) => {
          const sel = selectedVariants[d.name];
          const label = normLabel(`${d.name}: ${sel}`);
          const v = normLabel(r[`option${i + 1}`]);
          const dn = normLabel(d.name);
          const field = dn.includes('color') || dn.includes('colour') ? normLabel(vd.color)
            : dn.includes('size') || dn.includes('age') ? normLabel(vd.size)
            : dn.includes('material') ? normLabel(vd.material) : '';
          return v === label || v.endsWith(`: ${normLabel(sel)}`) || field === normLabel(sel);
        });
      })
    : undefined;
  const previewImage = selectedRow?.imageUrl || product.image;

  const choose = (dimName: string, option: string) => {
    if (selectedVariants[dimName] === option) return;
    setSelectedVariants({ ...selectedVariants, [dimName]: option });
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-2 border-b border-neutral-200 dark:border-white/[0.08] pb-2">
        <h4 className="text-[11px] font-mono font-semibold uppercase tracking-widest text-neutral-500">
          Select Options
        </h4>
        <span className="text-[11px] font-medium text-neutral-400 tabular-nums">
          {dims.map((d) => selectedVariants[d.name]).filter(Boolean).join(' / ') || 'Choose variant'}
        </span>
      </div>

      {(previewImage || selectedRow) && (
        <div className="flex items-center gap-3 rounded-lg border border-neutral-200 dark:border-white/[0.08] p-2.5 bg-neutral-50/60 dark:bg-white/[0.02]">
          {previewImage && (
            <div className="w-14 h-14 rounded-md overflow-hidden border border-neutral-200 dark:border-white/10 shrink-0">
              <ProductThumb image={previewImage} alt={selectedRow?.cardTitle || product.name} imgClassName="w-full h-full object-cover" />
            </div>
          )}
          <div className="min-w-0">
            <div className="text-[12px] font-semibold text-neutral-900 dark:text-white truncate">{selectedRow?.cardTitle || selectedLabels.join(' / ') || product.name}</div>
            <div className="text-[11px] text-neutral-500 dark:text-neutral-400">
              {selectedRow ? `${(selectedRow.stock ?? 0) > 0 ? `${selectedRow.stock} in stock` : 'Out of stock'} · Rs ${(selectedRow.priceOverride ?? product.price).toLocaleString()}` : 'Select options to preview'}
            </div>
          </div>
        </div>
      )}

      {dims.map((variant: ProductVariant, dimIndex: number) => {
        const colorMode = isColorDimension(variant.name, variant.options);
        const selected = selectedVariants[variant.name];
        return (
          <div key={variant.name} className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[12px] font-semibold tracking-wide text-neutral-700 dark:text-neutral-200">
                {variant.name}
              </label>
              {selected && (
                <span className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400 truncate max-w-[55%] text-right">
                  {selected}
                </span>
              )}
            </div>

            <div className={`flex flex-wrap items-center gap-2 ${colorMode ? 'gap-2.5' : ''}`}>
              {variant.options.map((opt) => {
                const isSelected = selected === opt;
                const available = optionAvailability(dimIndex, variant.name, opt);
                const m = optionMeta(dimIndex, variant.name, opt);
                const hex = colorMode ? (m.hex || swatchColorFor(opt)) : null;

                if (colorMode && m.imageUrl) {
                  const isLightImg = false;
                  return (
                    <button
                      key={opt}
                      type="button"
                      title={opt}
                      aria-label={`${variant.name}: ${opt}${available ? '' : ' (out of stock)'}`}
                      aria-pressed={isSelected}
                      disabled={!available && !isSelected}
                      onClick={() => choose(variant.name, opt)}
                      className={`click-respond cursor-pointer relative h-10 w-10 shrink-0 rounded-full border-2 overflow-hidden transition-all duration-150 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 ${
                        isSelected ? 'scale-110 border-emerald-600 shadow-md ring-2 ring-emerald-500/25' : isLightImg ? 'border-neutral-300 dark:border-white/20 hover:scale-105' : 'border-white/70 dark:border-white/20 hover:scale-105'
                      } ${!available && !isSelected ? 'opacity-40' : ''}`}
                    >
                      <img src={m.imageUrl} alt={opt} className="w-full h-full object-cover" />
                      {isSelected && (
                        <span className="absolute inset-0 flex items-center justify-center bg-black/25">
                          <svg className="h-4 w-4 text-white drop-shadow" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" /></svg>
                        </span>
                      )}
                      {!available && !isSelected && (
                        <span className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden rounded-full">
                          <span className="h-[1.5px] w-[140%] -rotate-45 bg-red-500/80" />
                        </span>
                      )}
                    </button>
                  );
                }

                if (colorMode && hex) {
                  const isLight = ['#f9fafb', '#fffff0', '#f5f0e1', '#fde68a', '#ffffff', '#d8c3a5', '#c3b091', '#d2b48c', '#a7f3d0', '#c4b5fd'].includes(hex);
                  return (
                    <button
                      key={opt}
                      type="button"
                      title={opt}
                      aria-label={`${variant.name}: ${opt}${available ? '' : ' (out of stock)'}`}
                      aria-pressed={isSelected}
                      disabled={!available && !isSelected}
                      onClick={() => choose(variant.name, opt)}
                      className={`click-respond cursor-pointer relative h-9 w-9 shrink-0 rounded-full border-2 transition-all duration-150 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 ${
                        isSelected
                          ? 'scale-110 border-emerald-600 shadow-md ring-2 ring-emerald-500/25'
                          : isLight
                            ? 'border-neutral-300 dark:border-white/20 hover:scale-105'
                            : 'border-white/70 dark:border-white/20 hover:scale-105'
                      } ${!available && !isSelected ? 'opacity-40' : ''}`}
                      style={{ backgroundColor: hex }}
                    >
                      {isSelected && (
                        <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/25">
                          <svg className="h-4 w-4 text-white drop-shadow" viewBox="0 0 20 20" fill="currentColor">
                            <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                          </svg>
                        </span>
                      )}
                      {!available && !isSelected && (
                        <span className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden rounded-full">
                          <span className="h-[1.5px] w-[140%] -rotate-45 bg-red-500/80" />
                        </span>
                      )}
                    </button>
                  );
                }

                if (colorMode) {
                  return (
                    <button
                      key={opt}
                      type="button"
                      disabled={!available && !isSelected}
                      onClick={() => choose(variant.name, opt)}
                      title={opt}
                      className={`click-respond cursor-pointer relative overflow-hidden rounded-xl border px-4 py-2 text-[13px] font-semibold transition-all duration-150 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 ${
                        isSelected
                          ? 'border-emerald-600 bg-emerald-600 text-white shadow-sm'
                          : 'border-neutral-200 bg-white text-neutral-700 hover:border-neutral-300 dark:border-white/[0.08] dark:bg-surface dark:text-neutral-200 dark:hover:border-white/20'
                      } ${!available && !isSelected ? 'opacity-40' : ''}`}
                    >
                      <span className="whitespace-nowrap leading-none">{opt}</span>
                      {!available && !isSelected && (
                        <span className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden">
                          <span className="h-[2px] w-[150%] -rotate-45 bg-red-500 shadow-sm" />
                        </span>
                      )}
                    </button>
                  );
                }

                return (
                  <button
                    key={opt}
                    type="button"
                    disabled={!available && !isSelected}
                    aria-pressed={isSelected}
                    onClick={() => choose(variant.name, opt)}
                    className={`click-respond cursor-pointer min-h-9 min-w-[3rem] rounded-lg border px-3.5 py-2 text-[13px] font-semibold tabular-nums transition-all duration-150 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 ${
                      isSelected
                        ? 'border-emerald-600 bg-emerald-600 text-white shadow-sm'
                        : 'border-neutral-200 bg-white text-neutral-700 hover:border-neutral-300 dark:border-white/[0.08] dark:bg-surface dark:text-neutral-200 dark:hover:border-white/20'
                    } ${!available && !isSelected ? 'border-dashed text-neutral-400 opacity-60 line-through dark:text-neutral-500' : ''}`}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function ProductOptionsBody({ product, appProducts, appSettings, childVariations, selectedVariationChildId, setSelectedVariationChildId, selectedVariants, setSelectedVariants, addonItems, updateAddonQuantity, serialNumber, setSerialNumber }: ProductOptionsBodyProps) {
  return (
    <div className="space-y-6">

      {product.productType === 'variable' && childVariations.length > 0 ? (
        <div className="space-y-4">
          <h4 className="text-[10px] font-black text-gray-600 dark:text-gray-400 uppercase tracking-widest border-b border-gray-200 dark:border-white/10 pb-2">
            {"Select Variation"}
          </h4>
          <div className="grid grid-cols-1 gap-1.5">
            {childVariations.map(child => {
              const isOutOfStock = child.trackInventory && child.stock <= 0;
              return (
                <button
                  key={child.id}
                  onClick={() => !isOutOfStock && setSelectedVariationChildId(child.id)}
                  disabled={isOutOfStock}
                  className={`text-left p-2.5 rounded-md border transition-colors shadow-none ${
                    selectedVariationChildId === child.id
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30'
                      : isOutOfStock
                        ? 'bg-neutral-100 dark:bg-neutral-900 border-neutral-200 dark:border-white/5 opacity-50 cursor-not-allowed'
                        : 'bg-white dark:bg-surface text-neutral-800 dark:text-neutral-200 border-neutral-200 dark:border-white/[0.08] hover:border-neutral-300 dark:hover:border-white/20'
                  }`}
                >
                  <div className="flex justify-between items-center">
                    <span className="text-[13px] font-medium">{child.name.replace(`${product.name} - `, '')}</span>
                    <span className="text-[13px] font-mono font-medium tabular-nums">
                      {formatCurrency(child.price, appSettings.currency)}
                    </span>
                  </div>
                  {child.trackInventory && (
                    <div className={`text-[11px] font-mono mt-0.5 ${
                      selectedVariationChildId === child.id ? 'text-emerald-600 dark:text-emerald-400' : isOutOfStock ? 'text-rose-500' : 'text-neutral-400'
                    }`}>
                      {isOutOfStock ? 'Out of Stock' : `Stock: ${child.stock}`}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ) : product.variants && product.variants.length > 0 && (
        <VariantOptionsSelector
          product={product}
          selectedVariants={selectedVariants}
          setSelectedVariants={setSelectedVariants}
        />
      )}

      {product.productAddons && product.productAddons.length > 0 && (
        <div className="space-y-4">
          <h4 className="text-[11px] font-mono text-neutral-500 uppercase tracking-wider border-b border-neutral-200 dark:border-white/[0.08] pb-1.5">
            {"Add-ons & Extras"}
          </h4>
          <div className="grid grid-cols-1 gap-1.5">
            {product.productAddons
              .filter(addon => addon.active)
              .map((addon) => {
                const cartItem = addonItems.find(item => item.addon.id === addon.id);
                const quantity = cartItem ? cartItem.quantity : 0;
                const addonProduct = appProducts.find(p => p.id === addon.addonProductId);
                const isOutOfStock = addonProduct?.trackInventory && (addonProduct.stock || 0) <= 0;

                return (
                  <div
                    key={addon.id}
                    className={`flex items-center justify-between p-2.5 rounded-md border transition-colors shadow-none ${
                      quantity > 0
                        ? 'bg-emerald-500/10 border-emerald-500/30'
                        : isOutOfStock
                          ? 'bg-neutral-100 dark:bg-neutral-900 border-neutral-200 dark:border-white/5 opacity-50'
                          : 'bg-white dark:bg-surface border-neutral-200 dark:border-white/[0.08] hover:border-neutral-300 dark:hover:border-white/20'
                    }`}
                  >
                    <div className="flex flex-col">
                      <span className={`text-[13px] font-medium ${quantity > 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-neutral-900 dark:text-neutral-100'}`}>
                        {addon.name}
                      </span>
                      <span className="text-[11px] font-mono text-neutral-500 mt-0.5">
                        +{formatCurrency(addon.price, appSettings.currency)} {isOutOfStock ? '(Out of Stock)' : ''}
                      </span>
                    </div>

                    {!isOutOfStock && (
                      <div className="flex items-center gap-2">
                        <div className="flex items-center bg-neutral-100 dark:bg-neutral-900 rounded border border-neutral-200 dark:border-white/[0.08] p-0.5 shadow-none">
                          <button
                            onClick={() => updateAddonQuantity(addon, -1)}
                            className="p-1 text-neutral-500 hover:text-neutral-900 dark:hover:text-white rounded transition-colors"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <span className="w-6 text-center text-[12px] font-mono font-medium text-neutral-900 dark:text-white">
                            {quantity}
                          </span>
                          <button
                            onClick={() => updateAddonQuantity(addon, 1)}
                            disabled={quantity >= addon.maxQty}
                            className="p-1 text-neutral-500 hover:text-neutral-900 dark:hover:text-white rounded transition-colors disabled:opacity-40"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        </div>
      )}

      {product.requireSerial && (
        <div className="space-y-4">
          <h4 className="text-[11px] font-mono text-neutral-500 uppercase tracking-wider border-b border-neutral-200 dark:border-white/[0.08] pb-1.5">
            {"Device Registration"}
          </h4>
          <div className="space-y-1.5">
            <label className="text-[12px] font-medium text-neutral-700 dark:text-neutral-300">{"Serial Number / IMEI *"}</label>
            <input
              type="text"
              autoFocus
              placeholder={"Scan or type serial number..."}
              value={serialNumber}
              onChange={(e) => setSerialNumber(e.target.value.toUpperCase())}
              className="w-full bg-white dark:bg-surface border border-neutral-200 dark:border-white/[0.08] text-neutral-900 dark:text-white text-[13px] font-mono rounded h-8 px-2.5 focus:border-primary focus:outline-none placeholder:text-neutral-400 placeholder:font-normal"
            />
          </div>
        </div>
      )}

    </div>
  );
}
