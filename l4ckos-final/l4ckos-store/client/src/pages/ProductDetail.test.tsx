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
import { productHasSizeGuide, SIZE_GUIDE_MEASUREMENTS } from "./ProductSizeGuide";

type Sellable = { variantId: number; color: string; size: string; price: number; availableUnits: number | null; available: true };
// What the public `products.sellableVariants` procedure returns: only sellable rows (inactive and sold-out rows never reach the client).
const catalog = (): Sellable[] => [
  { variantId: 11, color: "Preto", size: "M", price: 9990, availableUnits: 3, available: true },
  { variantId: 13, color: "Preto", size: "G", price: 9990, availableUnits: 5, available: true },
  { variantId: 14, color: "Branco", size: "G", price: 9990, availableUnits: 5, available: true },
];

function serve(variants: Sellable[], description = "d", fullDescription = "", productName = "Camiseta Built for Adventure") {
  setTrpc("products.getById.useQuery", () => ({
    isLoading: false,
    data: {
      id: 1, name: productName, description, fullDescription, price: 9990, stock: 8, category: "camisetas",
      imageUrl: "", images: [], optionColors: "[]", optionSizes: "[]", sizeType: "alpha", salesMode: "STOCK", productionBatch: null,
    },
  }));
  setTrpc("products.sellableVariants.useQuery", () => ({
    isLoading: false,
    data: { productId: 1, hasVariants: true, publicPurchaseAllowed: true, variants },
  }));
}

function setup(variants = catalog(), productName = "Camiseta Built for Adventure") {
  serve(variants, "d", "", productName);
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={["/produto/1"]}>
      <ToastProvider>
        <CartProvider>
          <Routes><Route path="/produto/:id" element={<ProductDetail />} /></Routes>
        </CartProvider>
      </ToastProvider>
    </MemoryRouter>,
  );
  return user;
}

