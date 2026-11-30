import { describe, expect, it } from "vitest";
import { isPublicProductUnavailable, isRestrictedPublicPurchase, isStagingQaCatalogProduct } from "./publicPurchasePolicy";

describe("public purchase restriction policy", () => {
  it("does not restrict commercial products by XIV Bis name markers", () => {
    for (const name of ["Clã 14 Bis — edição comercial", "CAMISETA CLAN-14-BIS", "Clã XIV Bis", "XIV BIS edição"]) {
      expect(isRestrictedPublicPurchase(name)).toBe(false);
      expect(isPublicProductUnavailable(name, [{ sku: "COMMERCIAL-BLACK-M" }])).toBe(false);
    }
  });

  it("does not restrict commercial products by SKU markers", () => {
    for (const sku of ["14B-CAM-PT-M", "CLA-XIV-BIS-P", "CLAN14BIS-GG", "XIV BIS M"]) {
      expect(isRestrictedPublicPurchase("Camiseta comercial", sku)).toBe(false);
      expect(isPublicProductUnavailable("Camiseta comercial", [{ sku }])).toBe(false);
    }
  });

  it("continues to block explicit partnership exclusivity", () => {
    expect(isRestrictedPublicPurchase("Unknown Territory", ["UT-WHITE-M"], true)).toBe(true);
    expect(isRestrictedPublicPurchase("Clã XIV Bis", ["14B-CLAN-M"], true)).toBe(true);
    expect(isRestrictedPublicPurchase("Unknown Territory", ["UT-WHITE-M"], false)).toBe(false);
  });

  it("treats the QA label as authoritative even when variant data is missing or malformed", () => {
    const qaVariants = ["QA-PRE-M-01", "QA-PRE-G-01", "QA-BRA-M-01", "QA-BRA-G-01"].map(sku => ({ sku }));
    expect(isStagingQaCatalogProduct("[QA-STAGING] Teste de Variantes", qaVariants)).toBe(true);
    expect(isStagingQaCatalogProduct("[QA-STAGING] Produto", [{ sku: "REAL-PT-M" }])).toBe(true);
    expect(isStagingQaCatalogProduct("Camiseta Horizonte", qaVariants)).toBe(false);
    expect(isStagingQaCatalogProduct("[QA-STAGING] Produto simples", [])).toBe(true);
    expect(isStagingQaCatalogProduct("[QA-STAGING] Teste", [...qaVariants.slice(0, 3), { sku: null }])).toBe(true);
    expect(isPublicProductUnavailable("[QA-STAGING] Produto", [{ sku: "REAL-PT-M" }])).toBe(true);
    expect(isPublicProductUnavailable("Produto legítimo", [{ sku: "REAL-PT-M" }])).toBe(false);
  });
});
