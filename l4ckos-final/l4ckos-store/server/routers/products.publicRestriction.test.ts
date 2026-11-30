import { afterEach, describe, expect, it, vi } from "vitest";

const catalog = vi.hoisted(() => ({
  getProducts: vi.fn(),
  getProductByIdWithDetails: vi.fn(),
  getPublicProductVariants: vi.fn(),
}));

vi.mock("../db", async importOriginal => ({
  ...await importOriginal<typeof import("../db")>(),
  getProducts: catalog.getProducts,
  getProductByIdWithDetails: catalog.getProductByIdWithDetails,
  getPublicProductVariants: catalog.getPublicProductVariants,
}));

import { productsRouter } from "./products";

const caller = () => productsRouter.createCaller({ user: null, req: {} as any, res: {} as any } as any);

afterEach(() => vi.clearAllMocks());

describe("public catalog routes permit commercial XIV Bis markers", () => {
  it("keeps name markers in public lists while honoring explicit unavailable projection", async () => {
    catalog.getProducts.mockResolvedValue([
      { id: 1, name: "Clã XIV Bis", description: "exclusive", category: "Camisetas", price: 8000 },
      { id: 2, name: "Clã 14 Bis — edição", description: "exclusive alias", category: "Camisetas", price: 8000 },
      { id: 3, name: "City Noise", description: "ordinary", category: "Camisetas", price: 11900 },
      { id: 4, name: "Camiseta com SKU legado restrito", description: "restricted SKU", category: "Camisetas", price: 8000, publicPurchaseAllowed: false },
    ]);

    const products = await caller().list({});
    expect(products.map(product => product.id)).toEqual([1, 2, 3]);
  });

  it.each(["Clã XIV Bis", "CLAN XIV-BIS", "Clã 14 Bis"])("returns commercial product detail for %s", async name => {
    catalog.getProductByIdWithDetails.mockResolvedValue({
      id: 51, name, variants: [{ sku: "COMMON-BLACK-M" }],
    });
    await expect(caller().getById(51)).resolves.toMatchObject({ id: 51, name });
  });

  it.each(["CLA-XIV-BIS-P", "XIV-BIS-DROP-M", "14B-DROP-PT-M"])("returns commercial detail for SKU marker %s", async sku => {
    catalog.getProductByIdWithDetails.mockResolvedValue({
      id: 54, name: "Camiseta legítima aparente", price: 8000, stock: 3,
      variants: [{ sku, price: 8000, stock: 3, isActive: 1 }],
    });
    await expect(caller().getById(54)).resolves.toMatchObject({ id: 54, name: "Camiseta legítima aparente" });
  });

  it.each(["REAL-PT-M", "??"])("returns NOT_FOUND for direct QA product lookup even with SKU %s", async sku => {
    catalog.getProductByIdWithDetails.mockResolvedValue({
      id: 55, name: "[QA-STAGING] Fixture", price: 7990, stock: 3,
      variants: [{ sku, price: 7990, stock: 3, isActive: 1 }],
    });
    await expect(caller().getById(55)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("returns availability for a commercial XIV Bis product name", async () => {
    catalog.getPublicProductVariants.mockResolvedValue({
      product: { id: 52, name: "Clã XIV Bis", salesMode: "STOCK", variants: [{ sku: "COMMON-BLACK-M" }] },
      hasVariants: true,
      variants: [{ variantId: 901, color: "Azul-marinho", size: "M", price: 8000, availableUnits: 4 }],
    });
    await expect(caller().sellableVariants(52)).resolves.toMatchObject({ productId: 52, hasVariants: true, variants: [expect.objectContaining({ variantId: 901 })] });
  });

  it("returns availability for a commercial SKU marker", async () => {
    catalog.getPublicProductVariants.mockResolvedValue({
      product: { id: 53, name: "Camiseta comum", salesMode: "STOCK", variants: [{ sku: "XIV-BIS-DROP-M" }] },
      hasVariants: true,
      variants: [{ variantId: 902, color: "Azul-marinho", size: "M", price: 8000, availableUnits: 4 }],
    });
    await expect(caller().sellableVariants(53)).resolves.toMatchObject({ productId: 53, hasVariants: true, variants: [expect.objectContaining({ variantId: 902 })] });
  });
});
