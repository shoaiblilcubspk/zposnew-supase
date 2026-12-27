import { useEffect, useState } from 'react';
import { X, Wand2, Image as ImageIcon, Palette } from 'lucide-react';
import { Button } from '../../../shared/ui';
import { MediaLibrary } from '../../../shared/MediaLibrary';
import { localQuery } from '../../../data';
import type { ProductFormData } from './useProductForm';
import type { ProductVariant, VariantData } from '../../../types';

interface VariantsBuilderProps {
  formData: ProductFormData;
  setFormData: React.Dispatch<React.SetStateAction<ProductFormData>>;
  variants: ProductVariant[];
  setVariants: React.Dispatch<React.SetStateAction<ProductVariant[]>>;
  variantData: VariantData[];
  setVariantData: React.Dispatch<React.SetStateAction<VariantData[]>>;
}

interface VariantPresetValue { label: string; hex?: string; imageUrl?: string; image_url?: string; }
interface VariantPresetRow { id: string; name: string; attribute: string | null; values_json?: string | null; options_json?: string | null; }

const SWATCH_HEX: Record<string, string> = {
  black: '#111827', white: '#ffffff', red: '#ef4444', blue: '#3b82f6', navy: '#1e3a8a', green: '#22c55e',
  pink: '#ec4899', purple: '#a855f7', yellow: '#eab308', orange: '#f97316', brown: '#92400e', grey: '#6b7280',
  gray: '#6b7280', beige: '#d6c7b0', maroon: '#7f1d1d', khaki: '#c3b091', cream: '#f5f0e1',
};
function autoHex(label: string): string {
  const k = label.trim().toLowerCase();
  if (SWATCH_HEX[k]) return SWATCH_HEX[k];
  const found = Object.keys(SWATCH_HEX).find((c) => k.includes(c));
  return found ? SWATCH_HEX[found] : '#888888';
}
function parseAxisValue(label: string): { key: 'color' | 'size' | 'material' | 'custom'; value: string; axis: string } {
  const idx = label.indexOf(':');
  const axis = (idx >= 0 ? label.slice(0, idx) : '').trim();
  const value = (idx >= 0 ? label.slice(idx + 1) : label).trim();
  const a = axis.toLowerCase();
  if (a.includes('color') || a.includes('colour')) return { key: 'color', value, axis };
  if (a.includes('size') || a.includes('age')) return { key: 'size', value, axis };
  if (a.includes('material') || a.includes('fabric')) return { key: 'material', value, axis };
  return { key: 'custom', value, axis };
}

