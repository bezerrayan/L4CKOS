function compactIdentity(value: string | null | undefined) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** The currently approved public catalog is an explicit, server-side product allowlist. */
const PUBLIC_CATALOG_PRODUCT_IDS = new Set([47, 48, 49, 50, 51, 52]);
const COMMERCIAL_XIV_BIS_PRODUCT_IDS = new Set([51, 52]);
const COMMERCIAL_XIV_BIS_SKUS = new Map<number, ReadonlySet<string>>([
  [51, new Set(["L4K-XIV-PT-TR-P", "L4K-XIV-PT-TR-M", "L4K-XIV-PT-TR-G", "L4K-XIV-PT-TR-GG", "L4K-XIV-PT-TR-XG", "L4K-XIV-BR-TR-P", "L4K-XIV-BR-TR-M", "L4K-XIV-BR-TR-G", "L4K-XIV-BR-TR-GG", "L4K-XIV-BR-TR-XG"])],
  [52, new Set(["L4K-XIV-PT-OV-P", "L4K-XIV-PT-OV-M", "L4K-XIV-PT-OV-G", "L4K-XIV-PT-OV-GG", "L4K-XIV-PT-OV-XG", "L4K-XIV-BR-OV-P", "L4K-XIV-BR-OV-M", "L4K-XIV-BR-OV-G", "L4K-XIV-BR-OV-GG", "L4K-XIV-BR-OV-XG"])],
]);
const EXCLUSIVE_PARTNERSHIP_MARKERS = ["claxivbis", "clanxivbis", "cla14bis", "clan14bis"];
const RESTRICTED_SKU_MARKERS = [...EXCLUSIVE_PARTNERSHIP_MARKERS, "xivbis", "14bis"];

export function isCommercialCatalogProduct(productId: number | null | undefined) {
  return typeof productId === "number" && Number.isSafeInteger(productId) && PUBLIC_CATALOG_PRODUCT_IDS.has(productId);
}

/** Commercial visibility is limited to the six reviewed product records. */
export function isPublicCatalogProduct(productId: number | null | undefined) {
  return isCommercialCatalogProduct(productId);
}

/**
 * Clã XIV Bis remains restricted by default. Only the two verified commercial
 * product IDs bypass the historic name markers; their current commercial SKUs
 * do not use any of the restricted collaboration markers.
 */
export function isRestrictedPublicPurchase(
  name: string | null | undefined,
  skuOrSkus?: string | null | readonly (string | null | undefined)[],
  partnershipExclusive = false,
  productId?: number | null,
) {
  if (partnershipExclusive === true) return true;

  const skus = typeof skuOrSkus === "string" || skuOrSkus == null ? [skuOrSkus] : skuOrSkus;
  const isVerifiedCommercialXivBis = typeof productId === "number" && COMMERCIAL_XIV_BIS_PRODUCT_IDS.has(productId);
  const allowedCommercialSkus = typeof productId === "number" ? COMMERCIAL_XIV_BIS_SKUS.get(productId) : undefined;
  if (isVerifiedCommercialXivBis && allowedCommercialSkus && skus.some(sku => {
    if (sku == null || sku.trim() === "") return false;
    return !allowedCommercialSkus.has(sku.normalize("NFKC").trim().toUpperCase());
  })) return true;

  const hasRestrictedSku = skus.some(sku => {
    const identity = compactIdentity(sku);
    return /^14b/.test(identity) || RESTRICTED_SKU_MARKERS.some(marker => identity.includes(marker));
  });
  if (hasRestrictedSku) return true;

  const isExplicitlyClanExclusive = EXCLUSIVE_PARTNERSHIP_MARKERS.some(marker => compactIdentity(name).includes(marker));
  if (isExplicitlyClanExclusive) return true;
  if (isVerifiedCommercialXivBis) return false;

  const normalizedName = compactIdentity(name);
  return [...EXCLUSIVE_PARTNERSHIP_MARKERS, "xivbis", "14bis"].some(marker => normalizedName.includes(marker));
}

/** A QA label is an explicit classification; malformed or missing SKUs must not unhide it. */
export function isStagingQaCatalogProduct(
  name: string | null | undefined,
  _variants?: Array<{ sku?: string | null }> | null,
) {
  return /^\s*\[QA-STAGING\](?:\s|$)/iu.test(String(name ?? ""));
}

/**
 * One fail-closed policy for read/cart/checkout gates. Exact legacy/test rows are
 * kept in storage for history but never exposed as public catalog products.
 */
export function isPublicProductUnavailable(
  name: string | null | undefined,
  variants?: Array<{ sku?: string | null }> | null,
  productId?: number | null,
) {
  const normalizedName = compactIdentity(name);
  if (productId === 44 || productId === 46 || normalizedName === "teste" || normalizedName === "unknownterritory") {
    return true;
  }
  return isStagingQaCatalogProduct(name) || isRestrictedPublicPurchase(
    name,
    variants?.map(variant => variant.sku),
    false,
    productId,
  );
}
