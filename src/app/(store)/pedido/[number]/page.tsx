import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CircleCheck, Clock, CreditCard, Loader, MessageCircle, RotateCcw, XCircle } from "lucide-react";
import { PackCover } from "@/components/brand/covers";
import { isTokenKind, PASS_INFO, passKindOf } from "@/domain/packs";
import { AccountPlaceholder } from "@/components/brand/illustrations";
import { CopyButton } from "@/components/orders/copy-button";
import { AutoRefresh, ResumePayment } from "@/components/orders/order-live";
import { OrderTimeline } from "@/components/orders/order-tracker";
import { Alert, Container, DemoBadge } from "@/components/ui/primitives";
import { ORDER_STATUS_META, type OrderStatusValue } from "@/domain/order-status";
import { getCurrentUser } from "@/lib/auth";
import { formatCharge, formatDate, formatMoney, formatNumber } from "@/lib/money";
import { cn, whatsappLink } from "@/lib/utils";
import { getOrderForCustomer } from "@/server/order-view";
import { checkPendingPayment, refreshDeliveryIfStale } from "@/server/orders";
import { getSettings } from "@/server/settings";
import { DELIVERY_TIME, TOKEN_DELIVERY_TIME } from "@/domain/delivery-time";
import { googleTagConfig } from "@/domain/google-tag";
import { parseMetaPixelId } from "@/domain/meta-pixel";
import { PurchaseTracker } from "@/components/analytics/purchase-tracker";
import { chatState, listMessages, markRead } from "@/server/chat";
import { OrderChat } from "@/components/orders/order-chat";
import { rankingStandingForOrder } from "@/server/ranking";
import { TopStanding } from "@/components/store/top-standing";
import { ReviewForm } from "@/components/reviews/review-form";
import { parseRating } from "@/domain/reviews";
import { delayCopy, NO_DELAY } from "@/domain/delivery-delay";
import { getDeliveryDelay } from "@/server/delivery-delay";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Estado del pedido", robots: { index: false, follow: false } };

const PROVIDER_NAMES: Record<string, string> = { bold: "Bold", epayco: "ePayco", premio: "Premio del Top 3 (sin costo)" };

const HERO: Record<OrderStatusValue, { icon: typeof Clock; tone: string; title: string }> = {
  PENDING_PAYMENT: { icon: Clock, tone: "text-warn-400 bg-warn-400/12 ring-warn-400/25", title: "Esperando tu pago" },
  PAID: { icon: CreditCard, tone: "text-sky-300 bg-sky-400/12 ring-sky-400/25", title: "Pago confirmado" },
  PROCESSING: { icon: Loader, tone: "text-volt-300 bg-volt-400/12 ring-volt-400/25", title: "Entregando tu pedido" },
  DELIVERED: { icon: CircleCheck, tone: "text-ok-400 bg-ok-400/12 ring-ok-400/25", title: "¡Pedido entregado!" },
  DELIVERY_FAILED: { icon: Clock, tone: "text-warn-400 bg-warn-400/12 ring-warn-400/25", title: "Tu entrega se está demorando" },
  REFUND_REQUESTED: { icon: RotateCcw, tone: "text-warn-400 bg-warn-400/12 ring-warn-400/25", title: "Reembolso en curso" },
  REFUNDED: { icon: RotateCcw, tone: "text-fg-muted bg-white/[0.06] ring-white/10", title: "Reembolso completado" },
  CANCELLED: { icon: XCircle, tone: "text-fg-muted bg-white/[0.06] ring-white/10", title: "Pedido cancelado" },
};

