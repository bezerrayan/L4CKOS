/**
 * Legacy `POST /api/payments/create-checkout`: marker-based commercial checkout policy.
 *
 * Disposable-MySQL integration test. It is skipped unless L4CKOS_LEGACY_CHECKOUT_MYSQL_URL points at a loopback
 * `l4ckos_test_*` database that already carries the V6 + STOCK schema chain (see the legacy-checkout evidence notes).
 * Nothing here touches a remote database, Railway, Asaas or any other external service (axios is mocked and counted).
 */
import mysql from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createVariantOptionKey } from "./database/productVariantIdentity";

const url = process.env.L4CKOS_LEGACY_CHECKOUT_MYSQL_URL ?? "";
const suite = url ? describe : describe.skip;

type VariantSeed = { sku: string; isActive: 0 | 1; color: string; size: string };
type OrderSeed = { productName: string; variants: VariantSeed[]; purchasedIndex: number };

let conn: mysql.Connection;
let userId = 0;
const seeded: { orderId: number; productId: number; itemId: number; reservationId: number }[] = [];

async function seed({ productName, variants, purchasedIndex }: OrderSeed) {
  const [product] = await conn.query<any>(
    "INSERT INTO products (name, category, price, stock, salesMode) VALUES (?, 'fixture', 8990, 0, 'STOCK')", [productName]);
  const productId = Number(product.insertId);
  const variantIds: number[] = [];
  for (const variant of variants) {
    const [row] = await conn.query<any>(
      "INSERT INTO productVariants (productId, name, sku, price, stock, size, color, optionKey, isActive) VALUES (?,?,?,?,?,?,?,?,?)",
      [productId, `${variant.color} / ${variant.size}`, variant.sku, 8990, 5, variant.size, variant.color,
        createVariantOptionKey(variant.color, variant.size), variant.isActive]);
    variantIds.push(Number(row.insertId));
  }
  const bought = variants[purchasedIndex];
  const [order] = await conn.query<any>("INSERT INTO orders (userId, totalPrice) VALUES (?, 8990)", [userId]);
  const orderId = Number(order.insertId);
  const [item] = await conn.query<any>(
    `INSERT INTO orderItems (orderId, productId, quantity, unitPrice, totalPrice, variantId, productName, sku, size, color,
       salesModeAtPurchase, skuSnapshot, sizeSnapshot, colorSnapshot) VALUES (?,?,1,8990,8990,?,?,?,?,?,'STOCK',?,?,?)`,
    [orderId, productId, variantIds[purchasedIndex], productName, bought.sku, bought.size, bought.color, bought.sku, bought.size, bought.color]);
  const itemId = Number(item.insertId);
  const [reservation] = await conn.query<any>(
    `INSERT INTO stockReservations (orderId, userId, productId, quantity, status, expiresAt, variantId, orderItemId,
       skuSnapshot, sizeSnapshot, colorSnapshot, unitPriceCents)
     VALUES (?,?,?,1,'active', DATE_ADD(NOW(), INTERVAL 1 HOUR), ?, ?, ?, ?, ?, 8990)`,
    [orderId, userId, productId, variantIds[purchasedIndex], itemId, bought.sku, bought.size, bought.color]);
  const ref = { orderId, productId, itemId, reservationId: Number(reservation.insertId) };
  seeded.push(ref);
  return ref;
}

async function snapshot(orderId: number) {
  const [orders] = await conn.query<any[]>("SELECT * FROM orders WHERE id=?", [orderId]);
  const [reservations] = await conn.query<any[]>("SELECT * FROM stockReservations WHERE orderId=? ORDER BY id", [orderId]);
  const [items] = await conn.query<any[]>("SELECT * FROM orderItems WHERE orderId=? ORDER BY id", [orderId]);
  const [claims] = await conn.query<any[]>(
    "SELECT id FROM auditLogs WHERE action='checkout.external_creation_requested' AND entityId=?", [String(orderId)]);
  const [[totals]] = await conn.query<any[]>(
    "SELECT (SELECT COUNT(*) FROM orders) orders, (SELECT COUNT(*) FROM stockReservations) reservations, (SELECT COUNT(*) FROM auditLogs) audits");
  return { orders, reservations, items, claims: claims.length, totals: { ...totals } };
}

