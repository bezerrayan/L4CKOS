import { describe, expect, it } from "vitest";
import { isCommercialCatalogProduct, isPublicCatalogProduct, isPublicProductUnavailable, isRestrictedPublicPurchase, isStagingQaCatalogProduct } from "./publicPurchasePolicy";

describe("public purchase restriction policy", () => {
  it("blocks the Clã 14 Bis collaboration by product name", () => {
    expect(isRestrictedPublicPurchase("Clã 14 Bis — edição especial")).toBe(true);
    expect(isRestrictedPublicPurchase("CAMISETA CLAN-14-BIS")).toBe(true);
    for (const name of ["Clã XIV Bis", "CLAN XIV-BIS", "clãxivbis", "Camiseta 14 Bis", "XIV BIS edição limitada"]) {
      expect(isRestrictedPublicPurchase(name)).toBe(true);
    }
  });

  it("exposes only the six reviewed commercial catalog IDs", () => {
    for (const id of [47, 48, 49, 50, 51, 52]) {
      expect(isPublicCatalogProduct(id)).toBe(true);
      expect(isCommercialCatalogProduct(id)).toBe(true);
    }
    for (const id of [44, 46, 53]) {
      expect(isPublicCatalogProduct(id)).toBe(false);
      expect(isCommercialCatalogProduct(id)).toBe(false);
    }
  });

  it("allows only the identified commercial XIV Bis product IDs through name markers", () => {
    expect(isRestrictedPublicPurchase("XIV Bis — Tradicional", ["L4K-XIV-PT-TR-P"], false, 51)).toBe(false);
    expect(isRestrictedPublicPurchase("XIV Bis — Oversized", ["L4K-XIV-BR-OV-M"], false, 52)).toBe(false);
    expect(isRestrictedPublicPurchase("XIV Bis — Tradicional", ["L4K-XIV-PT-TR-P"], false, 999)).toBe(true);
    expect(isRestrictedPublicPurchase("XIV Bis — Tradicional", ["14B-CLAN-AZ-M"], false, 51)).toBe(true);
    expect(isRestrictedPublicPurchase("XIV Bis — Tradicional", ["L4K-XIV-AZ-MAR-P"], false, 51)).toBe(true);
    expect(isRestrictedPublicPurchase("XIV Bis — Oversized", ["L4K-XIV-PT-OV-XXG"], false, 52)).toBe(true);
    expect(isRestrictedPublicPurchase("Clã XIV Bis — Azul-marinho", ["L4K-XIV-PT-TR-P"], false, 51)).toBe(true);
    expect(isRestrictedPublicPurchase("XIV Bis — Tradicional", ["L4K-XIV-PT-TR-P"], true, 51)).toBe(true);
    expect(isPublicProductUnavailable("XIV Bis — Tradicional", [{ sku: "L4K-XIV-PT-TR-P" }], 51)).toBe(false);
    expect(isPublicProductUnavailable("XIV Bis — Oversized", [{ sku: "L4K-XIV-BR-OV-M" }], 52)).toBe(false);
  });

  it("hides the retained legacy Unknown Territory and test rows without deleting them", () => {
    expect(isPublicProductUnavailable("Teste", [{ sku: "AZUL-MARINHO-P" }], 44)).toBe(true);
    expect(isPublicProductUnavailable("Unknown Territory", [{ sku: "UNKNOWN-TERRITORY-M-BRANCO" }], 46)).toBe(true);
    expect(isPublicProductUnavailable("Unknown Territory — Tradicional", [{ sku: "L4K-UT-BR-TR-M" }], 49)).toBe(false);
  });

  it("blocks a generic product when any persisted SKU starts with 14B", () => {
    expect(isRestrictedPublicPurchase("Camiseta comum", ["14B-CAM-PT-M"])).toBe(true);
    expect(isRestrictedPublicPurchase("Edição especial", "14B-PT-M")).toBe(true);
  });

  it("blocks all combinations when a mixed SKU set contains a 14B SKU", () => {
    expect(isRestrictedPublicPurchase("Camiseta comum", ["CAM-PT-M", "14B-CAM-BR-G"])).toBe(true);
    for (const sku of ["CLA-XIV-BIS-P", "CLAN14BIS-GG", "XIV BIS M", "clãxivbis-g"]) {
      expect(isRestrictedPublicPurchase("Camiseta comum", sku)).toBe(true);
    }
  });

  it("blocks an explicit partnership-exclusivity attribute for future schema-backed callers", () => {
    expect(isRestrictedPublicPurchase("Unknown Territory", ["UT-WHITE-M"], true)).toBe(true);
  });

  it("leaves ordinary products unrestricted", () => {
    expect(isRestrictedPublicPurchase("Camiseta comum", ["CAM-PT-M", "CAM-BR-G"])).toBe(false);
    expect(isRestrictedPublicPurchase("Camiseta Horizonte", "HORIZONTE-PT-M")).toBe(false);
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
