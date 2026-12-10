import "server-only";
import { deliverPaidWithoutDelivery, expireStaleOrders, pollCancelledPayments, pollPendingDeliveries, pollPendingPayments, retryStuckDeliveries, retryWaitingTokenDeliveries, sendPaymentReminders } from "./orders";
import { activeTopUpProvider } from "./integrations/topup";
import { ensureFreshCatalog } from "./supplier";
import { runEmailAutomations } from "./marketing";
import { purgeCancelledOrders } from "./retention";
import { ensureFxHistory, ensureFxRates } from "./fx";
import { backfillDeliveryCosts } from "./supplier-costs";
import { getSettings, saveSettings } from "./settings";
import { notifyRankingClosed } from "./ranking";
import { christmasOver } from "@/domain/season";
import { maintenanceEnd } from "@/domain/maintenance";
import { audit } from "@/lib/audit";
import { db } from "@/lib/db";

/**
 * Mantenimiento periódico (lo llama la tarea programada cada 2 min y, si esa tarea se detiene, el vigilante de la
 * propia tienda):
 *  - consulta a la pasarela los pagos pendientes recientes (por si el aviso no llega) y, cada 20 min, los pedidos
 *    vencidos en las últimas 12 h (por si el cliente pagó tarde); luego cancela los pedidos sin pago vencidos,
 *  - consulta al proveedor las entregas pendientes y reintenta las detenidas (misma referencia: no cobra dos veces),
 *  - actualiza el catálogo del proveedor, los correos automáticos, las tasas de cambio y borra cancelados viejos.
 * Una sola corrida a la vez: si llega otra mientras corre, comparte su resultado.
 */
export type MaintenanceResult = Awaited<ReturnType<typeof run>>;

type MaintenanceState = { running: Promise<MaintenanceResult> | null; startedAt: number; lastRunAt: number; lastCronAt: number; cronMarkAt: number };

/**
 * Estado compartido por todo el proceso. Next carga este archivo dos veces en producción: una para la ruta que llama
 * la tarea programada (/api/cron/maintenance) y otra para el vigilante (arranca desde instrumentation). Con variables
 * del módulo cada copia tenía las suyas: el vigilante nunca veía las llamadas del cron, creía que estaba detenido,
 * avisaba al equipo cada hora (falsa alarma) y corría un mantenimiento extra en paralelo.
 */
const shared = globalThis as { __vxMaintenance?: MaintenanceState };
const state: MaintenanceState = (shared.__vxMaintenance ??= { running: null, startedAt: Date.now(), lastRunAt: 0, lastCronAt: 0, cronMarkAt: 0 });

/** Ajuste donde queda la última llamada de la tarea programada (respaldo por si el estado en memoria no se comparte). */
export const CRON_MARK_KEY = "maintenanceCronAt";

/** Cuándo corrió por última vez (cualquiera) y cuándo la llamó la tarea programada (0 = aún no desde que arrancó). */
export function maintenanceStatus() {
  return { startedAt: state.startedAt, lastRunAt: state.lastRunAt, lastCronAt: state.lastCronAt };
}

/** Última llamada de la tarea programada según la base (0 si no hay). */
export async function lastCronCallAt(): Promise<number> {
  const row = await db.setting.findUnique({ where: { key: CRON_MARK_KEY } }).catch(() => null);
  return Number(row?.value) || 0;
}

export function runMaintenance(source: "cron" | "vigilante"): Promise<MaintenanceResult> {
  if (source === "cron") {
    const now = Date.now();
    state.lastCronAt = now;
    // Una marca en la base como mucho cada minuto (la tarea llama cada 2 min).
    if (now - state.cronMarkAt >= 60_000) {
      state.cronMarkAt = now;
      void db.setting.upsert({ where: { key: CRON_MARK_KEY }, create: { key: CRON_MARK_KEY, value: String(now) }, update: { value: String(now) } }).catch(() => {});
    }
  }
  if (!state.running) {
    state.running = run().finally(() => {
      state.lastRunAt = Date.now();
      state.running = null;
    });
  }
  return state.running;
}

/** Apaga la decoración navideña cuando ya terminó la temporada (desde el 1 de enero). Una sola vez: queda en «Normal». */
export async function endChristmasIfOver(now = new Date()): Promise<boolean> {
  if ((await getSettings()).seasonTheme !== "navidad" || !christmasOver(now)) return false;
  await saveSettings({ seasonTheme: "" });
  await audit({ actorId: null, action: "settings.season_ended", entity: "Setting", data: { seasonTheme: "navidad → normal" } });
  return true;
}