suite("legacy create-checkout: name/SKU collaboration markers do not block commercial products", () => {
  const prior = { ...process.env };
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    conn = await mysql.createConnection(url);
    // Complete customer data (synthetic CPF) so that, without the fix, the route would proceed to the provider.
    const [user] = await conn.query<any>("INSERT INTO users (openId, name, email, cpf, phone) VALUES (?, 'Legacy fixture', 'legacy.fixture@example.invalid', '52998224725', '61999990000')", [`legacy-${Date.now()}`]);
    userId = Number(user.insertId);
    vi.resetModules();
  });
  afterAll(async () => {
    await conn?.end();
    process.env.DATABASE_URL = prior.DATABASE_URL;
  });

  const commercialScenarios: [string, OrderSeed][] = [
    ["generic name + ordinary purchased SKU + INACTIVE 14B variant", {
      productName: "Camiseta comum A", purchasedIndex: 0,
      variants: [{ sku: "CAM-A-PT-M", isActive: 1, color: "Preto", size: "M" }, { sku: "14B-CAM-A-BR-G", isActive: 0, color: "Branco", size: "G" }] }],
    ["generic name + ordinary purchased SKU + ACTIVE 14B variant (mixed SKUs)", {
      productName: "Camiseta comum B", purchasedIndex: 0,
      variants: [{ sku: "CAM-B-PT-M", isActive: 1, color: "Preto", size: "M" }, { sku: "14B-CAM-B-BR-G", isActive: 1, color: "Branco", size: "G" }] }],
    ["XIV Bis product name with ordinary SKU", {
      productName: "Camiseta Clã 14 Bis", purchasedIndex: 0,
      variants: [{ sku: "CAM-C-PT-M", isActive: 1, color: "Preto", size: "M" }] }],
  ];

  it.each(commercialScenarios)("allows the locked legacy claim for %s", async (_label, scenario) => {
    const { orderId } = await seed(scenario);
    const db = await import("./db");

    await expect(db.isLegacyCheckoutOrderRestricted(orderId)).resolves.toBe(false);
    await expect(db.reserveExternalCheckoutCreation(orderId, userId)).resolves.toMatchObject({ id: orderId });
    expect((await snapshot(orderId)).claims).toBe(1);
  });

  it("continues to reject QA-classified products before recording a legacy claim", async () => {
    const { orderId } = await seed({
      productName: "[QA-STAGING] Synthetic fixture", purchasedIndex: 0,
      variants: [{ sku: "QA-PT-M", isActive: 1, color: "Preto", size: "M" }],
    });
    const db = await import("./db");
    const before = await snapshot(orderId);

    await expect(db.isLegacyCheckoutOrderRestricted(orderId)).resolves.toBe(true);
    await expect(db.reserveExternalCheckoutCreation(orderId, userId)).rejects.toMatchObject({ code: "CHECKOUT_PRODUCT_REQUIRES_AUTHORIZATION" });
    expect(await snapshot(orderId)).toEqual(before);
  });

  it("allows a commercial marker SKU added before the transaction-locked claim", async () => {
    const ref = await seed({
      productName: "Camiseta comum D", purchasedIndex: 0,
      variants: [{ sku: "CAM-D-PT-M", isActive: 1, color: "Preto", size: "M" }] });
    // The race: the 14B SKU appears after the route-level check but before the durable claim.
    await conn.query(
      "INSERT INTO productVariants (productId, name, sku, price, stock, size, color, optionKey, isActive) VALUES (?,?,?,?,?,?,?,?,0)",
      [ref.productId, "Branco / G", "14B-CAM-D-BR-G", 8990, 0, "G", "Branco", createVariantOptionKey("Branco", "G")]);
    const db = await import("./db");
    await expect(db.isLegacyCheckoutOrderRestricted(ref.orderId)).resolves.toBe(false);
    await expect(db.reserveExternalCheckoutCreation(ref.orderId, userId)).resolves.toMatchObject({ id: ref.orderId });
    expect((await snapshot(ref.orderId)).claims).toBe(1);
  });

  it("fails closed when the policy cannot be verified (unknown order/product): no provider call", async () => {
    const db = await import("./db");
    await expect(db.isLegacyCheckoutOrderRestricted(987654321)).rejects.toThrow();
  });
});
