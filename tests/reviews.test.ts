/**
 * Opiniones de clientes: reglas (filtro de comentarios, nombre público, promedio) y, con base de pruebas, quién
 * puede calificar, qué se publica y que el promedio cuente todas las calificaciones reales.
 *   TEST_DATABASE_URL=mysql://usuario:clave@localhost:3306/vanta_test npx vitest run tests/reviews.test.ts
 */
import { afterAll, describe, expect, it, vi } from "vitest";

const cfg = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL ?? "";
  const safe = /\/[^/?]*test[^/?]*(\?|$)/i.test(url);
  if (safe) process.env.DATABASE_URL = url;
  return { enabled: safe };
});

import { canReview, formatAverage, formatDuration, medianSeconds, parseRating, publicName, screenComment, summarize } from "@/domain/reviews";
import { orderEmail, rateUrl, type OrderEmailData } from "@/server/email-templates";
import { tokenOrderEmail } from "@/server/email-templates-tokens";

describe("opiniones: filtro de comentarios", () => {
  it("publica quejas y elogios normales, también los negativos", () => {
    expect(screenComment("Me llegaron en 20 segundos, excelente")).toEqual({ comment: "Me llegaron en 20 segundos, excelente", flag: null });
    expect(screenComment("Se demoró mucho, casi pienso que era estafa").flag).toBeNull();
    expect(screenComment("Pagué 10.000 y llegó rápido").flag).toBeNull();
  });
  it("manda a revisión enlaces, correos, teléfonos/IDs, usuarios y groserías", () => {
    expect(screenComment("compren en www.otratienda.com").flag).toBe("enlace");
    expect(screenComment("mejor en otratienda.co").flag).toBe("enlace");
    expect(screenComment("escríbanme a pepe@gmail.com").flag).toBe("correo");
    expect(screenComment("mi wpp 300 123 4567").flag).toBe("numero");
    expect(screenComment("mi id 123456789").flag).toBe("numero");
    expect(screenComment("síganme @pepito_ff").flag).toBe("usuario");
    expect(screenComment("esa vaina es una mierda").flag).toBe("groseria");
    expect(screenComment("H1JUEPUTA no llegó").flag).toBe("groseria");
    expect(screenComment("Gonorrea, qué rápido").flag).toBe("groseria");
  });
  it("no confunde palabras que contienen groserías («computador», «disputa»)", () => {
    expect(screenComment("Lo hice desde el computador sin problema").flag).toBeNull();
    expect(screenComment("No hubo ninguna disputa con el pago").flag).toBeNull();
  });
  it("limpia espacios y caracteres invisibles y corta en 300", () => {
    expect(screenComment("  hola​   mundo  ").comment).toBe("hola mundo");
    expect(screenComment("   ").comment).toBeNull();
    expect(screenComment(null).comment).toBeNull();
    expect(screenComment("a".repeat(400)).comment).toHaveLength(300);
  });
});

describe("opiniones: nombre público, estrellas y promedio", () => {
  it("solo el primer nombre, sin números, correos ni groserías", () => {
    expect(publicName("juan pablo pérez")).toBe("Juan");
    expect(publicName("MARÍA")).toBe("María");
    expect(publicName("Juan.")).toBe("Juan");
    expect(publicName("pepe123")).toBe("Jugador");
    expect(publicName("pepe@correo.com")).toBe("Jugador");
    expect(publicName("gonorrea")).toBe("Jugador");
    expect(publicName("")).toBe("Jugador");
    expect(publicName(null)).toBe("Jugador");
  });
  it("estrellas de 1 a 5", () => {
    expect(parseRating("5")).toBe(5);
    expect(parseRating("0")).toBeNull();
    expect(parseRating("6")).toBeNull();
    expect(parseRating("4.5")).toBeNull();
    expect(parseRating(undefined)).toBeNull();
  });
  it("promedio y reparto con todas las calificaciones", () => {
    const s = summarize([{ rating: 5, count: 8 }, { rating: 4, count: 1 }, { rating: 1, count: 1 }]);
    expect(s).toEqual({ count: 10, average: 4.5, stars: [8, 1, 0, 0, 1] });
    expect(formatAverage(s.average)).toBe("4,5");
    expect(summarize([])).toEqual({ count: 0, average: 0, stars: [0, 0, 0, 0, 0] });
  });
  it("solo pedidos reales entregados, sin premios, hasta 30 días después de la entrega", () => {
    const now = new Date("2026-12-04T12:00:00Z");
    const ok = { status: "DELIVERED", isTest: false, deliveredAt: new Date("2026-12-01T12:00:00Z"), paymentProvider: "bold" };
    expect(canReview(ok, now)).toBe(true);
    expect(canReview({ ...ok, status: "PROCESSING" }, now)).toBe(false);
    expect(canReview({ ...ok, isTest: true }, now)).toBe(false);
    expect(canReview({ ...ok, paymentProvider: "premio" }, now)).toBe(false);
    expect(canReview({ ...ok, deliveredAt: new Date("2026-11-01T12:00:00Z") }, now)).toBe(false);
  });
  it("tiempo típico de entrega: la mediana", () => {
    expect(medianSeconds([30, 10, 20])).toBe(20);
    expect(medianSeconds([10, 20, 30, 4000])).toBe(25);
    expect(medianSeconds([])).toBeNull();
    expect(formatDuration(42)).toBe("42 s");
    expect(formatDuration(150)).toBe("3 min");
    expect(formatDuration(3900)).toBe("1 h 5 min");
  });
});

