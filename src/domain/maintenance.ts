export const MAINTENANCE_DEFAULT_MESSAGE = "Estamos en mantenimiento. Las compras están pausadas por un momento; vuelve pronto.";

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/**
 * Fin del mantenimiento con fecha (ajuste maintenanceUntil, lo pone el flujo «Modo mantenimiento»): «2026-12-02» =
 * ese día a las 12:00 a. m., hora de Colombia (UTC−5). Vacío o inválido: sin fecha (hasta apagarlo a mano).
 */
export function maintenanceEnd(until?: string | null): Date | null {
  const ymd = until?.trim() ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const end = new Date(`${ymd}T05:00:00Z`);
  return Number.isNaN(end.getTime()) || end.toISOString().slice(0, 10) !== ymd ? null : end;
}

/**
 * Modo mantenimiento (Panel → Ajustes): devuelve el aviso para los clientes, o null si la tienda vende con normalidad.
 * Mientras está activo no se crean pedidos ni se reabren pagos; lo que ya se pagó se sigue procesando y entregando.
 * Con fecha de fin, desde ese día la tienda vuelve a vender sola (y el mantenimiento periódico apaga el ajuste).
 */
export function maintenanceNotice(s: { maintenanceMode?: string; maintenanceMessage?: string; maintenanceUntil?: string }, now = new Date()): string | null {
  if (s.maintenanceMode !== "true") return null;
  const end = maintenanceEnd(s.maintenanceUntil);
  if (end && now >= end) return null;
  const own = s.maintenanceMessage?.trim().slice(0, 240);
  if (own) return own;
  if (!end) return MAINTENANCE_DEFAULT_MESSAGE;
  const day = `${end.getUTCDate()} de ${MONTHS[end.getUTCMonth()]}`;
  return `Estamos en mantenimiento hasta el ${day}. Las compras están pausadas; ese día volvemos a vender con normalidad.`;
}