export function VariantsBuilder({ formData, setFormData, variants, setVariants, variantData, setVariantData }: VariantsBuilderProps) {
  const [presets, setPresets] = useState<VariantPresetRow[]>([]);
  const [meta, setMeta] = useState<Record<string, { hex?: string; imageUrl?: string }>>({});
  const [mediaIndex, setMediaIndex] = useState<number | null>(null);
  const [axisMedia, setAxisMedia] = useState<{ axisIndex: number; opt: string } | null>(null);
  const [selectedRows, setSelectedRows] = useState<number[]>([]);
  const [bulkPrice, setBulkPrice] = useState('');
  const [bulkCompare, setBulkCompare] = useState('');
  const [bulkStock, setBulkStock] = useState('');
  const [bulkColor, setBulkColor] = useState('#111827');
  const [bulkImage, setBulkImage] = useState('');

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const rows = await localQuery<VariantPresetRow>(`SELECT * FROM variant_presets WHERE deleted_at IS NULL ORDER BY created_at ASC;`);
        if (active) setPresets(rows || []);
      } catch { /* preset table may be empty before first sync */ }
    })();
    return () => { active = false; };
  }, []);

  const updateVariant = (idx: number, patch: Partial<VariantData>) => {
    setVariantData((prev) => prev.map((v, i) => (i === idx ? { ...v, ...patch } : v)));
  };

  const applyPreset = (axisIndex: number, preset: VariantPresetRow) => {
    let values: VariantPresetValue[] = [];
    try {
      const raw = preset.values_json ? JSON.parse(preset.values_json) : preset.options_json ? JSON.parse(preset.options_json) : [];
      if (Array.isArray(raw)) {
        values = raw.map((x: unknown) => {
          if (typeof x === 'string') return { label: x };
          const o = x as Record<string, unknown>;
          return { label: String(o.label ?? o.name ?? o.value ?? ''), hex: typeof o.hex === 'string' ? o.hex : undefined, imageUrl: typeof o.imageUrl === 'string' ? o.imageUrl : (typeof o.image_url === 'string' ? o.image_url : undefined) };
        }).filter((v) => v.label);
      }
    } catch { values = []; }
    if (values.length === 0) return;
    const nextVariants = [...variants];
    const existing = new Set(nextVariants[axisIndex].options);
    const additions = values.map((v) => v.label).filter((l) => !existing.has(l));
    nextVariants[axisIndex] = { ...nextVariants[axisIndex], options: [...nextVariants[axisIndex].options, ...additions] };
    setVariants(nextVariants);
    const nextMeta = { ...meta };
    for (const v of values) {
      const key = `${nextVariants[axisIndex].name}|${v.label}`;
      nextMeta[key] = { hex: v.hex || autoHex(v.label), imageUrl: v.imageUrl };
    }
    setMeta(nextMeta);
  };

  const generateVariants = () => {
    if (variants.length === 0) return;
    const v1 = variants[0];
    const v2 = variants.length > 1 ? variants[1] : null;
    const v3 = variants.length > 2 ? variants[2] : null;
    const out: VariantData[] = [];
    const makeRow = (labels: string[]): VariantData => {
      const option1 = `${v1.name}: ${labels[0]}`;
      const option2 = v2 ? `${v2.name}: ${labels[1]}` : undefined;
      const option3 = v3 ? `${v3.name}: ${labels[2]}` : undefined;
      const existing = variantData.find((vd) => vd.option1 === option1 && (vd.option2 || '') === (option2 || '') && (vd.option3 || '') === (option3 || ''));
      const base: VariantData = existing || {
        id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
        option1, option2, option3,
        priceOverride: formData.price ? parseFloat(formData.price) || undefined : undefined,
        cost: formData.cost ? parseFloat(formData.cost) || undefined : undefined,
        stock: 0, sku: '', barcode: '', active: true,
      };
      const parsed = [option1, option2, option3].filter(Boolean).map((l) => parseAxisValue(String(l)));
      const next = { ...base };
      for (const p of parsed) {
        if (p.key === 'color') {
          next.color = p.value;
          next.colorHex = next.colorHex || meta[`${p.axis}|${p.value}`]?.hex || autoHex(p.value);
        } else if (p.key === 'size') next.size = p.value;
        else if (p.key === 'material') next.material = p.value;
        else { next.customOption = p.axis || next.customOption; next.customValue = p.value; }
        const m = meta[`${p.axis}|${p.value}`];
        if (m?.imageUrl && !next.imageUrl) next.imageUrl = m.imageUrl;
      }
      return next;
    };
    v1.options.forEach((o1) => {
      if (v2 && v2.options.length > 0) {
        v2.options.forEach((o2) => {
          if (v3 && v3.options.length > 0) v3.options.forEach((o3) => out.push(makeRow([o1, o2, o3])));
          else out.push(makeRow([o1, o2]));
        });
      } else out.push(makeRow([o1]));
    });
    setVariantData(out);
  };

  const rowNumber = (v: VariantData) => [v.color, v.size, v.material, v.customValue].filter(Boolean).join(' / ') || v.option1 || 'Variant';
  const inputCls = 'w-full h-7 bg-white dark:bg-white/[0.03] border border-neutral-200 dark:border-white/[0.08] text-[11px] rounded px-1.5 focus:border-primary outline-none';

  return (
    <div className="space-y-3 p-3 bg-neutral-50 dark:bg-surface rounded-md border border-neutral-200 dark:border-white/[0.08]">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h4 className="text-[12px] font-medium text-neutral-900 dark:text-white uppercase tracking-wider">Product Variants</h4>
          <p className="text-[11px] text-neutral-500">Same as e-store: options, presets, colors, swatches, images, price, stock &amp; barcode</p>
        </div>
        <div className="flex gap-1.5">
          <label className="flex items-center gap-1 text-[11px] text-neutral-600 dark:text-neutral-300">
            <input type="checkbox" checked={Boolean(formData.enableSwatches)} onChange={(e) => setFormData((p) => ({ ...p, enableSwatches: e.target.checked }))} />
            Visual swatches
          </label>
          <label className="flex items-center gap-1 text-[11px] text-neutral-600 dark:text-neutral-300">
            <input type="checkbox" checked={Boolean(formData.showSwatchesOnArchive)} onChange={(e) => setFormData((p) => ({ ...p, showSwatchesOnArchive: e.target.checked }))} />
            Swatches on catalog
          </label>
          <Button type="button" variant="secondary" size="sm" onClick={() => setVariants([...variants, { name: '', options: [], optionsRaw: '' }])} className="!h-8 !px-2.5 !rounded-md !text-[12px] !font-medium">
            Add Variant Option
          </Button>
        </div>
      </div>

      {variants.map((variant, index) => {
        const isColor = variant.name.toLowerCase().includes('color') || variant.name.toLowerCase().includes('colour');
        const axisPresets = presets.filter((p) => (p.attribute || '').toLowerCase() === variant.name.trim().toLowerCase());
        const addTag = (text: string) => {
          const trimmed = text.trim();
          if (!trimmed) return;
          const parts = trimmed.split(/[,;]+/).map((p) => p.trim()).filter((p) => p && !variant.options.includes(p));
          if (parts.length > 0) {
            const next = [...variants];
            next[index].options = [...variant.options, ...parts];
            next[index].optionsRaw = '';
            setVariants(next);
          } else {
            const next = [...variants];
            next[index].optionsRaw = '';
            setVariants(next);
          }
        };
        const removeTag = (optIndex: number) => {
          const next = [...variants];
          next[index].options = variant.options.filter((_, i) => i !== optIndex);
          setVariants(next);
        };
        const setOptionHex = (opt: string, hex: string) => {
          setMeta((prev) => ({ ...prev, [`${variant.name}|${opt}`]: { ...(prev[`${variant.name}|${opt}`] || {}), hex } }));
          setVariantData((prev) => prev.map((vd) => {
            const parsed = [vd.option1, vd.option2, vd.option3].filter(Boolean).map((l) => parseAxisValue(String(l)));
            const match = parsed.find((p) => p.key === 'color' && p.value === opt && p.axis === variant.name);
            return match ? { ...vd, color: opt, colorHex: hex } : vd;
          }));
        };
        return (
          <div key={index} className="space-y-2">
            <div className="flex gap-2 items-start p-2.5 bg-white dark:bg-surface rounded-md border border-neutral-200 dark:border-white/[0.08]">
              <input type="text" placeholder="Variant Name (e.g. Size, Color)" value={variant.name} onChange={(e) => { const next = [...variants]; next[index].name = e.target.value; setVariants(next); }} className="w-1/4 bg-gray-50 dark:bg-black/40 border border-gray-200 dark:border-white/10 text-xs rounded-lg px-3 py-2 focus:ring-1 focus:ring-emerald-500" />
              <div className="flex-1 flex flex-wrap items-center gap-1.5 min-h-[38px] bg-gray-50 dark:bg-black/40 border border-gray-200 dark:border-white/10 rounded-lg px-2.5 py-1.5 focus-within:ring-1 focus-within:ring-emerald-500">
                {variant.options.map((opt, optIndex) => {
                  const hex = meta[`${variant.name}|${opt}`]?.hex || autoHex(opt);
                  return (
                    <span key={optIndex} className="inline-flex items-center gap-1 bg-white dark:bg-white/10 border border-neutral-200 dark:border-white/10 rounded-full pl-1.5 pr-1 py-0.5 text-xs text-gray-900 dark:text-white">
                      {isColor && (
                        <>
                          {meta[`${variant.name}|${opt}`]?.imageUrl ? (
                            <img src={meta[`${variant.name}|${opt}`]?.imageUrl} alt={opt} className="w-4 h-4 rounded-full object-cover border border-neutral-200 dark:border-white/10" />
                          ) : (
                            <input type="color" value={hex} onChange={(e) => setOptionHex(opt, e.target.value)} title="Swatch color" className="w-4 h-4 rounded-full border-0 bg-transparent p-0 cursor-pointer" />
                          )}
                          <button type="button" title="Choose swatch image" onClick={() => setAxisMedia({ axisIndex: index, opt })} className="text-neutral-400 hover:text-primary"><ImageIcon className="w-3 h-3" /></button>
                        </>
                      )}
                      {opt}
                      <button type="button" onClick={() => removeTag(optIndex)} className="text-gray-400 hover:text-rose-500"><X className="w-3 h-3" /></button>
                    </span>
                  );
                })}
                <input type="text" value={variant.optionsRaw || ''} onChange={(e) => { const next = [...variants]; next[index].optionsRaw = e.target.value; setVariants(next); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTag(e.currentTarget.value); } else if (e.key === 'Backspace' && !variant.optionsRaw && variant.options.length > 0) removeTag(variant.options.length - 1); }} onBlur={(e) => addTag(e.target.value)} placeholder={variant.options.length ? 'Add more…' : 'Type option and press Enter (comma separated ok)'} className="flex-1 min-w-[90px] bg-transparent border-0 outline-none p-0 text-xs text-gray-900 dark:text-white focus:ring-0 placeholder-gray-400" />
              </div>
              <Button type="button" variant="ghost" onClick={() => setVariants(variants.filter((_, i) => i !== index))} className="!min-h-0 !p-2 !rounded-lg !bg-transparent !text-rose-500 hover:!bg-rose-50 dark:hover:!bg-rose-500/10" icon={<X className="w-4 h-4" />} />
            </div>
            {axisPresets.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pl-2">
                <span className="text-[10px] uppercase tracking-wider text-neutral-400 flex items-center gap-1"><Palette className="w-3 h-3" /> Templates</span>
                {axisPresets.map((preset) => (
                  <button key={preset.id} type="button" onClick={() => applyPreset(index, preset)} className="rounded-full border border-neutral-200 dark:border-white/10 px-2 py-0.5 text-[11px] hover:bg-white dark:hover:bg-white/5">{preset.name}</button>
                ))}
              </div>
            )}
          </div>
        );
      })}

      {variants.length > 0 && variants.some((v) => v.options.length > 0) && (
        <div className="flex justify-end">
          <Button type="button" variant="primary" size="sm" onClick={generateVariants} icon={<Wand2 className="w-3.5 h-3.5" />} className="!h-8 !px-3 !rounded-md !text-[12px]">
            Generate Variants
          </Button>
        </div>
      )}

      {variantData.length > 0 && (
        <div className="pt-1 flex flex-wrap items-center gap-1.5 rounded-md border border-neutral-200 dark:border-white/[0.08] bg-white dark:bg-surface p-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-500 mr-1">Bulk ({selectedRows.length} selected)</span>
          <button type="button" onClick={() => setSelectedRows(selectedRows.length === variantData.length ? [] : variantData.map((_, i) => i))} className="rounded border border-neutral-200 dark:border-white/10 px-2 py-1 text-[10px] font-medium">{selectedRows.length === variantData.length ? 'Clear' : 'Select all'}</button>
          <input type="number" value={bulkPrice} onChange={(e) => setBulkPrice(e.target.value)} placeholder="Price" className="w-[70px] h-7 rounded border border-neutral-200 dark:border-white/10 bg-neutral-50 dark:bg-white/[0.03] px-1.5 text-[11px]" />
          <button type="button" disabled={!selectedRows.length || !bulkPrice} onClick={() => { const v = Number(bulkPrice); if (!Number.isFinite(v)) return; setVariantData((prev) => prev.map((vd, i) => selectedRows.includes(i) ? { ...vd, priceOverride: v } : vd)); setBulkPrice(''); }} className="rounded bg-primary text-white px-2 py-1 text-[10px] font-semibold disabled:opacity-40">Apply price</button>
          <input type="number" value={bulkCompare} onChange={(e) => setBulkCompare(e.target.value)} placeholder="Compare" className="w-[75px] h-7 rounded border border-neutral-200 dark:border-white/10 bg-neutral-50 dark:bg-white/[0.03] px-1.5 text-[11px]" />
          <button type="button" disabled={!selectedRows.length || !bulkCompare} onClick={() => { const v = Number(bulkCompare); if (!Number.isFinite(v)) return; setVariantData((prev) => prev.map((vd, i) => selectedRows.includes(i) ? { ...vd, comparePrice: v } : vd)); setBulkCompare(''); }} className="rounded border border-neutral-200 dark:border-white/10 px-2 py-1 text-[10px] font-medium disabled:opacity-40">Apply compare</button>
          <input type="number" value={bulkStock} onChange={(e) => setBulkStock(e.target.value)} placeholder="Stock" className="w-[60px] h-7 rounded border border-neutral-200 dark:border-white/10 bg-neutral-50 dark:bg-white/[0.03] px-1.5 text-[11px]" />
          <button type="button" disabled={!selectedRows.length || bulkStock === ''} onClick={() => { const v = parseInt(bulkStock, 10); if (!Number.isFinite(v)) return; setVariantData((prev) => prev.map((vd, i) => selectedRows.includes(i) ? { ...vd, stock: v } : vd)); setBulkStock(''); }} className="rounded border border-neutral-200 dark:border-white/10 px-2 py-1 text-[10px] font-medium disabled:opacity-40">Apply stock</button>
          <input type="color" value={bulkColor} onChange={(e) => setBulkColor(e.target.value)} title="Bulk color" className="w-6 h-6 rounded-full border-0 bg-transparent p-0 cursor-pointer" />
          <button type="button" disabled={!selectedRows.length} onClick={() => setVariantData((prev) => prev.map((vd, i) => selectedRows.includes(i) ? { ...vd, colorHex: bulkColor } : vd))} className="rounded border border-neutral-200 dark:border-white/10 px-2 py-1 text-[10px] font-medium disabled:opacity-40">Apply color</button>
          <button type="button" disabled={!selectedRows.length} onClick={() => setMediaIndex(-1)} className="rounded border border-neutral-200 dark:border-white/10 px-2 py-1 text-[10px] font-medium disabled:opacity-40">Apply image</button>
          <button type="button" disabled={!selectedRows.length} onClick={() => setVariantData((prev) => prev.map((vd, i) => selectedRows.includes(i) ? { ...vd, active: !(vd.active !== false) } : vd))} className="rounded border border-neutral-200 dark:border-white/10 px-2 py-1 text-[10px] font-medium disabled:opacity-40">Toggle active</button>
          <button type="button" disabled={!selectedRows.length} onClick={() => { setVariantData((prev) => prev.filter((_, i) => !selectedRows.includes(i))); setSelectedRows([]); }} className="rounded border border-rose-200 text-rose-600 px-2 py-1 text-[10px] font-medium disabled:opacity-40">Delete</button>
        </div>
      )}

      {variantData.length > 0 && (
        <div className="pt-2 overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[1050px]">
            <thead>
              <tr className="border-b border-neutral-200 dark:border-white/[0.08] text-[10px] uppercase text-neutral-500">
                <th className="px-2 py-1.5 w-7"></th>
                <th className="px-2 py-1.5">Variant</th>
                <th className="px-2 py-1.5">Color</th>
                <th className="px-2 py-1.5">Size</th>
                <th className="px-2 py-1.5">Material</th>
                <th className="px-2 py-1.5">Cost</th>
                <th className="px-2 py-1.5">Price</th>
                <th className="px-2 py-1.5">Compare</th>
                <th className="px-2 py-1.5">Stock</th>
                <th className="px-2 py-1.5">SKU</th>
                <th className="px-2 py-1.5">Barcode</th>
                <th className="px-2 py-1.5">Image</th>
                <th className="px-2 py-1.5">Active</th>
                <th className="px-2 py-1.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 dark:divide-white/[0.04]">
              {variantData.map((vd, idx) => (
                <tr key={vd.id} className="align-middle">
                  <td className="px-2 py-1.5"><input type="checkbox" checked={selectedRows.includes(idx)} onChange={(e) => setSelectedRows((prev) => e.target.checked ? [...new Set([...prev, idx])] : prev.filter((i) => i !== idx))} /></td>
                  <td className="px-2 py-1.5 text-[11px] font-medium text-neutral-700 dark:text-neutral-200 max-w-[130px] truncate" title={rowNumber(vd)}>{rowNumber(vd)}</td>
                  <td className="px-2 py-1.5">
                    <div className="flex items-center gap-1">
                      <input type="color" value={vd.colorHex || autoHex(vd.color || '')} onChange={(e) => updateVariant(idx, { colorHex: e.target.value })} className="w-5 h-5 rounded-full border-0 bg-transparent p-0 cursor-pointer shrink-0" />
                      <input type="text" value={vd.color || ''} onChange={(e) => updateVariant(idx, { color: e.target.value, colorHex: vd.colorHex || autoHex(e.target.value) })} placeholder="Red" className={inputCls} />
                    </div>
                  </td>
                  <td className="px-2 py-1.5"><input type="text" value={vd.size || ''} onChange={(e) => updateVariant(idx, { size: e.target.value })} placeholder="Size" className={inputCls} /></td>
                  <td className="px-2 py-1.5"><input type="text" value={vd.material || ''} onChange={(e) => updateVariant(idx, { material: e.target.value })} placeholder="Cotton" className={inputCls} /></td>
                  <td className="px-2 py-1.5 w-[70px]"><input type="number" value={vd.cost ?? ''} onChange={(e) => updateVariant(idx, { cost: e.target.value ? Number(e.target.value) : undefined })} placeholder="0" className={inputCls} /></td>
                  <td className="px-2 py-1.5 w-[80px]"><input type="number" value={vd.priceOverride ?? ''} onChange={(e) => updateVariant(idx, { priceOverride: e.target.value ? Number(e.target.value) : undefined })} placeholder={formData.price} className={inputCls} /></td>
                  <td className="px-2 py-1.5 w-[80px]"><input type="number" value={vd.comparePrice ?? ''} onChange={(e) => updateVariant(idx, { comparePrice: e.target.value ? Number(e.target.value) : undefined })} placeholder="0" className={inputCls} /></td>
                  <td className="px-2 py-1.5 w-[65px]"><input type="number" value={vd.stock ?? ''} onChange={(e) => updateVariant(idx, { stock: e.target.value ? parseInt(e.target.value, 10) : 0 })} placeholder="0" className={inputCls} /></td>
                  <td className="px-2 py-1.5 w-[95px]"><input type="text" value={vd.sku || ''} onChange={(e) => updateVariant(idx, { sku: e.target.value })} placeholder="SKU" className={inputCls} /></td>
                  <td className="px-2 py-1.5 w-[95px]"><input type="text" value={vd.barcode || ''} onChange={(e) => updateVariant(idx, { barcode: e.target.value })} placeholder="Barcode" className={inputCls} /></td>
                  <td className="px-2 py-1.5">
                    <div className="flex items-center gap-1 w-[140px]">
                      {vd.imageUrl ? (
                        <img src={vd.imageUrl} alt="Variant" className="w-7 h-7 rounded object-cover border border-neutral-200 dark:border-white/10 shrink-0" />
                      ) : (
                        <div className="w-7 h-7 rounded bg-neutral-100 dark:bg-white/5 border border-neutral-200 dark:border-white/10 flex items-center justify-center shrink-0"><ImageIcon className="w-3.5 h-3.5 text-neutral-400" /></div>
                      )}
                      <button type="button" onClick={() => setMediaIndex(idx)} className="h-7 px-2 rounded border border-neutral-200 dark:border-white/10 text-[10px] font-medium hover:bg-neutral-100 dark:hover:bg-white/5 shrink-0">Choose</button>
                      {vd.imageUrl && <button type="button" onClick={() => updateVariant(idx, { imageUrl: '' })} className="text-rose-500 hover:text-rose-600 shrink-0"><X className="w-3.5 h-3.5" /></button>}
                    </div>
                  </td>
                  <td className="px-2 py-1.5"><input type="checkbox" checked={vd.active !== false} onChange={(e) => updateVariant(idx, { active: e.target.checked })} /></td>
                  <td className="px-2 py-1.5 text-right"><button type="button" onClick={() => setVariantData((prev) => prev.filter((_, i) => i !== idx))} className="text-rose-500 hover:text-rose-600"><X className="w-4 h-4" /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {mediaIndex !== null && (
        <MediaLibrary
          isOpen={mediaIndex !== null}
          onClose={() => setMediaIndex(null)}
          onSelect={(url) => {
            if (mediaIndex === -1) {
              setVariantData((prev) => prev.map((vd, i) => selectedRows.includes(i) ? { ...vd, imageUrl: url, showImageSwatch: true } : vd));
            } else {
              updateVariant(mediaIndex, { imageUrl: url, showImageSwatch: true });
            }
            setMediaIndex(null);
          }}
        />
      )}
      {axisMedia !== null && (
        <MediaLibrary
          isOpen={axisMedia !== null}
          onClose={() => setAxisMedia(null)}
          onSelect={(url) => {
            const axis = variants[axisMedia.axisIndex];
            if (axis) {
              const key = `${axis.name}|${axisMedia.opt}`;
              setMeta((prev) => ({ ...prev, [key]: { ...(prev[key] || {}), imageUrl: url } }));
              setVariantData((prev) => prev.map((vd) => {
                const labels = [vd.option1, vd.option2, vd.option3].filter(Boolean).map(String);
                return labels.some((l) => l.toLowerCase().endsWith(`: ${axisMedia.opt.toLowerCase()}`))
                  ? { ...vd, imageUrl: url, showImageSwatch: true } : vd;
              }));
            }
            setAxisMedia(null);
          }}
        />
      )}
    </div>
  );
}
