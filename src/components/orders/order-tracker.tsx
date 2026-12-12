import { Check, Clock } from "lucide-react";
import { HAPPY_PATH, timelineIndex, type OrderStatusValue } from "@/domain/order-status";
import { cn } from "@/lib/utils";

/** Nombre corto (celular) y largo (desde tablet) de cada paso. */
const STEPS: Record<string, { short: string; long: string }> = {
  PENDING_PAYMENT: { short: "Creado", long: "Pedido creado" },
  PAID: { short: "Pagado", long: "Pago confirmado" },
  PROCESSING: { short: "Entregando", long: "En procesamiento" },
  DELIVERED: { short: "Entregado", long: "Entregado" },
};

const LIVE: OrderStatusValue[] = ["PENDING_PAYMENT", "PAID", "PROCESSING"];

/** «1:01 a. m.» si fue hoy (hora de Colombia); si no, «11 dic.». */
function when(d: Date | null | undefined, now = new Date()): string | null {
  if (!d) return null;
  const day = (x: Date) => new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit" }).format(x);
  return day(d) === day(now)
    ? new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", hour: "numeric", minute: "2-digit" }).format(d)
    : new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "numeric", month: "short" }).format(d);
}

/**
 * Progreso del pedido: cuatro pasos unidos por una línea que se va llenando. El tramo en curso lleva una luz que avanza
 * (solo si el cliente no pidió reducir el movimiento). En celular, nombres cortos y la hora debajo; nunca se montan.
 * Demorado: el paso de la entrega queda en ámbar («Con demora»), igual que el aviso de arriba. Cancelado o reembolsado:
 * se ve apagado, marcando solo lo que sí pasó.
 */
export function OrderTimeline({ status, createdAt, paidAt, deliveredAt }: { status: OrderStatusValue; createdAt?: Date | null; paidAt?: Date | null; deliveredAt?: Date | null }) {
  const idx = timelineIndex(status);
  const off = idx < 0; // cancelado / reembolso
  const failed = status === "DELIVERY_FAILED";
  const live = LIVE.includes(status);
  const times = [when(createdAt), when(paidAt), null, when(deliveredAt)];
  // Pasos que sí pasaron en un pedido cancelado o reembolsado.
  const happened = [true, !!paidAt, !!paidAt, !!deliveredAt];
  const fill = status === "DELIVERED" ? 1 : off ? 0 : idx / 3;

  return (
    <div className={cn("relative", off && "opacity-60")}>
      {/* Línea de fondo, lo recorrido y la luz del tramo en curso (de centro a centro de los círculos) */}
      <div aria-hidden className="absolute inset-x-[12.5%] top-4 h-[3px] -translate-y-1/2 overflow-hidden rounded-full bg-white/[0.08] sm:top-[18px]">
        <div className={cn("h-full rounded-full transition-[width] duration-700", failed ? "bg-gradient-to-r from-volt-400 to-warn-400" : "bg-volt-400")} style={{ width: `${fill * 100}%` }} />
        {live && (
          <div className="absolute inset-y-0 overflow-hidden" style={{ left: `${fill * 100}%`, width: `${100 / 3}%` }}>
            <div className="h-full w-full bg-[linear-gradient(90deg,transparent,rgb(200_240_79/0.85),transparent)] bg-[length:45%_100%] bg-no-repeat motion-safe:animate-track-run motion-reduce:bg-[length:100%_100%] motion-reduce:opacity-30" />
          </div>
        )}
      </div>

      <ol className="relative grid grid-cols-4" aria-label="Progreso del pedido">
        {HAPPY_PATH.map((s, i) => {
          const done = off ? happened[i] : i < idx || (i === idx && status === "DELIVERED");
          const current = !off && i === idx && status !== "DELIVERED";
          const late = failed && i === idx;
          const label = late ? { short: "Demorada", long: "Con demora" } : STEPS[s];
          return (
            <li key={s} className="flex min-w-0 flex-col items-center text-center" aria-current={current ? "step" : undefined}>
              <span
                className={cn(
                  "relative grid size-8 place-items-center rounded-full text-[12px] font-bold sm:size-9",
                  done && "bg-volt-400 text-volt-ink shadow-[0_0_0_4px_var(--color-ink-850)]",
                  current && !late && "bg-ink-850 text-volt-300 ring-2 ring-volt-400 shadow-[0_0_0_4px_var(--color-ink-850),0_0_18px_rgb(200_240_79/0.35)]",
                  late && "bg-warn-400 text-ink-900 shadow-[0_0_0_4px_var(--color-ink-850),0_0_18px_rgb(244_184_74/0.35)]",
                  !done && !current && "bg-ink-800 text-fg-subtle ring-1 ring-white/12 shadow-[0_0_0_4px_var(--color-ink-850)]",
                )}
              >
                {current && !late && <span aria-hidden className="absolute inset-0 rounded-full ring-2 ring-volt-400/60 motion-safe:animate-ping [animation-duration:2s]" />}
                {done ? <Check className="size-4" strokeWidth={3.2} /> : late ? <Clock className="size-4" strokeWidth={2.6} /> : current ? <span className="size-2.5 rounded-full bg-volt-400" /> : i + 1}
              </span>
              <span className={cn("mt-2 w-full px-0.5 text-[12px] font-semibold leading-tight sm:text-[13px]", late ? "text-warn-400" : current ? "text-volt-300" : done ? "text-fg" : "text-fg-subtle")}>
                <span className="sm:hidden">{label.short}</span>
                <span className="max-sm:hidden">{label.long}</span>
                <span className="sr-only">{done ? " (listo)" : current ? " (en curso)" : " (pendiente)"}</span>
              </span>
              {times[i] && (done || current) && <span className="mt-0.5 text-[11px] tabular-nums text-fg-subtle">{times[i]}</span>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
