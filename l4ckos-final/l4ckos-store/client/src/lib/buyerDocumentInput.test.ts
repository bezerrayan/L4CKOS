import { describe, expect, it } from "vitest";
import { formatBuyerDocumentInput, isValidBuyerDocumentInput, normalizeBuyerDocumentInput } from "./buyerDocumentInput";

describe("buyer document checkout input", () => {
  it("masks CPF while preserving the numeric backend contract", () => {
    const masked = formatBuyerDocumentInput("52998224725");
    expect(masked).toBe("529.982.247-25");
    expect(isValidBuyerDocumentInput(masked)).toBe(true);
    expect(normalizeBuyerDocumentInput(masked)).toBe("52998224725");
  });

  it("masks CNPJ and rejects invalid check digits", () => {
    const masked = formatBuyerDocumentInput("11222333000181");
    expect(masked).toBe("11.222.333/0001-81");
    expect(isValidBuyerDocumentInput(masked)).toBe(true);
    expect(isValidBuyerDocumentInput("11.222.333/0001-80")).toBe(false);
  });
});
