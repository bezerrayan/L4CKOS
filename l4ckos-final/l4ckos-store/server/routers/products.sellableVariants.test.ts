import { afterEach, describe, expect, it, vi } from "vitest";

const catalog = vi.hoisted(() => ({ getPublicProductVariants: vi.fn() }));

vi.mock("../db", async importOriginal => ({
  ...await importOriginal<typeof import("../db")>(),
  getPublicProductVariants: catalog.getPublicProductVariants,
}));

import { productsRouter } from "./products";

const caller = () => productsRouter.createCaller({ user: null, req: {} as any, res: {} as any } as any);

afterEach(() => vi.clearAllMocks());

describe("public sellable variant projection", () => {
  it("returns only the persisted saleable variant identity and server calculated price/availability", async () => {
    catalog.getPublicProductVariants.mockResolvedValue({
      product: { id: 21, salesMode: "STOCK", productionBatch: null },
      hasVariants: true,
      variants: [{ variantId: 81, color: "Preto", size: "M", price: 8990, availableUnits: 2 }],
    });
    await expect(caller().sellableVariants(21)).resolves.toEqual({
      productId: 21, hasVariants: true, publicPurchaseAllowed: true,
      variants: [{ variantId: 81, color: "Preto", size: "M", price: 8990, available: true, availableUnits: 2 }],
    });
  });

  it("returns commercial availability when a SKU starts with the former 14B marker", async () => {
    catalog.getPublicProductVariants.mockResolvedValue({
      product: {
        id: 27, name: "Camiseta comum", salesMode: "STOCK", productionBatch: null,
        variants: [{ id: 91, sku: "14B-CAM-PT-M" }],
      },
      hasVariants: true,
      variants: [{ variantId: 91, color: "Preto", size: "M", price: 8990, availableUnits: 3 }],
    });

    await expect(caller().sellableVariants(27)).resolves.toMatchObject({
      productId: 27, publicPurchaseAllowed: true,
      variants: [{ variantId: 91, available: true, availableUnits: 3 }],
    });
  });

  it("does not let an inactive marker SKU block another valid commercial variant", async () => {
    catalog.getPublicProductVariants.mockResolvedValue({
      product: {
        id: 30, name: "Camiseta comum", salesMode: "STOCK", productionBatch: null,
        variants: [
          { id: 97, sku: "14B-CAM-PT-M", isActive: 0 },
          { id: 98, sku: "CAM-BR-G", isActive: 1 },
        ],
      },
      hasVariants: true,
      variants: [{ variantId: 98, color: "Branco", size: "G", price: 8990, availableUnits: 2 }],
    });

    await expect(caller().sellableVariants(30)).resolves.toMatchObject({
      productId: 30, publicPurchaseAllowed: true,
      variants: [{ variantId: 98, available: true, availableUnits: 2 }],
    });
  });

  it("returns each available variant when a product has mixed ordinary and 14B SKUs", async () => {
    catalog.getPublicProductVariants.mockResolvedValue({
      product: {
        id: 28, name: "Camiseta comum", salesMode: "STOCK", productionBatch: null,
        variants: [{ id: 92, sku: "CAM-PT-M" }, { id: 93, sku: "14B-CAM-BR-G" }],
      },
      hasVariants: true,
      variants: [
        { variantId: 92, color: "Preto", size: "M", price: 8990, availableUnits: 2 },
        { variantId: 93, color: "Branco", size: "G", price: 8990, availableUnits: 4 },
      ],
    });

    await expect(caller().sellableVariants(28)).resolves.toMatchObject({
      productId: 28, publicPurchaseAllowed: true,
      variants: [
        expect.objectContaining({ variantId: 92, available: true }),
        expect.objectContaining({ variantId: 93, available: true }),
      ],
    });
  });

  it.each(["Clã 14 Bis", "Clã XIV Bis", "CLAN XIV-BIS"]) ("returns availability for commercial product %s", async name => {
    catalog.getPublicProductVariants.mockResolvedValue({
      product: {
        id: 29, name, salesMode: "STOCK", productionBatch: null,
        variants: [{ id: 94, sku: "CAM-PT-M" }],
      },
      hasVariants: true,
      variants: [{ variantId: 94, color: "Preto", size: "M", price: 8990, availableUnits: 1 }],
    });

    await expect(caller().sellableVariants(29)).resolves.toMatchObject({
      productId: 29, publicPurchaseAllowed: true,
      variants: [{ variantId: 94, available: true, availableUnits: 1 }],
    });
  });

  it("does not use aggregate product stock when a variant is inactive or depleted", async () => {
    catalog.getPublicProductVariants.mockResolvedValue({
      product: { id: 22, salesMode: "STOCK", stock: 99, productionBatch: null },
      hasVariants: true,
      variants: [],
    });
    await expect(caller().sellableVariants(22)).resolves.toEqual({ productId: 22, hasVariants: true, publicPurchaseAllowed: true, variants: [] });
  });

  it("preserves the simple product distinction without fabricating a variant", async () => {
    catalog.getPublicProductVariants.mockResolvedValue({ product: { id: 23, stock: 7 }, hasVariants: false, variants: [] });
    await expect(caller().sellableVariants(23)).resolves.toEqual({ productId: 23, hasVariants: false, publicPurchaseAllowed: true, variants: [] });
  });

  it("uses global open batch capacity for preorder without treating it as physical variant stock", async () => {
    catalog.getPublicProductVariants.mockResolvedValue({
      product: { id: 25, salesMode: "PREORDER", productionBatch: { id: 5, name: "Synthetic", status: "OPEN", salesOpenAt: null, salesCloseAt: null, estimatedShippingStart: null, estimatedShippingEnd: null, capacity: { maximumQuantity: 20, claimedQuantity: 18, remainingQuantity: 2 } } },
      hasVariants: true,
      variants: [{ variantId: 85, color: "Verde", size: "G", price: 9900, availableUnits: null }],
    });
    await expect(caller().sellableVariants(25)).resolves.toMatchObject({
      hasVariants: true, variants: [{ variantId: 85, available: true, availableUnits: null }],
    });
  });

  it("hides preorder combinations when the existing global batch capacity is exhausted", async () => {
    catalog.getPublicProductVariants.mockResolvedValue({
      product: { id: 26, salesMode: "PREORDER", productionBatch: { id: 5, name: "Synthetic", status: "OPEN", salesOpenAt: null, salesCloseAt: null, estimatedShippingStart: null, estimatedShippingEnd: null, capacity: { maximumQuantity: 20, claimedQuantity: 20, remainingQuantity: 0 } } },
      hasVariants: true,
      variants: [{ variantId: 86, color: "Verde", size: "G", price: 9900, availableUnits: null }],
    });
    await expect(caller().sellableVariants(26)).resolves.toEqual({ productId: 26, hasVariants: true, publicPurchaseAllowed: true, variants: [] });
  });

  it("rejects an unknown product", async () => {
    catalog.getPublicProductVariants.mockResolvedValue({ product: null, hasVariants: false, variants: [] });
    await expect(caller().sellableVariants(24)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it.each(["[QA-STAGING] Teste de Variantes", "[QA-STAGING] Produto"])("returns NOT_FOUND for direct QA variant lookup (%s)", async name => {
    catalog.getPublicProductVariants.mockResolvedValue({
      product: {
        id: 9, name, salesMode: "STOCK",
        variants: [{ id: 17, sku: "QA-PRE-M-01", isActive: 1, color: "Preto", size: "M", price: 7990 }],
      },
      hasVariants: true,
      variants: [{ variantId: 17, color: "Preto", size: "M", price: 7990, availableUnits: 4 }],
    });
    await expect(caller().sellableVariants(9)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
