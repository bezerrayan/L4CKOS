import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCartItems: vi.fn(),
  addToCart: vi.fn(),
  removeFromCartByUser: vi.fn(),
  clearCart: vi.fn(),
  getProductByIdWithDetails: vi.fn(),
  assertCanAddToServerCart: vi.fn(),
}));

vi.mock("../db", async importOriginal => ({
  ...await importOriginal<typeof import("../db")>(),
  getCartItems: mocks.getCartItems,
  addToCart: mocks.addToCart,
  removeFromCartByUser: mocks.removeFromCartByUser,
  clearCart: mocks.clearCart,
  getProductByIdWithDetails: mocks.getProductByIdWithDetails,
}));
vi.mock("../exclusive/checkoutGuard", () => ({ assertCanAddToServerCart: mocks.assertCanAddToServerCart }));

import { cartRouter } from "./cart";

const caller = () => cartRouter.createCaller({ user: { id: 17 }, req: {} as any, res: {} as any } as any);
const product = (name: string, sku = "REAL-PT-M") => ({
  id: 5, name, price: 8990, stock: 3,
  variants: [{ id: 51, sku, price: 8990, stock: 3, isActive: 1 }],
});

afterEach(() => vi.clearAllMocks());

describe("server cart public catalog gate", () => {
  it("preserves cart entry for an ordinary product", async () => {
    mocks.getProductByIdWithDetails.mockResolvedValue(product("Produto comercial legítimo"));
    await expect(caller().add({ productId: 5, quantity: 1 })).resolves.toEqual({ success: true });
    expect(mocks.assertCanAddToServerCart).toHaveBeenCalledWith({ userId: 17, productId: 5, quantity: 1 });
    expect(mocks.addToCart).toHaveBeenCalledWith(17, 5, 1);
  });

  it("preserves QA protection while allowing the commercial XIV Bis name", async () => {
    mocks.getProductByIdWithDetails.mockResolvedValue(product("Clã XIV Bis"));
    await expect(caller().add({ productId: 5, quantity: 1 })).resolves.toEqual({ success: true });
    expect(mocks.assertCanAddToServerCart).toHaveBeenCalledOnce();
    expect(mocks.addToCart).toHaveBeenCalledWith(17, 5, 1);

    vi.clearAllMocks();
    mocks.getProductByIdWithDetails.mockResolvedValue(product("[QA-STAGING] Fixture"));
    await expect(caller().add({ productId: 5, quantity: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.assertCanAddToServerCart).not.toHaveBeenCalled();
    expect(mocks.addToCart).not.toHaveBeenCalled();
  });

  it("allows a commercial SKU containing the former collaboration marker", async () => {
    mocks.getProductByIdWithDetails.mockResolvedValue(product("Produto comercial", "CLA-XIV-BIS-P"));
    await expect(caller().add({ productId: 5, quantity: 1 })).resolves.toEqual({ success: true });
    expect(mocks.assertCanAddToServerCart).toHaveBeenCalledOnce();
    expect(mocks.addToCart).toHaveBeenCalledWith(17, 5, 1);
  });

  it("omits a pre-existing QA entry from the cart projection", async () => {
    mocks.getCartItems.mockResolvedValue([
      { id: 1, productId: 5, quantity: 1 },
      { id: 2, productId: 6, quantity: 1 },
      { id: 3, productId: 7, quantity: 1 },
    ]);
    mocks.getProductByIdWithDetails.mockImplementation(async id => id === 5
      ? product("Produto comercial legítimo")
      : id === 6 ? product("[QA-STAGING] Fixture") : product("Clã XIV Bis"));

    const result = await caller().list();
    expect(result).toHaveLength(2);
    expect(result.map(row => row.product.name)).toEqual(["Produto comercial legítimo", "Clã XIV Bis"]);
    expect(JSON.stringify(result)).not.toMatch(/QA-STAGING/);
  });

  it("rejects direct-ID cart entry for a QA label without revealing catalog details", async () => {
    const name = "[QA-STAGING] Fixture";
    const sku = "REAL-PT-M";
    mocks.getProductByIdWithDetails.mockResolvedValue(product(name, sku));
    await expect(caller().add({ productId: 5, quantity: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.assertCanAddToServerCart).not.toHaveBeenCalled();
    expect(mocks.addToCart).not.toHaveBeenCalled();
  });
});
