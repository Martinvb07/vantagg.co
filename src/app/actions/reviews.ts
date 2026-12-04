"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { rateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/request";
import { parseRating } from "@/domain/reviews";
import { getOrderForCustomer } from "@/server/order-view";
import { saveReview } from "@/server/reviews";

export type ReviewFormState = { ok: boolean; message: string; status?: "PUBLISHED" | "PENDING" | "HIDDEN" } | null;

/**
 * Calificar un pedido entregado (página del pedido). Solo puede hacerlo quien tiene el enlace del pedido (el token
 * de seguimiento del correo) o la sesión del dueño; el equipo no califica pedidos de clientes.
 */
export async function submitReviewAction(_: ReviewFormState, form: FormData): Promise<ReviewFormState> {
  const limit = rateLimit(`review:${await clientIp()}`, 12, 10 * 60_000);
  if (!limit.ok) return { ok: false, message: `Demasiados intentos. Espera ${limit.retryAfterSec} s e intenta de nuevo.` };

  const number = String(form.get("number") ?? "").trim().toUpperCase().slice(0, 40);
  const token = String(form.get("t") ?? "").trim().slice(0, 200) || undefined;
  const rating = parseRating(form.get("rating"));
  if (!rating) return { ok: false, message: "Elige de 1 a 5 estrellas." };

  const order = await getOrderForCustomer(number, token, await getCurrentUser());
  if (!order || order.viewerIsStaff) return { ok: false, message: "No encontramos tu pedido. Abre el enlace del correo de entrega e intenta de nuevo." };

  const showName = form.get("showName") === "on";
  const r = await saveReview(order.id, { rating, comment: String(form.get("comment") ?? ""), name: showName ? String(form.get("name") ?? "") : null });
  if (!r.ok) return { ok: false, message: r.error };

  revalidatePath("/");
  revalidatePath("/opiniones");
  return {
    ok: true,
    status: r.status,
    message: "¡Gracias por tu opinión!",
  };
}
