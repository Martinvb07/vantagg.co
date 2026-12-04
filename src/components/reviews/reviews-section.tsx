import Link from "next/link";
import { BadgeCheck, ChevronRight, Store } from "lucide-react";
import { formatAverage, type ReviewSummary } from "@/domain/reviews";
import type { PublicReview } from "@/server/reviews";
import { cn } from "@/lib/utils";
import { Stars } from "./stars";

const dateFmt = new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "short", year: "numeric", timeZone: "America/Bogota" });
const num = new Intl.NumberFormat("es-CO");

/** Promedio real de todas las calificaciones y cuántas hay de cada estrella. */
export function ReviewSummaryCard({ summary, className }: { summary: ReviewSummary; className?: string }) {
  const max = Math.max(1, ...summary.stars);
  return (
    <div className={cn("rounded-[18px] bg-ink-850 p-5 ring-1 ring-white/[0.08]", className)}>
      <div className="flex items-end gap-3">
        <span className="font-display text-[44px] font-black leading-none tabular-nums">{formatAverage(summary.average)}</span>
        <span className="pb-1">
          <Stars value={summary.average} size="size-[18px]" />
          <span className="mt-1 block text-[12.5px] text-fg-muted">
            {num.format(summary.count)} {summary.count === 1 ? "calificación" : "calificaciones"}
          </span>
        </span>
      </div>
      <ul className="mt-4 space-y-1.5" aria-label="Calificaciones por estrellas">
        {summary.stars.map((n, i) => (
          <li key={i} className="flex items-center gap-2 text-[12px] text-fg-muted">
            <span className="w-3 tabular-nums">{5 - i}</span>
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.07]">
              <span className="block h-full rounded-full bg-amber-300" style={{ width: `${Math.round((n / max) * 100)}%` }} />
            </span>
            <span className="w-8 text-right tabular-nums text-fg-subtle">{num.format(n)}</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 flex items-start gap-1.5 text-[11.5px] leading-snug text-fg-subtle">
        <BadgeCheck className="mt-px size-3.5 shrink-0 text-volt-300" />
        Solo califican clientes que recibieron su pedido. El promedio incluye todas las calificaciones.
      </p>
    </div>
  );
}

export function ReviewCard({ r, className }: { r: PublicReview; className?: string }) {
  return (
    <article className={cn("flex flex-col rounded-[18px] bg-ink-850 p-5 ring-1 ring-white/[0.08]", className)}>
      <Stars value={r.rating} />
      <p className="mt-3 line-clamp-6 flex-1 whitespace-pre-line break-words text-[14px] leading-relaxed text-fg">“{r.comment}”</p>
      <footer className="mt-4 border-t border-white/[0.06] pt-3">
        <p className="text-[13px] font-semibold">{r.name}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-fg-subtle">
          <span className="inline-flex items-center gap-1 text-volt-300/90">
            <BadgeCheck className="size-3.5" /> Compra verificada
          </span>
          {r.product && <span>· {r.product}</span>}
          <span>· {dateFmt.format(new Date(r.at))}</span>
        </p>
      </footer>
      {r.reply && (
        <div className="mt-3 rounded-[12px] bg-white/[0.04] p-3 text-[12.5px] leading-relaxed text-fg-muted ring-1 ring-white/[0.06]">
          <span className="mb-0.5 flex items-center gap-1.5 font-semibold text-fg">
            <Store className="size-3.5 text-volt-300" /> Respuesta de la tienda
          </span>
          {r.reply}
        </div>
      )}
    </article>
  );
}

/** Inicio: «Lo que dicen los jugadores». Solo sale cuando ya hay suficientes calificaciones (REVIEW_MIN_TO_SHOW). */
export function ReviewsSection({ summary, reviews }: { summary: ReviewSummary; reviews: PublicReview[] }) {
  return (
    <section id="opiniones" className="scroll-mt-24" aria-labelledby="opiniones-titulo">
      <div className="mb-4 flex items-end justify-between gap-4 sm:mb-5">
        <div>
          <h2 id="opiniones-titulo" className="xmas-title text-[20px] font-extrabold leading-tight tracking-tight sm:text-[26px]">
            Lo que dicen los jugadores
          </h2>
          <p className="mt-0.5 text-[13px] text-fg-subtle">Opiniones de compras verificadas</p>
        </div>
        {reviews.length > 0 && (
          <Link href="/opiniones" className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full bg-white/[0.05] pl-3.5 pr-2.5 text-[13px] font-medium text-fg-muted ring-1 ring-white/[0.08] hover:bg-white/10 hover:text-fg">
            Ver todas <ChevronRight className="size-4" />
          </Link>
        )}
      </div>
      <div className="grid gap-3 lg:grid-cols-[260px_minmax(0,1fr)] lg:gap-4">
        <ReviewSummaryCard summary={summary} />
        {reviews.length > 0 && (
          // Celular: tarjetas deslizables; escritorio: rejilla de 3.
          <div className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-1 [scrollbar-width:none] lg:mx-0 lg:grid lg:grid-cols-3 lg:gap-4 lg:overflow-visible lg:px-0 lg:pb-0">
            {reviews.slice(0, 6).map((r, i) => (
              <ReviewCard key={r.id} r={r} className={cn("w-[82%] shrink-0 snap-start min-[480px]:w-[300px] lg:w-auto", i >= 3 && "lg:hidden")} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
