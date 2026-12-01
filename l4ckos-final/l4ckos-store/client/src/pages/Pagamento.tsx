import { ENABLED_CHECKOUT_METHODS, DEFAULT_CHECKOUT_METHOD, isCheckoutMethodEnabled, CHECKOUT_METHOD_DISABLED_MESSAGE } from "../../../shared/checkoutMethods";
import { isValidBuyerDocumentInput, normalizeBuyerDocumentInput, formatBuyerDocumentInput } from "../lib/buyerDocumentInput";
import { PreorderInfo, CheckoutPreorderNotice } from "../components/PreorderInfo"; /**
 * Pagina do checkout - envio e pagamento
 *
 */
import { Link } from "react-router-dom";
import { useCart } from "../contexts/CartContext";
import { DropQuotaNotice } from "../components/DropQuotaNotice";
import { formatPrice } from "../lib/utils";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useIsMobile } from "../hooks/useIsMobile";
import { useCreateAsaasCharge } from "../hooks/useOrders";
import { useUser } from "../contexts/UserContext";
import { trpc } from "../lib/trpc";
import { apiUrl } from "../const";
import { csrfFetch } from "../lib/csrf";
import camisaFallback from "../images/camisa.png";
import { getApiErrorDisplay } from "../utils/apiError";
import { trackStoreEvent } from "../lib/analytics";
import { appErrorCodeOf, createStockCheckoutClient, stockAttemptStatusLabel, stockLinesFromCart } from "../stock/stockCheckoutClient";
import { stockCheckoutHttpRequestV1Schema, type StockCheckoutItemV1 } from "../../../shared/stockCheckoutV1";
import { describeStockAttempt, describeStockCheckoutError, isAttemptNotFound } from "../stock/stockAttemptView";
import { createUserAttemptStorage, isUserAttemptStorageKey } from "../stock/attemptStorage";
import { listOpenStockAttempts } from "../stock/stockCheckoutClient";
import { StockAttemptRecovery } from "../components/StockAttemptRecovery";
import { StockPixInstructions } from "../components/StockPixInstructions";
import { StockCardContinue } from "../components/StockCardContinue";
import { cardCheckoutEnabled } from "../config/cardCheckout";
import { isTrustedHostedInvoiceUrl } from "../stock/hostedInvoice";
import { authPageUrl } from "../utils/safeNext";
import { buildShippingQuoteRequest, formatCep, interpretShippingQuote, isCompleteCep, sanitizeCep, SHIPPING_UNAVAILABLE_MESSAGE, type ShippingOption, type ShippingQuoteResponse } from "../lib/shippingQuote";
import { Barcode, ChevronDown, CreditCard, LockKeyhole, Minus, Plus, QrCode, Trash2 } from "lucide-react";
import logoMainDark from "../images/l4ckos-main-dark-transparent.png";
import "./Pagamento.css";
import { transportEstimate, TRANSPORT_DEADLINE_NOTICE } from "../../../shared/preorder";

type CheckoutMethod = "PIX" | "BOLETO" | "CARD";

type ChargeResult = {
  method: CheckoutMethod;
  orderId: number;
  paymentId: string;
  invoiceUrl: string | null;
  pixQrCode: string | null;
  pixCopyPaste: string | null;
  bankSlipUrl: string | null;
  digitableLine: string | null;
};

type SavedCheckoutAddress = {
  id: string;
  label: string;
  recipient: string;
  zipCode: string;
  street: string;
  number: string;
  complement?: string | null;
  neighborhood: string;
  city: string;
  state: string;
  isDefault: boolean;
};

const checkoutHighlights = [
  "Revise frete, prazo e dados antes de gerar a cobrança.",
  "Após a confirmação do pagamento, itens em estoque entram em preparação; pré-vendas seguem o calendário do lote.",
  "Se precisar ajustar algo, o suporte atende pelos canais oficiais da loja.",
];

function trustedFullName(value?: string | null): string {
  const name = value?.trim().replace(/\s+/g, " ") ?? "";
  if (!name || /^(usuário|usuario|user|cliente|customer|admin|visitante)$/i.test(name)) return "";
  return name.split(" ").length >= 2 ? name : "";
}

type CheckoutField = "name" | "email" | "document" | "cep" | "street" | "number" | "neighborhood" | "city" | "state" | "shipping";
type CheckoutFieldErrors = Partial<Record<CheckoutField, string>>;

function getOrderStatusLabel(status?: string | null) {
  switch (status) {
    case "paid":
      return "Pagamento confirmado";
    case "processing":
      return "Pedido em separação";
    case "shipped":
      return "Pedido enviado";
    case "delivered":
      return "Pedido entregue";
    case "canceled":
      return "Pedido cancelado";
    default:
      return "Aguardando pagamento";
  }
}

/** Remounts per identity so no financial state (attempt, confirmation, form data) can outlive an account switch. */
export default function Pagamento() {
  const { user } = useUser();
  return <PagamentoContent key={String(user?.id ?? "anonymous")} />;
}

