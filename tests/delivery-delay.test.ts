/**
 * Aviso de retrasos en las entregas: cuándo se prende y se apaga solo, qué tiempo se le dice al cliente y, con base de
 * pruebas, que cuente las recargas reales (sin pruebas ni fragmentos/cajas Evo).
 *   TEST_DATABASE_URL=mysql://usuario:clave@localhost:3306/vanta_test npx vitest run tests/delivery-delay.test.ts
 */
import { afterAll, describe, expect, it, vi } from "vitest";

const cfg = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL ?? "";
  const safe = /\/[^/?]*test[^/?]*(\?|$)/i.test(url);
  if (safe) process.env.DATABASE_URL = url;
  return { enabled: safe };
});

import { DELAY_HOLD_MS, delayCopy, etaLabel, evaluateDelay } from "@/domain/delivery-delay";
import { DELIVERY_TIME } from "@/domain/delivery-time";
import { orderEmail, type OrderEmailData } from "@/server/email-templates";

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 12, 18, 0);

describe("retrasos: cuándo se prende el aviso", () => {
  it("un solo pedido algo lento no prende el aviso (puede ser un caso puntual); si ya lleva 15 min, sí", () => {
    expect(evaluateDelay({ now: T0, waitingSince: [T0 - 10 * MIN, T0 - 2 * MIN], recentSec: [20, 30] }).delay.active).toBe(false);
    expect(evaluateDelay({ now: T0, waitingSince: [T0 - 16 * MIN], recentSec: [] }).delay).toMatchObject({ active: true, slowCount: 1 });
  });
  it("dos recargas pagadas esperando más de 8 min lo prenden; sin entregas recientes no se inventa un tiempo", () => {
    const { delay } = evaluateDelay({ now: T0, waitingSince: [T0 - 9 * MIN, T0 - 12 * MIN], recentSec: [] });
    expect(delay).toMatchObject({ active: true, slowCount: 2, etaMin: null, since: T0 });
  });
  it("uno esperando mientras las entregas de la última hora tardan (mediana de 12 min): se prende y dice «unos 15 min»", () => {
    const { delay } = evaluateDelay({ now: T0, waitingSince: [T0 - 9 * MIN], recentSec: [11 * 60, 12 * 60, 13 * 60] });
    expect(delay).toMatchObject({ active: true, etaMin: 15 });
    // Con menos de 3 entregas no hay mediana confiable.
    expect(evaluateDelay({ now: T0, waitingSince: [T0 - 9 * MIN], recentSec: [12 * 60, 13 * 60] }).delay.active).toBe(false);
    // Nada esperando: ya no hay retraso, aunque la última hora haya sido lenta.
    expect(evaluateDelay({ now: T0, waitingSince: [], recentSec: [11 * 60, 12 * 60, 13 * 60] }).delay.active).toBe(false);
    // Entregas normales: apagado.
    expect(evaluateDelay({ now: T0, waitingSince: [T0 - MIN], recentSec: [15, 40, 70] }).delay.active).toBe(false);
  });
  it("cuando todo se normaliza sigue 10 min más y luego se apaga solo (no parpadea)", () => {
    const on = evaluateDelay({ now: T0, waitingSince: [T0 - 9 * MIN, T0 - 10 * MIN], recentSec: [] });
    const calm = { waitingSince: [], recentSec: [20, 25, 30] };
    const still = evaluateDelay({ now: T0 + 5 * MIN, ...calm }, on.state);
    expect(still.delay).toMatchObject({ active: true, since: T0 });
    const off = evaluateDelay({ now: T0 + DELAY_HOLD_MS + MIN, ...calm }, still.state);
    expect(off.delay.active).toBe(false);
    expect(off.state.activeSince).toBeNull();
    // Un episodio nuevo empieza con su propia fecha (el equipo recibe un aviso por episodio).
    const again = evaluateDelay({ now: T0 + 60 * MIN, waitingSince: [T0 + 50 * MIN, T0 + 51 * MIN], recentSec: [] }, off.state);
    expect(again.delay).toMatchObject({ active: true, since: T0 + 60 * MIN });
  });
});

