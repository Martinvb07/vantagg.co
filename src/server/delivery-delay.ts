import "server-only";
import { db } from "@/lib/db";
import { isTokenItem } from "@/domain/packs";
import { evaluateDelay, NO_DELAY, type DelayInput, type DelayState, type DeliveryDelay } from "@/domain/delivery-delay";

/**
 * Aviso de retrasos (ver src/domain/delivery-delay.ts): se calcula con los pedidos reales como mucho una vez por minuto.
 * El estado vive en globalThis porque Next carga este archivo por separado para las páginas y para el vigilante.
 * Si la consulta falla, no se muestra aviso (nunca se rompe una página por esto).
 */
const CACHE_MS = 60_000;
type Shared = { at: number; delay: DeliveryDelay; state: DelayState; pending: Promise<DeliveryDelay> | null };
const g = globalThis as { __vxDeliveryDelay?: Shared };
const shared: Shared = (g.__vxDeliveryDelay ??= { at: 0, delay: NO_DELAY, state: { activeSince: null, lastSeenAt: 0 }, pending: null });

const firstConfirm = { where: { type: "PAYMENT_CONFIRMED" }, orderBy: { createdAt: "asc" as const }, take: 1, select: { createdAt: true } };
const startOf = (o: { paidAt: Date | null; events: { createdAt: Date }[] }) => o.events[0]?.createdAt.getTime() ?? o.paidAt?.getTime() ?? null;

/** Recargas pagadas sin entregar (últimas 24 h) y las entregadas en la última hora; sin pruebas ni fragmentos/cajas Evo. */
export async function readDelayInput(now = Date.now()): Promise<DelayInput> {
  const [waiting, recent] = await Promise.all([
    db.order.findMany({
      where: { type: "TOPUP", isTest: false, status: { in: ["PAID", "PROCESSING"] }, paidAt: { gte: new Date(now - 24 * 3600_000) } },
      select: { itemSnapshot: true, paidAt: true, events: firstConfirm },
      take: 500,
    }),
    db.order.findMany({
      where: { type: "TOPUP", isTest: false, status: "DELIVERED", deliveredAt: { gte: new Date(now - 3600_000), lte: new Date(now) } },
      select: { itemSnapshot: true, paidAt: true, deliveredAt: true, events: firstConfirm },
      take: 500,
    }),
  ]);
  const waitingSince: number[] = [];
  for (const o of waiting) {
    const t = startOf(o);
    if (t != null && !isTokenItem(o.itemSnapshot)) waitingSince.push(t);
  }
  const recentSec: number[] = [];
  for (const o of recent) {
    const t = startOf(o);
    if (t != null && o.deliveredAt && !isTokenItem(o.itemSnapshot)) recentSec.push(Math.max(0, (o.deliveredAt.getTime() - t) / 1000));
  }
  return { now, waitingSince, recentSec };
}

/** Recalcula ya (el vigilante lo llama cada minuto). */
export async function refreshDeliveryDelay(now = Date.now()): Promise<DeliveryDelay> {
  try {
    const { delay, state } = evaluateDelay(await readDelayInput(now), shared.state);
    Object.assign(shared, { at: now, delay, state });
    return delay;
  } catch (e) {
    console.error("[retrasos] no se pudo calcular:", (e as Error).message);
    return NO_DELAY;
  }
}

/** Estado actual (como mucho de hace un minuto). */
export function getDeliveryDelay(now = Date.now()): Promise<DeliveryDelay> {
  if (shared.at && now >= shared.at && now - shared.at < CACHE_MS) return Promise.resolve(shared.delay);
  if (!shared.pending) shared.pending = refreshDeliveryDelay(now).finally(() => (shared.pending = null));
  return shared.pending;
}

/** Solo para pruebas: vuelve al estado inicial. */
export function resetDeliveryDelay() {
  Object.assign(shared, { at: 0, delay: NO_DELAY, state: { activeSince: null, lastSeenAt: 0 }, pending: null });
}
