"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { CircleCheck, Pencil, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { submitReviewAction } from "@/app/actions/reviews";
import { publicName, REVIEW_COMMENT_MAX } from "@/domain/reviews";
import { Stars } from "./stars";

const WORDS = ["", "Muy mala", "Mala", "Regular", "Buena", "¡Excelente!"];

type Existing = { rating: number; comment: string | null; name: string; status: "PUBLISHED" | "PENDING" | "HIDDEN"; reply: string | null } | null;

/**
 * «¿Cómo te fue?» en la página del pedido entregado. Las estrellas del correo de entrega llegan aquí con
 * ?calificar=N (ya marcadas): el cliente solo confirma, y si quiere escribe un comentario.
 */
export function ReviewForm({ number, token, existing, suggestedName, preset, canEdit }: { number: string; token: string; existing: Existing; suggestedName: string | null; preset: number | null; canEdit: boolean }) {
  const [state, action, pending] = useActionState(submitReviewAction, null);
  // Abre el formulario si aún no calificó, o si llegó desde el correo con otras estrellas para cambiarla.
  const [editing, setEditing] = useState(canEdit && (!existing || (!!preset && preset !== existing.rating)));
  const [rating, setRating] = useState(preset ?? existing?.rating ?? 0);
  const [hover, setHover] = useState(0);
  const [comment, setComment] = useState(existing?.comment ?? "");
  const [showName, setShowName] = useState(existing ? existing.name !== "Jugador" : true);
  const [name, setName] = useState(existing && existing.name !== "Jugador" ? existing.name : publicName(suggestedName) === "Jugador" ? "" : publicName(suggestedName));
  const box = useRef<HTMLElement>(null);

  // Llegó desde las estrellas del correo: la tarjeta se muestra a la vista.
  useEffect(() => {
    if (preset && box.current) box.current.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [preset]);
  useEffect(() => {
    if (state?.ok) setEditing(false);
  }, [state]);

  const shown = state?.ok ? { rating, comment: comment.trim() || null, name: showName ? publicName(name) : "Jugador", status: state.status ?? "PUBLISHED", reply: existing?.reply ?? null } : existing;
  const active = hover || rating;

  return (
    <section ref={box} id="calificar" className="mt-4 scroll-mt-24 rounded-[18px] bg-ink-850 p-5 ring-1 ring-white/[0.08] sm:p-6" aria-labelledby="calificar-titulo">
      {!editing && shown ? (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="calificar-titulo" className="flex items-center gap-2 text-[15px] font-bold">
              <CircleCheck className="size-5 text-ok-400" /> Tu opinión
            </h2>
            {canEdit && (
              <button type="button" onClick={() => setEditing(true)} className="inline-flex items-center gap-1.5 text-[13px] font-medium text-fg-muted hover:text-fg">
                <Pencil className="size-3.5" /> Cambiar
              </button>
            )}
          </div>
          <Stars value={shown.rating} size="size-5" className="mt-3" />
          {shown.comment && <p className="mt-2 whitespace-pre-line text-[14px] leading-relaxed text-fg-muted">“{shown.comment}”</p>}
          <p className="mt-2 text-[12.5px] text-fg-subtle">
            {shown.comment
              ? shown.status === "PUBLISHED"
                ? `Se ve en la tienda como «${shown.name}».`
                : "Revisamos el comentario antes de publicarlo (no se publican enlaces, teléfonos, correos ni groserías). Tus estrellas ya cuentan en el promedio."
              : "Tus estrellas ya cuentan en el promedio de la tienda."}
          </p>
          {shown.reply && (
            <div className="mt-3 rounded-[12px] bg-white/[0.04] p-3 text-[13px] text-fg-muted ring-1 ring-white/[0.06]">
              <span className="font-semibold text-fg">Respuesta de la tienda: </span>
              {shown.reply}
            </div>
          )}
          {state?.ok && <p className="mt-3 text-[13px] text-ok-400">{state.message}</p>}
        </div>
      ) : (
        <form action={action}>
          <input type="hidden" name="number" value={number} />
          <input type="hidden" name="t" value={token} />
          <input type="hidden" name="rating" value={rating || ""} />
          <h2 id="calificar-titulo" className="text-[17px] font-bold">
            ¿Cómo te fue con tu compra?
          </h2>
          <p className="mt-1 text-[13.5px] text-fg-muted">Tu opinión ayuda a otros jugadores a comprar con confianza. Solo opinan quienes recibieron su pedido.</p>

          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
            <div role="radiogroup" aria-label="Calificación" className="flex items-center gap-1" onMouseLeave={() => setHover(0)}>
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  role="radio"
                  aria-checked={rating === n}
                  aria-label={`${n} ${n === 1 ? "estrella" : "estrellas"}: ${WORDS[n]}`}
                  onClick={() => setRating(n)}
                  onMouseEnter={() => setHover(n)}
                  onFocus={() => setHover(n)}
                  onBlur={() => setHover(0)}
                  className="grid size-11 place-items-center rounded-xl transition active:scale-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-volt-400"
                >
                  <Star className={cn("size-8 transition-colors", n <= active ? "text-amber-300" : "text-white/20")} fill="currentColor" strokeWidth={0} />
                </button>
              ))}
            </div>
            <span className="min-w-[90px] text-[14px] font-semibold text-amber-200" aria-live="polite">
              {WORDS[active]}
            </span>
          </div>

          <label className="mt-4 block">
            <span className="mb-1.5 block text-[13px] font-medium">
              Cuéntanos más <span className="font-normal text-fg-subtle">(opcional)</span>
            </span>
            <textarea
              name="comment"
              rows={3}
              maxLength={REVIEW_COMMENT_MAX}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              className="field resize-y"
              placeholder="Ej.: me llegaron los diamantes en segundos, pagué con Nequi."
            />
            <span className="mt-1 flex justify-between gap-3 text-[11.5px] text-fg-subtle">
              <span>Se publica en la tienda. No escribas tu ID, teléfono ni datos personales.</span>
              <span className="tabular-nums">
                {comment.length}/{REVIEW_COMMENT_MAX}
              </span>
            </span>
          </label>

          <div className="mt-3 flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 text-[13px] text-fg-muted">
              <input type="checkbox" name="showName" checked={showName} onChange={(e) => setShowName(e.target.checked)} className="size-4 accent-volt-400" />
              Mostrar mi primer nombre
            </label>
            {showName && <input name="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={20} placeholder="Tu nombre" aria-label="Nombre que se muestra" className="field h-9 w-40 py-1 text-[13px]" />}
            {!showName && <span className="text-[12.5px] text-fg-subtle">Se mostrará como «Jugador».</span>}
          </div>

          {state && !state.ok && (
            <Alert tone="danger" className="mt-4">
              {state.message}
            </Alert>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button type="submit" loading={pending} disabled={!rating}>
              {existing ? "Guardar cambios" : "Enviar mi opinión"}
            </Button>
            {existing && (
              <button type="button" onClick={() => setEditing(false)} className="text-[13px] font-medium text-fg-muted hover:text-fg">
                Cancelar
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
