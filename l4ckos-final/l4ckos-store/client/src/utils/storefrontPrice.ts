const storefrontCurrency = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

/**
 * Display-only storefront price. Keep the currency explicit and consistent with cart/checkout: R$ 89,00 · R$ 129,90.
 * Display-only: never feed the result back into calculations, rounding or payloads.
 */
export function formatStorefrontPrice(reais: number): string {
  return storefrontCurrency.format(reais);
}
