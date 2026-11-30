import { afterEach, describe, expect, it, vi } from "vitest";

const catalog = vi.hoisted(() => ({
  getProducts: vi.fn(async () => [] as any[]),
}));

vi.mock("../db", async importOriginal => ({
  ...await importOriginal<typeof import("../db")>(),
  getProducts: catalog.getProducts,
}));

import { productsRouter } from "./products";

afterEach(() => vi.clearAllMocks());

describe("local catalog tRPC procedure", () => {
  it("serves catalog queries through the local database adapter without a staging transport", async () => {
    catalog.getProducts.mockResolvedValue([
      { id: 1, name: "Camiseta local", description: "Fixture do banco local", category: "Camisetas", price: 8990, stock: 3, salesMode: "STOCK" },
    ]);
    const caller = productsRouter.createCaller({ user: null, req: {} as any, res: {} as any } as any);

    await expect(caller.list({ search: "camiseta" })).resolves.toMatchObject([
      { id: 1, name: "Camiseta local", category: "Camisetas" },
    ]);
    expect(catalog.getProducts).toHaveBeenCalledOnce();
  });

  it("uses sellability for inStockOnly and permits commercial XIV Bis names", async () => {
    catalog.getProducts.mockResolvedValue([
      { id: 2, name: "Clã 14 Bis", category: "Camisetas", price: 8990, stock: 8, salesMode: "STOCK", hasVariants: false, hasSellableVariants: false },
      { id: 3, name: "Camiseta comum", category: "Camisetas", price: 8990, stock: 8, salesMode: "STOCK", hasVariants: false, hasSellableVariants: false },
      { id: 4, name: "Outro produto comum", category: "Camisetas", price: 8990, stock: 0, salesMode: "STOCK", hasVariants: true, hasSellableVariants: false },
      { id: 5, name: "Clã 14 Bis Pré-venda", category: "Camisetas", price: 8990, stock: 0, salesMode: "PREORDER", hasVariants: false, hasSellableVariants: false, productionBatch: { id: 1, name: "Lote", status: "OPEN", salesOpenAt: null, salesCloseAt: null, capacity: { maximumQuantity: 10, claimedQuantity: 2, remainingQuantity: 8 } } },
    ]);
    const caller = productsRouter.createCaller({ user: null, req: {} as any, res: {} as any } as any);

    const inStock = await caller.list({ inStockOnly: true });
    expect(inStock.map(product => product.id)).toContain(2);
    expect(inStock.map(product => product.id)).toContain(3);
    expect(inStock.map(product => product.id)).not.toContain(4);
    const all = await caller.list({});
    expect(all.map(product => product.id)).toContain(2);
    expect(all.map(product => product.id)).toContain(5);
  });

  it("honors an explicitly unavailable catalog projection in every public list", async () => {
    catalog.getProducts.mockResolvedValue([
      { id: 6, name: "Camiseta comum", category: "Camisetas", price: 8990, stock: 12, salesMode: "STOCK", hasVariants: true, hasSellableVariants: false, publicPurchaseAllowed: false },
      { id: 7, name: "Camiseta livre", category: "Camisetas", price: 8990, stock: 4, salesMode: "STOCK", hasVariants: false, hasSellableVariants: true },
    ]);
    const caller = productsRouter.createCaller({ user: null, req: {} as any, res: {} as any } as any);

    await expect(caller.list({ inStockOnly: true })).resolves.toEqual([
      expect.objectContaining({ id: 7 }),
    ]);
    await expect(caller.list({})).resolves.toEqual([
      expect.objectContaining({ id: 7 }),
    ]);
  });

  it("hides explicitly labeled QA products from every list filter, even without variants", async () => {
    catalog.getProducts.mockResolvedValue([
      { id: 8, name: "[QA-STAGING] Fixture", category: "Camisetas", price: 7990, stock: 12, salesMode: "STOCK", hasVariants: false, hasSellableVariants: true },
      { id: 9, name: "Produto comercial legítimo", category: "Camisetas", price: 8990, stock: 2, salesMode: "STOCK", hasVariants: false, hasSellableVariants: true },
    ]);
    const caller = productsRouter.createCaller({ user: null, req: {} as any, res: {} as any } as any);

    await expect(caller.list({})).resolves.toEqual([expect.objectContaining({ id: 9 })]);
    await expect(caller.list({ inStockOnly: true })).resolves.toEqual([expect.objectContaining({ id: 9 })]);
  });
});
