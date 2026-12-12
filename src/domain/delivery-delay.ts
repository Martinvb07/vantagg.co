/**
 * Aviso de retrasos en las entregas: la tienda lo prende y lo apaga sola con sus propios datos, sin que nadie tenga que
 * acordarse. La idea es avisar sin asustar: el cliente sabe que hoy va más lento y cuánto, y que su pago está seguro,
 * así no deja de comprar por una demora momentánea ni se lleva una sorpresa después de pagar.
 *
 * Cuenta solo diamantes, tarjetas y pases (los fragmentos y cajas Evo tienen su propio plazo de 24 h y no cuentan).
 * Un solo pedido algo lento no prende el aviso (puede ser un caso puntual): hacen falta dos, o uno que ya lleve 15 min.
 * Sin nada esperando no hay retraso «ahora», aunque las entregas de la última hora hayan sido lentas.
 */
export const DELAY_SLOW_MS = 8 * 60_000; // un pedido pagado que lleva más que esto sin entregarse está «lento»
export const DELAY_MIN_SLOW = 2; // pedidos lentos esperando para prender el aviso
export const DELAY_LONE_MS = 15 * 60_000; // o uno solo que ya lleve esto esperando
export const DELAY_MIN_SAMPLES = 3; // entregas de la última hora para usar su mediana
export const DELAY_HOLD_MS = 10 * 60_000; // el aviso sigue 10 min después de que todo se normaliza (no parpadea)

export type DelayInput = {
  now: number;
  /** Cuándo se confirmó el pago de cada recarga pagada que aún no se entrega (ms). */
  waitingSince: number[];
  /** Segundos entre el pago y la entrega de las recargas entregadas en la última hora. */
  recentSec: number[];
};

export type DelayState = { activeSince: number | null; lastSeenAt: number };

export type DeliveryDelay = {
  active: boolean;
  /** Minutos aproximados que está tardando una entrega ahora (null si no hay datos suficientes para decirlo). */
  etaMin: number | null;
  slowCount: number;
  since: number | null;
};

export const NO_DELAY: DeliveryDelay = { active: false, etaMin: null, slowCount: 0, since: null };

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * ¿Hay retrasos ahora? Sí si hay al menos 2 recargas pagadas esperando más de 8 min, o una esperando más de 15 min, o
 * una esperando más de 8 min mientras la mediana de las entregas de la última hora (con al menos 3) también pasa de 8 min.
 * Una vez prendido, sigue 10 min más después de normalizarse.
 * El tiempo que se le dice al cliente sale de las entregas reales de la última hora; si no hay suficientes (p. ej. nada
 * se está entregando), no se inventa un número.
 */
export function evaluateDelay(input: DelayInput, prev: DelayState = { activeSince: null, lastSeenAt: 0 }): { delay: DeliveryDelay; state: DelayState } {
  const ages = input.waitingSince.map((t) => input.now - t);
  const slowCount = ages.filter((a) => a >= DELAY_SLOW_MS).length;
  const recentMedianSec = input.recentSec.length >= DELAY_MIN_SAMPLES ? median(input.recentSec) : null;
  const recentSlow = recentMedianSec != null && recentMedianSec * 1000 >= DELAY_SLOW_MS;
  const now = slowCount >= DELAY_MIN_SLOW || ages.some((a) => a >= DELAY_LONE_MS) || (slowCount >= 1 && recentSlow);
  const lastSeenAt = now ? input.now : prev.lastSeenAt;
  const active = now || (prev.activeSince != null && input.now - prev.lastSeenAt < DELAY_HOLD_MS);
  const activeSince = active ? (prev.activeSince ?? input.now) : null;
  const etaMin = active && recentMedianSec != null ? Math.max(10, Math.ceil(recentMedianSec / 60 / 5) * 5) : null;
  return { delay: { active, etaMin, slowCount, since: activeSince }, state: { activeSince, lastSeenAt } };
}

/** «unos 15 min», «más de una hora» o nada. */
export function etaLabel(etaMin: number | null): string | null {
  if (etaMin == null) return null;
  return etaMin > 60 ? "puede pasar de una hora" : `unos ${etaMin} min`;
}

/** Textos del aviso (iguales en el pago, el pedido y el correo). Sin nombrar al proveedor. */
export function delayCopy(d: Pick<DeliveryDelay, "etaMin">) {
  const eta = etaLabel(d.etaMin);
  const now = eta ? ` (ahora mismo, ${eta})` : "";
  return {
    title: "Entregas un poco más lentas de lo normal",
    /** Antes de pagar. */
    checkout: `En este momento las entregas están tardando más de lo normal${now}. Tu pedido queda en fila y se va entregando en orden de llegada: te avisamos por correo apenas llegue. Tu pago está seguro; si no se puede entregar, te devolvemos el dinero.`,
    /** Pagado, esperando la entrega (página del pedido y correo de pago confirmado). */
    processing: `En este momento hay algunos retrasos en las entregas y los pedidos se van entregando en orden de llegada${now}. No tienes que hacer nada: tu pago está seguro y te avisamos por correo apenas llegue.`,
  };
}
