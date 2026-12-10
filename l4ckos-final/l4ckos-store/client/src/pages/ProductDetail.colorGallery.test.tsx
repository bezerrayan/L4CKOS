// @vitest-environment jsdom
import "../test/setupDom";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/trpc", async () => await import("../test/fakeTrpc"));
vi.mock("../lib/csrf", () => ({ csrfFetch: vi.fn(), getCsrfToken: vi.fn() }));
vi.mock("../components/reviews/ProductReviews", () => ({ ProductReviews: () => null }));
vi.mock("../contexts/FavoritesContext", () => ({
  useFavorites: () => ({ addToFavorites: vi.fn(), removeFromFavorites: vi.fn(), isFavorited: () => false }),
}));

import { CartProvider } from "../contexts/CartContext";
import { ToastProvider } from "../contexts/ToastContext";
import { resetTrpc, setTrpc } from "../test/fakeTrpc";
import ProductDetail from "./ProductDetail";

const gallery = ["Preta", "Branca"].flatMap(color => [1, 2].map(index => ({
  imageUrl: `https://images.example/${color.toLowerCase()}-${index}.webp`,
  imageThumbnailUrl: `https://images.example/${color.toLowerCase()}-${index}-thumb.webp`,
  imageDetailUrl: `https://images.example/${color.toLowerCase()}-${index}-detail.webp`,
  color,
  alt: `XIV Bis ${color} · Foto ${index}`,
})));

function setup(productImages = gallery) {
  setTrpc("products.getById.useQuery", () => ({
    isLoading: false,
    data: {
      id: 51, name: "Camiseta Clã XIV Bis", description: "d", price: 9990, stock: 8, category: "camisas",
      imageUrl: "https://images.example/global.webp", images: productImages,
      optionColors: JSON.stringify(["Preta", "Branca"]), optionSizes: JSON.stringify(["M"]), sizeType: "alpha",
      salesMode: "STOCK", productionBatch: null,
    },
  }));
  setTrpc("products.sellableVariants.useQuery", () => ({
    isLoading: false,
    data: {
      productId: 51, hasVariants: true, publicPurchaseAllowed: true,
      variants: ["Preta", "Branca"].map((color, index) => ({
        variantId: 510 + index, color, size: "M", price: 9990, availableUnits: 4, available: true,
      })),
    },
  }));
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={["/produto/51"]}>
      <ToastProvider><CartProvider>
        <Routes><Route path="/produto/:id" element={<ProductDetail />} /></Routes>
      </CartProvider></ToastProvider>
    </MemoryRouter>,
  );
  return user;
}

const chooseColor = (name: string) => screen.getByRole("button", { name: `Selecionar cor ${name}` });
const hero = () => screen.getByRole("button", { name: "Ampliar imagem do produto" }).querySelector("img") as HTMLImageElement;
const galleryThumbs = () => screen.queryAllByRole("button", { name: /^Ver foto/ });

beforeEach(() => resetTrpc());

describe("ProductDetail — color galleries", () => {
  it("switches cover and thumbnails with color, keeps gallery on size changes, and resets zoom", async () => {
    const user = setup();
    expect(chooseColor("Preta").style.getPropertyValue("--l4-variant-color")).toBe("#1a1a1a");
    expect(chooseColor("Branca").style.getPropertyValue("--l4-variant-color")).toBe("#ffffff");
    await user.click(chooseColor("Preta"));
    expect(hero().alt).toBe("XIV Bis Preta · Foto 1");
    expect(galleryThumbs()).toHaveLength(2);
    await user.click(galleryThumbs()[1]);
    expect(hero().alt).toBe("XIV Bis Preta · Foto 2");

    await user.click(chooseColor("Branca"));
    await waitFor(() => expect(hero().alt).toBe("XIV Bis Branca · Foto 1"));
    expect(galleryThumbs()).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "M" }));
    expect(hero().alt).toBe("XIV Bis Branca · Foto 1");
    expect(galleryThumbs().map(button => button.querySelector("img")?.alt)).toEqual([
      "XIV Bis Branca · Foto 1", "XIV Bis Branca · Foto 2",
    ]);

    await user.click(screen.getByRole("button", { name: "Ampliar imagem do produto" }));
    expect(screen.getByRole("dialog", { name: /Imagem ampliada/ }).querySelector("img")?.getAttribute("alt"))
      .toBe("XIV Bis Branca · Foto 1");
    await user.click(chooseColor("Preta"));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(hero().alt).toBe("XIV Bis Preta · Foto 1"));
  });

  it("does not use another color or the global cover when the selected color has no gallery", async () => {
    const user = setup(gallery.filter(image => image.color === "Preta"));
    await user.click(chooseColor("Branca"));
    expect(screen.queryByRole("button", { name: "Ampliar imagem do produto" })).toBeNull();
    expect(screen.getByText("Nenhuma imagem disponível para Branca.")).toBeTruthy();
    expect(galleryThumbs()).toHaveLength(0);
  });
});
