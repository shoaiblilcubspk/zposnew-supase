import { PackageSearch } from 'lucide-react';
import type { ProductDetailController } from './useProductDetail';
import { ProductExtras } from './ProductExtras';
import { VariantsBuilder } from '../product-modal/VariantsBuilder';

export function ProductVariants({ d }: { d: ProductDetailController }) {
  const { formData, setFormData, variants, setVariants, variantData, setVariantData } = d;

  return (
    <div className="pt-4 mt-6 border-t border-neutral-200 dark:border-white/[0.08]">
      <div className="flex items-center gap-2.5 mb-4">
        <PackageSearch className="w-5 h-5 text-neutral-400" />
        <div>
          <h3 className="text-[13px] font-semibold text-neutral-900 dark:text-white">{"Customizations & Options"}</h3>
          <p className="text-[11px] font-mono text-neutral-500 uppercase tracking-wider">{"Manage product variants and add-on modifiers"}</p>
        </div>
      </div>
      <div className="space-y-4">
        {formData.productType === 'variable' && (
          <VariantsBuilder
            formData={formData as any}
            setFormData={setFormData as any}
            variants={variants}
            setVariants={setVariants}
            variantData={variantData}
            setVariantData={setVariantData}
          />
        )}
        <ProductExtras d={d} />
      </div>
    </div>
  );
}
