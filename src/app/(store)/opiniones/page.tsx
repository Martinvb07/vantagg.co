import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft, ChevronRight, MessageSquareQuote } from "lucide-react";
import { Container } from "@/components/ui/primitives";
import { ReviewCard, ReviewSummaryCard } from "@/components/reviews/reviews-section";
import { REVIEW_MIN_TO_SHOW } from "@/domain/reviews";
import { getPublicReviews, getReviewSummary } from "@/server/reviews";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Opiniones de clientes",
  description: "Lo que opinan los jugadores que recargaron diamantes de Free Fire en la tienda: calificaciones de compras verificadas.",
  alternates: { canonical: "/opiniones" },
};

const PER_PAGE = 24;

export default async function ReviewsPage({ searchParams }: { searchParams: Promise<{ pagina?: string }> }) {
  const { pagina } = await searchParams;
  const page = Math.max(1, Math.min(500, Number.parseInt(pagina ?? "1", 10) || 1));
  const [summary, { items, total }] = await Promise.all([getReviewSummary(), getPublicReviews({ take: PER_PAGE, skip: (page - 1) * PER_PAGE })]);
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));
  const enough = summary.count >= REVIEW_MIN_TO_SHOW;

  return (
    <Container className="py-8 sm:py-10">
      <h1 className="text-[26px] font-extrabold tracking-tight sm:text-[32px]">Opiniones de clientes</h1>
      <p className="mt-1 max-w-2xl text-[14px] text-fg-muted">
        Cada opinión es de alguien que compró y recibió su pedido. Publicamos las buenas y las malas; solo revisamos los comentarios con enlaces, teléfonos o groserías.
      </p>

      <div className="mt-6 grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)] lg:items-start">
        {enough ? (
          <ReviewSummaryCard summary={summary} className="lg:sticky lg:top-24" />
        ) : (
          <div className="rounded-[18px] bg-ink-850 p-5 text-[13.5px] text-fg-muted ring-1 ring-white/[0.08]">
            Estamos reuniendo las primeras calificaciones. Cuando haya al menos {REVIEW_MIN_TO_SHOW}, aquí verás el promedio.
          </div>
        )}
        <div>
          {items.length === 0 ? (
            <div className="flex flex-col items-center rounded-[18px] bg-ink-850 px-6 py-12 text-center ring-1 ring-white/[0.08]">
              <MessageSquareQuote className="size-9 text-fg-subtle" />
              <p className="mt-3 font-semibold">Aún no hay comentarios publicados</p>
              <p className="mt-1 text-[13px] text-fg-muted">Después de recibir tu pedido puedes calificarlo desde el correo de entrega o la página del pedido.</p>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {items.map((r) => (
                <ReviewCard key={r.id} r={r} />
              ))}
            </div>
          )}
          {pages > 1 && (
            <nav aria-label="Páginas" className="mt-6 flex items-center justify-center gap-3 text-[13px]">
              {page > 1 ? (
                <Link href={page === 2 ? "/opiniones" : `/opiniones?pagina=${page - 1}`} className="inline-flex h-9 items-center gap-1 rounded-full bg-white/[0.05] px-3 ring-1 ring-white/[0.08] hover:bg-white/10">
                  <ChevronLeft className="size-4" /> Anteriores
                </Link>
              ) : null}
              <span className="text-fg-subtle">
                Página {page} de {pages}
              </span>
              {page < pages ? (
                <Link href={`/opiniones?pagina=${page + 1}`} className="inline-flex h-9 items-center gap-1 rounded-full bg-white/[0.05] px-3 ring-1 ring-white/[0.08] hover:bg-white/10">
                  Siguientes <ChevronRight className="size-4" />
                </Link>
              ) : null}
            </nav>
          )}
        </div>
      </div>
    </Container>
  );
}
