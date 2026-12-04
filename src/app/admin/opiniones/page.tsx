import Link from "next/link";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/admin/action-form";
import { PageHeader } from "@/components/admin/ui";
import { Badge } from "@/components/ui/primitives";
import { Stars } from "@/components/reviews/stars";
import { ReviewSummaryCard } from "@/components/reviews/reviews-section";
import { requireStaff } from "@/lib/auth";
import { db } from "@/lib/db";
import { formatDate } from "@/lib/money";
import { cn } from "@/lib/utils";
import { reviewAction } from "@/app/actions/admin";
import { FLAG_LABEL, REVIEW_MIN_TO_SHOW, REVIEW_REPLY_MAX, type ReviewFlag } from "@/domain/reviews";
import { getReviewSummary, reviewFilterWhere, type ReviewFilter } from "@/server/reviews";

export const dynamic = "force-dynamic";
export const metadata = { title: "Opiniones" };

const TABS: { k: ReviewFilter; l: string }[] = [
  { k: "revisar", l: "Por revisar" },
  { k: "todas", l: "Todas" },
  { k: "bajas", l: "3 estrellas o menos" },
  { k: "publicadas", l: "Publicadas" },
  { k: "ocultas", l: "Ocultas" },
];

const STATUS = {
  PUBLISHED: { l: "Publicada", t: "success" },
  PENDING: { l: "Por revisar", t: "warning" },
  HIDDEN: { l: "Oculta", t: "neutral" },
} as const;

export default async function ReviewsAdmin({ searchParams }: { searchParams: Promise<{ f?: string }> }) {
  await requireStaff();
  const sp = await searchParams;
  const [pending, summary] = await Promise.all([db.review.count({ where: { status: "PENDING" } }), getReviewSummary()]);
  const filter: ReviewFilter = TABS.some((t) => t.k === sp.f) ? (sp.f as ReviewFilter) : pending > 0 ? "revisar" : "todas";
  const reviews = await db.review.findMany({
    where: reviewFilterWhere(filter),
    orderBy: { createdAt: "desc" },
    take: 200,
    include: { order: { select: { id: true, number: true, isTest: true, itemSnapshot: true, customerEmail: true } } },
  });

  return (
    <>
      <PageHeader
        title="Opiniones"
        description={
          <>
            Calificaciones de clientes que recibieron su pedido. Los comentarios se publican solos, salvo los que traen enlaces, teléfonos, correos o groserías: esos
            esperan aquí. Ocultar quita el comentario de la tienda, pero las estrellas siguen contando en el promedio para que sea el real. El promedio sale en el
            inicio desde {REVIEW_MIN_TO_SHOW} calificaciones.
          </>
        }
      />

      <div className="grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)] lg:items-start">
        {summary.count > 0 ? <ReviewSummaryCard summary={summary} /> : <p className="text-[13px] text-fg-muted">Todavía no hay calificaciones.</p>}

        <div>
          <nav className="mb-4 flex flex-wrap gap-1 rounded-[18px] bg-white/[0.04] p-1 ring-1 ring-white/[0.06] sm:w-fit sm:rounded-full" aria-label="Filtro">
            {TABS.map((t) => (
              <Link key={t.k} href={`/admin/opiniones?f=${t.k}`} className={cn("inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium", filter === t.k ? "bg-white/[0.09] text-fg" : "text-fg-muted hover:text-fg")}>
                {t.l}
                {t.k === "revisar" && pending > 0 && <span className="rounded-full bg-warn-400/15 px-1.5 text-[11px] font-semibold text-warn-400">{pending}</span>}
              </Link>
            ))}
          </nav>

          {reviews.length === 0 ? (
            <p className="text-sm text-fg-muted">{filter === "revisar" ? "No hay comentarios por revisar." : "No hay opiniones en este filtro."}</p>
          ) : (
            <ul className="space-y-3">
              {reviews.map((r) => {
                const snap = (r.order.itemSnapshot ?? {}) as { name?: string };
                return (
                  <li key={r.id} className="rounded-[12px] border border-white/[0.07] bg-ink-850 p-4">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px]">
                      <Stars value={r.rating} />
                      <Badge tone={STATUS[r.status].t}>{STATUS[r.status].l}</Badge>
                      {r.flag && r.status !== "PUBLISHED" && <span className="text-[12px] text-warn-400">{FLAG_LABEL[r.flag as ReviewFlag] ?? r.flag}</span>}
                      {r.order.isTest && <Badge tone="neutral">Prueba</Badge>}
                      <span className="ml-auto text-fg-subtle">
                        <Link href={`/admin/pedidos/${r.order.id}`} className="font-mono hover:text-volt-300">
                          {r.order.number}
                        </Link>{" "}
                        · {formatDate(r.createdAt)}
                      </span>
                    </div>
                    <p className="mt-1 text-[12px] text-fg-subtle">
                      {r.name} · {snap.name ?? "Producto"} · {r.order.customerEmail}
                    </p>
                    {r.comment ? <p className="mt-3 whitespace-pre-line break-words text-[13.5px] text-fg">“{r.comment}”</p> : <p className="mt-3 text-[12.5px] text-fg-subtle">Solo estrellas, sin comentario.</p>}
                    {r.reply && (
                      <div className="mt-3 rounded-[10px] bg-white/[0.04] p-3 text-[12.5px] text-fg-muted ring-1 ring-white/[0.06]">
                        <span className="font-semibold text-fg">Respuesta de la tienda: </span>
                        {r.reply}
                      </div>
                    )}

                    <div className="mt-4 flex flex-wrap items-start gap-2 border-t border-white/[0.06] pt-4">
                      {r.comment && r.status !== "PUBLISHED" && (
                        <ActionForm action={reviewAction}>
                          <input type="hidden" name="id" value={r.id} />
                          <input type="hidden" name="op" value="publish" />
                          <SubmitButton size="sm">Publicar comentario</SubmitButton>
                        </ActionForm>
                      )}
                      {r.comment && r.status !== "HIDDEN" && (
                        <ActionForm action={reviewAction}>
                          <input type="hidden" name="id" value={r.id} />
                          <input type="hidden" name="op" value="hide" />
                          <ConfirmSubmit variant="secondary" confirmText="¿Ocultar el comentario?">
                            Ocultar comentario
                          </ConfirmSubmit>
                        </ActionForm>
                      )}
                      {r.reply && (
                        <ActionForm action={reviewAction}>
                          <input type="hidden" name="id" value={r.id} />
                          <input type="hidden" name="op" value="delete_reply" />
                          <ConfirmSubmit variant="secondary" confirmText="¿Quitar la respuesta?">
                            Quitar respuesta
                          </ConfirmSubmit>
                        </ActionForm>
                      )}
                      <ActionForm action={reviewAction} className="flex min-w-[260px] flex-1 flex-wrap items-start gap-2">
                        <input type="hidden" name="id" value={r.id} />
                        <input type="hidden" name="op" value="reply" />
                        <textarea name="reply" rows={1} maxLength={REVIEW_REPLY_MAX} defaultValue={r.reply ?? ""} placeholder="Responder en público…" className="field min-h-8 flex-1 resize-y py-1.5 text-[13px]" />
                        <SubmitButton size="sm" variant="secondary">
                          {r.reply ? "Cambiar respuesta" : "Responder"}
                        </SubmitButton>
                      </ActionForm>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </>
  );
}