const cartInStorage = () => JSON.parse(window.localStorage.getItem("loja-escoteira:cart") ?? "[]");
const color = (name: RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const size = (label: string) => screen.getByRole("button", { name: label }) as HTMLButtonElement;

beforeEach(() => resetTrpc());

describe("ProductDetail — variants (V6 UI over the server's sellable catalog)", () => {
  it("offers only the colors and sizes the server lists as sellable", async () => {
    const user = setup();
    expect(color(/Selecionar cor Preto/)).toBeTruthy();
    expect(color(/Selecionar cor Branco/)).toBeTruthy();
    await user.click(color(/Selecionar cor Branco/));
    // Branco exists only in G: M (sold out / inactive on the server) is not offered at all.
    expect(screen.queryByRole("button", { name: "M" })).toBeNull();
    expect(size("G")).toBeTruthy();
  });

  it("selects size and color with aria-pressed", async () => {
    const user = setup();
    await user.click(color(/Selecionar cor Preto/));
    await user.click(size("M"));
    expect(color(/Selecionar cor Preto/).getAttribute("aria-pressed")).toBe("true");
    expect(size("M").getAttribute("aria-pressed")).toBe("true");
  });

  it("drops a selected size that does not exist in the newly chosen color", async () => {
    const user = setup();
    await user.click(color(/Selecionar cor Preto/));
    await user.click(size("M"));
    await user.click(color(/Selecionar cor Branco/));
    expect(screen.queryByText("Nenhum tamanho")).toBeNull();
    // Without a valid size the purchase cannot proceed: the button asks for the selection and adds nothing.
    await user.click(screen.getByRole("button", { name: "Adicionar à sacola" }));
    expect(cartInStorage()).toEqual([]);
  });

  it("supports keyboard selection (focus + Space/Enter)", async () => {
    const user = setup();
    const preto = color(/Selecionar cor Preto/);
    preto.focus();
    await user.keyboard("[Space]");
    expect(preto.getAttribute("aria-pressed")).toBe("true");
    size("M").focus();
    await user.keyboard("{Enter}");
    expect(size("M").getAttribute("aria-pressed")).toBe("true");
  });
});

describe("ProductDetail — visual size guide", () => {
  it("uses only the approved P to GG measurements and does not add XG", () => {
    expect(SIZE_GUIDE_MEASUREMENTS).toEqual({
      traditional: [
        { size: "P", width: 47, height: 64, sleeveHeight: 21.5, sleeve: 16 },
        { size: "M", width: 49, height: 68, sleeveHeight: 22.5, sleeve: 16 },
        { size: "G", width: 53, height: 75, sleeveHeight: 23.5, sleeve: 18 },
        { size: "GG", width: 55, height: 76, sleeveHeight: 25, sleeve: 18 },
      ],
      oversized: [
        { size: "P", width: 52, height: 73, sleeveHeight: 22, sleeve: 20 },
        { size: "M", width: 53, height: 75, sleeveHeight: 23, sleeve: 21 },
        { size: "G", width: 56, height: 78, sleeveHeight: 24, sleeve: 22 },
        { size: "GG", width: 58, height: 80, sleeveHeight: 25, sleeve: 23 },
      ],
    });
    expect(productHasSizeGuide("Camisa Street", "camisas")).toBe(true);
    expect(productHasSizeGuide("Moletom Street", "uniformes")).toBe(false);
  });

  it("opens the guide, highlights a comparison row without changing the purchase size, and closes with X", async () => {
    const user = setup();
    await user.click(color(/Selecionar cor Preto/));
    await user.click(size("M"));
    const purchaseMedium = size("M");
    const purchaseLarge = size("G");
    await user.click(screen.getByRole("button", { name: "Guia de medidas" }));

    const dialog = screen.getByRole("dialog", { name: "GUIA DE MEDIDAS." });
    expect(screen.getByRole("button", { name: "Tradicional" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Destacar tamanho M no guia" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("columnheader", { name: "C — Altura da manga" })).toBeTruthy();
    expect(screen.getByRole("row", { name: /P 47 64 21,5 16/ })).toBeTruthy();
    expect(screen.getByText(/Posicione uma camiseta sua sobre uma superfície plana/)).toBeTruthy();
    expect(screen.getByText("Tolerância de fabricação: ±2 cm.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Destacar tamanho G no guia" }));
    expect(screen.getByRole("button", { name: "Destacar tamanho G no guia" }).getAttribute("aria-pressed")).toBe("true");
    expect(purchaseMedium.getAttribute("aria-pressed")).toBe("true");
    expect(purchaseLarge.getAttribute("aria-pressed")).toBe("false");
    expect(cartInStorage()).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Fechar guia de medidas" }));
    expect(dialog.isConnected).toBe(false);
    await user.click(screen.getByRole("button", { name: "Adicionar à sacola" }));
    await waitFor(() => expect(cartInStorage()).toHaveLength(1));
    expect(cartInStorage()[0]).toMatchObject({ variant: { variantId: 11, size: "M" }, selectedOptions: { tamanho: "M" } });
  });

  it("starts oversized products on the oversized chart, switches visually, and closes with Escape", async () => {
    const user = setup(catalog(), "Camisa Personalizada — Oversized");
    await user.click(screen.getByRole("button", { name: "Guia de medidas" }));

    expect(screen.getByRole("button", { name: "Oversized" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("row", { name: /P 52 73 22 20/ })).toBeTruthy();
    expect(screen.queryByRole("row", { name: /P 47 64 21,5 16/ })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Tradicional" }));
    expect(screen.getByRole("button", { name: "Tradicional" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("row", { name: /GG 55 76 25 18/ })).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "GUIA DE MEDIDAS." })).toBeNull();
  });
});

describe("ProductDetail — add to cart", () => {
  it("does not add anything before size and color are chosen", async () => {
    const user = setup();
    await user.click(screen.getByRole("button", { name: "Adicionar à sacola" }));
    expect(cartInStorage()).toEqual([]);
  });

  it("adds the real variantId and the chosen quantity", async () => {
    const user = setup();
    await user.click(color(/Selecionar cor Preto/));
    await user.click(size("M"));
    await user.click(screen.getByRole("button", { name: "Aumentar quantidade" }));
    await user.click(screen.getByRole("button", { name: "Adicionar à sacola" }));
    await waitFor(() => expect(cartInStorage()).toHaveLength(1));
    expect(cartInStorage()[0]).toMatchObject({ variant: { variantId: 11, color: "Preto", size: "M", priceCents: 9990, availableUnits: 3 }, quantity: 2, selectedOptions: { cor: "Preto", tamanho: "M" } });
  });

  it("bounds quantity by the selected variant's available units", async () => {
    const user = setup();
    await user.click(color(/Selecionar cor Preto/));
    await user.click(size("M")); // 3 units
    const plus = screen.getByRole("button", { name: "Aumentar quantidade" }) as HTMLButtonElement;
    await user.click(plus);
    await user.click(plus);
    await user.click(plus);
    expect((screen.getByRole("spinbutton", { name: "Quantidade" }) as HTMLInputElement).value).toBe("3");
    expect(screen.getByText(/Máximo disponível: 3 unidades/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Adicionar à sacola" }));
    await waitFor(() => expect(cartInStorage()[0].quantity).toBe(3));
  });

  it("clamps a typed quantity above the available units", async () => {
    const user = setup();
    await user.click(color(/Selecionar cor Preto/));
    await user.click(size("M"));
    const input = screen.getByRole("spinbutton", { name: "Quantidade" }) as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "50");
    expect(input.value).toBe("3");
  });

  it("shows unavailable and disables purchase when the server lists no sellable variant", () => {
    setup([]);
    expect((screen.getByRole("button", { name: "Indisponível" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Adicionar à sacola" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("blocks purchase entirely when the server says public purchase is not allowed", () => {
    serve(catalog());
    setTrpc("products.sellableVariants.useQuery", () => ({ isLoading: false, data: { productId: 1, hasVariants: true, publicPurchaseAllowed: false, variants: [] } }));
    const { container } = render(
      <MemoryRouter initialEntries={["/produto/1"]}>
        <ToastProvider><CartProvider><Routes><Route path="/produto/:id" element={<ProductDetail />} /></Routes></CartProvider></ToastProvider>
      </MemoryRouter>,
    );
    expect((screen.getByRole("button", { name: "Adicionar à sacola" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("ProductDetail — API error handling", () => {
  const renderWithError = (error: unknown) => {
    setTrpc("products.getById.useQuery", () => ({ isLoading: false, isError: true, data: undefined, error }));
    setTrpc("products.sellableVariants.useQuery", () => ({ isLoading: false, data: undefined }));
    render(
      <MemoryRouter initialEntries={["/produto/999"]}>
        <ToastProvider><CartProvider><Routes><Route path="/produto/:id" element={<ProductDetail />} /></Routes></CartProvider></ToastProvider>
      </MemoryRouter>,
    );
  };

  it("says the product was not found when the API answers NOT_FOUND (not a connection problem)", () => {
    renderWithError({ data: { code: "NOT_FOUND" } });
    expect(screen.getByRole("heading", { name: "Produto não encontrado" })).toBeTruthy();
    expect(screen.queryByText(/Verifique sua conexão/)).toBeNull();
  });

  it("keeps the connection message for other API/network failures", () => {
    renderWithError({ data: { code: "SERVICE_UNAVAILABLE" } });
    expect(screen.getByRole("heading", { name: "Não conseguimos carregar esta peça" })).toBeTruthy();
    expect(screen.getByText(/Verifique sua conexão/)).toBeTruthy();
  });
});

describe("ProductDetail — safe description formatting", () => {
  it("preserves line breaks as text in the summary and full description", () => {
    const description = "Primeira linha\nSegunda linha <script>sem executar</script>";
    const fullDescription = "Detalhe um\nDetalhe dois";
    serve(catalog(), description, fullDescription);
    const { container } = render(
      <MemoryRouter initialEntries={["/produto/1"]}>
        <ToastProvider><CartProvider><Routes><Route path="/produto/:id" element={<ProductDetail />} /></Routes></CartProvider></ToastProvider>
      </MemoryRouter>,
    );
    const summary = container.querySelector(".l4-product-price + p") as HTMLElement;
    const full = container.querySelector(".l4-detail-disclosures details p") as HTMLElement;
    expect((summary as HTMLElement).style.whiteSpace).toBe("pre-line");
    expect((full as HTMLElement).style.whiteSpace).toBe("pre-line");
    expect(summary.querySelector("script")).toBeNull();
    expect(summary.textContent).toBe(description);
    expect(full.textContent).toBe(fullDescription);
  });
});

describe("ProductDetail — storefront price (minimalist)", () => {
  it("shows the price without the R$ prefix and keeps R$ for assistive tech only", () => {
    serve(catalog());
    const { container } = render(
      <MemoryRouter initialEntries={["/produto/1"]}>
        <ToastProvider><CartProvider><Routes><Route path="/produto/:id" element={<ProductDetail />} /></Routes></CartProvider></ToastProvider>
      </MemoryRouter>,
    );
    const price = container.querySelector(".l4-product-price") as HTMLElement;
    const clone = price.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(".l4-sr-only").forEach(node => node.remove());
    expect(clone.textContent?.replace(/ /g, " ").trim()).toBe("99,90");
    expect(price.textContent?.replace(/ /g, " ").trim()).toBe("R$ 99,90");
  });
});
