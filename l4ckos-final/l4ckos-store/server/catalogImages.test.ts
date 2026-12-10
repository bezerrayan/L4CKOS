import { describe, expect, it } from "vitest";
import {
  normalizeCatalogColorKey,
  normalizeCatalogColorOptions,
  resolveCatalogColor,
  selectProductColorGallery,
} from "../shared/catalogImages";

describe("catalog color galleries", () => {
  it("canonicalizes case, accents, spaces and hyphens to registered option labels", () => {
    const options = normalizeCatalogColorOptions([" Preta  ", "branca", "PRETA", "Azul-marinho"]);
    expect(options).toEqual(["Preta", "branca", "Azul-marinho"]);
    expect(normalizeCatalogColorKey("  BRÁNCA ")).toBe("branca");
    expect(resolveCatalogColor(" branca  ", options)).toBe("branca");
    expect(resolveCatalogColor("azul marinho", options)).toBe("Azul-marinho");
  });

  it("shows the selected color first, then shared images, without the global fallback cover", () => {
    const images = [
      { imageUrl: "/black-front.webp", color: "Preta" },
      { imageUrl: "/white-front.webp", color: "Branca" },
      { imageUrl: "/black-back.webp", color: " preta " },
      { imageUrl: "/shared-size-chart.webp", color: null },
      { imageUrl: "/legacy-black-cover.webp", color: null },
    ];

    expect(selectProductColorGallery(images, "BRANCA", "/legacy-black-cover.webp").map(image => image.imageUrl))
      .toEqual(["/white-front.webp", "/shared-size-chart.webp"]);
  });

  it("does not show another color when the selected color has no assigned images", () => {
    const images = [
      { imageUrl: "/black-front.webp", color: "Preta" },
      { imageUrl: "/legacy-black-cover.webp", color: null },
    ];

    expect(selectProductColorGallery(images, "Branca", "/legacy-black-cover.webp")).toEqual([]);
  });

  it("retains legacy unassigned galleries when no image has a color", () => {
    const images = [
      { imageUrl: "/legacy-cover.webp", color: null },
      { imageUrl: "/legacy-detail.webp", color: null },
    ];

    expect(selectProductColorGallery(images, "Preta", "/legacy-cover.webp")).toEqual(images);
  });

  it("hides colored photos until a color is selected", () => {
    const images = [
      { imageUrl: "/black-front.webp", color: "Preta" },
      { imageUrl: "/white-front.webp", color: "Branca" },
      { imageUrl: "/product-cover.webp", color: null },
      { imageUrl: "/shared-detail.webp", color: null },
    ];

    expect(selectProductColorGallery(images, null, "/product-cover.webp").map(image => image.imageUrl))
      .toEqual(["/product-cover.webp", "/shared-detail.webp"]);
  });
});
