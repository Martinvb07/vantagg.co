import "server-only";
import type { Prisma, ReviewStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { canReview, publicName, REVIEW_REPLY_MAX, screenComment, summarize, type ReviewSummary } from "@/domain/reviews";

/**
 * Opiniones de los clientes (reglas en src/domain/reviews.ts). Solo cuentan pedidos reales entregados: los de
 * prueba no pueden calificarse ni entran en el promedio.
 */

const REAL_ORDER: Prisma.ReviewWhereInput = { order: { isTest: false } };

export type SaveReviewResult = { ok: true; status: ReviewStatus } | { ok: false; error: string };

/** Guarda (o cambia) la calificación de un pedido. Quien llama ya comprobó que el pedido es de quien opina. */
export async function saveReview(orderId: string, input: { rating: number; comment?: string | null; name?: string | null }, now = new Date()): Promise<SaveReviewResult> {
  const order = await db.order.findUnique({ where: { id: orderId }, select: { status: true, isTest: true, deliveredAt: true, paymentProvider: true, review: { select: { status: true } } } });
  if (!order) return { ok: false, error: "Pedido no encontrado." };
  if (!canReview(order, now)) {
    return {
      ok: false,
      error: order.isTest
        ? "Los pedidos de prueba no se califican."
        : order.paymentProvider === "premio"
          ? "Los premios del Top 3 no se califican."
          : order.status !== "DELIVERED"
            ? "Podrás calificar cuando recibas tu pedido."
            : "El plazo para calificar este pedido ya pasó.",
    };
  }
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) return { ok: false, error: "Elige de 1 a 5 estrellas." };
  const { comment, flag } = screenComment(input.comment);
  // Un comentario que el equipo ocultó sigue oculto aunque el cliente lo cambie (no se puede saltar la revisión).
  const status: ReviewStatus = order.review?.status === "HIDDEN" && comment ? "HIDDEN" : flag ? "PENDING" : "PUBLISHED";
  const data = { rating: input.rating, comment, name: publicName(input.name), status, flag };
  await db.review.upsert({ where: { orderId }, create: { orderId, ...data }, update: data });
  return { ok: true, status };
}

/** Promedio y reparto de estrellas de todas las calificaciones reales (publicadas, en revisión u ocultas). */
export async function getReviewSummary(): Promise<ReviewSummary> {
  const groups = await db.review.groupBy({ by: ["rating"], where: REAL_ORDER, _count: { _all: true } });
  return summarize(groups.map((g) => ({ rating: g.rating, count: g._count._all })));
}

export type PublicReview = { id: string; rating: number; comment: string; name: string; product: string | null; at: string; reply: string | null };

/** Opiniones con comentario que se ven en la tienda, de la más nueva a la más vieja (buenas y malas). */
export async function getPublicReviews(opts: { take?: number; skip?: number } = {}): Promise<{ items: PublicReview[]; total: number }> {
  const where: Prisma.ReviewWhereInput = { ...REAL_ORDER, status: "PUBLISHED", comment: { not: null } };
  const [rows, total] = await Promise.all([
    db.review.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: opts.take ?? 12,
      skip: opts.skip ?? 0,
      select: { id: true, rating: true, comment: true, name: true, reply: true, createdAt: true, order: { select: { type: true, itemSnapshot: true } } },
    }),
    db.review.count({ where }),
  ]);
  return {
    total,
    items: rows.map((r) => ({
      id: r.id,
      rating: r.rating,
      comment: r.comment ?? "",
      name: r.name,
      product: productLabel(r.order.type, r.order.itemSnapshot),
      at: r.createdAt.toISOString(),
      reply: r.reply,
    })),
  };
}

/** Lo que compró quien opina («572 diamantes», «Tarjeta Semanal», «Cuenta de Free Fire»): prueba de compra real. */
function productLabel(type: string, snapshot: unknown): string | null {
  if (type === "ACCOUNT") return "Cuenta de Free Fire";
  const s = (snapshot ?? {}) as { name?: string; diamonds?: number; bonusDiamonds?: number };
  if (typeof s.diamonds === "number" && s.diamonds > 0) return `${(s.diamonds + (s.bonusDiamonds ?? 0)).toLocaleString("es-CO")} diamantes`;
  return s.name ? s.name.replace(/\s+Free\s*Fire\s*$/i, "").trim() || null : null;
}

// --- Panel → Opiniones --------------------------------------------------------------------------

export type ReviewFilter = "revisar" | "publicadas" | "ocultas" | "todas" | "bajas";

export function reviewFilterWhere(filter: ReviewFilter): Prisma.ReviewWhereInput {
  switch (filter) {
    case "revisar":
      return { status: "PENDING" };
    case "publicadas":
      return { status: "PUBLISHED" };
    case "ocultas":
      return { status: "HIDDEN" };
    case "bajas":
      return { rating: { lte: 3 } };
    default:
      return {};
  }
}

export type ModerateOp = "publish" | "hide" | "reply" | "delete_reply";

/** Publicar u ocultar el comentario, o responderlo. Nunca cambia las estrellas ni el texto del cliente. */
export async function moderateReview(id: string, op: ModerateOp, reply?: string | null, now = new Date()) {
  const review = await db.review.findUnique({ where: { id }, select: { id: true, comment: true } });
  if (!review) return { ok: false as const, error: "Opinión no encontrada." };
  if (op === "publish") {
    if (!review.comment) return { ok: false as const, error: "Esta opinión no tiene comentario." };
    await db.review.update({ where: { id }, data: { status: "PUBLISHED" } });
  } else if (op === "hide") {
    await db.review.update({ where: { id }, data: { status: "HIDDEN" } });
  } else if (op === "reply") {
    const text = (reply ?? "").replace(/[ \t]+/g, " ").trim().slice(0, REVIEW_REPLY_MAX);
    if (!text) return { ok: false as const, error: "Escribe la respuesta." };
    await db.review.update({ where: { id }, data: { reply: text, repliedAt: now } });
  } else if (op === "delete_reply") {
    await db.review.update({ where: { id }, data: { reply: null, repliedAt: null } });
  } else return { ok: false as const, error: "Operación no soportada." };
  return { ok: true as const };
}
