import policy from '../../../data/project/checkout-test-policy.json' with { type: 'json' };
import source from '../../../data/project/first15-truper.json' with { type: 'json' };

// This projection never mutates the informational source or historical drafts.
export const checkoutTestProducts = source.products.map(product => ({
  reference: product.reference,
  sku: `${policy.sku_prefix}${product.reference}`,
  unitPriceCOP: policy.unit_price_cop,
  initialStock: policy.initial_stock,
}));
