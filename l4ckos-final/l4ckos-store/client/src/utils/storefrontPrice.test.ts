import { describe, expect, it } from "vitest";
import { formatStorefrontPrice } from "./storefrontPrice";
import { formatPrice } from "../lib/utils";

describe("formatStorefrontPrice", () => {
  it("shows Brazilian currency with two decimals", () => {
    expect(formatStorefrontPrice(89).replace(/ /g, " ")).toBe("R$ 89,00");
    expect(formatStorefrontPrice(129.9).replace(/ /g, " ")).toBe("R$ 129,90");
    expect(formatStorefrontPrice(0.5).replace(/ /g, " ")).toBe("R$ 0,50");
    expect(formatStorefrontPrice(0).replace(/ /g, " ")).toBe("R$ 0,00");
  });

  it("uses the thousands separator above 1.000", () => {
    expect(formatStorefrontPrice(1289.9).replace(/ /g, " ")).toBe("R$ 1.289,90");
    expect(formatStorefrontPrice(1000).replace(/ /g, " ")).toBe("R$ 1.000,00");
    expect(formatStorefrontPrice(12345.67).replace(/ /g, " ")).toBe("R$ 12.345,67");
  });

  it("matches the monetary formatter used by cart, checkout and admin", () => {
    for (const value of [89, 129.9, 1289.9, 15000.05]) {
      const shown = formatStorefrontPrice(value);
      expect(shown.replace(/ /g, " ")).toBe(formatPrice(value).replace(/ /g, " "));
    }
  });

  it("does not change the monetary formatter used by cart, checkout and admin", () => {
    expect(formatPrice(89).replace(/ /g, " ")).toBe("R$ 89,00");
    expect(formatPrice(1289.9).replace(/ /g, " ")).toBe("R$ 1.289,90");
  });
});
