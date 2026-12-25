import { productsService } from '../../../lib/services';
import { sonner } from '../../../lib/sonner';
import { useProductsStore } from '../../../stores';
import { resolveActorName } from '../../../lib/auth/actor';
import { DetailCtx } from './detailContext';

export async function performSave(ctx: DetailCtx) {
  const confirmMsg = ctx.showStockIn
    ? 'You have a pending Stock Entry open. Proceeding will save product details, but you should finish the Stock Entry separately to update inventory counts. Save changes anyway?'
    : 'Commit all modifications for this product to the database?';

  const result = await sonner.confirm(
    'Confirm Changes',
    confirmMsg,
    'Yes, Confirm'
  );

  if (!result.isConfirmed) return;

  ctx.setIsUpdating(true);
  sonner.loading('Syncing changes...');

  try {
    const isInfinity = ctx.formData.trackInventory === false;

    const now = new Date();
    const newCost = parseFloat(ctx.formData.cost) || 0;
    const newPrice = parseFloat(ctx.formData.price) || 0;

    const updatedProduct = {
      ...ctx.product,
      ...ctx.formData,
      price: newPrice,
      cost: newCost,
      minStock: parseInt(ctx.formData.minStock) || 0,
      targetStock: ctx.formData.targetStock ? parseInt(ctx.formData.targetStock) : null,
      stock: isInfinity ? 0 : (parseFloat(ctx.formData.stock) || 0),
      trackInventory: ctx.formData.trackInventory,
      variants: ctx.variants.map((v: any) => ({ name: v.name, options: v.options })),
      variantData: ctx.variantData,
      modifiers: (ctx as any).modifiers,
      productAddons: (ctx as any).productAddons,
      isService: ctx.formData.isService,
      requireSerial: ctx.formData.requireSerial,
      productType: ctx.formData.productType,
      toppingIds: (ctx as any).toppingIds || [],
      updatedAt: now,
    };

    const actorName = resolveActorName(ctx.profile);
    const saved = await productsService.update(ctx.product.id, updatedProduct, actorName);
    useProductsStore.getState().updateProduct({ ...updatedProduct, ...saved });
    sonner.success('Product updated successfully');
    ctx.setIsEditMode(false);
  } catch (_error) {
    sonner.error('Failed to update product');
  } finally {
    ctx.setIsUpdating(false);
    sonner.close();
  }
}