describe("opiniones: correo de entrega con estrellas", () => {
  const brand = { storeName: "VANTAGG", appUrl: "https://tienda.test", supportEmail: "", whatsapp: "" } as never;
  const base: OrderEmailData = { number: "VX-AAAA-BBBB", type: "TOPUP", item: "572 diamantes", total: "$ 20.000", playerId: "123456789", link: "https://tienda.test/pedido/VX-AAAA-BBBB?t=tok", isTest: false };

  it("las cinco estrellas abren el pedido con la calificación marcada", () => {
    const e = orderEmail(brand, "delivered", base);
    for (const n of [1, 2, 3, 4, 5]) expect(e.html).toContain(rateUrl(base.link, n).replace(/&/g, "&amp;"));
    expect(rateUrl(base.link, 5)).toBe("https://tienda.test/pedido/VX-AAAA-BBBB?t=tok&calificar=5#calificar");
    expect(e.text).toContain("Califícanos aquí");
  });
  it("sin estrellas en pedidos de prueba, premios ni en otros correos", () => {
    expect(orderEmail(brand, "delivered", { ...base, isTest: true }).html).not.toContain("calificar=");
    expect(orderEmail(brand, "delivered", { ...base, prize: "puesto #1 del Top 3 de noviembre" }).html).not.toContain("calificar=");
    expect(orderEmail(brand, "payment_confirmed", base).html).not.toContain("calificar=");
  });
  it("también en la entrega de cuentas y de fragmentos Evo", () => {
    expect(orderEmail(brand, "delivered", { ...base, type: "ACCOUNT", playerId: null }).html).toContain("calificar=5");
    expect(tokenOrderEmail(brand, "delivered", { ...base, item: "100 Fragmentos de arma Evo" }).html).toContain("calificar=5");
  });
});

