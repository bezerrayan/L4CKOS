export type CatalogImageReference = {
  imageUrl: string;
  color?: string | null;
};

/** A comparison key for color labels; the returned label is always the stored option value. */
export function normalizeCatalogColorKey(value: unknown): string {
  return String(value ?? "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\s_-]+/g, " ")
    .toLocaleLowerCase("pt-BR");
}

export function normalizeCatalogColorOptions(value: unknown): string[] {
  let values: unknown[] = [];
  if (Array.isArray(value)) {
    values = value;
  } else if (typeof value === "string" && value.trim()) {
    try {
      const parsed: unknown = JSON.parse(value);
      values = Array.isArray(parsed) ? parsed : value.split(",");
    } catch {
      values = value.split(",");
    }
  }

  const seen = new Set<string>();
  const colors: string[] = [];
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const label = raw.trim().replace(/\s+/g, " ");
    const key = normalizeCatalogColorKey(label);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    colors.push(label);
  }
  return colors;
}

export function resolveCatalogColor(value: unknown, options: readonly string[]): string | null {
  const key = normalizeCatalogColorKey(value);
  if (!key) return null;
  return options.find(option => normalizeCatalogColorKey(option) === key) ?? null;
}

/**
 * Selects a storefront gallery without falling back to another color.
 * Unassociated rows remain shared, while the global cover is only used as a
 * compatibility fallback when the product has no color-specific gallery yet.
 */
export function selectProductColorGallery<T extends CatalogImageReference>(
  images: readonly T[],
  selectedColor: string | null | undefined,
  globalCoverUrl?: string | null,
): T[] {
  const seen = new Set<string>();
  const ordered = images.filter(image => {
    if (!image?.imageUrl || seen.has(image.imageUrl)) return false;
    seen.add(image.imageUrl);
    return true;
  });

  const hasAnyColorImages = ordered.some(image => Boolean(normalizeCatalogColorKey(image.color)));
  const sharedImages = ordered.filter(image => !normalizeCatalogColorKey(image.color));
  const selectedKey = normalizeCatalogColorKey(selectedColor);
  if (!selectedKey) return hasAnyColorImages ? sharedImages : ordered;

  const colorImages = ordered.filter(image => normalizeCatalogColorKey(image.color) === selectedKey);
  const safeSharedImages = globalCoverUrl
    ? sharedImages.filter(image => image.imageUrl !== globalCoverUrl)
    : sharedImages;

  if (colorImages.length > 0) return [...colorImages, ...safeSharedImages];
  if (hasAnyColorImages) return safeSharedImages;
  return ordered;
}
