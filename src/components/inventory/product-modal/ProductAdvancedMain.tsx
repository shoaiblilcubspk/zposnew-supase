import type { ProductFormData } from './useProductForm';
import type { Product, ProductVariant, VariantData, ProductAddon } from '../../../types';
import { VariantsBuilder } from './VariantsBuilder';

interface ProductAdvancedProps {
  formData: ProductFormData;
  setFormData: React.Dispatch<React.SetStateAction<ProductFormData>>;
  variants: ProductVariant[];
  setVariants: React.Dispatch<React.SetStateAction<ProductVariant[]>>;
  variantData: VariantData[];
  setVariantData: React.Dispatch<React.SetStateAction<VariantData[]>>;
  productAddons: ProductAddon[];
  setProductAddons: React.Dispatch<React.SetStateAction<ProductAddon[]>>;
  appProducts: Product[];
  product: Product | null;
}

export function ProductAdvanced({ formData, variants, setVariants, variantData, setVariantData }: ProductAdvancedProps) {
  if (formData.productType !== 'variable') return null;
  return (
    <div className="pt-4 border-t border-neutral-200 dark:border-white/[0.08]">
      <VariantsBuilder
        formData={formData}
        setFormData={() => {}}
        variants={variants}
        setVariants={setVariants}
        variantData={variantData}
        setVariantData={setVariantData}
      />
    </div>
  );
}