/**
 * Mantenimiento con fecha de fin: ese día la tienda vuelve a vender sola (el aviso ya no sale desde esa hora; aquí se
 * apaga el ajuste y queda en la auditoría). Si lo apagaron a mano antes, solo se borra la fecha.
 */
export async function endMaintenanceIfOver(now = new Date()): Promise<boolean> {
  const s = await getSettings();
  if (!s.maintenanceUntil) return false;
  const end = maintenanceEnd(s.maintenanceUntil);
  if (s.maintenanceMode !== "true" || !end) {
    await saveSettings({ maintenanceUntil: "" });
    return false;
  }
  if (now < end) return false;
  await saveSettings({ maintenanceMode: "false", maintenanceUntil: "" });
  await audit({ actorId: null, action: "settings.maintenance_ended", entity: "Setting", data: { maintenanceUntil: s.maintenanceUntil } });
  return true;
}

async function run() {
  const supplier = !!activeTopUpProvider()?.wholesale;
  // Primero se confirman los pagos que la pasarela ya aprobó; luego se vencen los que siguen sin pagar.
  const paymentsConfirmed = await pollPendingPayments().catch(() => 0);
  // Recargas pagadas cuya entrega no arrancó (reinicio o falla justo después del pago): se envían ahora.
  const paidResumed = await deliverPaidWithoutDelivery().catch(() => 0);
  const [expired, remindersSent, deliveries, retried, catalogSynced] = await Promise.all([
    expireStaleOrders(),
    sendPaymentReminders().catch(() => 0),
    pollPendingDeliveries(),
    // Diamantes y pases con error, y fragmentos/cajas Evo que siguen dentro de su plazo de 24 h (sin avisos).
    retryStuckDeliveries().then(async (n) => n + (await retryWaitingTokenDeliveries().catch(() => 0))),
    supplier ? ensureFreshCatalog() : Promise.resolve(false),
  ]);
  // Pagos que llegaron después de vencer el pedido (los avisos de la pasarela pueden no llegar): cada 20 min.
  const latePayments = await pollCancelledPayments().catch(() => 0);
  // Correos automáticos (comprar de nuevo y ofertas a quien las aceptó): después de vencer pedidos, con su propio límite de frecuencia.
  const emails = await runEmailAutomations().catch((e) => {
    console.error("[correos] fallaron los correos automáticos:", (e as Error).message);
    return null;
  });
  // Tasas de cambio del día para los precios en otros países (cada 12 h).
  await ensureFxRates().catch(() => false);
  // Contabilidad: tasa de los días pasados (TRM) y costo real de entregas que aún no lo tienen.
  const fxHistory = await ensureFxHistory().catch(() => 0);
  const realCosts = await backfillDeliveryCosts().catch(() => ({ checked: 0, found: 0 }));
  // Pedidos cancelados sin pago: se borran 12 h después de cancelarse, ya enviado el correo «comprar de nuevo»; queda el cliente.
  const purged = (await getSettings()).purgeCancelled === "true" ? await purgeCancelledOrders().then((r) => r.deleted).catch((e) => {
    console.error("[pedidos] no se pudieron borrar los cancelados:", (e as Error).message);
    return 0;
  }) : 0;
  // Top 3 del mes: al cerrar la temporada, un aviso al equipo para entregar los premios (una vez por mes).
  const rankingClosed = await notifyRankingClosed().catch(() => false);
  // Navidad: el 1 de enero la tienda vuelve sola al diseño normal (Ajustes → Temporada queda en «Normal»).
  const seasonEnded = await endChristmasIfOver().catch(() => false);
  // Mantenimiento con fecha: el día indicado la tienda vuelve a vender sola.
  const maintenanceEnded = await endMaintenanceIfOver().catch(() => false);
  return { ok: true as const, seasonEnded, maintenanceEnded, paidResumed, fxHistory, realCosts, rankingClosed, expired, paymentsConfirmed, latePayments, remindersSent, deliveriesUpdated: deliveries, deliveriesRetried: retried, catalogSynced, emails: emails && { recovery: emails.recovery, firstPurchase: emails.firstPurchase, winback: emails.winback }, cancelledPurged: purged };
}