function PagamentoContent() {
  // O resumo passa a ser compacto no mesmo ponto em que o layout deixa as duas colunas.
  const isMobile = useIsMobile(900);
  const {
    isCatalogReady,
    cart,
    removeFromCart,
    updateQuantity,
    clearCart,
    hasUnavailableItems,
    revalidateCart,
    dropQuotaBlocked,
    canIncreaseQuantity,
  } = useCart();
  const { user, isAuthenticated, isLoading: authLoading } = useUser();
  const showAuthPrompt = !isAuthenticated && !authLoading;
  const createAsaasCharge = useCreateAsaasCharge();
  const stockCreate = trpc.stockCheckout.create.useMutation();
  const stockShippingQuote = trpc.stockCheckout.quoteShipping.useMutation();
  const trpcUtils = trpc.useUtils();
  const attemptStorage = useMemo(() => createUserAttemptStorage(user?.id), [user?.id]);
  const localOpenAttempt = cart.items.length === 0 && isAuthenticated ? listOpenStockAttempts(attemptStorage)[0] ?? null : null;
  // Fallback when this browser lost its attempt ID: real, owner-scoped `stockCheckout.resumeLatest`.
  const latestAttemptQuery = trpc.stockCheckout.resumeLatest.useQuery(undefined, {
    enabled: cart.items.length === 0 && isAuthenticated && !localOpenAttempt,
    retry: false,
    staleTime: 30_000,
  });
  // Recovery screen only for an empty cart: with items, the same data feeds the status card on the form instead.
  const serverOpenAttempt = isAuthenticated && cart.items.length === 0 && latestAttemptQuery.data && ["reserved", "creating", "pending", "ambiguous"].includes(latestAttemptQuery.data.status) ? latestAttemptQuery.data : null;
  const [stockConfirmation, setStockConfirmation] = useState<{ orderId: string | number | null; amountCents: number } | null>(null);
  const stockClient = useMemo(() => {
    // This Vercel base carries an older AppRouter type; R5 accepts these optional, server-validated cart inputs.
    type ResumeWithItemsInput = { attemptId: string; items: StockCheckoutItemV1[] };
    type ResumeLatestWithItemsInput = { items: StockCheckoutItemV1[] };
    const resumeWithItems = (input: ResumeWithItemsInput) => trpcUtils.stockCheckout.resume.fetch(
      input as unknown as Parameters<typeof trpcUtils.stockCheckout.resume.fetch>[0],
    );
    const resumeLatestWithItems = (input: ResumeLatestWithItemsInput) => trpcUtils.stockCheckout.resumeLatest.fetch(
      input as unknown as Parameters<typeof trpcUtils.stockCheckout.resumeLatest.fetch>[0],
    );
    return createStockCheckoutClient({
      enabled: true,
      // Attempt IDs are local resume handles; keep browser accounts isolated.
      storage: attemptStorage,
      transport: {
        create: request => stockCreate.mutateAsync(stockCheckoutHttpRequestV1Schema.parse(request)),
        resume: (attemptId, items) => resumeWithItems({ attemptId, items: [...items] }),
        // Without a local attempt ID the backend (owner-scoped) is asked before any new attempt is allowed.
        resumeLatest: items => resumeLatestWithItems({ items: [...items] }),
      },
    });
  }, [attemptStorage, stockCreate.mutateAsync, trpcUtils]);
  const clearedOrdersRef = useRef<Set<number>>(new Set());
  const lastCepLookupRef = useRef<string | null>(null);
  const loadedSavedAddressRef = useRef(false);
  const checkoutTrackedRef = useRef(false);
  const [checkoutMethod, setCheckoutMethod] = useState<CheckoutMethod>(DEFAULT_CHECKOUT_METHOD);
  // New card purchases: closed in the build unless enabled, and closed for the session if the server says so.
  const [cardUnavailable, setCardUnavailable] = useState(false);
  const cardAllowed = cardCheckoutEnabled && !cardUnavailable;
  const [customerName, setCustomerName] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [cpfCnpj, setCpfCnpj] = useState("");
  const [addressStreet, setAddressStreet] = useState("");
  const [addressNeighborhood, setAddressNeighborhood] = useState("");
  const [addressCity, setAddressCity] = useState("");
  const [addressState, setAddressState] = useState("");
  const [addressNumber, setAddressNumber] = useState("");
  const [addressComplement, setAddressComplement] = useState("");
  const [selectedSavedAddressId, setSelectedSavedAddressId] = useState("");
  const [addressLoading, setAddressLoading] = useState(false);
  const [checkoutFieldErrors, setCheckoutFieldErrors] = useState<CheckoutFieldErrors>({});
  const checkoutFieldRefs = useRef<Partial<Record<CheckoutField, HTMLElement | null>>>({});
  const checkoutValidationAttemptedRef = useRef(false);
  const [shippingLoading, setShippingLoading] = useState(false);
  const [cep, setCep] = useState("");
  const shippingRequestRef = useRef(0);
  const shippingContextRef = useRef("");
  shippingContextRef.current = `${sanitizeCep(cep)}:${cart.itemCount}:${cart.total}`;
  useEffect(() => {
    shippingRequestRef.current++;
    setShippingOptions([]);
    setSelectedShippingId(null);
    setShippingLoading(false);
  }, [cep]);
  const [shippingOptions, setShippingOptions] = useState<ShippingOption[]>([]);
  const [selectedShippingId, setSelectedShippingId] = useState<ShippingOption["id"] | null>(null);
  const [shippingError, setShippingError] = useState("");
  const [paymentError, setPaymentError] = useState("");
  const [paymentData, setPaymentData] = useState<ChargeResult | null>(null);
  const [stockPaymentData, setStockPaymentData] = useState<Awaited<ReturnType<typeof stockClient.resume>> | null>(null);
  const [stockResumeError, setStockResumeError] = useState("");
  // True while the backend is being asked about an existing attempt: no new attempt may start meanwhile.
  const [stockConsulting, setStockConsulting] = useState(false);
  const stockConsultCountRef = useRef(0);
  // Set by PAYMENT_UNDER_ANALYSIS: held until the backend reports the attempt is no longer ambiguous.
  const [stockUnderAnalysis, setStockUnderAnalysis] = useState(false);
  const [couponCode, setCouponCode] = useState("");
  const [couponError, setCouponError] = useState("");
  const [couponDiscount, setCouponDiscount] = useState(0);
  const [appliedCouponCode, setAppliedCouponCode] = useState<string | null>(null);
  const [isSummaryOpen, setIsSummaryOpen] = useState(false);
  const [isCouponOpen, setIsCouponOpen] = useState(false);
  const canShowTechnicalShippingError = import.meta.env.DEV || user?.role === "admin";
  // STOCK and PREORDER use the reservation checkout. PREORDER capacity is
  // reserved by batch on the server; unvariant legacy items remain on legacy checkout.
  const hasVariant = (item: (typeof cart.items)[number]) => Number.isSafeInteger(item.variant?.variantId) && Number(item.variant?.variantId) > 0;
  const isStockLine = (item: (typeof cart.items)[number]) => hasVariant(item) && item.product.salesMode !== "PREORDER";
  const isPreorderLine = (item: (typeof cart.items)[number]) => hasVariant(item) && item.product.salesMode === "PREORDER";
  const hasStockItems = cart.items.some(isStockLine);
  const hasPreorderItems = cart.items.some(item => item.product.salesMode === "PREORDER");
  const hasStockCheckoutItems = hasStockItems || hasPreorderItems;
  const stockCartCompatible = hasStockItems && cart.items.every(isStockLine);
  const preorderCartCompatible = hasPreorderItems && cart.items.every(isPreorderLine);
  const stockCheckoutCompatible = stockCartCompatible || preorderCartCompatible;
  const stockCartInvalid = hasStockCheckoutItems && !stockCheckoutCompatible;
  const stockCartInvalidMessage = hasStockItems && hasPreorderItems
    ? "Estoque e pré-venda usam reservas separadas. Finalize cada modalidade em uma compra própria."
    : hasPreorderItems
      ? "Para comprar a pré-venda, selecione uma variante ativa de tamanho e cor para cada item."
      : "Itens em estoque usam um pedido próprio. Separe-os de itens sem variante e finalize cada compra separadamente.";
  const catalogIssues = hasStockCheckoutItems && hasUnavailableItems ? ["Um item da sacola não está disponível na quantidade escolhida. Revise a sacola."] : [];
  const stockAttemptPending = stockCreate.isPending;
  const baseStockView = hasStockCheckoutItems && stockPaymentData ? describeStockAttempt(stockPaymentData) : null;
  const stockView = baseStockView && hasPreorderItems && stockPaymentData?.status === "paid"
    ? { ...baseStockView, message: "Pagamento validado. Seu pedido segue o calendário de produção e envio do lote." }
    : baseStockView;
  const stockCheckoutBlocked = Boolean(stockView?.blocksCheckout);
  // Own reservations lower the visible stock, so catalog issues only gate *new* attempts.
  const catalogBlocksNewAttempt = catalogIssues.length > 0 && !stockCheckoutBlocked;

  useEffect(() => {
    if (hasStockCheckoutItems && (!stockCartCompatible || !cardAllowed) && checkoutMethod === "CARD") setCheckoutMethod("PIX");
  }, [hasStockCheckoutItems, stockCartCompatible, cardAllowed, checkoutMethod]);

  const refreshStockAttempt = async () => {
    if (!isAuthenticated || !stockCheckoutCompatible) return;
    stockConsultCountRef.current += 1;
    setStockConsulting(true);
    try {
      setStockResumeError("");
      const resumed = await stockClient.resume(stockLinesFromCart(cart.items));
      setStockPaymentData(resumed);
      if (resumed.status !== "ambiguous") setStockUnderAnalysis(false);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message === "STOCK_ATTEMPT_NOT_FOUND_LOCALLY" || message === "STOCK_ATTEMPT_NOT_FOUND_ON_SERVER" || isAttemptNotFound(error)) {
        setStockPaymentData(null);
        setStockResumeError("");
        return;
      }
      // Network/server failure: the outcome is unknown, not a definitive "no attempt".
      setStockResumeError("Não foi possível consultar esta tentativa. Tente consultar novamente; nenhuma nova cobrança foi iniciada.");
    } finally {
      stockConsultCountRef.current -= 1;
      if (stockConsultCountRef.current === 0) setStockConsulting(false);
    }
  };

  // Another tab created/changed this account's attempt: learn about it from the backend before any click here.
  const refreshStockAttemptRef = useRef(refreshStockAttempt);
  refreshStockAttemptRef.current = refreshStockAttempt;
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (isUserAttemptStorageKey(user?.id, event.key)) void refreshStockAttemptRef.current();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [user?.id]);

  useEffect(() => {
    if (stockPaymentData?.status !== "paid" || stockConfirmation) return;
    setStockConfirmation({ orderId: stockPaymentData.orderId ?? null, amountCents: stockPaymentData.amountCents });
    clearCart();
  }, [stockPaymentData, stockConfirmation, clearCart]);

  useEffect(() => {
    void refreshStockAttempt();
  // Resume only when the authenticated cart identity changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, stockCheckoutCompatible, cart.items.map(item => `${item.product.id}:${item.variant?.variantId}:${item.quantity}`).join("|")]);

  const validateCoupon = trpc.orders.validateCoupon.useMutation();
  const profileQuery = trpc.profile.get.useQuery(undefined, {
    enabled: isAuthenticated,
    refetchOnWindowFocus: false,
  });
  const paymentOrderQuery = trpc.orders.detail.useQuery(paymentData?.orderId ?? 0, {
    enabled: Boolean(paymentData?.orderId),
    refetchInterval: data => {
      const status = (data as any)?.status;
      if (!status) return 10000;
      return status === "paid" || status === "processing" || status === "shipped" || status === "delivered" ? false : 10000;
    },
  });

  const selectedShipping = useMemo(
    () => shippingOptions.find(option => option.id === selectedShippingId) ?? null,
    [shippingOptions, selectedShippingId],
  );
  const savedAddresses = useMemo<SavedCheckoutAddress[]>(() => (profileQuery.data?.addresses ?? []).map(address => ({
    id: String(address.id), label: address.label, recipient: address.recipient, zipCode: address.zipCode,
    street: address.street, number: address.number, complement: address.complement, neighborhood: address.neighborhood,
    city: address.city, state: address.state, isDefault: address.isDefault,
  })), [profileQuery.data?.addresses]);
  const paymentStatus = (paymentOrderQuery.data as any)?.status as string | undefined;
  const isPaymentConfirmed =
    paymentStatus === "paid" || paymentStatus === "processing" || paymentStatus === "shipped" || paymentStatus === "delivered";
  const paymentOrderTotalCents = Number((paymentOrderQuery.data as any)?.totalPrice ?? 0);

  const orderBaseTotal = cart.total + (selectedShipping?.price ?? 0);
  const orderTotal = Math.max(0, Number((orderBaseTotal - couponDiscount).toFixed(2)));
  const hasCompleteCheckoutData = Boolean(
    isAuthenticated &&
    trustedFullName(customerName) &&
    /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(customerEmail.trim()) &&
    isValidBuyerDocumentInput(cpfCnpj) &&
    isCompleteCep(cep) &&
    addressStreet.trim() &&
    addressNumber.trim() &&
    addressNeighborhood.trim() &&
    addressCity.trim() &&
    addressState.trim() &&
    selectedShipping && !shippingLoading,
  );

  const clearCheckoutFieldError = (field: CheckoutField) => {
    setCheckoutFieldErrors(current => current[field] ? { ...current, [field]: undefined } : current);
  };

  const validateCheckoutFields = () => {
    const errors: CheckoutFieldErrors = {};
    if (!trustedFullName(customerName)) errors.name = "Informe seu nome e sobrenome.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(customerEmail.trim())) errors.email = "Informe um e-mail válido.";
    if (!isValidBuyerDocumentInput(cpfCnpj)) errors.document = "Informe um CPF ou CNPJ válido.";
    if (!isCompleteCep(cep)) errors.cep = "Informe um CEP válido com 8 dígitos.";
    if (!addressStreet.trim()) errors.street = "Informe a rua.";
    if (!addressNumber.trim()) errors.number = "Informe o número.";
    if (!addressNeighborhood.trim()) errors.neighborhood = "Informe o bairro.";
    if (!addressCity.trim()) errors.city = "Informe a cidade.";
    if (!/^[A-Za-z]{2}$/.test(addressState.trim())) errors.state = "Informe a UF com duas letras.";
    if (!selectedShipping || shippingLoading) errors.shipping = "Calcule e selecione uma modalidade de frete.";

    setCheckoutFieldErrors(errors);
    checkoutValidationAttemptedRef.current = true;
    const firstInvalidField = (Object.keys(errors) as CheckoutField[])[0];
    if (firstInvalidField) {
      requestAnimationFrame(() => {
        const element = checkoutFieldRefs.current[firstInvalidField];
        element?.focus();
        element?.scrollIntoView?.({ behavior: "smooth", block: "center" });
      });
      return false;
    }
    return true;
  };

  useEffect(() => {
    if (!user) return;
    setCustomerName(trustedFullName(user.name));
    setCustomerEmail(user.email || "");
  }, [user]);

  useEffect(() => {
    if (cart.items.length === 0 || checkoutTrackedRef.current) return;
    checkoutTrackedRef.current = true;
    trackStoreEvent("checkout_started", { item_count: cart.itemCount });
  }, [cart.itemCount, cart.items.length]);

  const applySavedAddress = (address: SavedCheckoutAddress) => {
    setSelectedSavedAddressId(address.id);
    const recipient = trustedFullName(address.recipient);
    if (recipient) {
      setCustomerName(recipient);
      clearCheckoutFieldError("name");
    }
    setCep(sanitizeCep(address.zipCode));
    clearCheckoutFieldError("cep");
    setAddressStreet(address.street);
    clearCheckoutFieldError("street");
    setAddressNumber(address.number);
    clearCheckoutFieldError("number");
    setAddressComplement(address.complement ?? "");
    setAddressNeighborhood(address.neighborhood);
    clearCheckoutFieldError("neighborhood");
    setAddressCity(address.city);
    clearCheckoutFieldError("city");
    setAddressState(address.state);
    clearCheckoutFieldError("state");
  };

  useEffect(() => {
    if (loadedSavedAddressRef.current || savedAddresses.length === 0) return;
    if (cep || addressStreet || addressNumber || addressNeighborhood || addressCity || addressState) {
      loadedSavedAddressRef.current = true;
      return;
    }
    const preferredAddress = savedAddresses.find(address => address.isDefault) ?? savedAddresses[0];
    if (preferredAddress) applySavedAddress(preferredAddress);
    loadedSavedAddressRef.current = true;
    // Carrega somente o endereço salvo inicial; alterações posteriores continuam manuais.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedAddresses]);

  useEffect(() => {
    if (!paymentData?.orderId || !isPaymentConfirmed || clearedOrdersRef.current.has(paymentData.orderId)) {
      return;
    }

    clearCart();
    clearedOrdersRef.current.add(paymentData.orderId);
  }, [clearCart, isPaymentConfirmed, paymentData?.orderId]);

  useEffect(() => {
    if (!appliedCouponCode) return;
    const normalizedCode = couponCode.trim().toUpperCase();
    if (!normalizedCode || normalizedCode !== appliedCouponCode) {
      setCouponDiscount(0);
      setAppliedCouponCode(null);
    }
  }, [appliedCouponCode, couponCode]);

  useEffect(() => {
    if (!appliedCouponCode) return;
    setCouponDiscount(0);
    setAppliedCouponCode(null);
    setCouponError("O pedido foi alterado. Aplique o cupom novamente.");
    setIsCouponOpen(true);
  }, [cart.itemCount, cart.total, selectedShipping?.price]);

  useEffect(() => {
    const normalizedCep = sanitizeCep(cep);
    if (!isCompleteCep(normalizedCep) || shippingOptions.length === 0) return;
    void handleCalculateShipping();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart.total, cart.itemCount]);

  const getItemKey = (productId: number, selectedOptions?: Record<string, string>, variantId?: number) => {
    if (variantId !== undefined) return `${productId}-variant-${variantId}`;
    if (!selectedOptions) return `${productId}`;
    const optionString = Object.entries(selectedOptions)
      .sort(([keyA], [keyB]) => keyA.localeCompare(keyB))
      .map(([key, value]) => `${key}:${value}`)
      .join("|");
    return `${productId}-${optionString}`;
  };

  const formatSelectedOptions = (selectedOptions?: Record<string, string>) => {
    if (!selectedOptions) return "";

    const labelMap: Record<string, string> = {
      cor: "Cor",
      tamanho: "Tamanho",
      size: "Tamanho",
      color: "Cor",
    };

    return Object.entries(selectedOptions)
      .map(([key, value]) => `${labelMap[key] || key.charAt(0).toUpperCase() + key.slice(1)}: ${value}`)
      .join(" - ");
  };

  const getPixQrCodeSource = (pixQrCode: string) => {
    if (pixQrCode.startsWith("data:image")) {
      return pixQrCode;
    }
    return `data:image/png;base64,${pixQrCode}`;
  };

  const handleCopyText = async (value?: string | null) => {
    if (!value) return;
    await navigator.clipboard.writeText(value);
  };

  const handleCalculateShipping = async (cepValue = cep) => {
    const request = ++shippingRequestRef.current;
    const context = `${sanitizeCep(cepValue)}:${cart.itemCount}:${cart.total}`;
    setShippingError("");
    const normalizedCep = sanitizeCep(cepValue);

      if (!isCompleteCep(normalizedCep)) {
      setShippingOptions([]);
      setSelectedShippingId(null);
      setShippingError("Informe um CEP válido com 8 dígitos.");
      return;
    }

    setShippingLoading(true);
    try {
      const response = await csrfFetch(apiUrl("/api/shipping/quote"), {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(buildShippingQuoteRequest(normalizedCep, cart.itemCount, cart.total)),
      });

      if (!response.ok) {
        throw new Error("Falha ao calcular frete");
      }

      if (request !== shippingRequestRef.current || context !== shippingContextRef.current) return;
      const outcome = interpretShippingQuote((await response.json()) as ShippingQuoteResponse, { showTechnicalDetails: canShowTechnicalShippingError });
      if (outcome.kind === "unavailable") {
        setShippingOptions([]);
        setSelectedShippingId(null);
        setShippingError(outcome.error);
        trackStoreEvent("shipping_quoted", { item_count: cart.itemCount, options_count: 0 });
        return;
      }
      setShippingOptions(outcome.options);
      setSelectedShippingId(currentId => outcome.options.some(option => option.id === currentId) ? currentId : null);
      setShippingError(outcome.notice);
      trackStoreEvent("shipping_quoted", { item_count: cart.itemCount, options_count: outcome.options.length });
    } catch {
      if (request !== shippingRequestRef.current || context !== shippingContextRef.current) return;
      // Never invent a fallback option: the charged freight must come from the backend quote.
      setShippingOptions([]);
      setSelectedShippingId(null);
      setShippingError(SHIPPING_UNAVAILABLE_MESSAGE);
      trackStoreEvent("shipping_quoted", { item_count: cart.itemCount, success: false });
    } finally {
      if (request === shippingRequestRef.current) setShippingLoading(false);
    }
  };

  const handleLookupCep = async () => {
    setShippingError("");
    const normalizedCep = sanitizeCep(cep);
    if (!isCompleteCep(normalizedCep)) {
      setShippingError("Informe um CEP válido com 8 dígitos.");
      return;
    }

    lastCepLookupRef.current = normalizedCep;
    setAddressLoading(true);
    try {
      const response = await fetch(apiUrl(`/api/cep/${normalizedCep}`), {
        credentials: "include",
      });
      if (!response.ok) {
        const errorPayload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errorPayload?.error || "Falha ao consultar CEP.");
      }

      const data = (await response.json()) as {
        erro?: boolean;
        logradouro?: string;
        bairro?: string;
        localidade?: string;
        uf?: string;
      };

      if (data.erro) {
        setShippingError("CEP não encontrado.");
        return;
      }

      if (data.logradouro) { setAddressStreet(current => data.logradouro || current); clearCheckoutFieldError("street"); }
      if (data.bairro) { setAddressNeighborhood(current => data.bairro || current); clearCheckoutFieldError("neighborhood"); }
      if (data.localidade) { setAddressCity(current => data.localidade || current); clearCheckoutFieldError("city"); }
      if (data.uf) { setAddressState(current => data.uf || current); clearCheckoutFieldError("state"); }
      await handleCalculateShipping(normalizedCep);
    } catch (error) {
      const parsed = getApiErrorDisplay(error, "Não foi possível consultar o CEP.");
      const message = parsed.message;
      setShippingError(message.includes("Load failed") ? "Não foi possível consultar o CEP agora." : message);
      await handleCalculateShipping(normalizedCep);
    } finally {
      setAddressLoading(false);
    }
  };

  useEffect(() => {
    const normalizedCep = sanitizeCep(cep);
    if (!isCompleteCep(normalizedCep)) {
      lastCepLookupRef.current = null;
      return;
    }

    const timeoutId = window.setTimeout(() => {
      if (lastCepLookupRef.current === normalizedCep) return;
      lastCepLookupRef.current = normalizedCep;
      void handleLookupCep();
    }, 350);

    return () => window.clearTimeout(timeoutId);
    // A consulta deve ocorrer somente quando o CEP informado mudar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cep]);

  const handleApplyCoupon = async () => {
    setCouponError("");
    const normalized = couponCode.trim().toUpperCase();
    if (!normalized) {
      setCouponDiscount(0);
      setAppliedCouponCode(null);
      return;
    }

    try {
      const result = await validateCoupon.mutateAsync({
        code: normalized,
        items: cart.items.map(item => ({
          productId: item.product.id,
          variantId: item.variant?.variantId,
          quantity: item.quantity,
          size: item.variant?.size || item.selectedOptions?.tamanho || item.selectedOptions?.size,
          color: item.variant?.color || item.selectedOptions?.cor || item.selectedOptions?.color,
        })),
        shipping: {
          cep: sanitizeCep(cep),
          optionId: selectedShippingId || "",
        },
      });
      setCouponDiscount(Number(result.discountAmount.toFixed(2)));
      setAppliedCouponCode(result.code);
      trackStoreEvent("coupon_applied", { success: true });
    } catch (error) {
      setCouponDiscount(0);
      setAppliedCouponCode(null);
      const parsed = getApiErrorDisplay(error, "Cupom inválido ou expirado.");
      setCouponError(parsed.message);
      trackStoreEvent("coupon_applied", { success: false });
    }
  };

  const checkoutInFlightRef = useRef(false);
  // Synchronous guard: a double click fires twice before React re-renders `isPending`.
  const handleCheckout = async () => {
    if (checkoutInFlightRef.current) return;
    checkoutInFlightRef.current = true;
    try {
      await runCheckout();
    } finally {
      checkoutInFlightRef.current = false;
    }
  };

  const runCheckout = async () => {
    setPaymentError("");
    if (!isCheckoutMethodEnabled(checkoutMethod)) {
      setCheckoutMethod(DEFAULT_CHECKOUT_METHOD);
      setPaymentError(CHECKOUT_METHOD_DISABLED_MESSAGE);
      return;
    }
    if (!isCatalogReady) { setPaymentError("Aguarde a atualização dos itens do carrinho."); return; }
    if (hasUnavailableItems) {
      setPaymentError(
        "Não foi possível confirmar a combinação ou disponibilidade de um item. Remova-o e selecione novamente na página do produto."
      );
      return;
    }
    if (dropQuotaBlocked) {
      setPaymentError("A sacola excede o limite de compra de um drop exclusivo ou exige acesso. Revise a sacola antes de continuar.");
      return;
    }

    if (paymentData || createAsaasCharge.isPending || stockAttemptPending) {
      return;
    }

    if (stockCartInvalid) {
      setPaymentError(stockCartInvalidMessage);
      return;
    }

    if (catalogBlocksNewAttempt) {
      setPaymentError(catalogIssues[0] ?? "Revise os itens da sacola antes de continuar.");
      return;
    }

    if (hasStockCheckoutItems && (stockConsulting || stockUnderAnalysis) && !stockCheckoutBlocked) {
      setPaymentError(stockUnderAnalysis
        ? "O pagamento está em análise. Consulte o status; não inicie outra tentativa."
        : "Estamos consultando seu pedido. Aguarde um instante antes de continuar.");
      return;
    }

    if (hasStockCheckoutItems && stockCheckoutBlocked) {
      setPaymentError(stockPaymentData?.status === "ambiguous"
        ? "O resultado do pagamento está em análise. Consulte o status; não inicie outra tentativa."
        : "Já existe uma tentativa em andamento ou concluída para este carrinho.");
      return;
    }
    // Validate locally before cart revalidation, quote signing or any order/charge request.
    if (!validateCheckoutFields()) return;
    if (!selectedShipping || shippingLoading) {
      setPaymentError("Calcule e selecione uma modalidade de frete.");
      return;
    }
    if (!isAuthenticated) {
      setPaymentError("Entre ou crie uma conta para finalizar a compra.");
      return;
    }
    if (!(await revalidateCart())) {
      setPaymentError("A disponibilidade mudou ou não pôde ser atualizada. Revise a sacola antes de finalizar.");
      return;
    }

    try {
      if (hasStockCheckoutItems) {
        if (!stockCheckoutCompatible) {
          setPaymentError(stockCartInvalidMessage);
          return;
        }
        if (checkoutMethod !== "PIX" && checkoutMethod !== "CARD") {
          setPaymentError("Pedidos STOCK e pré-vendas aceitam PIX; cartão de crédito está disponível somente para itens STOCK.");
          return;
        }
        if (checkoutMethod === "CARD" && !cardAllowed) {
          setCheckoutMethod("PIX");
          setPaymentError("Pagamento com cartão indisponível no momento. Escolha PIX para finalizar a compra.");
          return;
        }
        if (checkoutMethod === "CARD" && !stockCartCompatible) {
          setPaymentError("Cartão está disponível apenas para itens STOCK. Pré-vendas devem ser pagas via PIX neste checkout.");
          return;
        }
        const stockAddress = {
          recipient: customerName.trim(),
          zipCode: sanitizeCep(cep),
          street: addressStreet.trim(),
          number: addressNumber.trim(),
          complement: addressComplement.trim() || undefined,
          neighborhood: addressNeighborhood.trim(),
          city: addressCity.trim(),
          state: addressState.trim(),
        };
        const stockLines = stockLinesFromCart(cart.items);
        let createdStockCharge: Awaited<ReturnType<typeof stockClient.create>> | null = null;
        if (selectedShipping.id === "local-plano-piloto") {
          // Price and stock stay server-authoritative; this is only a delivery snapshot.
          createdStockCharge = await stockClient.create(stockLines, { optionId: "local-plano-piloto", address: stockAddress }, checkoutMethod);
        } else if (selectedShipping.id.startsWith("melhor-envio-")) {
          // Carrier freight: the server re-quotes from ITS catalog and signs the terms; the charge uses only that signed quote.
          const signed = await stockShippingQuote.mutateAsync({
            items: cart.items.map(item => ({ productId: item.product.id, variantId: item.variant!.variantId, quantity: item.quantity })), // stockCheckoutCompatible guarantees a variant
            address: stockAddress,
          });
          const option = signed.options.find(candidate => candidate.optionId === selectedShipping.id);
          if (!option) {
            setPaymentError("Esta opção de frete não está mais disponível. Recalcule o frete e tente novamente.");
            return;
          }
          if (option.priceCents !== Math.round(selectedShipping.price * 100)) {
            setPaymentError(`O valor do frete mudou para ${formatPrice(option.priceCents / 100)}. Recalcule o frete para revisar o total antes de finalizar.`);
            return;
          }
          createdStockCharge = await stockClient.create(stockLines, { optionId: option.optionId, quoteToken: option.quoteToken, address: stockAddress }, checkoutMethod);
        } else {
          setPaymentError("Esta modalidade de entrega ainda não está disponível para pedidos STOCK.");
          return;
        }
        // Hosted card: the customer pays on the Asaas page (never here). Redirect only to the exact Asaas host of this
        // build; a redirect proves nothing, the order is confirmed solely by the validated provider event.
        if (checkoutMethod === "CARD" && createdStockCharge && isTrustedHostedInvoiceUrl(createdStockCharge.checkoutUrl, import.meta.env.VITE_DEPLOY_TARGET)) {
          window.location.assign(createdStockCharge.checkoutUrl);
          return;
        }
        await refreshStockAttempt();
        return;
      }

      const request = {
        method: checkoutMethod,
        items: cart.items.map(item => ({
          productId: item.product.id,
          variantId: item.variant?.variantId,
          quantity: item.quantity,
          size: item.variant?.size || item.selectedOptions?.tamanho || item.selectedOptions?.size,
          color: item.variant?.color || item.selectedOptions?.cor || item.selectedOptions?.color,
        })),
        shipping: {
          cep: sanitizeCep(cep),
          optionId: selectedShipping.id,
        },
        shippingAddress: {
          recipient: customerName.trim(),
          zipCode: sanitizeCep(cep),
          street: addressStreet.trim(),
          number: addressNumber.trim(),
          complement: addressComplement.trim() || undefined,
          neighborhood: addressNeighborhood.trim(),
          city: addressCity.trim(),
          state: addressState.trim(),
        },
        customer: {
          name: customerName.trim(),
          email: customerEmail.trim(),
          cpfCnpj: normalizeBuyerDocumentInput(cpfCnpj)!,
        },
        couponCode: appliedCouponCode || undefined,
      };

      // Retain only digest + UUID across uncertain responses/reloads, never PII.
      const bytes = new TextEncoder().encode(JSON.stringify([request, cart.items.map(item => item.addedAt)]));
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
        .map(value => value.toString(16).padStart(2, "0")).join("");
      const key = `l4ckos:checkout-attempt:${digest}`;
      const checkoutAttemptId = sessionStorage.getItem(key) || crypto.randomUUID();
      sessionStorage.setItem(key, checkoutAttemptId);
      const result = await createAsaasCharge.mutateAsync({ ...request, checkoutAttemptId });

      setPaymentData(result);
      trackStoreEvent("payment_charge_created", { method: checkoutMethod });
    } catch (error) {
      if (hasStockCheckoutItems) {
        // The request may have reached the backend: never show a raw code, and re-query before any retry.
        const view = describeStockCheckoutError(error);
        setPaymentError(view.message);
        trackStoreEvent("payment_charge_failed", { method: checkoutMethod });
        if (view.needsCartReview) void revalidateCart();
        if (view.cardUnavailable) { setCardUnavailable(true); setCheckoutMethod("PIX"); }
        if (appErrorCodeOf(error) === "PAYMENT_UNDER_ANALYSIS") setStockUnderAnalysis(true);
        if (view.outcomeUnknown) void refreshStockAttempt();
        return;
      }
      const parsed = getApiErrorDisplay(error, "Não foi possível gerar a cobrança.");
      setPaymentError(parsed.message);
      trackStoreEvent("payment_charge_failed", { method: checkoutMethod });
    }
  };

  if (cart.items.length === 0 && stockConfirmation) {
    return (
      <div className="l4-checkout-page">
        <main className="l4-checkout-confirmation">
          <section className="l4-checkout-charge is-success" role="status" aria-live="polite" data-stock-status="paid">
            <h1>Pagamento aprovado</h1>
          <p>O pagamento foi validado. Itens em estoque seguem para preparação; itens em pré-venda seguem o calendário de produção registrado na compra.</p>
            {stockConfirmation.orderId ? <p>Pedido #{stockConfirmation.orderId}</p> : null}
            {stockConfirmation.amountCents > 0 ? <p>Total: {formatPrice(stockConfirmation.amountCents / 100)}</p> : null}
            <Link to="/meus-pedidos">Ver meus pedidos</Link>
          </section>
        </main>
      </div>
    );
  }

  const recoverableAttempt = !paymentData ? localOpenAttempt ?? (serverOpenAttempt ? { attemptId: serverOpenAttempt.attemptId } : null) : null;
  if (recoverableAttempt) {
    return (
      <div className="l4-checkout-page">
        <main className="l4-checkout-confirmation">
          <h1>Seu pedido em andamento</h1>
          <StockAttemptRecovery
            attemptId={recoverableAttempt.attemptId}
            storage={attemptStorage}
            onPaid={paid => setStockConfirmation(current => current ?? paid)}
          />
          <Link to="/produtos" className="l4-checkout-back-link">Continuar comprando</Link>
        </main>
      </div>
    );
  }

  if (cart.items.length > 0) {
    const summaryExpanded = !isMobile || isSummaryOpen;
    return (
      <div className="l4-checkout-page">
        <header className="l4-checkout-header">
          <Link to="/" className="l4-checkout-brand" aria-label="L4CKOS, voltar ao início">
            <img src={logoMainDark} alt="L4CKOS" />
          </Link>
          <div className="l4-checkout-secure"><LockKeyhole size={15} aria-hidden="true" /> Compra segura</div>
          <div className="l4-checkout-form-intro"><p>Checkout</p><h1>Finalize seu pedido</h1><span>Preencha os dados abaixo para concluir sua compra.</span></div>
          <ol className="l4-checkout-progress" aria-label="Etapas da compra">
            <li> Sacola</li><li className="is-active">Checkout</li><li>Confirmação</li>
          </ol>
        </header>

        <div className="l4-checkout-layout">
          <aside className="l4-checkout-summary">
            <button
              type="button"
              className="l4-checkout-summary-toggle"
              onClick={() => setIsSummaryOpen(value => !value)}
              aria-expanded={summaryExpanded}
              aria-controls="checkout-order-summary"
            >
              <span><strong>Resumo do pedido</strong><small>{cart.itemCount} {cart.itemCount === 1 ? "item" : "itens"}</small></span>
              <strong>{selectedShipping ? formatPrice(orderTotal) : "A calcular"}</strong>
              <ChevronDown size={18} className={summaryExpanded ? "is-open" : ""} aria-hidden="true" />
            </button>
            {summaryExpanded ? (
              <div id="checkout-order-summary" className="l4-checkout-summary-content">

                <div className="l4-checkout-summary-items">
                  {cart.items.map(item => (
                    <article key={getItemKey(item.product.id, item.selectedOptions, item.variant?.variantId)} className="l4-checkout-summary-item">
                      <img className="l4-product-media-surface l4-product-media-surface--thumb l4-product-media-image" src={item.product.imageThumbnail || item.product.image} alt={item.product.name} onError={event => { event.currentTarget.src = camisaFallback; }} />
                      <div>
                        <div className="l4-checkout-item-title"><h3>{item.product.name}</h3><strong>{formatPrice(item.product.price * item.quantity)}</strong></div>
                        <PreorderInfo product={item.product} compact />
                        {item.selectedOptions ? <p>{formatSelectedOptions(item.selectedOptions)}</p> : null}
                        <div className="l4-checkout-item-controls">
                          <button type="button" onClick={() => updateQuantity(item.product.id, Math.max(1, item.quantity - 1), item.selectedOptions, item.variant?.variantId)} aria-label={`Diminuir quantidade de ${item.product.name}`}><Minus size={14} /></button>
                          <span>{item.quantity}</span>
                          <button type="button" onClick={() => updateQuantity(item.product.id, item.quantity + 1, item.selectedOptions, item.variant?.variantId)} disabled={!canIncreaseQuantity(item.product.id)} aria-label={`Aumentar quantidade de ${item.product.name}`}><Plus size={14} /></button>
                          <button type="button" className="l4-checkout-remove" onClick={() => removeFromCart(item.product.id, item.selectedOptions, item.variant?.variantId)} aria-label={`Remover ${item.product.name}`}><Trash2 size={16} /></button>
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
                <dl className="l4-checkout-totals">
                  <div><dt>Subtotal</dt><dd>{formatPrice(cart.total)}</dd></div>
                  <div><dt>Frete</dt><dd>{selectedShipping ? formatPrice(selectedShipping.price) : "A calcular"}</dd></div>
                  {couponDiscount > 0 ? <div><dt>Desconto</dt><dd>-{formatPrice(couponDiscount)}</dd></div> : null}
                  <div className="l4-checkout-grand-total"><dt>Total</dt><dd>{selectedShipping ? formatPrice(orderTotal) : "A calcular"}</dd></div>
                </dl>
                <Link to="/carrinho" className="l4-checkout-edit-cart">Editar sacola</Link>
              </div>
            ) : null}
          </aside>

          <main className="l4-checkout-form-panel">
            {showAuthPrompt ? (
              <section className="l4-checkout-auth" aria-labelledby="checkout-auth-title">
                <h2 id="checkout-auth-title">Entre para finalizar a compra</h2>
                <p>Sua sacola fica salva. Entre ou crie uma conta e voltaremos para cá, no ponto em que você parou.</p>
                <div className="l4-checkout-auth-actions">
                  <Link to={authPageUrl("/login", "/checkout")}>Entrar</Link>
                  <Link to={authPageUrl("/cadastro", "/checkout")}>Criar conta</Link>
                </div>
              </section>
            ) : null}
            <section className="l4-checkout-section" aria-labelledby="checkout-contact-title">
              <div className="l4-checkout-section-heading"><span>01</span><div><h2 id="checkout-contact-title">Contato</h2><p>Informe seus dados para continuarmos.</p></div></div>
              <div className="l4-checkout-fields">
                <label className={`l4-checkout-contact-name${checkoutFieldErrors.name ? " is-invalid" : ""}`}>Nome completo<input ref={element => { checkoutFieldRefs.current.name = element; }} value={customerName} onChange={event => { setCustomerName(event.target.value); clearCheckoutFieldError("name"); }} autoComplete="name" required aria-invalid={Boolean(checkoutFieldErrors.name)} aria-describedby={checkoutFieldErrors.name ? "checkout-error-name" : undefined} />{checkoutFieldErrors.name ? <small id="checkout-error-name" className="l4-checkout-field-error">{checkoutFieldErrors.name}</small> : null}</label>
                <label className={checkoutFieldErrors.email ? "is-invalid" : ""}>E-mail<input ref={element => { checkoutFieldRefs.current.email = element; }} type="email" value={customerEmail} onChange={event => { setCustomerEmail(event.target.value); clearCheckoutFieldError("email"); }} autoComplete="email" required aria-invalid={Boolean(checkoutFieldErrors.email)} aria-describedby={checkoutFieldErrors.email ? "checkout-error-email" : undefined} />{checkoutFieldErrors.email ? <small id="checkout-error-email" className="l4-checkout-field-error">{checkoutFieldErrors.email}</small> : null}</label>
                <label className={checkoutFieldErrors.document ? "is-invalid" : ""}>CPF ou CNPJ<input ref={element => { checkoutFieldRefs.current.document = element; }} value={cpfCnpj} onChange={event => { setCpfCnpj(formatBuyerDocumentInput(event.target.value)); clearCheckoutFieldError("document"); }} inputMode="numeric" autoComplete="off" required aria-invalid={Boolean(checkoutFieldErrors.document)} aria-describedby={checkoutFieldErrors.document ? "checkout-error-document" : undefined} />{checkoutFieldErrors.document ? <small id="checkout-error-document" className="l4-checkout-field-error">{checkoutFieldErrors.document}</small> : null}</label>
              </div>
            </section>

              <section ref={element => { checkoutFieldRefs.current.shipping = element; }} className={`l4-checkout-section${checkoutFieldErrors.shipping ? " is-invalid" : ""}`} aria-labelledby="checkout-shipping-title" aria-invalid={Boolean(checkoutFieldErrors.shipping)} aria-describedby={checkoutFieldErrors.shipping ? "checkout-error-shipping" : undefined} tabIndex={-1}>
              <div className="l4-checkout-section-heading"><span>02</span><div><h2 id="checkout-shipping-title">Entrega</h2><p>Calcule o frete e preencha o endereço.</p></div></div>
              {savedAddresses.length > 0 ? (
                <div className="l4-checkout-saved-address">
                  <label>
                    Endereço salvo
                    <select value={selectedSavedAddressId}
                      onChange={event => {
                        const address = savedAddresses.find(
                          item => item.id === event.target.value
                        );
                        setSelectedSavedAddressId(event.target.value);
                        if (address) applySavedAddress(address);
                      }}
                    >
                      <option value="">Preencher outro endereço</option>
                      {savedAddresses.map(address => (
                        <option key={address.id} value={address.id}>
                          {address.label}
                          {address.isDefault ? " (principal)" : ""} —{" "}
                          {address.street}, {address.number}
                        </option>
                      ))}
                    </select>
                    </label>
                <p>
                    Você pode trocar o endereço salvo ou editar os campos
                    abaixo.
                  </p>
                </div>
              ) : null}
              <div className="l4-checkout-cep-row">
                <label className={checkoutFieldErrors.cep ? "is-invalid" : ""}>CEP<input ref={element => { checkoutFieldRefs.current.cep = element; }} value={formatCep(cep)} onChange={event => { setCep(sanitizeCep(event.target.value)); clearCheckoutFieldError("cep"); }} inputMode="numeric" autoComplete="postal-code" placeholder="00000-000" required aria-invalid={Boolean(checkoutFieldErrors.cep)} aria-describedby={["checkout-shipping-status", checkoutFieldErrors.cep ? "checkout-error-cep" : ""].filter(Boolean).join(" ")} />{checkoutFieldErrors.cep ? <small id="checkout-error-cep" className="l4-checkout-field-error">{checkoutFieldErrors.cep}</small> : null}</label>
                <button type="button" onClick={handleLookupCep} disabled={!isCompleteCep(cep) || addressLoading || shippingLoading}>{addressLoading ? "Consultando..." : shippingLoading ? "Calculando..." : "Consultar CEP"}</button>
              </div>
              <div id="checkout-shipping-status" className="l4-checkout-live" aria-live="polite">{addressLoading ? <p>Consultando endereço...</p> : shippingLoading ? <p>Calculando modalidades de entrega...</p> : shippingError ? <p className="is-error">{shippingError}</p> : null}</div>
              <div className="l4-checkout-fields l4-checkout-address-fields">
                <label className={`l4-checkout-field-wide${checkoutFieldErrors.street ? " is-invalid" : ""}`}>Rua<input ref={element => { checkoutFieldRefs.current.street = element; }} value={addressStreet} onChange={event => { setAddressStreet(event.target.value); clearCheckoutFieldError("street"); }} autoComplete="address-line1" required aria-invalid={Boolean(checkoutFieldErrors.street)} aria-describedby={checkoutFieldErrors.street ? "checkout-error-street" : undefined} />{checkoutFieldErrors.street ? <small id="checkout-error-street" className="l4-checkout-field-error">{checkoutFieldErrors.street}</small> : null}</label>
                <label className={checkoutFieldErrors.number ? "is-invalid" : ""}>Número<input ref={element => { checkoutFieldRefs.current.number = element; }} value={addressNumber} onChange={event => { setAddressNumber(event.target.value); clearCheckoutFieldError("number"); }} autoComplete="address-line2" required aria-invalid={Boolean(checkoutFieldErrors.number)} aria-describedby={checkoutFieldErrors.number ? "checkout-error-number" : undefined} />{checkoutFieldErrors.number ? <small id="checkout-error-number" className="l4-checkout-field-error">{checkoutFieldErrors.number}</small> : null}</label>
                <label>Complemento <em>opcional</em><input value={addressComplement} onChange={event => setAddressComplement(event.target.value)} /></label>
                <label className={checkoutFieldErrors.neighborhood ? "is-invalid" : ""}>Bairro<input ref={element => { checkoutFieldRefs.current.neighborhood = element; }} value={addressNeighborhood} onChange={event => { setAddressNeighborhood(event.target.value); clearCheckoutFieldError("neighborhood"); }} autoComplete="address-level3" required aria-invalid={Boolean(checkoutFieldErrors.neighborhood)} aria-describedby={checkoutFieldErrors.neighborhood ? "checkout-error-neighborhood" : undefined} />{checkoutFieldErrors.neighborhood ? <small id="checkout-error-neighborhood" className="l4-checkout-field-error">{checkoutFieldErrors.neighborhood}</small> : null}</label>
                <label className={checkoutFieldErrors.city ? "is-invalid" : ""}>Cidade<input ref={element => { checkoutFieldRefs.current.city = element; }} value={addressCity} onChange={event => { setAddressCity(event.target.value); clearCheckoutFieldError("city"); }} autoComplete="address-level2" required aria-invalid={Boolean(checkoutFieldErrors.city)} aria-describedby={checkoutFieldErrors.city ? "checkout-error-city" : undefined} />{checkoutFieldErrors.city ? <small id="checkout-error-city" className="l4-checkout-field-error">{checkoutFieldErrors.city}</small> : null}</label>
                <label className={checkoutFieldErrors.state ? "is-invalid" : ""}>UF<input ref={element => { checkoutFieldRefs.current.state = element; }} value={addressState} onChange={event => { setAddressState(event.target.value.toUpperCase().slice(0, 2)); clearCheckoutFieldError("state"); }} autoComplete="address-level1" maxLength={2} required aria-invalid={Boolean(checkoutFieldErrors.state)} aria-describedby={checkoutFieldErrors.state ? "checkout-error-state" : undefined} />{checkoutFieldErrors.state ? <small id="checkout-error-state" className="l4-checkout-field-error">{checkoutFieldErrors.state}</small> : null}</label>
              </div>
              {shippingOptions.length > 0 ? (
                <div
                  className="l4-checkout-shipping-options"
                  aria-busy={shippingLoading}
                >
                  {shippingOptions.map(option => (
                    <button
                      key={option.id}
                      type="button"
                      className={
                        selectedShippingId === option.id ? "is-selected" : ""
                      }
                      onClick={() => { setSelectedShippingId(option.id); clearCheckoutFieldError("shipping"); }}
                    >
                      <span>
                      <strong>{option.label}</strong>
                      <small>{option.description} · {transportEstimate(option)}</small>
                      </span>
                      <strong>{formatPrice(option.price)}</strong>
                    </button>
                  ))}
                </div>
              ) : null}
              {checkoutFieldErrors.shipping ? <p id="checkout-error-shipping" className="l4-checkout-field-error" role="alert">{checkoutFieldErrors.shipping}</p> : null}
              {selectedShipping ? <p className="l4-checkout-delivery-note">{transportEstimate(selectedShipping)} {TRANSPORT_DEADLINE_NOTICE}</p> : null}
            </section>

            <section className="l4-checkout-section" aria-labelledby="checkout-payment-title">
              <div className="l4-checkout-section-heading"><span>03</span><div><h2 id="checkout-payment-title">Pagamento</h2><p>Escolha como deseja pagar.</p></div></div>
              {hasStockCheckoutItems ? <div className="l4-checkout-payment-methods">
                <button type="button" className={checkoutMethod === "PIX" ? "is-selected" : ""} onClick={() => setCheckoutMethod("PIX")} aria-pressed={checkoutMethod === "PIX"}>
                  <span className="l4-checkout-payment-icon" aria-hidden="true"><QrCode size={18} /></span><span><strong>PIX</strong><small>Confirmação após validação do recebimento</small></span>
                </button>
                {stockCartCompatible && cardAllowed ? <button type="button" className={checkoutMethod === "CARD" ? "is-selected" : ""} onClick={() => setCheckoutMethod("CARD")} aria-pressed={checkoutMethod === "CARD"}>
                  <span className="l4-checkout-payment-icon" aria-hidden="true"><CreditCard size={18} /></span><span><strong>Cartão de crédito</strong><small>À vista na página segura da Asaas</small></span>
                </button> : null}
              </div> : <div className="l4-checkout-payment-methods">
                {ENABLED_CHECKOUT_METHODS.map(method => <button key={method} type="button" className={checkoutMethod === method ? "is-selected" : ""} onClick={() => { setCheckoutMethod(method); trackStoreEvent("payment_method_selected", { method }); }} aria-pressed={checkoutMethod === method}>
                  <span className="l4-checkout-payment-icon" aria-hidden="true">{method === "PIX" ? <QrCode size={18} /> : method === "CARD" ? <CreditCard size={18} /> : <Barcode size={18} />}</span><span><strong>{method === "CARD" ? "Cartão" : method === "BOLETO" ? "Boleto" : "PIX"}</strong><small>{method === "PIX" ? "Aprovação imediata" : method === "CARD" ? "Parcelamento disponível" : "Compensação bancária"}</small></span>
                </button>)}
              </div>}
              <p className="l4-checkout-payment-hint">{hasStockCheckoutItems ? checkoutMethod === "CARD" ? "O cartão é informado somente na página hospedada da Asaas; o pedido só é confirmado por webhook validado." : "A confirmação depende da validação do recebimento do PIX." : checkoutMethod === "PIX" ? "Você receberá o QR Code após gerar a cobrança." : checkoutMethod === "CARD" ? "O pagamento é concluído de forma segura na página da Asaas." : "O boleto será disponibilizado após a cobrança."}</p>
            </section>

            <section className="l4-checkout-coupon">
              <button type="button" onClick={() => setIsCouponOpen(value => !value)} aria-expanded={isCouponOpen}><span>Possui cupom de desconto?</span><ChevronDown size={17} className={isCouponOpen ? "is-open" : ""} /></button>
              {isCouponOpen ? <div><label>Cupom<input value={couponCode} onChange={event => setCouponCode(event.target.value.toUpperCase())} placeholder="Digite o código" /></label><button type="button" onClick={() => void handleApplyCoupon()} disabled={validateCoupon.isPending}>{validateCoupon.isPending ? "Validando..." : "Aplicar"}</button>{appliedCouponCode ? <p aria-live="polite">Cupom {appliedCouponCode} aplicado.</p> : null}{couponError ? <p className="is-error" aria-live="polite">{couponError}</p> : null}</div> : null}
            </section>

            <section className="l4-checkout-finish">
              <DropQuotaNotice />
              <CheckoutPreorderNotice items={cart.items} />
              {isMobile && cart.items.filter(item=>item.product.salesMode==='PREORDER').map(item=><PreorderInfo key={getItemKey(item.product.id,item.selectedOptions,item.variant?.variantId)} product={item.product} compact />)}
              <div><span>Total do pedido</span><strong>{selectedShipping ? formatPrice(orderTotal) : "A calcular"}</strong></div>
              <button type="button" onClick={() => void handleCheckout()} disabled={!isCatalogReady || hasUnavailableItems || dropQuotaBlocked || createAsaasCharge.isPending || stockAttemptPending || Boolean(paymentData) || stockCartInvalid || Boolean(stockResumeError) || stockConsulting || stockUnderAnalysis || stockCheckoutBlocked}>{stockAttemptPending || createAsaasCharge.isPending ? "Preparando checkout..." : paymentData || stockPaymentData?.status === "paid" ? "Compra em acompanhamento" : "Finalizar compra"}</button>
              {hasUnavailableItems && !stockCheckoutBlocked ? (
                <p className="is-error" role="alert">
                  Um item da sacola não está disponível na quantidade escolhida (estoque ou capacidade da pré-venda). Ajuste as quantidades.
                </p>
              ) : null}
              {!hasCompleteCheckoutData && !checkoutValidationAttemptedRef.current && !paymentData && !stockPaymentData && !showAuthPrompt ? <p className="l4-checkout-validation-note">O total e o frete serão calculados após escolher a modalidade de entrega.</p> : null}
              {stockCartInvalid ? <p className="l4-checkout-validation-note is-error" role="alert">{stockCartInvalidMessage}</p> : null}
              {stockResumeError ? <p className="l4-checkout-validation-note is-error" role="alert">{stockResumeError} <button type="button" onClick={() => void refreshStockAttempt()}>Consultar status</button></p> : null}
              <p><LockKeyhole size={14} aria-hidden="true" /> Seus dados estão protegidos e sua compra é processada com segurança.</p>
              {paymentError ? <p className="is-error" aria-live="assertive">{paymentError}</p> : null}
            </section>

            {paymentData ? <section className="l4-checkout-charge" aria-live="polite">
              <strong>Cobrança {paymentData.method} gerada para o pedido #{paymentData.orderId}</strong>
              {paymentData.method === "PIX" && paymentData.pixQrCode ? <img src={getPixQrCodeSource(paymentData.pixQrCode)} alt="QR Code PIX" /> : null}
              {paymentData.method === "PIX" && paymentData.pixCopyPaste ? <><textarea readOnly value={paymentData.pixCopyPaste} /><button type="button" onClick={() => void handleCopyText(paymentData.pixCopyPaste)}>Copiar código PIX</button></> : null}
              {paymentData.method === "BOLETO" && paymentData.digitableLine ? <><textarea readOnly value={paymentData.digitableLine} /><button type="button" onClick={() => void handleCopyText(paymentData.digitableLine)}>Copiar linha digitável</button></> : null}
              {paymentData.invoiceUrl ? <a href={paymentData.invoiceUrl} target="_blank" rel="noreferrer">Abrir fatura no Asaas</a> : null}
              {paymentData.method === "BOLETO" && paymentData.bankSlipUrl ? <a href={paymentData.bankSlipUrl} target="_blank" rel="noreferrer">Abrir boleto</a> : null}
            </section> : null}
            {hasStockCheckoutItems && stockPaymentData && stockView ? <section className={`l4-checkout-charge is-${stockView.tone}`} role="status" aria-live="polite" data-stock-status={stockPaymentData.status}>
              <strong>{stockView.title}</strong>
              <p>{stockView.message}</p>
              {stockPaymentData.orderId ? <p>Pedido #{stockPaymentData.orderId}</p> : null}
              {stockPaymentData.amountCents > 0 ? <p>Total calculado pelo servidor: {formatPrice(stockPaymentData.amountCents / 100)}</p> : null}
              {stockView.canContinuePayment
                ? (stockPaymentData.paymentMethod === "CARD"
                  ? <StockCardContinue checkoutUrl={stockPaymentData.checkoutUrl} />
                  : <StockPixInstructions pix={stockPaymentData.pix} checkoutUrl={stockPaymentData.checkoutUrl} />)
                : null}
              {stockView.canRefresh ? <button type="button" onClick={() => void refreshStockAttempt()}>Atualizar status</button> : null}
            </section> : null}
          </main>
        </div>
      </div>
    );
  }

  return (
    <div>
      {/* Header */}
      <div style={{ ...styles.header, marginBottom: isMobile ? 28 : styles.header.marginBottom, paddingBottom: isMobile ? 20 : styles.header.paddingBottom }}>
        <h1 style={{ ...styles.title, fontSize: isMobile ? 30 : styles.title.fontSize }}>
          <span style={{display: "inline-flex", alignItems: "center", gap: 10}}>
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{color: "#1a1a1a"}}>
              <path d="M6 6h15l-1.5 9h-13z"></path>
              <circle cx="9" cy="20" r="1"></circle>
              <circle cx="19" cy="20" r="1"></circle>
            </svg>
            Pagamento
          </span>
        </h1>
        <p style={styles.subtitle}>
          {paymentData
            ? `Pedido #${paymentData.orderId} em acompanhamento`
            : cart.items.length === 0
            ? "Sua sacola está vazia."
            : `${cart.items.length} item${cart.items.length !== 1 ? "s" : ""} para finalizar`}
        </p>
      </div>

      {cart.items.length > 0 ? (
        <div
          style={{
            ...styles.container,
            gridTemplateColumns: isMobile ? "1fr" : styles.container.gridTemplateColumns,
            gap: isMobile ? 20 : styles.container.gap,
          }}
        >
          {/* Tabela de Itens - Mobile responsivo */}
          <div style={styles.itemsSection}>
            <h2 style={styles.sectionTitle}>Seu Pedido</h2>

            <div style={styles.itemsList}>
              {cart.items.map((item) =>
                isMobile ? (
                  <div key={getItemKey(item.product.id, item.selectedOptions, item.variant?.variantId)} style={styles.mobileCard}>
                    <div style={styles.mobileTopRow}>
                      <div className="l4-product-media-surface l4-product-media-surface--thumb" style={styles.mobileImageWrap}>
                        <img
                          className="l4-product-media-image"
                          src={item.product.image}
                          alt={item.product.name}
                          style={styles.mobileImage}
                          onError={(event) => {
                            event.currentTarget.src = camisaFallback;
                          }}
                        />
                      </div>

                      <div style={styles.mobileInfoCol}>
                        <h3 style={styles.mobileItemName}>{item.product.name}</h3>
                      <PreorderInfo product={item.product} compact />
                        <p style={styles.mobileItemSub}>Produtos L4CKOS</p>
                        {item.selectedOptions && (
                          <p style={styles.mobileItemSub}>{formatSelectedOptions(item.selectedOptions)}</p>
                        )}
                      </div>

                      <div style={styles.mobilePriceCol}>
                        <p style={styles.mobilePriceLabel}>Subtotal</p>
                        <p style={styles.mobilePriceValue}>{formatPrice(item.product.price * item.quantity)}</p>
                      </div>
                    </div>

                    <div style={styles.mobileBottomRow}>
                      <div style={styles.mobileQtyWrap}>
                        <button
                          style={styles.mobileQtyBtn}
                          onClick={() =>
                            updateQuantity(
                              item.product.id,
                              Math.max(1, item.quantity - 1),
                              item.selectedOptions,
                              item.variant?.variantId
                            )
                          }
                        >
                          -
                        </button>
                        <span style={styles.mobileQtyValue}>{item.quantity}</span>
                        <button
                          style={styles.mobileQtyBtn}
                          onClick={() =>
                            updateQuantity(item.product.id, item.quantity + 1, item.selectedOptions, item.variant?.variantId)
                          }
                          disabled={!canIncreaseQuantity(item.product.id)}
                        >
                          +
                        </button>
                      </div>

                      <button
                        style={styles.mobileRemoveBtn}
                        onClick={() => removeFromCart(item.product.id, item.selectedOptions, item.variant?.variantId)}
                        title="Remover item"
                      >
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{color: "#9b9b9b"}}>
                          <polyline points="3 6 5 6 21 6"></polyline>
                          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
                          <line x1="10" y1="11" x2="10" y2="17"></line>
                          <line x1="14" y1="11" x2="14" y2="17"></line>
                        </svg>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div key={getItemKey(item.product.id, item.selectedOptions, item.variant?.variantId)} style={styles.cartItemScroller}>
                    <div
                      style={{
                        ...styles.cartItem,
                        gridTemplateColumns: styles.cartItem.gridTemplateColumns,
                        gap: styles.cartItem.gap,
                      }}
                    >
                      <div className="l4-product-media-surface l4-product-media-surface--thumb" style={styles.itemImageContainer}>
                        <img
                          className="l4-product-media-image"
                          src={item.product.image}
                          alt={item.product.name}
                          style={styles.itemImage}
                          onError={(event) => {
                            event.currentTarget.src = camisaFallback;
                          }}
                        />
                      </div>

                      <div style={styles.itemDetails}>
                        <h3 style={styles.itemName}>{item.product.name}</h3>
                      <PreorderInfo product={item.product} compact />
                        <p style={styles.itemCategory}>Produtos L4CKOS</p>
                        {item.selectedOptions && (
                          <p style={styles.itemOptions}>{formatSelectedOptions(item.selectedOptions)}</p>
                        )}
                        <p style={styles.itemPrice}>
                          {formatPrice(item.product.price)}/unidade
                        </p>
                      </div>

                      <div style={styles.itemQuantity}>
                        <label style={styles.quantityLabel}>Qtd.</label>
                        <div style={styles.quantityControl}>
                          <button
                            style={styles.quantityBtn}
                            onClick={() =>
                              updateQuantity(
                                item.product.id,
                                Math.max(1, item.quantity - 1),
                                item.selectedOptions,
                                item.variant?.variantId
                              )
                            }
                          >
                            -
                          </button>
                          <input
                            type="number"
                            min="1"
                            value={item.quantity}
                            onChange={(e) =>
                              updateQuantity(
                                item.product.id,
                                parseInt(e.target.value) || 1,
                                item.selectedOptions,
                                item.variant?.variantId
                              )
                            }
                            style={styles.quantityInput}
                          />
                          <button
                            style={styles.quantityBtn}
                            onClick={() =>
                              updateQuantity(item.product.id, item.quantity + 1, item.selectedOptions, item.variant?.variantId)
                            }
                            disabled={!canIncreaseQuantity(item.product.id)}
                          >
                            +
                          </button>
                        </div>
                      </div>

                      <div style={styles.itemTotal}>
                        <p style={styles.itemTotalLabel}>Subtotal</p>
                        <p style={styles.totalPrice}>
                          {formatPrice(item.product.price * item.quantity)}
                        </p>
                      </div>

                      <button
                        style={styles.removeBtn}
                        onClick={() => removeFromCart(item.product.id, item.selectedOptions, item.variant?.variantId)}
                        title="Remover item"
                      >
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{color: "#9b9b9b"}}>
                          <polyline points="3 6 5 6 21 6"></polyline>
                          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
                          <line x1="10" y1="11" x2="10" y2="17"></line>
                          <line x1="14" y1="11" x2="14" y2="17"></line>
                        </svg>
                      </button>
                    </div>
                  </div>
                )
              )}
            </div>
          </div>

          {/* Resumo do Pedido */}
          <div
            style={{
              ...styles.summarySection,
              position: isMobile ? "static" : styles.summarySection.position,
              top: isMobile ? undefined : styles.summarySection.top,
            }}
          >
            <h2 style={styles.sectionTitle}>Envio e Pagamento</h2>

            <div style={styles.summaryCard}>
              {/* Detalhes */}
              <div style={styles.summaryRow}>
                <span style={styles.summaryLabel}>Subtotal:</span>
                <span style={styles.summaryValue}>
                  {formatPrice(cart.total)}
                </span>
              </div>

              <div style={styles.summaryRow}>
                <span style={styles.summaryLabel}>Frete:</span>
                <span style={{ ...styles.summaryValue, color: "#555555" }}>
                  {selectedShipping ? formatPrice(selectedShipping.price) : "Calcular"}
                </span>
              </div>

              <div style={styles.summaryRow}>
                <span style={styles.summaryLabel}>Desconto:</span>
                <span style={{ ...styles.summaryValue, color: "#555555" }}>
                  -{formatPrice(couponDiscount)}
                </span>
              </div>

              <div style={styles.divider}></div>

              {/* Total */}
              <div style={styles.totalRow}>
                <span style={styles.totalLabel}>Total:</span>
                <span style={styles.totalAmount}>{formatPrice(orderTotal)}</span>
              </div>

              <div style={styles.shippingBox}>
                <p style={styles.shippingTitle}>Calcular frete</p>
                <div style={styles.shippingInputRow}>
                  <input
                    style={styles.checkoutInput}
                    placeholder="CEP (somente números)"
                    inputMode="numeric"
                    autoComplete="postal-code"
                    value={formatCep(cep)}
                    onChange={event => setCep(sanitizeCep(event.target.value))}
                  />
                  <button type="button" style={styles.shippingCalcButton} onClick={handleLookupCep} disabled={addressLoading}>
                    {addressLoading ? "Calculando..." : "Buscar e calcular"}
                  </button>
                </div>

                {shippingError ? <p style={styles.checkoutError}>{shippingError}</p> : null}

                {shippingOptions.length > 0 ? (
                  <div style={styles.shippingOptionsList}>
                    {shippingOptions.map(option => (
                      <button
                        key={option.id}
                        style={{
                          ...styles.shippingOption,
                          ...(selectedShippingId === option.id ? styles.shippingOptionActive : {}),
                        }}
                        onClick={() => setSelectedShippingId(option.id)}
                      >
                        <div style={styles.shippingOptionTop}>
                          <strong>{option.label}</strong>
                          <strong>{formatPrice(option.price)}</strong>
                        </div>
                        <p style={styles.shippingOptionText}>{option.description}</p>
                        <p style={styles.shippingOptionText}>
                          {transportEstimate(option)}
                        </p>
                      </button>
                    ))}
                  </div>
                ) : null}

                {selectedShipping ? (
                  <p style={styles.shippingEstimate}>
                    Condições de transporte:{" "}
                    <strong>{transportEstimate(selectedShipping)}</strong>
                  </p>
                ) : null}
              </div>

              <div style={styles.shippingBox}>
                <p style={styles.shippingTitle}>Cupom de desconto</p>
                <div style={styles.shippingInputRow}>
                  <input
                    style={styles.checkoutInput}
                    placeholder="Digite o cupom"
                    value={couponCode}
                    onChange={event => setCouponCode(event.target.value.toUpperCase())}
                  />
                  <div style={styles.shippingButtonGroup}>
                    <button
                      style={styles.shippingCalcButton}
                      onClick={() => {
                        void handleApplyCoupon();
                      }}
                      disabled={validateCoupon.isPending}
                    >
                      {validateCoupon.isPending ? "Validando..." : "Aplicar"}
                    </button>
                  </div>
                </div>
                {appliedCouponCode ? (
                  <p style={styles.shippingEstimate}>
                    Cupom aplicado: <strong>{appliedCouponCode}</strong>
                  </p>
                ) : null}
                {couponError ? <p style={styles.checkoutError}>{couponError}</p> : null}
              </div>

              <div style={styles.shippingBox}>
                <p style={styles.shippingTitle}>Antes de finalizar</p>
                <ul style={styles.checkoutChecklist}>
                  {checkoutHighlights.map(item => (
                    <li key={item} style={styles.checkoutChecklistItem}>
                      {item}
                    </li>
                  ))}
                </ul>
              </div>

              {/* Botoes */}
              <div style={styles.methodSelector}>
                <button
                  style={{
                    ...styles.methodButton,
                    ...(checkoutMethod === "PIX" ? styles.methodButtonActive : {}),
                  }}
                  onClick={() => setCheckoutMethod("PIX")}
                >
                  PIX
                </button>
                {isCheckoutMethodEnabled("BOLETO") && (<button
                  style={{
                    ...styles.methodButton,
                    ...(checkoutMethod === "BOLETO" ? styles.methodButtonActive : {}),
                  }}
                  onClick={() => setCheckoutMethod("BOLETO")}
                >
                  Boleto
                </button>)}
                <button
                  style={{
                    ...styles.methodButton,
                    ...(checkoutMethod === "CARD" ? styles.methodButtonActive : {}),
                  }}
                  onClick={() => setCheckoutMethod("CARD")}
                >
                  Cartão
                </button>
              </div>

              <div style={styles.checkoutFields}>
                <input
                  style={styles.checkoutInput}
                  placeholder="Nome completo"
                  value={customerName}
                  onChange={event => setCustomerName(event.target.value)}
                />
                <input
                  style={styles.checkoutInput}
                    placeholder="E-mail"
                  type="email"
                  value={customerEmail}
                  onChange={event => setCustomerEmail(event.target.value)}
                />
                <input
                  style={styles.checkoutInput}
                  placeholder="CPF ou CNPJ"
                  value={cpfCnpj}
                  onChange={event => setCpfCnpj(event.target.value)}
                />
                <input
                  style={styles.checkoutInput}
                  placeholder="Rua"
                  value={addressStreet}
                  onChange={event => setAddressStreet(event.target.value)}
                />
                <input
                  style={styles.checkoutInput}
                    placeholder="Número"
                  value={addressNumber}
                  onChange={event => setAddressNumber(event.target.value)}
                />
                <input
                  style={styles.checkoutInput}
                  placeholder="Complemento (opcional)"
                  value={addressComplement}
                  onChange={event => setAddressComplement(event.target.value)}
                />
                <input
                  style={styles.checkoutInput}
                  placeholder="Bairro"
                  value={addressNeighborhood}
                  onChange={event => setAddressNeighborhood(event.target.value)}
                />
                <input
                  style={styles.checkoutInput}
                  placeholder="Cidade"
                  value={addressCity}
                  onChange={event => setAddressCity(event.target.value)}
                />
                <input
                  style={styles.checkoutInput}
                  placeholder="UF"
                  value={addressState}
                  onChange={event => setAddressState(event.target.value.toUpperCase().slice(0, 2))}
                />
              </div>

              <button
                style={styles.checkoutBtn}
                onClick={() => {
                  void handleCheckout();
                }}
                disabled={createAsaasCharge.isPending}
              >
                {createAsaasCharge.isPending ? "Gerando cobrança..." : "Finalizar compra"}
              </button>

              <p style={styles.checkoutSupportText}>
                Ao gerar a cobrança, você poderá concluir o pagamento com mais calma pela página do Asaas ou pelo código PIX.
              </p>

              {paymentError ? <p style={styles.checkoutError}>{paymentError}</p> : null}

              {paymentData ? (
                <div style={styles.pixBox}>
                  <p style={styles.pixTitle}>
                    Cobrança {paymentData.method} gerada para o pedido #{paymentData.orderId}
                  </p>
                  <p style={styles.shippingOptionText}>
                    Status atual do pedido:{" "}
                    <strong>{getOrderStatusLabel(paymentStatus)}</strong>
                  </p>

                  {isPaymentConfirmed ? (
                    <div style={styles.paymentConfirmedBox}>
                      <div style={styles.paymentConfirmedIcon} aria-hidden="true">
                        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M20 6 9 17l-5-5"></path>
                        </svg>
                      </div>
                      <div style={styles.paymentConfirmedContent}>
                        <p style={styles.paymentConfirmedTitle}>Pagamento confirmado com sucesso</p>
                        <p style={styles.paymentConfirmedText}>
                          Seu pedido já entrou no fluxo da loja. Você pode acompanhar os próximos passos em Meus pedidos ou consultar este pedido diretamente pela página de acompanhamento.
                        </p>
                      </div>
                      <div style={styles.paymentConfirmedActions}>
                        <Link to="/meus-pedidos" style={styles.primaryActionLink}>
                          Ver meus pedidos
                        </Link>
                        <Link to={`/acompanhar-pedido?pedido=${paymentData.orderId}`} style={styles.secondaryActionLink}>
                          Acompanhar pedido #{paymentData.orderId}
                        </Link>
                      </div>
                    </div>
                  ) : (
                    <>
                      {paymentData.method === "PIX" && paymentData.pixQrCode ? (
                        <img
                          src={getPixQrCodeSource(paymentData.pixQrCode)}
                          alt="QR Code PIX"
                          style={styles.pixQrImage}
                        />
                      ) : null}

                      {paymentData.method === "PIX" && paymentData.pixCopyPaste ? (
                        <>
                          <textarea
                            style={styles.pixCopyTextarea}
                            readOnly
                            value={paymentData.pixCopyPaste}
                          />
                          <button
                            style={styles.pixCopyButton}
                            onClick={() => {
                              void handleCopyText(paymentData.pixCopyPaste);
                            }}
                          >
                            Copiar código PIX
                          </button>
                        </>
                      ) : null}

                      {paymentData.method === "BOLETO" && paymentData.digitableLine ? (
                        <>
                          <textarea
                            style={styles.pixCopyTextarea}
                            readOnly
                            value={paymentData.digitableLine}
                          />
                          <button
                            style={styles.pixCopyButton}
                            onClick={() => {
                              void handleCopyText(paymentData.digitableLine);
                            }}
                          >
                            Copiar linha digitável
                          </button>
                        </>
                      ) : null}

                      {paymentData.method === "CARD" ? (
                        <p style={styles.pixTitle}>
                          Para pagar no cartão, abra o link da fatura e escolha cartão na tela do Asaas.
                        </p>
                      ) : null}

                      {paymentData.invoiceUrl ? (
                        <a href={paymentData.invoiceUrl} target="_blank" rel="noreferrer" style={styles.pixInvoiceLink}>
                          Abrir fatura no Asaas
                        </a>
                      ) : null}

                      {paymentData.method === "BOLETO" && paymentData.bankSlipUrl ? (
                        <a href={paymentData.bankSlipUrl} target="_blank" rel="noreferrer" style={styles.pixInvoiceLink}>
                          Abrir boleto
                        </a>
                      ) : null}
                    </>
                  )}
                </div>
              ) : null}

              <Link to="/carrinho" style={styles.continueShopping}>
                Voltar à sacola
              </Link>
            </div>

            {/* Info extra */}
            <div style={styles.infoBox}>
              <p style={styles.infoTitle}>Informações importantes:</p>
              <ul style={styles.infoBenefits}>
                <li>- Frete calculado conforme o CEP informado</li>
                <li>- Transporte contado após a postagem; fabricação e preparação seguem as condições dos itens e lotes.</li>
                <li>- Trocas e devoluções conforme nossa política publicada no site</li>
              </ul>
            </div>
          </div>
        </div>
      ) : paymentData ? (
        <div style={styles.orderStateShell}>
          <div style={styles.orderStateCard}>
            <p style={styles.orderStateEyebrow}>Pedido #{paymentData.orderId}</p>
            <h2 style={styles.orderStateTitle}>
              {isPaymentConfirmed ? "Pagamento confirmado" : "Cobrança gerada com sucesso"}
            </h2>
            <p style={styles.orderStateText}>
              {isPaymentConfirmed
                ? "Recebemos a confirmação do pagamento e seu pedido já entrou no fluxo da loja. Você pode acompanhar tudo na área de pedidos."
                : "Sua cobrança foi criada. Finalize o pagamento para liberar a separação do pedido."}
            </p>

            <div style={styles.orderStateMetaGrid}>
              <div style={styles.orderStateMetaCard}>
                <span style={styles.orderStateMetaLabel}>Status</span>
                <strong style={styles.orderStateMetaValue}>{getOrderStatusLabel(paymentStatus)}</strong>
              </div>
              <div style={styles.orderStateMetaCard}>
                <span style={styles.orderStateMetaLabel}>Total</span>
                <strong style={styles.orderStateMetaValue}>
                  {paymentOrderTotalCents > 0 ? formatPrice(paymentOrderTotalCents / 100) : "Aguardando atualização"}
                </strong>
              </div>
              <div style={styles.orderStateMetaCard}>
                <span style={styles.orderStateMetaLabel}>Método</span>
                <strong style={styles.orderStateMetaValue}>{paymentData.method}</strong>
              </div>
            </div>

            <div style={styles.orderStateActions}>
              <Link to="/meus-pedidos" style={styles.primaryActionLink}>
                Ver meus pedidos
              </Link>
              <Link to={`/acompanhar-pedido?pedido=${paymentData.orderId}`} style={styles.secondaryActionLink}>
                Acompanhar pedido
              </Link>
            </div>
          </div>
        </div>
      ) : (
        <div style={{ ...styles.emptyState, padding: isMobile ? "44px 16px" : styles.emptyState.padding }}>
          <div style={styles.emptyIcon}>
            <svg width="80" height="80" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{color: "#555555"}}>
              <path d="M6 6h15l-1.5 9h-13z"></path>
              <circle cx="9" cy="20" r="1"></circle>
              <circle cx="19" cy="20" r="1"></circle>
            </svg>
          </div>
          <h2 style={styles.emptyTitle}>Sua sacola está vazia</h2>
          <p style={styles.emptyText}>
            Adicione alguns produtos para começar suas compras.
          </p>
          <Link to="/produtos" style={styles.emptyButton}>
            Explorar Produtos
          </Link>
        </div>
      )}
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  header: {
    marginBottom: 48,
    paddingBottom: 32,
    borderBottom: "1px solid #262626",
  },
  title: {
    fontSize: 40,
    fontWeight: 900,
    color: "#f0ede8",
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 16,
    color: "#6b7280",
    margin: 0,
  },
  container: {
    display: "grid",
    gridTemplateColumns: "1fr",
    gap: 0,
    maxWidth: 780,
    margin: "0 auto",
    marginBottom: 0,
  },
  itemsSection: {
    display: "none",
  },
  sectionTitle: {
    fontSize: 20,
    fontWeight: 700,
    color: "#f0ede8",
    marginBottom: 24,
  },
  itemsList: {
    display: "flex",
    flexDirection: "column",
    gap: 16,
  },
  cartItemScroller: {
    display: "block",
    width: "100%",
    maxWidth: "100%",
    overflowX: "auto",
    overflowY: "hidden",
    overscrollBehaviorX: "contain",
    WebkitOverflowScrolling: "touch",
  },
  mobileCard: {
    background: "#ffffff",
    border: "1px solid #e2e8f0",
    borderRadius: 12,
    padding: 10,
  },
  mobileTopRow: {
    display: "flex",
    gap: 10,
    alignItems: "flex-start",
  },
  mobileImageWrap: {
    width: 78,
    height: 78,
    borderRadius: 8,
    overflow: "hidden",
    flexShrink: 0,
    background: "#f8fafc",
  },
  mobileImage: {
    width: "100%",
    height: "100%",
    objectFit: "contain",
    objectPosition: "center",
    background: "#080808",
  },
  mobileInfoCol: {
    flex: 1,
    minWidth: 0,
  },
  mobileItemName: {
    fontSize: 15,
    fontWeight: 700,
    color: "#1a1a1a",
    margin: 0,
    lineHeight: 1.2,
    textTransform: "uppercase",
  },
  mobileItemSub: {
    fontSize: 12,
    color: "#666666",
    margin: "2px 0 0 0",
    lineHeight: 1.25,
  },
  mobilePriceCol: {
    minWidth: 96,
    textAlign: "right",
  },
  mobilePriceLabel: {
    fontSize: 11,
    color: "#6b7280",
    margin: 0,
  },
  mobilePriceValue: {
    fontSize: 26,
    fontWeight: 800,
    color: "#1a1a1a",
    margin: "2px 0 0 0",
    lineHeight: 1,
  },
  mobileBottomRow: {
    marginTop: 8,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
  },
  mobileQtyWrap: {
    display: "flex",
    alignItems: "center",
    gap: 14,
  },
  mobileQtyBtn: {
    width: 24,
    height: 24,
    border: "none",
    background: "transparent",
    color: "#1a1a1a",
    fontSize: 20,
    lineHeight: 1,
    cursor: "pointer",
    padding: 0,
  },
  mobileQtyValue: {
    minWidth: 16,
    textAlign: "center",
    color: "#1a1a1a",
    fontSize: 15,
    fontWeight: 600,
  },
  mobileRemoveBtn: {
    border: "none",
    background: "transparent",
    width: 24,
    height: 24,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    padding: 0,
  },
  cartItem: {
    display: "grid",
    gridTemplateColumns: "100px 1fr 1fr 100px 80px 40px",
    gap: 16,
    alignItems: "center",
    padding: 16,
    background: "white",
    borderRadius: 12,
    border: "1px solid #e2e8f0",
    transition: "all 0.3s ease",
  },
  itemImageContainer: {
    borderRadius: 8,
    overflow: "hidden",
    background: "#f8fafc",
  },
  itemImage: {
    width: "100%",
    height: 100,
    objectFit: "contain",
    objectPosition: "center",
    background: "#080808",
  },
  itemDetails: {
    paddingLeft: 8,
  },
  itemName: {
    fontSize: 16,
    fontWeight: 700,
    color: "#1a1a1a",
    margin: "0 0 4px 0",
  },
  itemCategory: {
    fontSize: 12,
    color: "#6b7280",
    margin: "0 0 4px 0",
  },
  itemOptions: {
    fontSize: 12,
    color: "#374151",
    margin: "0 0 4px 0",
    fontWeight: 600,
  },
  itemPrice: {
    fontSize: 14,
    fontWeight: 700,
    color: "#555555",
    margin: 0,
  },
  itemQuantity: {
    textAlign: "center",
  },
  quantityLabel: {
    fontSize: 12,
    color: "#6b7280",
    display: "block",
    marginBottom: 8,
    fontWeight: 600,
  },
  quantityControl: {
    display: "inline-flex",
    alignItems: "center",
    gap: 0,
    border: "1px solid #e2e8f0",
    borderRadius: 6,
    overflow: "hidden",
  },
  quantityBtn: {
    background: "#f8fafc",
    border: "none",
    width: 32,
    height: 32,
    cursor: "pointer",
    fontWeight: 700,
    fontSize: 16,
    transition: "background 0.2s ease",
  },
  quantityInput: {
    border: "none",
    width: 40,
    height: 32,
    boxSizing: "border-box",
    padding: 0,
    appearance: "textfield",
    textAlign: "center",
    fontSize: 14,
    fontWeight: 700,
  },
  itemTotal: {
    textAlign: "center",
  },
  itemTotalLabel: {
    fontSize: 12,
    color: "#6b7280",
    margin: "0 0 4px 0",
    fontWeight: 600,
  },
  totalPrice: {
    fontSize: 16,
    fontWeight: 700,
    color: "#1a1a1a",
    margin: 0,
  },
  removeBtn: {
    background: "transparent",
    border: "none",
    fontSize: 20,
    cursor: "pointer",
    padding: 0,
    width: 32,
    height: 32,
    transition: "transform 0.2s ease",
  },
  summarySection: {
    position: "sticky",
    top: 100,
    height: "fit-content",
  },
  summaryCard: {
    background: "#101010",
    borderRadius: 12,
    border: "1px solid #2a2a2a",
    padding: 24,
    boxShadow: "0 8px 20px rgba(0,0,0,0.28)",
  },
  summaryRow: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 12,
    fontSize: 14,
  },
  summaryLabel: {
    color: "#6b7280",
    fontWeight: 500,
  },
  summaryValue: {
    fontWeight: 600,
    color: "#f0ede8",
  },
  divider: {
    height: 1,
    background: "#2a2a2a",
    margin: "16px 0",
  },
  totalRow: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 24,
  },
  totalLabel: {
    fontSize: 20,
    fontWeight: 700,
    color: "#f0ede8",
  },
  totalAmount: {
    fontSize: 24,
    fontWeight: 900,
    color: "#f0ede8",
  },
  methodSelector: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr 1fr",
    gap: 8,
    marginBottom: 12,
  },
  methodButton: {
    border: "1px solid #2f2f2f",
    borderRadius: 8,
    padding: "10px 8px",
    background: "#121212",
    color: "#c6c6c6",
    fontSize: 13,
    fontWeight: 700,
    cursor: "pointer",
  },
  methodButtonActive: {
    background: "#1a1a1a",
    color: "#ffffff",
    border: "1px solid #1a1a1a",
  },
  checkoutFields: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    marginBottom: 12,
  },
  checkoutInput: {
    width: "100%",
    border: "1px solid #2f2f2f",
    borderRadius: 8,
    padding: "10px 12px",
    fontSize: 14,
    color: "#f0ede8",
    background: "#0f0f0f",
    outline: "none",
  },
  shippingBox: {
    border: "1px solid #2a2a2a",
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
    background: "#151515",
  },
  shippingTitle: {
    margin: "0 0 10px 0",
    fontSize: 13,
    fontWeight: 700,
    color: "#f0ede8",
  },
  shippingInputRow: {
    display: "grid",
    gridTemplateColumns: "1fr auto",
    gap: 8,
    marginBottom: 10,
  },
  shippingButtonGroup: {
    display: "grid",
    gap: 6,
  },
  shippingCalcButton: {
    border: "none",
    borderRadius: 8,
    background: "#1f2937",
    color: "white",
    fontWeight: 700,
    fontSize: 13,
    padding: "0 14px",
    cursor: "pointer",
  },
  shippingOptionsList: {
    display: "grid",
    gap: 8,
  },
  shippingOption: {
    border: "1px solid #2f2f2f",
    borderRadius: 8,
    padding: 10,
    background: "#0f0f0f",
    textAlign: "left",
    cursor: "pointer",
  },
  shippingOptionActive: {
    border: "1px solid #3d3d3d",
    background: "#1b1b1b",
  },
  shippingOptionTop: {
    display: "flex",
    justifyContent: "space-between",
    gap: 10,
    fontSize: 13,
    color: "#f0ede8",
    marginBottom: 4,
  },
  shippingOptionText: {
    margin: 0,
    fontSize: 12,
    color: "#6b7280",
    lineHeight: 1.4,
  },
  shippingEstimate: {
    margin: "10px 0 0 0",
    fontSize: 12,
    color: "#0f766e",
    fontWeight: 600,
  },
  checkoutChecklist: {
    margin: 0,
    paddingLeft: 18,
    color: "#cbd5e1",
    fontSize: 12,
    lineHeight: 1.6,
  },
  checkoutChecklistItem: {
    marginBottom: 4,
  },
  checkoutBtn: {
    width: "100%",
    padding: "18px",
    background: "linear-gradient(135deg, #1a1a1a 0%, #333333 100%)",
    color: "white",
    border: "none",
    borderRadius: 10,
    fontWeight: 800,
    cursor: "pointer",
    transition: "all 0.3s ease",
    marginBottom: 12,
    fontSize: 18,
  },
  checkoutSupportText: {
    margin: "0 0 12px 0",
    color: "#9ca3af",
    fontSize: 12,
    lineHeight: 1.6,
  },
  checkoutError: {
    color: "#b91c1c",
    fontSize: 13,
    margin: "0 0 12px 0",
    fontWeight: 600,
  },
  pixBox: {
    border: "1px solid #d1fae5",
    background: "#ecfdf5",
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
  },
  pixTitle: {
    margin: "0 0 10px 0",
    fontSize: 13,
    fontWeight: 700,
    color: "#065f46",
  },
  pixQrImage: {
    width: "100%",
    maxWidth: 220,
    display: "block",
    margin: "0 auto 10px auto",
    borderRadius: 8,
    border: "1px solid #a7f3d0",
  },
  pixCopyTextarea: {
    width: "100%",
    minHeight: 96,
    resize: "vertical",
    border: "1px solid #a7f3d0",
    borderRadius: 8,
    padding: 8,
    boxSizing: "border-box",
    fontSize: 12,
    color: "#1a1a1a",
    marginBottom: 8,
  },
  pixCopyButton: {
    width: "100%",
    border: "none",
    borderRadius: 8,
    padding: "10px 12px",
    fontWeight: 700,
    color: "#ffffff",
    background: "#047857",
    cursor: "pointer",
    marginBottom: 8,
  },
  pixInvoiceLink: {
    display: "inline-block",
    fontSize: 13,
    color: "#065f46",
    fontWeight: 700,
    textDecoration: "underline",
  },
  paymentConfirmedBox: {
    display: "grid",
    gap: 14,
    marginTop: 14,
    padding: 18,
    borderRadius: 12,
    border: "1px solid #86efac",
    background: "#f0fdf4",
  },
  paymentConfirmedIcon: {
    width: 56,
    height: 56,
    borderRadius: "50%",
    display: "grid",
    placeItems: "center",
    background: "#166534",
    color: "#ffffff",
  },
  paymentConfirmedContent: {
    display: "grid",
    gap: 8,
  },
  paymentConfirmedTitle: {
    margin: 0,
    fontSize: 20,
    fontWeight: 800,
    color: "#14532d",
  },
  paymentConfirmedText: {
    margin: 0,
    fontSize: 14,
    lineHeight: 1.6,
    color: "#166534",
  },
  paymentConfirmedActions: {
    display: "flex",
    flexWrap: "wrap",
    gap: 10,
  },
  primaryActionLink: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    padding: "0 18px",
    borderRadius: 10,
    background: "#166534",
    color: "#ffffff",
    fontWeight: 700,
    textDecoration: "none",
  },
  secondaryActionLink: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    padding: "0 18px",
    borderRadius: 10,
    border: "1px solid #86efac",
    background: "#ffffff",
    color: "#166534",
    fontWeight: 700,
    textDecoration: "none",
  },
  orderStateShell: {
    display: "flex",
    justifyContent: "center",
  },
  orderStateCard: {
    width: "100%",
    maxWidth: 980,
    display: "grid",
    gap: 20,
    padding: "32px 28px",
    borderRadius: 18,
    border: "1px solid #2b2b2b",
    background: "linear-gradient(180deg, #111111 0%, #171717 100%)",
    boxShadow: "0 24px 60px rgba(0, 0, 0, 0.32)",
  },
  orderStateEyebrow: {
    margin: 0,
    fontSize: 13,
    letterSpacing: "0.12em",
    textTransform: "uppercase",
    color: "#888888",
  },
  orderStateTitle: {
    margin: 0,
    fontSize: 34,
    lineHeight: 1.1,
    color: "#f5f1e8",
  },
  orderStateText: {
    margin: 0,
    maxWidth: 720,
    fontSize: 16,
    lineHeight: 1.7,
    color: "#b7b7b7",
  },
  orderStateMetaGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
    gap: 14,
  },
  orderStateMetaCard: {
    display: "grid",
    gap: 8,
    padding: "16px 18px",
    borderRadius: 14,
    border: "1px solid #262626",
    background: "#0d0d0d",
  },
  orderStateMetaLabel: {
    fontSize: 12,
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    color: "#7a7a7a",
  },
  orderStateMetaValue: {
    fontSize: 18,
    color: "#f5f1e8",
  },
  orderStateActions: {
    display: "flex",
    flexWrap: "wrap",
    gap: 12,
  },
  continueShopping: {
    display: "block",
    textAlign: "center",
    width: "100%",
    padding: "14px 12px",
    color: "#f0ede8",
    border: "none",
    borderRadius: 10,
    fontWeight: 700,
    margin: "0 auto 12px auto",
    fontSize: 16,
    transition: "all 0.3s ease",
    background: "#1f1f1f",
    cursor: "pointer",
  },
  infoBox: {
    marginTop: 24,
    padding: 16,
    background: "#151515",
    borderRadius: 8,
    border: "1px solid #2a2a2a",
  },
  infoTitle: {
    fontSize: 14,
    fontWeight: 700,
    color: "#f0ede8",
    margin: "0 0 8px 0",
  },
  infoBenefits: {
    listStyle: "none",
    padding: 0,
    margin: 0,
    fontSize: 13,
    color: "#6b7280",
  },
  emptyState: {
    textAlign: "center",
    padding: "80px 40px",
    background: "linear-gradient(180deg, #111111 0%, #191919 100%)",
    borderRadius: 16,
    border: "1px solid #2b2b2b",
  },
  emptyIcon: {
    fontSize: 80,
    marginBottom: 24,
  },
  emptyTitle: {
    fontSize: 24,
    fontWeight: 700,
    color: "#f5f1e8",
    marginBottom: 12,
  },
  emptyText: {
    fontSize: 16,
    color: "#9a9a9a",
    marginBottom: 32,
  },
  emptyButton: {
    display: "inline-block",
    padding: "14px 32px",
    background: "linear-gradient(135deg, #1a1a1a 0%, #333333 100%)",
    color: "white",
    borderRadius: 8,
    fontWeight: 700,
    transition: "all 0.3s ease",
    fontSize: 16,
  },
};