describe("retrasos: lo que lee el cliente", () => {
  it("tiempo aproximado: mínimo 10 min, en pasos de 5, y «más de una hora» si se pasa", () => {
    expect(etaLabel(null)).toBeNull();
    expect(etaLabel(10)).toBe("unos 10 min");
    expect(etaLabel(35)).toBe("unos 35 min");
    expect(etaLabel(75)).toBe("puede pasar de una hora");
    expect(evaluateDelay({ now: T0, waitingSince: [T0 - 9 * MIN], recentSec: [9 * 60, 9 * 60, 9 * 60] }).delay.etaMin).toBe(10);
  });
  it("avisa sin asustar: fila en orden de llegada, pago seguro y devolución si no se entrega; nunca nombra al proveedor", () => {
    const c = delayCopy({ etaMin: 15 });
    expect(c.checkout).toContain("(ahora mismo, unos 15 min)");
    expect(c.checkout).toMatch(/orden de llegada/);
    expect(c.checkout).toMatch(/te devolvemos el dinero/);
    expect(c.processing).toMatch(/tu pago está seguro/);
    expect(delayCopy({ etaMin: null }).processing).not.toContain("(ahora mismo");
    for (const t of Object.values(c)) expect(t).not.toMatch(/central|recharge|proveedor/i);
  });
  it("el correo de pago confirmado lleva el aviso solo si hay retrasos", () => {
    const brand = { storeName: "VANTAGG", appUrl: "https://example.com", supportEmail: "", whatsapp: "" } as never;
    const base: OrderEmailData = { number: "VT-AB12", type: "TOPUP", item: "572 diamantes", total: "$ 17.000", playerId: "123456789", link: "https://example.com/pedido/VT-AB12?t=x", isTest: false };
    const note = delayCopy({ etaMin: 20 }).processing;
    expect(orderEmail(brand, "payment_confirmed", { ...base, delayNote: note }).html).toContain("unos 20 min");
    const normal = orderEmail(brand, "payment_confirmed", base).html;
    expect(normal).not.toContain("orden de llegada");
    expect(normal).toContain(DELIVERY_TIME.processing.slice(0, 40));
  });
});

describe.skipIf(!cfg.enabled)("retrasos con base de pruebas", async () => {
  const { db } = await import("@/lib/db");
  const { readDelayInput, refreshDeliveryDelay, getDeliveryDelay, resetDeliveryDelay } = await import("@/server/delivery-delay");
  const RUN = `dd${Date.now().toString(36)}`;
  // Un «ahora» lejos en el futuro: así no cuentan los pedidos de otras pruebas que corren a la vez.
  const NOW = Date.now() + 400 * 24 * 3600_000;
  let seq = 0;
  const order = (over: Record<string, unknown> = {}) => {
    const i = ++seq;
    return db.order.create({
      data: {
        id: `${RUN}_${i}`, number: `DD-${RUN}-${i}`.toUpperCase(), type: "TOPUP", status: "PROCESSING", idempotencyKey: `${RUN}-${i}`, trackingToken: `${RUN}-token-${i}`,
        customerEmail: "cliente@example.com", playerId: "123456789", itemSnapshot: { name: "572 diamantes", diamonds: 520, bonusDiamonds: 52 } as never, subtotal: 17000, total: 17000, currency: "COP",
        paymentProvider: "bold", expiresAt: new Date(NOW), paidAt: new Date(NOW - 10 * MIN),
        ...over,
      },
    });
  };

  afterAll(async () => {
    resetDeliveryDelay();
    await db.order.deleteMany({ where: { id: { startsWith: RUN } } });
    await db.$disconnect();
  });

  it("cuenta las recargas pagadas sin entregar y las entregas de la última hora; no las de prueba ni las Evo", async () => {
    await order();
    await order({ status: "PAID", paidAt: new Date(NOW - 12 * MIN) });
    await order({ isTest: true });
    await order({ itemSnapshot: { name: "100 Fragmentos de arma Evo", diamonds: 0, pass: "evo-frag-100" } });
    await order({ status: "DELIVERED", paidAt: new Date(NOW - 30 * MIN), deliveredAt: new Date(NOW - 18 * MIN) });
    await order({ status: "DELIVERED", paidAt: new Date(NOW - 5 * 3600_000), deliveredAt: new Date(NOW - 4 * 3600_000) }); // hace más de 1 h
    const input = await readDelayInput(NOW);
    expect(input.waitingSince.sort()).toEqual([NOW - 12 * MIN, NOW - 10 * MIN]);
    expect(input.recentSec).toEqual([12 * 60]);
  });

  it("con dos recargas trabadas el aviso se prende y queda guardado para las páginas por un minuto", async () => {
    resetDeliveryDelay();
    const d = await refreshDeliveryDelay(NOW);
    expect(d).toMatchObject({ active: true, slowCount: 2 });
    expect(await getDeliveryDelay(NOW + 30_000)).toEqual(d);
    // Se entregan: el aviso sigue 10 min y luego se apaga solo.
    await db.order.updateMany({ where: { id: { startsWith: RUN }, status: { in: ["PAID", "PROCESSING"] }, isTest: false }, data: { status: "DELIVERED", deliveredAt: new Date(NOW + MIN) } });
    expect((await refreshDeliveryDelay(NOW + 2 * MIN)).active).toBe(true);
    expect((await refreshDeliveryDelay(NOW + 12 * MIN)).active).toBe(false);
  });
});
