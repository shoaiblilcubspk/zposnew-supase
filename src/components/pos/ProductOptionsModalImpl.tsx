import { useProductsStore, useSettingsStore } from '../../stores';
import { useState, useEffect, useMemo } from 'react';
import { localQuery } from '../../data';
import { Product, CartAddonItem } from '../../types';
import { Modal } from '../../shared/ui/Modal';
import { useAddonQuantity } from './useAddonQuantity';
import { ProductOptionsBody } from './ProductOptionsBody';
import { ProductOptionsFooter } from './ProductOptionsFooter';

interface ProductOptionsModalProps {
  product: Product;
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (options: {
    selectedVariant?: string;
    selectedVariantId?: string;
    selectedVariantLabel?: string;
    addonItems?: CartAddonItem[];
    serialNumber?: string;
    overrideProduct?: Product;
  }) => void;
}

export function ProductOptionsModal({ product, isOpen, onClose, onConfirm }: ProductOptionsModalProps) {
  const appProducts = useProductsStore(s => s.products);
  const appSettings = useSettingsStore(s => s.settings);
  const [selectedVariants, setSelectedVariants] = useState<Record<string, string>>({});
  const [selectedVariationChildId, setSelectedVariationChildId] = useState<string>('');
  const [addonItems, setAddonItems] = useState<CartAddonItem[]>([]);
  const [serialNumber, setSerialNumber] = useState('');
  const [dbVariants, setDbVariants] = useState<Array<Record<string, unknown>>>([]);

  useEffect(() => {
    let active = true;
    if (!isOpen || !product?.id) return;
    (async () => {
      try {
        const rows = await localQuery<Record<string, unknown>>(
          `SELECT * FROM product_variants WHERE product_id = ? AND (deleted_at IS NULL OR deleted_at = '') ORDER BY sort_order ASC;`,
          [product.id]
        );
        if (active) setDbVariants(rows || []);
      } catch { if (active) setDbVariants([]); }
    })();
    return () => { active = false; };
  }, [isOpen, product?.id]);

  // Enrich variantData with live product_variants fields (color_hex, image_url, stock, etc.)
  const enrichedProduct = useMemo<Product>(() => {
    const axes = product.variants || [];
    const baseVd = [...(product.variantData || [])];
    const findDb = (vd: any) => dbVariants.find((r) => String(r.id) === String(vd.id)) || dbVariants.find((r) => {
      const size = String(r.size || '').trim().toLowerCase();
      const color = String(r.color || '').trim().toLowerCase();
      const mat = String(r.material || '').trim().toLowerCase();
      const labels = [vd.option1, vd.option2, vd.option3].filter(Boolean).map((l: string) => l.toLowerCase());
      const hasSize = !size || labels.some((l) => l.includes(size));
      const hasColor = !color || labels.some((l) => l.includes(color));
      const hasMat = !mat || labels.some((l) => l.includes(mat));
      return hasSize && hasColor && hasMat;
    });
    let merged = baseVd.map((vd: any) => {
      const row = findDb(vd);
      if (!row) return vd;
      return {
        ...vd,
        color: vd.color || row.color || vd.color,
        colorHex: vd.colorHex || row.color_hex || undefined,
        size: vd.size || row.size || undefined,
        material: vd.material || row.material || undefined,
        imageUrl: vd.imageUrl || row.image_url || undefined,
        stock: Math.max(Number(vd.stock) || 0, row.stock !== undefined && row.stock !== null ? Number(row.stock) : 0),
        sku: vd.sku || row.sku || undefined,
        barcode: vd.barcode || row.barcode || undefined,
        priceOverride: vd.priceOverride ?? (row.retail_price !== null && row.retail_price !== undefined ? Number(row.retail_price) : undefined),
        comparePrice: vd.comparePrice ?? (row.compare_price !== null && row.compare_price !== undefined ? Number(row.compare_price) : undefined),
        cost: vd.cost ?? (row.cost_price !== null && row.cost_price !== undefined ? Number(row.cost_price) : undefined),
        active: row.active === 0 ? false : (vd.active !== false),
        showImageSwatch: row.show_image_swatch ? true : vd.showImageSwatch,
      };
    });
    // If store-synced variants exist without variant_data_json, derive rows from product_variants.
    if (merged.length === 0 && dbVariants.length > 0 && axes.length > 0) {
      merged = dbVariants.map((row) => {
        const vals = axes.map((ax, i) => {
          const key = ax.name.trim().toLowerCase();
          const val = key.includes('color') || key.includes('colour') ? row.color
            : key.includes('size') || key.includes('age') ? row.size
            : key.includes('material') ? row.material
            : (row.custom_value || row[`option${i + 1}`]);
          return val ? `${ax.name}: ${String(val)}` : '';
        });
        return {
          id: String(row.id),
          option1: vals[0] || String(row.name || 'Default'),
          option2: vals[1] || undefined,
          option3: vals[2] || undefined,
          color: row.color ? String(row.color) : undefined,
          colorHex: row.color_hex ? String(row.color_hex) : undefined,
          size: row.size ? String(row.size) : undefined,
          material: row.material ? String(row.material) : undefined,
          imageUrl: row.image_url ? String(row.image_url) : undefined,
          stock: Number(row.stock) || 0,
          sku: row.sku ? String(row.sku) : undefined,
          barcode: row.barcode ? String(row.barcode) : undefined,
          priceOverride: row.retail_price !== null && row.retail_price !== undefined ? Number(row.retail_price) : undefined,
          comparePrice: row.compare_price !== null && row.compare_price !== undefined ? Number(row.compare_price) : undefined,
          cost: row.cost_price !== null && row.cost_price !== undefined ? Number(row.cost_price) : undefined,
          cardTitle: row.name ? String(row.name) : undefined,
          active: row.active !== 0,
          showImageSwatch: Boolean(row.show_image_swatch),
        };
      });
    }
    return { ...product, variantData: merged };
  }, [product, dbVariants]);

  const updateAddonQuantity = useAddonQuantity(appProducts, setAddonItems);

  const childVariations = product.productType === 'variable'
    ? appProducts.filter(p => p.parentId === product.id && p.productType === 'variation')
    : [];
  const hasChildVariations = product.productType === 'variable' && childVariations.length > 0;

  if (!isOpen) return null;

  const handleConfirm = () => {
    let overrideProduct: Product | undefined;

    if (hasChildVariations) {
      overrideProduct = childVariations.find(c => c.id === selectedVariationChildId);
      if (!overrideProduct) return;
    } else if (product.variants && product.variants.length > 0) {
      for (const variant of product.variants) {
        if (!selectedVariants[variant.name]) {
          return;
        }
      }
    }

    if (product.requireSerial && !serialNumber.trim()) {
      return;
    }

    let selectedVariantId: string | undefined;
    let selectedVariantLabel: string | undefined;
    let matchedVariantImage: string | undefined;
    if (variantString && enrichedProduct.variantData && enrichedProduct.variantData.length > 0 && !hasChildVariations) {
      const norm = (v: unknown) => String(v || '').toLowerCase().replace(/\s+/g, ' ').trim();
      const selectedParts = variantString.split(',').map(s => norm(s));
      const findMatch = () => enrichedProduct.variantData!.find(vd => {
        let match = true;
        if (vd.option1 && !selectedParts.includes(norm(vd.option1))) match = false;
        if (vd.option2 && !selectedParts.includes(norm(vd.option2))) match = false;
        if (vd.option3 && !selectedParts.includes(norm(vd.option3))) match = false;
        return match;
      }) || enrichedProduct.variantData!.find(vd => {
        return (enrichedProduct.variants || []).every((dim) => {
          const sel = selectedVariants[dim.name];
          if (!sel) return true;
          const dn = dim.name.toLowerCase();
          const field = dn.includes('color') || dn.includes('colour') ? vd.color
            : dn.includes('size') || dn.includes('age') ? vd.size
            : dn.includes('material') ? vd.material : undefined;
          return norm(field) === norm(sel);
        });
      });
      const matchingVariant = findMatch();
      if (matchingVariant) {
        if (matchingVariant.active === false) return;
        if (!product.isService && Number.isFinite(Number(matchingVariant.stock)) && Number(matchingVariant.stock) <= 0) return;
        selectedVariantId = matchingVariant.id;
        selectedVariantLabel = matchingVariant.cardTitle || variantString;
        matchedVariantImage = matchingVariant.imageUrl;
        if (matchedVariantImage || matchingVariant.priceOverride !== undefined || matchingVariant.cost !== undefined) {
          overrideProduct = {
            ...(overrideProduct || product),
            ...(matchedVariantImage ? { image: matchedVariantImage } : {}),
            ...(matchingVariant.priceOverride !== undefined ? { price: Number(matchingVariant.priceOverride) } : {}),
            ...(matchingVariant.cost !== undefined ? { cost: Number(matchingVariant.cost) } : {}),
          };
        }
      }
    }

    onConfirm({
      selectedVariant: variantString || undefined,
      selectedVariantId,
      selectedVariantLabel,
      addonItems: addonItems.length > 0 ? addonItems : undefined,
      serialNumber: serialNumber.trim() || undefined,
      overrideProduct
    });
  };

  const isFormValid = () => {
    if (hasChildVariations) {
      if (!selectedVariationChildId) return false;
      const child = childVariations.find(c => c.id === selectedVariationChildId);
      if (child?.trackInventory && child.stock <= 0) return false;
    } else if (product.variants && product.variants.length > 0) {
      for (const variant of product.variants) {
        if (!selectedVariants[variant.name]) return false;
      }
    }
    if (product.requireSerial && !serialNumber.trim()) return false;
    if (isVariantOutOfStock) return false;
    return true;
  };

  let variantString = '';
  if (Object.keys(selectedVariants).length > 0) {
    variantString = Object.entries(selectedVariants)
      .map(([key, value]) => `${key}: ${value}`)
      .join(', ');
  }

  let basePrice = product.price;
  let matchingVariant: (typeof product.variantData)[number] | undefined;

  if (hasChildVariations && selectedVariationChildId) {
    const child = childVariations.find(c => c.id === selectedVariationChildId);
    if (child) basePrice = child.price;
  } else if (variantString && enrichedProduct.variantData && enrichedProduct.variantData.length > 0) {
    const norm = (v: unknown) => String(v || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const selectedParts = variantString.split(',').map(s => norm(s));
    matchingVariant = enrichedProduct.variantData.find(vd => {
      let match = true;
      if (vd.option1 && !selectedParts.includes(norm(vd.option1))) match = false;
      if (vd.option2 && !selectedParts.includes(norm(vd.option2))) match = false;
      if (vd.option3 && !selectedParts.includes(norm(vd.option3))) match = false;
      return match;
    }) || enrichedProduct.variantData.find(vd => (enrichedProduct.variants || []).every((dim) => {
      const sel = selectedVariants[dim.name];
      if (!sel) return true;
      const dn = dim.name.toLowerCase();
      const field = dn.includes('color') || dn.includes('colour') ? vd.color
        : dn.includes('size') || dn.includes('age') ? vd.size
        : dn.includes('material') ? vd.material : undefined;
      return norm(field) === norm(sel);
    }));

    if (matchingVariant && matchingVariant.priceOverride !== undefined) {
      basePrice = matchingVariant.priceOverride;
    }
  }

  let totalPrice = basePrice;
  addonItems.forEach(item => {
    totalPrice += item.subtotal;
  });

  const isVariantOutOfStock = hasChildVariations
    ? Boolean(childVariations.find(c => c.id === selectedVariationChildId)?.trackInventory && (childVariations.find(c => c.id === selectedVariationChildId)?.stock ?? 0) <= 0)
    : Boolean(matchingVariant && !product.isService && ((Number.isFinite(Number(matchingVariant.stock)) && Number(matchingVariant.stock) <= 0) || matchingVariant.active === false));

  const footer = (
    <ProductOptionsFooter
      totalPrice={totalPrice}
      appSettings={appSettings}
      isFormValid={isFormValid()}
      isVariantOutOfStock={isVariantOutOfStock}
      matchingVariant={matchingVariant}
      onClose={onClose}
      onConfirm={handleConfirm}
    />
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={product.name}
      maxWidth="sm"
      footer={footer}
    >
      <ProductOptionsBody
        product={enrichedProduct}
        appProducts={appProducts}
        appSettings={appSettings}
        childVariations={childVariations}
        selectedVariationChildId={selectedVariationChildId}
        setSelectedVariationChildId={setSelectedVariationChildId}
        selectedVariants={selectedVariants}
        setSelectedVariants={setSelectedVariants}
        addonItems={addonItems}
        updateAddonQuantity={updateAddonQuantity}
        serialNumber={serialNumber}
        setSerialNumber={setSerialNumber}
      />
    </Modal>
  );
}