/** Espera la tarea como mucho `ms`; si tarda más (o falla) sigue con `fallback` y la tarea termina sola. */
function within<T>(ms: number, task: Promise<T>, fallback: T): Promise<T> {
  return Promise.race([task.catch(() => fallback), new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);
}

export default async function OrderPage({ params, searchParams }: { params: Promise<{ number: string }>; searchParams: Promise<{ t?: string; from?: string; calificar?: string }> }) {
  const [{ number }, { t, from, calificar }] = await Promise.all([params, searchParams]);
  const user = await getCurrentUser();
  const orderNumber = decodeURIComponent(number).toUpperCase();
  let order = await getOrderForCustomer(orderNumber, t, user);
  if (!order) notFound();
  // Pago pendiente: se pregunta a la pasarela (además del webhook y el cron) por si ya lo aprobó. Se espera
  // poco: si la pasarela tarda, la página sale igual y la consulta termina sola (la página se actualiza cada pocos s).
  if (order.status === "PENDING_PAYMENT" && !order.viewerIsStaff) {
    if (await within(3_500, checkPendingPayment(order.id), false)) order = (await getOrderForCustomer(orderNumber, t, user)) ?? order;
  }
  // Recarga en curso: se pregunta al proveedor (además del webhook y el cron) para mostrar el estado real.
  if (order.type === "TOPUP" && order.status === "PROCESSING") {
    await within(3_000, refreshDeliveryIfStale(order.id), undefined);
    order = (await getOrderForCustomer(orderNumber, t, user)) ?? order;
  }
  const settings = await getSettings();
  // Pedido entregado este mes: su puesto en el Top 3 (solo si participa). No se muestra al equipo ni si falla el cálculo.
  const standing = order.status === "DELIVERED" && !order.viewerIsStaff ? await rankingStandingForOrder(order.number).catch(() => null) : null;
  const state = chatState(order);
  const chat = { state, messages: state === "hidden" ? [] : await listMessages(order.id) };
  if (state !== "hidden" && !order.viewerIsStaff) await markRead(order.id, "customer");

  const hero = HERO[order.status];
  const HeroIcon = hero.icon;
  const live = ["PENDING_PAYMENT", "PAID", "PROCESSING"].includes(order.status);
  const canPay = order.status === "PENDING_PAYMENT" && order.expiresAt > new Date();
  const declined = order.status === "PENDING_PAYMENT" && order.lastPayment && ["DECLINED", "VOIDED", "ERROR"].includes(order.lastPayment.status);
  const wa = whatsappLink(settings.whatsapp, `Hola, necesito ayuda con mi pedido ${order.number}.`);
  const isTopup = order.type === "TOPUP" && order.item.diamonds != null;
  // Tarjeta o pase: el pedido no trae diamantes y se nombra por lo que es.
  const pass = isTopup && order.item.diamonds === 0 ? passKindOf(order.item.name) : null;
  // Fragmentos y cajas Evo: plazo de entrega propio (hasta 24 horas).
  const deliveryTime = isTokenKind(pass) ? TOKEN_DELIVERY_TIME : DELIVERY_TIME;
  // Retrasos generales en las entregas (no aplica a fragmentos y cajas Evo, que tienen su plazo de 24 h).
  const waitingTopup = order.type === "TOPUP" && (order.status === "PAID" || order.status === "PROCESSING") && !isTokenKind(pass);
  const delay = waitingTopup ? await getDeliveryDelay().catch(() => NO_DELAY) : NO_DELAY;
  const title = pass
    ? PASS_INFO[pass].title
    : isTopup
    ? `${formatNumber(order.item.diamonds!)}${order.item.bonusDiamonds ? ` + ${formatNumber(order.item.bonusDiamonds)} Bonus` : ""} diamantes`
    : order.item.name;

  // Compra pagada → conversión para Meta Pixel y Google (solo el cliente, no el equipo ni pedidos de prueba).
  const gtag = googleTagConfig(settings);
  const tracking = !!gtag || !!parseMetaPixelId(settings.metaPixelId);
  const paid = ["PAID", "PROCESSING", "DELIVERED"].includes(order.status);

  return (
    <Container className="max-w-[1000px] py-8 sm:py-10">
      {tracking && paid && !order.isTest && !order.viewerIsStaff && (
        <PurchaseTracker
          number={order.number}
          value={order.total}
          currency={order.currency}
          item={{ id: isTopup ? (pass ?? `diamantes-${(order.item.diamonds ?? 0) + (order.item.bonusDiamonds ?? 0)}`) : "cuenta", name: title }}
          googleSendTo={gtag?.purchase ?? null}
        />
      )}
      {order.isTest && (
        <Alert tone="warning" title="Pedido de prueba (DEMO)" className="mb-5">
          Se creó en modo de prueba: no hubo cobro real{order.type === "TOPUP" ? " y ningún diamante se envió a la cuenta del jugador" : ""}.
        </Alert>
      )}

      {/* Cabecera del pedido */}
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3.5 gap-y-3 rounded-[18px] bg-ink-850 p-4 ring-1 ring-white/[0.08] sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:gap-x-5 sm:p-5">
        <div className="relative size-[68px] shrink-0 overflow-hidden rounded-[14px] ring-1 ring-white/10 sm:size-[76px]">
          {isTopup ? (
            <PackCover p={{ diamonds: order.item.diamonds!, bonusDiamonds: order.item.bonusDiamonds ?? 0, pass }} />
          ) : order.image ? (
            <Image src={order.image} alt="" fill sizes="72px" unoptimized={order.image.endsWith(".svg")} className="object-cover" />
          ) : (
            <AccountPlaceholder />
          )}
        </div>
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[16px] font-bold leading-snug sm:text-[17px]">
            {order.productHref ? (
              <Link href={order.productHref} className="hover:text-volt-300">
                {title}
              </Link>
            ) : (
              title
            )}
            {order.isTest && <DemoBadge />}
          </p>
          <p className="mt-0.5 text-[13px] text-fg-muted">
            {order.playerId ? (
              <>
                Para el ID <span className="font-mono text-fg">{order.playerId}</span>
                {order.item.regionLabel && <> · {order.item.regionLabel}</>}
              </>
            ) : (
              "Cuenta Free Fire"
            )}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <span className="font-mono text-[12.5px] font-semibold tracking-wider sm:text-[13px]">{order.number}</span>
            <CopyButton value={order.number} label="Copiar" />
          </div>
        </div>
        <div className="col-span-2 flex items-end justify-between gap-4 border-t border-white/[0.06] pt-3 sm:col-span-1 sm:block sm:border-0 sm:pt-0 sm:text-right">
          <p className="text-[12px] text-fg-subtle">Total</p>
          {order.charge ? (
            <>
              <p className="text-2xl font-bold tabular-nums">{formatCharge(order.charge.amount, order.charge.currency)}</p>
              <p className="text-[12px] tabular-nums text-fg-subtle">≈ {formatMoney(order.total, order.currency)}</p>
            </>
          ) : (
            <p className="text-2xl font-bold tabular-nums">{formatMoney(order.total, order.currency)}</p>
          )}
        </div>
      </div>

      {/* Estado */}
      <section className="mt-4 rounded-[18px] bg-ink-850 p-5 ring-1 ring-white/[0.08] sm:p-6" aria-live="polite">
        <div className="flex items-center gap-3.5 sm:gap-4">
          <span className={cn("grid size-11 shrink-0 place-items-center rounded-2xl ring-1 sm:size-12", hero.tone)}>
            <HeroIcon className={cn("size-[22px] sm:size-6", order.status === "PROCESSING" && "motion-safe:animate-spin [animation-duration:3s]")} />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="text-[19px] font-bold leading-tight tracking-tight text-balance sm:text-[21px]">{declined ? "Tu pago no fue aprobado" : hero.title}</h1>
            {live && (
              <div className="mt-1">
                <AutoRefresh active={live} />
              </div>
            )}
          </div>
        </div>
        <div className="mt-3 sm:pl-16">
          <div>
            <p className="text-[14px] leading-relaxed text-fg-muted">
              {declined
                ? "No se hizo ningún cobro. Puedes intentarlo de nuevo con otro medio de pago."
                : from === "pago" && order.status === "PENDING_PAYMENT"
                  ? "Si ya pagaste, la confirmación puede tardar unos minutos (PSE tarda un poco más). Esta página se actualiza sola."
                  : order.status === "DELIVERY_FAILED" && order.type === "TOPUP"
                    ? deliveryTime.delayed
                    : ORDER_STATUS_META[order.status].customer}
            </p>
            {order.type === "TOPUP" && (order.status === "PAID" || order.status === "PROCESSING") &&
              (delay.active ? (
                <p className="mt-2 flex items-start gap-2 rounded-[10px] bg-warn-400/10 px-3 py-2.5 text-[13px] leading-relaxed text-fg ring-1 ring-warn-400/25">
                  <Clock className="mt-0.5 size-4 shrink-0 text-warn-400" />
                  <span>{delayCopy(delay).processing}</span>
                </p>
              ) : (
                <p className="mt-1.5 text-[13px] text-fg-muted">{deliveryTime.processing}</p>
              ))}
            {order.status === "DELIVERED" && order.simulatedDelivery && <p className="mt-1.5 text-[13px] text-warn-400">Entrega simulada por el proveedor de prueba: no se enviaron diamantes reales.</p>}
            {order.status === "DELIVERED" && order.type === "TOPUP" && !order.simulatedDelivery && <p className="mt-1.5 text-[13px] text-fg-muted">Abre Free Fire y revisa tu saldo de diamantes.</p>}
            {/* Recargar de nuevo: mismo paquete y mismo ID, listo para pagar */}
            {order.type === "TOPUP" && order.productHref && ["DELIVERED", "CANCELLED", "REFUNDED"].includes(order.status) && (
              <Link
                href={`${order.productHref}${order.playerId ? `&id=${order.playerId}` : ""}`}
                className="mt-3 inline-flex h-11 items-center gap-2 rounded-full bg-volt-400 px-5 text-[14px] font-semibold text-volt-ink transition-colors hover:bg-volt-300"
              >
                <RotateCcw className="size-4" /> Recargar de nuevo
              </Link>
            )}
            {standing && <TopStanding standing={standing} href="/#top-del-mes" compact className="mt-4 max-w-xl" />}
            {order.status === "PROCESSING" && order.type === "ACCOUNT" && (
              <p className="mt-1.5 text-[13px] text-fg-muted">Te entregamos la cuenta por el chat de abajo. Nunca te pediremos pagos adicionales ni códigos de tu banco.</p>
            )}
          </div>
        </div>

        <div className="mt-5 border-t border-white/[0.06] pt-5 sm:mt-6 sm:pt-6">
          <OrderTimeline status={order.status} createdAt={order.createdAt} paidAt={order.paidAt} deliveredAt={order.deliveredAt} />
        </div>

        {canPay && (
          <div className="mt-6 flex flex-col gap-3 rounded-[12px] bg-ink-800 p-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[13.5px] text-fg-muted">
              Puedes completar el pago hasta el <span className="text-fg">{formatDate(order.expiresAt).replace(/\.$/, "")}</span>.
            </p>
            <ResumePayment number={order.number} token={order.trackingToken} />
          </div>
        )}
      </section>

      {/* Opinión del cliente: pedido entregado (compra verificada). Las estrellas del correo llegan con ?calificar=N. */}
      {!order.viewerIsStaff && (order.canReview || order.review) && (
        <ReviewForm number={order.number} token={order.trackingToken} existing={order.review} suggestedName={order.reviewName} preset={order.canReview ? parseRating(calificar) : null} canEdit={order.canReview} />
      )}

      {chat.state !== "hidden" && (
        <div id="chat" className="mt-4 scroll-mt-24">
          <OrderChat
            mode="customer"
            endpoint={`/api/orders/${encodeURIComponent(order.number)}/chat`}
            token={order.trackingToken}
            storeName={settings.storeName}
            initialState={chat.state}
            initialMessages={chat.messages}
            staffViewer={order.viewerIsStaff}
          />
        </div>
      )}

      <div className="mt-4 grid gap-4 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <section className="rounded-[18px] bg-ink-850 p-5 ring-1 ring-white/[0.08]" aria-labelledby="historial">
          <h2 id="historial" className="text-[15px] font-bold">
            Historial del pedido
          </h2>
          <ol className="mt-4">
            {[...order.events].reverse().map((e, i, all) => (
              <li key={e.id} className={cn("relative flex gap-3", i < all.length - 1 && "pb-4")}>
                {i < all.length - 1 && <span aria-hidden className="absolute bottom-0 left-[3.5px] top-4 w-px bg-white/10" />}
                <span className={cn("relative mt-1.5 size-2 shrink-0 rounded-full", i === 0 ? "bg-volt-400 ring-4 ring-volt-400/15" : "bg-white/25")} aria-hidden />
                <div className="min-w-0">
                  <p className={cn("text-[13.5px]", i === 0 ? "text-fg" : "text-fg-muted")}>{e.message}</p>
                  <time className="text-[11.5px] text-fg-subtle">{formatDate(e.createdAt)}</time>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <div className="space-y-4">
          <section className="rounded-[18px] bg-ink-850 p-5 ring-1 ring-white/[0.08]" aria-labelledby="resumen">
            <h2 id="resumen" className="text-[15px] font-bold">
              Resumen
            </h2>
            <dl className="mt-3 space-y-2 text-[13.5px]">
              <Row k="Fecha" v={formatDate(order.createdAt)} />
              <Row k={order.paidAt ? "Pagado con" : "Medio de pago"} v={PROVIDER_NAMES[order.paymentProvider] ?? order.paymentProvider} />
              {order.paidAt && <Row k="Pagado" v={formatDate(order.paidAt)} />}
              {order.deliveredAt && <Row k="Entregado" v={formatDate(order.deliveredAt)} />}
              <Row k="Confirmación a" v={order.customerEmail} />
              {order.discount > 0 && <Row k={order.promoCode ? `Código ${order.promoCode}` : "Descuento"} v={<span className="text-volt-300">−{formatMoney(order.discount, order.currency)}</span>} />}
            </dl>
          </section>

          <section className="rounded-[18px] bg-ink-850 p-5 ring-1 ring-white/[0.08]">
            <h2 className="text-[15px] font-bold">¿Necesitas ayuda?</h2>
            <p className="mt-1 text-[13px] text-fg-muted">Ten a mano el número {order.number}.</p>
            <div className="mt-3 grid gap-2">
              {wa && (
                <a href={wa} target="_blank" rel="noopener noreferrer" className="flex h-11 items-center justify-center gap-2 rounded-xl bg-green-500/12 text-[13.5px] font-semibold text-green-400 ring-1 ring-green-500/25 hover:ring-green-500/50">
                  <MessageCircle className="size-4" /> Escribir por WhatsApp
                </a>
              )}
              <Link href={`/ayuda?pedido=${order.number}${order.status === "DELIVERY_FAILED" || order.status === "REFUND_REQUESTED" ? "&tema=reembolso" : ""}#contacto`} className="flex h-11 items-center justify-center rounded-xl bg-white/[0.06] text-[13.5px] font-medium hover:bg-white/10">
                Abrir solicitud de soporte
              </Link>
            </div>
          </section>
        </div>
      </div>
    </Container>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-fg-muted">{k}</dt>
      <dd className="min-w-0 truncate text-right">{v}</dd>
    </div>
  );
}
