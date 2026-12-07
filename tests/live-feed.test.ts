/**
 * Feed «Entregas en vivo» (BOOYAH!): los fragmentos y cajas Evo salen con su ícono, pero no cuentan en «Entregas hoy».
 *   TEST_DATABASE_URL=mysql://usuario:clave@localhost:3306/vanta_test npx vitest run tests/live-feed.test.ts
 */
import { afterAll, describe, expect, it, vi } from "vitest";

const cfg = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL ?? "";
  const safe = /\/[^/?]*test[^/?]*(\?|$)/i.test(url);
  if (safe) process.env.DATABASE_URL = url;
  return { enabled: safe };
});

import { db } from "@/lib/db";
import { deliveredDiamondsTotal, getLiveDeliveries } from "@/server/catalog";

describe.skipIf(!cfg.enabled)("Entregas en vivo con Armas Evo (base de pruebas)", () => {
  const RUN = `lf${Date.now().toString(36)}`;
  const order = (i: number, itemSnapshot: Record<string, unknown>) =>
    db.order.create({
      data: {
        id: `${RUN}_${i}`, number: `LF-${RUN}-${i}`.toUpperCase(), type: "TOPUP", status: "DELIVERED", idempotencyKey: `${RUN}-${i}`, trackingToken: `${RUN}-token-${i}`,
        customerEmail: "cliente@example.com", playerId: `12345678${i}`, itemSnapshot: { kind: "TOPUP", region: "latam", ...itemSnapshot } as never, subtotal: 9999, total: 9999, currency: "COP",
        paymentProvider: "bold", expiresAt: new Date(), paidAt: new Date(Date.now() + i * 1000), deliveredAt: new Date(Date.now() + i * 1000 + 30_000),
      },
    });

  afterAll(async () => {
    await db.order.deleteMany({ where: { id: { startsWith: RUN } } });
    await db.$disconnect();
  });

  it("muestra fragmentos y cajas Evo con su marca y no los cuenta en «Entregas hoy»", async () => {
    const before = (await getLiveDeliveries(10)).stats.today;
    await order(1, { name: "572 diamantes", diamonds: 520, bonusDiamonds: 52 });
    await order(2, { name: "Tarjeta Semanal", diamonds: 0, bonusDiamonds: 0 });
    await order(3, { name: "100 Fragmentos de arma Evo", diamonds: 0, bonusDiamonds: 0 });
    await order(4, { name: "5 Cajas de fragmentos Evo", diamonds: 0, bonusDiamonds: 0 });
    const live = await getLiveDeliveries(10);
    const top = live.items.slice(0, 4).map((p) => [p.title ?? p.diamonds, p.evo]);
    expect(top).toEqual([
      ["5 Cajas de fragmentos Evo", true],
      ["100 Fragmentos de arma Evo", true],
      ["Tarjeta Semanal", false],
      [572, false],
    ]);
    expect(live.stats.today - before).toBe(2); // diamantes y tarjeta; los Evo no
  });

  it("«Diamantes entregados» es el total real: suma diamantes + bonus de todas las recargas entregadas, sin pruebas ni pedidos sin entregar, y no baja con el tiempo", async () => {
    const before = await deliveredDiamondsTotal();
    await order(30, { name: "572 diamantes", diamonds: 520, bonusDiamonds: 52 });
    // Entregada hace 3 meses: sigue contando (antes solo contaban los últimos 30 días).
    await db.order.update({ where: { id: `${RUN}_30` }, data: { paidAt: new Date(Date.now() - 90 * 86400_000), deliveredAt: new Date(Date.now() - 90 * 86400_000 + 30_000) } });
    await order(31, { name: "110 diamantes", diamonds: 100, bonusDiamonds: 10 });
    await order(32, { name: "Tarjeta Semanal", diamonds: 0, bonusDiamonds: 0 });
    await order(33, { name: "1.166 diamantes", diamonds: 1060, bonusDiamonds: 106 });
    await db.order.update({ where: { id: `${RUN}_33` }, data: { isTest: true } });
    await order(34, { name: "2.398 diamantes", diamonds: 2180, bonusDiamonds: 218 });
    await db.order.update({ where: { id: `${RUN}_34` }, data: { status: "PROCESSING", deliveredAt: null } });
    expect((await deliveredDiamondsTotal()) - before).toBe(572 + 110);
    // Coincide con sumar a mano todas las recargas entregadas de la base.
    const all = await db.order.findMany({ where: { status: "DELIVERED", isTest: false, type: "TOPUP", deliveredAt: { not: null } }, select: { itemSnapshot: true } });
    const byHand = all.reduce((n, o) => n + (((o.itemSnapshot ?? {}) as { diamonds?: number }).diamonds ?? 0) + (((o.itemSnapshot ?? {}) as { bonusDiamonds?: number }).bonusDiamonds ?? 0), 0);
    expect(await deliveredDiamondsTotal()).toBe(byHand);
    expect((await getLiveDeliveries(10)).stats.diamondsTotal).toBe(byHand);
  });

  it("con 10 o más entregas en 30 días muestra el tiempo típico de entrega (la mediana, sin Evo)", async () => {
    for (let i = 10; i < 22; i++) await order(i, { name: "110 diamantes", diamonds: 100, bonusDiamonds: 10 });
    const live = await getLiveDeliveries(10);
    expect(typeof live.stats.typicalSec).toBe("number");
    expect(live.stats.typicalSec).toBeGreaterThanOrEqual(0);
  });
});