describe.skipIf(!cfg.enabled)("opiniones con base de pruebas", async () => {
  const { db } = await import("@/lib/db");
  const { saveReview, getReviewSummary, getPublicReviews, moderateReview } = await import("@/server/reviews");
  const RUN = `rv${Date.now().toString(36)}`;
  let seq = 0;
  const order = (over: Record<string, unknown> = {}) => {
    const i = ++seq;
    return db.order.create({
      data: {
        id: `${RUN}_${i}`, number: `RV-${RUN}-${i}`.toUpperCase(), type: "TOPUP", status: "DELIVERED", idempotencyKey: `${RUN}-${i}`, trackingToken: `${RUN}-token-${i}`,
        customerEmail: "cliente@example.com", playerId: "123456789", itemSnapshot: { name: "572 diamantes", diamonds: 520, bonusDiamonds: 52 } as never, subtotal: 20000, total: 20000, currency: "COP",
        paymentProvider: "bold", expiresAt: new Date(), paidAt: new Date(Date.now() - 60_000), deliveredAt: new Date(Date.now() - 30_000),
        ...over,
      },
    });
  };

  afterAll(async () => {
    await db.order.deleteMany({ where: { id: { startsWith: RUN } } });
    await db.$disconnect();
  });

  it("califica un pedido entregado y el comentario limpio se publica con el primer nombre", async () => {
    const before = await getReviewSummary();
    const o = await order();
    expect(await saveReview(o.id, { rating: 5, comment: "Llegó en segundos, muy bien", name: "carlos andrés" })).toEqual({ ok: true, status: "PUBLISHED" });
    const r = await db.review.findUniqueOrThrow({ where: { orderId: o.id } });
    expect(r).toMatchObject({ rating: 5, name: "Carlos", status: "PUBLISHED", flag: null });
    const after = await getReviewSummary();
    expect(after.count - before.count).toBe(1);
    const pub = await getPublicReviews({ take: 50 });
    expect(pub.items.find((x) => x.id === r.id)).toMatchObject({ comment: "Llegó en segundos, muy bien", product: "572 diamantes", name: "Carlos" });
  });

  it("una sola opinión por pedido: cambiarla la reemplaza", async () => {
    const o = await order();
    await saveReview(o.id, { rating: 2, comment: "Tardó" });
    await saveReview(o.id, { rating: 4, comment: "Al final llegó bien" });
    expect(await db.review.count({ where: { orderId: o.id } })).toBe(1);
    expect(await db.review.findUniqueOrThrow({ where: { orderId: o.id } })).toMatchObject({ rating: 4, comment: "Al final llegó bien", name: "Jugador" });
  });

  it("un comentario con teléfono queda por revisar, pero sus estrellas cuentan en el promedio", async () => {
    const before = await getReviewSummary();
    const o = await order();
    expect(await saveReview(o.id, { rating: 1, comment: "llámenme al 3001234567" })).toEqual({ ok: true, status: "PENDING" });
    const after = await getReviewSummary();
    expect(after.count - before.count).toBe(1);
    expect(after.stars[4] - before.stars[4]).toBe(1); // una más de 1 estrella
    const pub = await getPublicReviews({ take: 200 });
    expect(pub.items.some((x) => x.comment.includes("3001234567"))).toBe(false);
  });

  it("no se califican pedidos sin entregar, de prueba, premios ni fuera de plazo", async () => {
    const pending = await order({ status: "PROCESSING", deliveredAt: null });
    const test = await order({ isTest: true });
    const prize = await order({ paymentProvider: "premio" });
    const old = await order({ deliveredAt: new Date(Date.now() - 40 * 86_400_000) });
    for (const o of [pending, test, prize, old]) expect((await saveReview(o.id, { rating: 5 })).ok).toBe(false);
    expect(await db.review.count({ where: { orderId: { in: [pending.id, test.id, prize.id, old.id] } } })).toBe(0);
  });

  it("los pedidos de prueba no entran en el promedio ni en la lista pública", async () => {
    const o = await order();
    await saveReview(o.id, { rating: 5, comment: "Pedido que luego se marca de prueba" });
    const before = await getReviewSummary();
    await db.order.update({ where: { id: o.id }, data: { isTest: true } });
    expect((await getReviewSummary()).count).toBe(before.count - 1);
    expect((await getPublicReviews({ take: 200 })).items.some((x) => x.comment === "Pedido que luego se marca de prueba")).toBe(false);
  });

  it("el equipo oculta y responde; si el cliente edita un comentario oculto, sigue oculto", async () => {
    const o = await order();
    await saveReview(o.id, { rating: 3, comment: "Regular" });
    const r = await db.review.findUniqueOrThrow({ where: { orderId: o.id } });
    expect((await moderateReview(r.id, "reply", "  Gracias, ya mejoramos los tiempos  ")).ok).toBe(true);
    expect((await db.review.findUniqueOrThrow({ where: { id: r.id } })).reply).toBe("Gracias, ya mejoramos los tiempos");
    expect((await moderateReview(r.id, "hide")).ok).toBe(true);
    expect((await saveReview(o.id, { rating: 3, comment: "Regular, otra vez" })).ok).toBe(true);
    expect((await db.review.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("HIDDEN");
    expect((await moderateReview(r.id, "publish")).ok).toBe(true);
    expect((await db.review.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("PUBLISHED");
    expect((await moderateReview(r.id, "reply", "   ")).ok).toBe(false);
  });
});
