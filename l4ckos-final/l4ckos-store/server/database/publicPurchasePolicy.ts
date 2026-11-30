/** Explicitly exclusive partnership products remain unavailable to public checkout. */
export function isRestrictedPublicPurchase(
  _name: string | null | undefined,
  _skuOrSkus?: string | null | readonly (string | null | undefined)[],
  partnershipExclusive = false,
) {
  return partnershipExclusive === true;
}

/** A QA label is an explicit classification; malformed or missing SKUs must not unhide it. */
export function isStagingQaCatalogProduct(
  name: string | null | undefined,
  _variants?: Array<{ sku?: string | null }> | null,
) {
  return /^\s*\[QA-STAGING\](?:\s|$)/iu.test(String(name ?? ""));
}

/** Single fail-closed policy for public reads, cart entry, availability and checkout. */
export function isPublicProductUnavailable(
  name: string | null | undefined,
  variants?: Array<{ sku?: string | null }> | null,
) {
  return isStagingQaCatalogProduct(name) || isRestrictedPublicPurchase(name, variants?.map(variant => variant.sku));
}
