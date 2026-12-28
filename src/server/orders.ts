import "server-only";
import { randomUUID } from "node:crypto";
import { Prisma, type Order } from "@prisma/client";
import { db } from "@/lib/db";
import { generateOrderNumber, randomToken, safeEqual } from "@/lib/crypto";
import { clientIp } from "@/lib/request";
import { env, isProduction } from "@/lib/env";
import { formatCharge, formatDate, formatNumber } from "@/lib/money";
import { accountOrderSchema, firstError, topUpOrderSchema } from "@/lib/validation";
import { canTransitionManually, ORDER_STATUS_META, type OrderStatusValue } from "@/domain/order-status";
import { quotePrice } from "@/domain/pricing";
import { isEvoKind, isTokenItem, PASS_INFO, passOf } from "@/domain/packs";
import { TOKEN_DELIVERY_MAX, TOKEN_DELIVERY_MAX_MS } from "@/domain/delivery-time";
import { maintenanceNotice } from "@/domain/maintenance";
import { usdPriceCents } from "@/domain/market";
import { costInCop, EVO_REGION, parseRegionList, regionLabel } from "@/domain/topup-regions";
import { getPaymentProvider } from "./integrations/payments";
import type { PaymentProvider, VerifiedPayment } from "./integrations/payments/types";
import { gatewayConfirms } from "./integrations/payments/confirm";
import { activeTopUpProvider, getTopUpProvider } from "./integrations/topup";
import type { TopUpProvider, TopUpRequest, TopUpResult } from "./integrations/topup/types";
import { confirmRedemption, releaseRedemption, reservePromo, undoPromoReservation } from "./promo";
import { postSystemMessage } from "./chat";
import { notifyOrder, notifyStaffAccountSold, notifyStaffDeliveryIssue, notifyStaffOrderAlert, notifyStaffPaymentIssue, notifyStaffUnknownPayment } from "./notifications";
import { audit } from "@/lib/audit";
import { recordCheckoutConsent } from "./marketing";
import { orderLimitError } from "./order-limits";
import { getSettings } from "./settings";
import { getMarket } from "./market";
import { SupplierError } from "./integrations/topup/rechargegame";
import { checkPlayerRegion, supplierRate, supplierRegionName } from "./supplier";

const TOPUP_PAYMENT_WINDOW_MIN = 60;
const ACCOUNT_RESERVATION_MIN = 20;

export type CreateOrderResult = { ok: true; number: string; redirectUrl: string } | { ok: false; error: string };

// ---------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------

export async function addEvent(
  orderId: string,
  type: string,
  message: string,
  actor: string,
  opts: { public?: boolean; data?: Prisma.InputJsonValue } = {},
) {
  await db.orderEvent.create({
    data: { orderId, type, message, actor, public: opts.public ?? false, data: opts.data },
  });
}

function isUniqueViolation(err: unknown) {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

async function existingByIdempotency(key: string): Promise<CreateOrderResult | null> {
  const existing = await db.order.findUnique({ where: { idempotencyKey: key } });
  if (!existing) return null;
  if (existing.status !== "PENDING_PAYMENT") return { ok: false, error: "Este pedido ya fue procesado. Revisa su estado en Seguimiento." };
  return startCheckout(existing);
}

/** IP del comprador en la solicitud actual (null fuera de una solicitud, p. ej. tareas programadas). */
async function requestIp(): Promise<string | null> {
  try {
    const ip = await clientIp();
    return ip && ip !== "unknown" ? ip : null;
  } catch {
    return null;
  }
}

/** Lo que la pasarela debe cobrar: el total en pesos o, si el pedido se cobra en dólares, ese monto (centavos). */
export function chargeOf(order: Pick<Order, "total" | "currency" | "chargeAmount" | "chargeCurrency">): { amount: number; currency: string } {
  return order.chargeCurrency && order.chargeAmount != null ? { amount: order.chargeAmount, currency: order.chargeCurrency } : { amount: order.total, currency: order.currency };
}

/**
 * Cobro en dólares para clientes de otros países (Panel → Ajustes → Precios fuera de Colombia → «Cobrar en dólares»):
 * solo con una pasarela que cobre en dólares (ePayco). El total del pedido sigue en pesos (ventas, reportes, códigos);
 * se guarda aparte lo que se cobra: el precio convertido a la tasa del día con el recargo, igual al que vio el cliente.
 */
async function foreignCharge(totalCop: number, currency: string, payment: PaymentProvider): Promise<{ chargeCurrency: string; chargeAmount: number } | null> {
  if (currency !== "COP" || !payment.currencies.includes("USD")) return null;
  const settings = await getSettings();
  if (settings.foreignPricing !== "usd") return null;
  const market = await getMarket().catch(() => null);
  if (!market || market.home || !market.copPerUsd) return null;
  const cents = usdPriceCents(totalCop, market.copPerUsd, market.surchargePct);
  return cents > 0 ? { chargeCurrency: "USD", chargeAmount: cents } : null;
}

async function startCheckout(order: Order): Promise<CreateOrderResult> {
  const provider = getPaymentProvider(order.paymentProvider);
  if (!provider?.isEnabled()) return { ok: false, error: "El medio de pago seleccionado no está disponible." };
  const snapshot = order.itemSnapshot as { name: string };
  const charge = chargeOf(order);
  try {
    const { redirectUrl, checkoutRef } = await provider.createCheckout({
      number: order.number,
      total: charge.amount,
      currency: charge.currency,
      description: snapshot.name,
      customerEmail: order.customerEmail,
      trackingToken: order.trackingToken,
      expiresAt: order.expiresAt,
      customerIp: await requestIp(),
    });
    // Se guarda el cobro creado (p. ej. link de Bold) para conciliarlo si el webhook no llega.
    if (checkoutRef) await addEvent(order.id, "CHECKOUT_STARTED", `Cobro iniciado en ${provider.displayName}.`, "SYSTEM", { data: { provider: provider.id, checkoutRef } });
    return { ok: true, number: order.number, redirectUrl };
  } catch (err) {
    console.error(`[orders] checkout ${order.number} falló:`, (err as Error).message);
    await addEvent(order.id, "CHECKOUT_ERROR", "La pasarela no pudo iniciar el cobro.", "SYSTEM");
    return { ok: false, error: "No pudimos conectar con la pasarela de pago. Intenta de nuevo en unos minutos." };
  }
}

// ---------------------------------------------------------------------
// Creación de órdenes
// ---------------------------------------------------------------------

export async function createTopUpOrder(input: unknown, userId: string | null): Promise<CreateOrderResult> {
  const parsed = topUpOrderSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstError(parsed.error) };
  const data = parsed.data;

  const replay = await existingByIdempotency(data.idempotencyKey);
  if (replay) return replay;

  const topup = activeTopUpProvider();
  if (!topup) return { ok: false, error: "Las recargas automáticas no están habilitadas en este momento." };

  const paused = maintenanceNotice(await getSettings());
  if (paused) return { ok: false, error: paused };

  // Límite contra pedidos falsos: pedidos esperando pago a la vez y sin pagar en 24 h (por correo e ID de jugador).
  const limited = await orderLimitError({ type: "TOPUP", email: data.email, playerId: data.playerId });
  if (limited) return { ok: false, error: limited };

  const payment = getPaymentProvider(data.paymentProvider);
  if (!payment?.isEnabled()) return { ok: false, error: "El medio de pago seleccionado no está disponible." };

  const pkg = await db.diamondPackage.findUnique({ where: { id: data.packageId } });
  if (!pkg || !pkg.active || !pkg.available) return { ok: false, error: "Este paquete ya no está disponible." };
  if (isProduction && pkg.isDemo) return { ok: false, error: "Este paquete tiene un precio de demostración y no se puede comprar." };
  if (pkg.supplierOutOfStock) return { ok: false, error: "Este paquete está agotado por ahora. Elige otra cantidad." };

  const settings = await getSettings();
  if (!parseRegionList(settings.topupRegions).includes(pkg.region)) return { ok: false, error: "Las recargas para esta región no están disponibles." };
  // Armas Evo (fragmentos, cajas y acceso Evo): solo para LATAM (p. ej. el acceso Evo de Brasil no se vende).
  if (pkg.region !== EVO_REGION && isEvoKind(passOf(pkg))) return { ok: false, error: "Este producto no está disponible para esta región." };
  // Proveedor mayorista (Central One, RechargeGame): el paquete tiene que estar vinculado a su catálogo.
  const supplier = !!topup.wholesale;
  if (supplier && !pkg.providerSku) return { ok: false, error: "Este paquete no está disponible en este momento." };
  const regionName = supplier ? await supplierRegionName(pkg.region) : null;
  const regionText = regionLabel(pkg.region, regionName);

  // Mismo control que la página: la cuenta debe ser de una región activa confirmada y coincidir con el paquete.
  let nickname: string | null;
  if (supplier) {
    const c = await checkPlayerRegion(topup, data.playerId, pkg.region);
    if (!c.ok) return { ok: false, error: c.error };
    if (c.regionSlug !== pkg.region) {
      const accountRegion = regionLabel(c.regionSlug, c.region);
      return { ok: false, error: `Esta cuenta es de ${accountRegion} y el paquete es de ${regionText}. Elige un paquete de ${accountRegion}.` };
    }
    // Central One da el apodo actual (se guarda en el pedido); el de RechargeGame era viejo y no se guarda.
    nickname = topup.wholesale?.playerCheck === "per-product" ? (c.nickname ?? null) : null;
    // Tarjeta o pase: se comprueba con ese mismo producto que la cuenta pueda recibirlo (p. ej. sin otra activa).
    if (passOf(pkg) && topup.wholesale?.playerCheck === "per-product") {
      const v = await topup.validatePlayer(data.playerId, { productKey: pkg.providerSku, region: regionName });
      if (v.verifiable && !v.valid) {
        return { ok: false, error: `Esta cuenta no puede recibir «${PASS_INFO[passOf(pkg)!].title}» ahora mismo: puede que ya lo tenga activo o que no cumpla lo que pide el juego. Revisa tu cuenta e intenta más tarde.` };
      }
    }
  } else {
    const player = await topup.validatePlayer(data.playerId);
    if (player.verifiable && !player.valid) return { ok: false, error: player.message ?? "El ID de jugador no existe." };
    nickname = player.nickname ?? null;
  }

  const quote = quotePrice(pkg.price, pkg.compareAtPrice);
  const isTest = payment.mode() !== "production" || topup.simulated || pkg.isDemo;

  // Código promocional: validado y reservado en el servidor.
  const promo = data.promoCode ? await reservePromo({ code: data.promoCode, kind: "TOPUP", subtotal: quote.price, email: data.email }) : null;
  if (promo && "error" in promo) return { ok: false, error: promo.error };
  const promoDiscountValue = promo?.discount ?? 0;
  const foreign = await foreignCharge(quote.price - promoDiscountValue, pkg.currency, payment).catch(() => null);
  // Tasa del USDT de ese momento: la contabilidad pasa el costo a pesos con la tasa del día de la venta.
  const usdtCop = pkg.costCents != null ? await Promise.resolve().then(() => supplierRate()).then((r) => r.usdtCop, () => null) : null;

  try {
    const order = await db.order.create({
      data: {
        id: randomUUID(),
        number: generateOrderNumber(settings.orderPrefix || "VX"),
        type: "TOPUP",
        idempotencyKey: data.idempotencyKey,
        trackingToken: randomToken(24),
        isTest,
        userId,
        customerEmail: data.email,
        packageId: pkg.id,
        playerId: data.playerId,
        playerNickname: nickname,
        itemSnapshot: {
          kind: "TOPUP",
          name: passOf(pkg) ? `${PASS_INFO[passOf(pkg)!].title} Free Fire` : `${formatNumber(pkg.diamonds + pkg.bonusDiamonds)} diamantes Free Fire`,
          pass: passOf(pkg),
          diamonds: pkg.diamonds,
          bonusDiamonds: pkg.bonusDiamonds,
          sku: pkg.providerSku,
          isDemo: pkg.isDemo,
          region: pkg.region,
          regionName,
          costCents: pkg.costCents,
          ...(usdtCop ? { usdtCop } : {}),
        },
        subtotal: quote.price,
        discount: promoDiscountValue,
        total: quote.price - promoDiscountValue,
        currency: pkg.currency,
        ...(foreign ?? {}),
        promoCode: promo?.code ?? null,
        redemption: promo ? { create: { promoCodeId: promo.promoCodeId, email: data.email, discount: promoDiscountValue } } : undefined,
        paymentProvider: payment.id,
        expiresAt: new Date(Date.now() + TOPUP_PAYMENT_WINDOW_MIN * 60_000),
        events: {
          create: {
            type: "ORDER_CREATED",
            message: "Pedido creado. Esperando confirmación de la pasarela de pago.",
            actor: userId ? `CUSTOMER:${userId}` : "CUSTOMER",
            public: true,
          },
        },
      },
    });
    void notifyOrder(order.id, "order_created").catch(() => {});
    // «Avísame de ofertas» (opcional): el contacto queda guardado aunque este pedido se borre si no se paga.
    if (data.marketing) void recordCheckoutConsent({ userId, email: data.email, playerId: data.playerId, source: "checkout-recarga" }).catch(() => {});
    return startCheckout(order);
  } catch (err) {
    if (promo) await undoPromoReservation(promo.promoCodeId);
    if (isUniqueViolation(err)) {
      const again = await existingByIdempotency(data.idempotencyKey);
      if (again) return again;
    }
    throw err;
  }
}

export async function createAccountOrder(input: unknown, userId: string | null): Promise<CreateOrderResult> {
  const parsed = accountOrderSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstError(parsed.error) };
  const data = parsed.data;

  const replay = await existingByIdempotency(data.idempotencyKey);
  if (replay) return replay;

  const paused = maintenanceNotice(await getSettings());
  if (paused) return { ok: false, error: paused };

  const limited = await orderLimitError({ type: "ACCOUNT", email: data.email });
  if (limited) return { ok: false, error: limited };

  const payment = getPaymentProvider(data.paymentProvider);
  if (!payment?.isEnabled()) return { ok: false, error: "El medio de pago seleccionado no está disponible." };

  const listing = await db.accountListing.findUnique({ where: { id: data.accountId } });
  if (!listing) return { ok: false, error: "Esta cuenta ya no está disponible." };
  if (isProduction && listing.isDemo) return { ok: false, error: "Esta publicación es de demostración y no se puede comprar." };

  const quote = quotePrice(listing.price, listing.compareAtPrice);
  const settings = await getSettings();
  const now = new Date();
  const reservedUntil = new Date(now.getTime() + ACCOUNT_RESERVATION_MIN * 60_000);

  // 1) Reserva atómica con una sola sentencia UPDATE condicional: solo una
  //    solicitud puede ganar la unidad, sin transacciones largas que en MySQL
  //    provocan bloqueos mutuos bajo concurrencia.
  const orderId = randomUUID();
  const reserved = await db.accountListing.updateMany({
    where: {
      id: listing.id,
      OR: [{ status: "PUBLISHED" }, { status: "RESERVED", reservedUntil: { lt: now } }],
    },
    data: { status: "RESERVED", reservedUntil, reservedOrderId: orderId },
  });
  if (reserved.count !== 1) {
    // Doble envío del mismo formulario: devuelve la orden ya creada.
    const replayed = await existingByIdempotency(data.idempotencyKey);
    if (replayed) return replayed;
    return { ok: false, error: "Otra persona está comprando esta cuenta en este momento o ya fue vendida." };
  }

  // 2) Código promocional (si falla, se libera la cuenta).
  const promo = data.promoCode ? await reservePromo({ code: data.promoCode, kind: "ACCOUNT", subtotal: quote.price, email: data.email }) : null;
  if (promo && "error" in promo) {
    await releaseReservation(orderId);
    return { ok: false, error: promo.error };
  }
  const promoDiscountValue = promo?.discount ?? 0;

  // 3) Si se tomó una reserva vencida, la orden anterior queda cancelada.
  if (listing.reservedOrderId) {
    await db.order.updateMany({
      where: { id: listing.reservedOrderId, status: "PENDING_PAYMENT" },
      data: { status: "CANCELLED", cancelledAt: now },
    });
  }

  // 4) Creación de la orden. Si falla, se libera la reserva (compensación).
  const foreign = await foreignCharge(quote.price - promoDiscountValue, listing.currency, payment).catch(() => null);
  try {
    const order = await db.order.create({
      data: {
        id: orderId,
        number: generateOrderNumber(settings.orderPrefix || "VX"),
        type: "ACCOUNT",
        idempotencyKey: data.idempotencyKey,
        trackingToken: randomToken(24),
        isTest: payment.mode() !== "production" || listing.isDemo,
        userId,
        customerEmail: data.email,
        customerName: data.name,
        customerPhone: data.phone ?? null,
        accountId: listing.id,
        itemSnapshot: {
          kind: "ACCOUNT",
          name: listing.title,
          slug: listing.slug,
          level: listing.level,
          skinsCount: listing.skinsCount,
          chestsCount: listing.chestsCount,
          rank: listing.rank,
          region: listing.region,
          isDemo: listing.isDemo,
        },
        subtotal: quote.price,
        discount: promoDiscountValue,
        total: quote.price - promoDiscountValue,
        currency: listing.currency,
        ...(foreign ?? {}),
        promoCode: promo?.code ?? null,
        redemption: promo ? { create: { promoCodeId: promo.promoCodeId, email: data.email, discount: promoDiscountValue } } : undefined,
        paymentProvider: payment.id,
        expiresAt: reservedUntil,
        events: {
          create: {
            type: "ORDER_CREATED",
            message: `Pedido creado. La cuenta queda reservada para ti durante ${ACCOUNT_RESERVATION_MIN} minutos mientras completas el pago.`,
            actor: userId ? `CUSTOMER:${userId}` : "CUSTOMER",
            public: true,
          },
        },
      },
    });
    void notifyOrder(order.id, "order_created").catch(() => {});
    if (data.marketing) void recordCheckoutConsent({ userId, email: data.email, source: "checkout-cuenta" }).catch(() => {});
    return startCheckout(order);
  } catch (err) {
    await releaseReservation(orderId);
    if (promo) await undoPromoReservation(promo.promoCodeId);
    if (isUniqueViolation(err)) {
      const again = await existingByIdempotency(data.idempotencyKey);
      if (again) return again;
    }
    throw err;
  }
}


/** Reabre el checkout de una orden pendiente (por ejemplo, si el cliente cerró la pasarela). */
export async function resumeCheckout(orderId: string): Promise<CreateOrderResult> {
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order || order.status !== "PENDING_PAYMENT") return { ok: false, error: "Este pedido ya no admite pagos." };
  if (order.expiresAt < new Date()) return { ok: false, error: "El tiempo para pagar este pedido terminó. Crea uno nuevo." };
  const paused = maintenanceNotice(await getSettings());
  if (paused) return { ok: false, error: paused };
  return startCheckout(order);
}

// ---------------------------------------------------------------------
// Confirmación de pagos (solo desde webhooks verificados o consulta a la pasarela)
// ---------------------------------------------------------------------

/**
 * opts.deliverAfterResponse: el webhook le pasa cómo enviar la recarga DESPUÉS de responderle a la pasarela (devuelve
 * false si no se puede, y entonces se entrega aquí mismo). Así la pasarela recibe su respuesta en segundos aunque el
 * proveedor de recargas tarde (si no, Bold corta el aviso, lo da por fallido y puede llegar a desactivar el webhook).
 * Si la tienda se reinicia justo en medio, deliverPaidWithoutDelivery (mantenimiento) la envía.
 */
export async function applyVerifiedPayment(providerId: string, p: VerifiedPayment, actor: string, opts: { deliverAfterResponse?: (task: () => Promise<void>) => boolean } = {}) {
  const order = await db.order.findUnique({ where: { number: p.reference } });
  if (!order) return { handled: false, reason: "Orden no encontrada" };
  if (order.paymentProvider !== providerId) {
    await addEvent(order.id, "PAYMENT_PROVIDER_MISMATCH", `Se ignoró un evento de ${providerId}: la orden usa ${order.paymentProvider}.`, actor);
    return { handled: false, reason: "Proveedor no corresponde" };
  }

  // Un cobro ya anulado nunca vuelve a «aprobado» por un aviso tardío o una consulta vieja.
  const prev = await db.payment.findUnique({ where: { provider_providerRef: { provider: providerId, providerRef: p.providerRef } }, select: { status: true, orderId: true } });
  if (prev && prev.orderId !== order.id) {
    await addEvent(order.id, "PAYMENT_REF_MISMATCH", `Se ignoró el cobro ${p.providerRef}: ya pertenece a otro pedido.`, actor);
    return { handled: false, reason: "Cobro de otro pedido" };
  }
  if (prev?.status === "VOIDED" && p.status !== "VOIDED") {
    await addEvent(order.id, "PAYMENT_STALE_IGNORED", `Se ignoró un aviso «${p.status}» del cobro ${p.providerRef}: ese cobro ya fue anulado.`, actor);
    return { handled: true, duplicate: true };
  }

  await db.payment.upsert({
    where: { provider_providerRef: { provider: providerId, providerRef: p.providerRef } },
    create: { orderId: order.id, provider: providerId, providerRef: p.providerRef, status: p.status, amount: p.amount, currency: p.currency, method: p.method ?? null },
    update: { status: p.status, method: p.method ?? undefined },
  });

  if (p.status === "VOIDED") {
    await handleVoidedPayment(order.id, p, actor, providerId);
    return { handled: true };
  }

  if (p.status !== "APPROVED") {
    if (p.status === "DECLINED" || p.status === "ERROR") {
      await addEvent(order.id, "PAYMENT_NOT_APPROVED", "La pasarela informó que el pago no fue aprobado. Puedes intentarlo de nuevo.", actor, {
        public: true,
        data: { status: p.status, providerRef: p.providerRef },
      });
    }
    return { handled: true };
  }

  const expected = chargeOf(order);
  if (p.amount !== expected.amount || p.currency !== expected.currency) {
    await addEvent(order.id, "PAYMENT_AMOUNT_MISMATCH", `Monto aprobado (${formatCharge(p.amount, p.currency)}) distinto al de la orden (${formatCharge(expected.amount, expected.currency)}). Requiere revisión manual.`, actor, {
      data: { expected: expected.amount, expectedCurrency: expected.currency, received: p.amount, receivedCurrency: p.currency },
    });
    void notifyStaffPaymentIssue(order.id, "amount", "Pago con monto distinto", `${gatewayName(providerId)} aprobó ${formatCharge(p.amount, p.currency)} y el pedido es de ${formatCharge(expected.amount, expected.currency)}. No se entregó nada.`).catch(() => {});
    return { handled: false, reason: "Monto no coincide" };
  }

  // Transición atómica: solo el primer evento marca como pagado (idempotente).
  const now = new Date();
  // Si la pasarela cobró antes y la tienda se entera tarde (aviso que no llegó, mantenimiento detenido), «pagado» queda
  // con la fecha en que se hizo el pago a más tardar (vencimiento del link), no con la de hoy: así cuadra con la pasarela.
  const late = !!p.paidBefore && p.paidBefore.getTime() < now.getTime() - 5 * 60_000 && p.paidBefore.getTime() > order.createdAt.getTime();
  const paidAt = late ? p.paidBefore! : now;
  const won = await db.order.updateMany({
    where: { id: order.id, status: { in: ["PENDING_PAYMENT", "CANCELLED"] } },
    data: { status: "PAID", paidAt, cancelledAt: null },
  });
  if (won.count === 0) {
    await flagDuplicatePayment(order.id, p, actor, providerId);
    return { handled: true, duplicate: true };
  }
  await confirmRedemption(order.id);

  await addEvent(order.id, "PAYMENT_CONFIRMED", "La pasarela confirmó el pago.", actor, {
    public: true,
    data: { providerRef: p.providerRef, method: p.method ?? null },
  });
  if (late) {
    const msg = `El cliente pagó en ${gatewayName(providerId)} a más tardar el ${formatDate(paidAt)} (cuando venció su link de pago); la tienda lo confirmó el ${formatDate(now)}.`;
    await addEvent(order.id, "PAYMENT_CONFIRMED_LATE", msg, actor, { data: { paidBefore: paidAt.toISOString(), confirmedAt: now.toISOString() } });
    void notifyStaffOrderAlert(order.id, "late", "Pago confirmado tarde", msg, "La recarga se entrega en este momento. Escríbele al cliente para disculparte por la espera.").catch(() => {});
  }
  void notifyOrder(order.id, "payment_confirmed").catch(() => {});
  const deliver = () =>
    fulfillOrder(order.id).catch((err) => {
      console.error(`[orders] la entrega de ${order.number} no arrancó:`, (err as Error).message);
    });
  if (opts.deliverAfterResponse?.(deliver)) return { handled: true };
  await fulfillOrder(order.id);
  return { handled: true };
}

/**
 * Recargas pagadas que se quedaron sin entrega (la tienda se reinició o falló la base justo después de confirmar el
 * pago y antes de enviar la recarga): se envían solas desde el mantenimiento, a los 3 min del pago. Nunca se compra dos
 * veces: la entrega es única por pedido, y se mantiene la protección de costo (sin «force»).
 */
export async function deliverPaidWithoutDelivery(now = Date.now()): Promise<number> {
  const orders = await db.order.findMany({
    where: { type: "TOPUP", status: "PAID", delivery: { is: null }, paidAt: { lt: new Date(now - 3 * 60_000), gte: new Date(now - 48 * 3600_000) } },
    select: { id: true, number: true },
    orderBy: { paidAt: "asc" },
    take: 10,
  });
  let started = 0;
  for (const o of orders) {
    try {
      await addEvent(o.id, "DELIVERY_RESUMED", "La entrega no había arrancado después del pago: se envía ahora.", "SYSTEM");
      await fulfillOrder(o.id);
      started++;
    } catch (err) {
      console.error(`[orders] no se pudo enviar la recarga pagada ${o.number}:`, (err as Error).message);
    }
  }
  return started;
}

/** Links de cobro iniciados para la orden (sus ids no cuentan como transacciones distintas). */
async function checkoutRefsOf(orderId: string): Promise<string[]> {
  const events = await db.orderEvent.findMany({ where: { orderId, type: "CHECKOUT_STARTED" }, select: { data: true } });
  return events.map((e) => (e.data as { checkoutRef?: string } | null)?.checkoutRef).filter((x): x is string => !!x);
}

/**
 * Segundo cobro aprobado para una orden ya pagada (el cliente pagó dos links): no se entrega dos veces;
 * se avisa al equipo y al cliente para devolver el duplicado. Una misma transacción repetida no cuenta.
 */
async function flagDuplicatePayment(orderId: string, p: VerifiedPayment, actor: string, providerId: string) {
  const links = await checkoutRefsOf(orderId);
  if (links.includes(p.providerRef)) return;
  const others = await db.payment.count({ where: { orderId, status: "APPROVED", NOT: { providerRef: { in: [p.providerRef, ...links] } } } });
  if (others === 0) return;
  const seen = await db.orderEvent.count({ where: { orderId, type: "PAYMENT_DUPLICATE", message: { contains: p.providerRef } } });
  if (seen > 0) return;
  await addEvent(orderId, "PAYMENT_DUPLICATE", `Cobro adicional aprobado ${p.providerRef} (${formatCharge(p.amount, p.currency)}) para un pedido ya pagado. No se entregó de nuevo: devolver el duplicado.`, actor, { data: { providerRef: p.providerRef, amount: p.amount } });
  await addEvent(orderId, "PAYMENT_DUPLICATE_PUBLIC", "Recibimos un segundo pago por este pedido. Te devolveremos el valor duplicado; nuestro equipo ya fue notificado.", "SYSTEM", { public: true });
  void notifyStaffPaymentIssue(orderId, "duplicate", "Pago duplicado", `El cliente pagó dos veces este pedido (cobro adicional ${p.providerRef} por ${formatCharge(p.amount, p.currency)}). La recarga se entregó una sola vez: devuelve el cobro duplicado en ${gatewayName(providerId)}.`).catch(() => {});
}

/** Nombre de la pasarela para los mensajes del equipo (Bold, ePayco…). */
function gatewayName(providerId: string): string {
  return getPaymentProvider(providerId)?.displayName ?? providerId;
}

/**
 * La pasarela anuló un cobro. Si era el único cobro aprobado del pedido y aún no se entregó, el pedido se cancela
 * (la entrega queda bloqueada). Si ya se envió o entregó, no se toca el estado: se avisa al equipo.
 */
async function handleVoidedPayment(orderId: string, p: VerifiedPayment, actor: string, providerId: string) {
  const order = await db.order.findUnique({ where: { id: orderId }, select: { status: true } });
  if (!order) return;
  const gw = gatewayName(providerId);
  const stillPaid = await db.payment.count({ where: { orderId, status: "APPROVED", NOT: { providerRef: p.providerRef } } });
  if (order.status === "PENDING_PAYMENT" || order.status === "CANCELLED") {
    await addEvent(orderId, "PAYMENT_NOT_APPROVED", "La pasarela informó que el pago no fue aprobado. Puedes intentarlo de nuevo.", actor, { public: true, data: { status: p.status, providerRef: p.providerRef } });
    return;
  }
  if (stillPaid > 0) {
    await addEvent(orderId, "PAYMENT_VOIDED_EXTRA", `${gw} anuló el cobro adicional ${p.providerRef}; el pedido sigue pagado con otro cobro.`, actor);
    return;
  }
  if (order.status === "REFUND_REQUESTED" || order.status === "REFUNDED") {
    await addEvent(orderId, "PAYMENT_VOIDED", `${gw} anuló el cobro ${p.providerRef} (devolución del pedido).`, actor);
    return;
  }
  if (order.status === "PAID" || order.status === "DELIVERY_FAILED") {
    const r = await db.order.updateMany({ where: { id: orderId, status: { in: ["PAID", "DELIVERY_FAILED"] } }, data: { status: "CANCELLED", cancelledAt: new Date() } });
    if (r.count === 1) {
      await releaseRedemption(orderId);
      await addEvent(orderId, "PAYMENT_VOIDED", `${gw} anuló el cobro ${p.providerRef} antes de la entrega: pedido cancelado y entrega bloqueada.`, actor);
      await addEvent(orderId, "STATUS_PUBLIC", "La pasarela anuló el pago de este pedido, así que no se entregará. Si fue un error, escríbenos.", "SYSTEM", { public: true });
      void notifyStaffPaymentIssue(orderId, "voided", "Pago anulado", `${gw} anuló el cobro ${p.providerRef} antes de entregar: el pedido se canceló y no se enviará la recarga.`).catch(() => {});
      return;
    }
  }
  // Ya en camino o entregado: no se revierte nada automáticamente.
  await addEvent(orderId, "PAYMENT_VOIDED_AFTER_DELIVERY", `${gw} anuló el cobro ${p.providerRef} con el pedido en estado ${order.status}. Revisar posible contracargo.`, actor);
  void notifyStaffPaymentIssue(orderId, "voided", "Pago anulado después de entregar", `${gw} anuló el cobro ${p.providerRef} y el pedido ya está ${ORDER_STATUS_META[order.status].label.toLowerCase()}. Revisa en ${gw} si es un contracargo o una devolución.`).catch(() => {});
}

// ---------------------------------------------------------------------
// Entrega
// ---------------------------------------------------------------------

/**
 * Fragmentos y cajas Evo («tokens») dentro de su plazo de entrega (24 h desde el pago). En ese plazo una entrega lenta
 * o un tropiezo del proveedor no es un error: el pedido sigue «en proceso», se reintenta sola y no sale ningún correo
 * de demora (ni al cliente ni al equipo). Nunca se cancela. Pasado el plazo, el vigilante avisa una sola vez.
 */
export function tokenWaiting(order: Pick<Order, "type" | "itemSnapshot" | "paidAt" | "createdAt">, now = Date.now()): boolean {
  return order.type === "TOPUP" && isTokenItem(order.itemSnapshot) && now - (order.paidAt ?? order.createdAt).getTime() < TOKEN_DELIVERY_MAX_MS;
}

/** Fallos del proveedor que esperar no arregla (configuración, o el ID no puede recibir el producto): se avisan igual. */
const TOKEN_HARD_FAILURES = ["unknown_product", "invalid_api_key", "insufficient_scope", "unsupported_target", "idempotency_key_reused", "invalid_player", "not_eligible", "quantity_not_supported"];
const isHardFailure = (message: string | null | undefined) => TOKEN_HARD_FAILURES.some((c) => (message ?? "").startsWith(`[${c}]`));

/** Pedidos de prueba: no cobran saldo del proveedor ni entregan diamantes reales. */
const supplierTest = (order: Order) => order.isTest || env.topup.forceTest;

async function blockDelivery(order: Order, internal: string) {
  await db.order.updateMany({ where: { id: order.id, status: "PAID" }, data: { status: "DELIVERY_FAILED" } });
  void notifyStaffDeliveryIssue(order.id, internal).catch(() => {});
  await addEvent(order.id, "DELIVERY_BLOCKED", internal, "SYSTEM");
  await addEvent(order.id, "DELIVERY_DELAYED", "La entrega está demorada. Nuestro equipo ya fue notificado.", "SYSTEM", { public: true });
}

export async function fulfillOrder(orderId: string, opts: { force?: boolean } = {}) {
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order || order.status !== "PAID") return;
  if (order.type === "ACCOUNT") return fulfillAccount(order);

  const provider = activeTopUpProvider();
  if (!provider) return blockDelivery(order, "No hay proveedor de recargas configurado. La entrega quedó pendiente.");

  // Protección: si el costo del proveedor supera lo que pagó el cliente, no se compra solo.
  const snap = order.itemSnapshot as { costCents?: number | null };
  if (!opts.force && provider.wholesale && !supplierTest(order) && snap.costCents != null) {
    const { usdtCop } = await supplierRate();
    const cost = costInCop(snap.costCents, usdtCop);
    if (cost > order.total) {
      return blockDelivery(order, `Entrega detenida: el costo del proveedor (≈ ${cost.toLocaleString("es-CO")}) supera lo pagado (${order.total.toLocaleString("es-CO")}). Revisa el precio; «Reintentar entrega» la envía de todas formas.`);
    }
  }

  let delivery;
  try {
    // orderId es único: si dos procesos llegan aquí a la vez, solo uno crea la entrega.
    delivery = await db.delivery.create({
      data: {
        orderId: order.id,
        provider: provider.id,
        idempotencyKey: `topup-${order.id}`,
        status: "PROCESSING",
        simulated: provider.simulated || (!!provider.wholesale && supplierTest(order)),
        attempts: 1,
        lockedAt: new Date(),
      },
    });
  } catch (err) {
    if (isUniqueViolation(err)) return;
    throw err;
  }

  await db.order.updateMany({ where: { id: order.id, status: "PAID" }, data: { status: "PROCESSING" } });
  await addEvent(order.id, "DELIVERY_STARTED", "Enviando la recarga a través del proveedor.", "SYSTEM", { public: true });
  await runDelivery(delivery.id, provider, delivery.idempotencyKey);
}

function topUpRequest(order: Order, idempotencyKey: string): TopUpRequest {
  const snap = order.itemSnapshot as { diamonds: number; bonusDiamonds?: number; sku?: string | null; regionName?: string | null };
  return { idempotencyKey, orderNumber: order.number, playerId: order.playerId!, sku: snap.sku ?? null, diamonds: snap.diamonds, region: snap.regionName ?? null, test: supplierTest(order) };
}

/** Mensaje interno claro para los errores del proveedor (el cliente nunca lo ve). */
function supplierErrorMessage(err: unknown): string {
  if (err instanceof SupplierError) {
    const hints: Record<string, string> = {
      insufficient_balance: "Saldo insuficiente en el proveedor. Recarga saldo y la entrega se reintenta sola en unos minutos, o usa «Reintentar entrega».",
      out_of_stock: "El proveedor tiene este paquete agotado. Se reintenta solo; si sigue agotado, reembolsa o cambia el paquete.",
      unknown_product: "El proveedor no reconoce el producto. Sincroniza el catálogo en Panel → Proveedor y saldo.",
      rate_limited: "El proveedor limitó las solicitudes. Se reintenta sola en unos minutos.",
      invalid_api_key: "La clave de la API del proveedor es inválida o fue desactivada.",
      insufficient_scope: "La llave de la API no tiene permiso para esta operación. En Central One debe tener catalog:read, balance:read, orders:read y orders:write.",
      unsupported_target: "El producto del proveedor pide datos además del ID del jugador. Vincula el paquete a otro producto.",
      idempotency_key_reused: "El proveedor ya tiene otra compra con esta referencia. Revisa el pedido en el portal del proveedor antes de reintentar.",
    };
    return `[${err.code}] ${hints[err.code] ?? err.message}`;
  }
  return `Error de comunicación con el proveedor: ${(err as Error).message}. Reintentar es seguro (idempotente).`;
}

async function runDelivery(deliveryId: string, provider: TopUpProvider, idempotencyKey: string) {
  const delivery = await db.delivery.findUniqueOrThrow({ where: { id: deliveryId }, include: { order: true } });
  const req = topUpRequest(delivery.order, idempotencyKey);
  let result: TopUpResult;
  try {
    result = await provider.createTopUp(req);
    if (result.providerRef) {
      await db.delivery.update({ where: { id: deliveryId }, data: { providerRef: result.providerRef, idempotencyKey } });
    }
    if (result.status === "PENDING" && result.providerRef) {
      result = await provider.processDelivery(result.providerRef, req);
    }
  } catch (err) {
    result = { status: "FAILED", providerRef: delivery.providerRef, simulated: delivery.simulated, message: supplierErrorMessage(err) };
  }
  await applyDeliveryResult(deliveryId, result, `PROVIDER:${provider.id}`);
}

/**
 * El proveedor dijo «agotado» al entregar: el paquete se oculta de la tienda en ese instante para que nadie más lo
 * pague. Vuelve a aparecer solo cuando la sincronización del catálogo (cada pocos minutos) lo ve con existencias.
 */
async function hideOutOfStockPackage(packageId: string, orderNumber: string) {
  const r = await db.diamondPackage.updateMany({ where: { id: packageId, supplierOutOfStock: false }, data: { supplierOutOfStock: true } }).catch(() => ({ count: 0 }));
  if (r.count) await audit({ actorId: null, action: "package.auto_hidden", entity: "DiamondPackage", entityId: packageId, data: { reason: "out_of_stock", order: orderNumber } });
}

export async function applyDeliveryResult(deliveryId: string, r: TopUpResult, actor: string) {
  const delivery = await db.delivery.findUnique({ where: { id: deliveryId }, include: { order: true } });
  if (!delivery) return;
  const order = delivery.order;

  if (r.status === "SUCCESS") {
    const updated = await db.delivery.updateMany({
      where: { id: deliveryId, status: { not: "SUCCESS" } },
      data: { status: "SUCCESS", providerRef: r.providerRef ?? undefined, lastError: null, lockedAt: null, ...(r.costCents && !r.simulated ? { costCents: r.costCents, costCheckedAt: new Date() } : {}) },
    });
    if (updated.count === 0) return;
    // Tokens Evo con solicitud de reembolso automática (plazo vencido) que el equipo aún no aprobó: si el proveedor
    // alcanza a entregar, el pedido queda Entregado y la solicitud sin efecto (no se reembolsa algo ya entregado).
    const autoRefund = order.status === "REFUND_REQUESTED" && (await db.orderEvent.count({ where: { orderId: order.id, type: "REFUND_AUTO_REQUESTED" } })) > 0;
    await db.order.updateMany({
      where: { id: order.id, status: { in: ["PAID", "PROCESSING", "DELIVERY_FAILED", ...(autoRefund ? (["REFUND_REQUESTED"] as const) : [])] } },
      data: { status: "DELIVERED", deliveredAt: new Date() },
    });
    if (autoRefund) await addEvent(order.id, "REFUND_REQUEST_VOIDED", "El proveedor completó la entrega después del plazo: la solicitud de reembolso automática quedó sin efecto.", actor);
    const snap = order.itemSnapshot as { name?: string; diamonds: number; bonusDiamonds?: number };
    const total = snap.diamonds + (snap.bonusDiamonds ?? 0);
    const what = total > 0 ? `${formatNumber(total)} diamantes` : (snap.name ?? "la recarga");
    const message = r.simulated
      ? `Entrega SIMULADA (DEMO): el proveedor de prueba no envía diamantes reales.`
      : `El proveedor confirmó la entrega de ${what} al ID ${order.playerId}.`;
    await addEvent(order.id, "DELIVERED", message, actor, { public: true, data: { providerRef: r.providerRef, simulated: r.simulated } });
    void notifyOrder(order.id, "delivered").catch(() => {});
    return;
  }

  if (r.status === "FAILED") {
    await db.delivery.update({ where: { id: deliveryId }, data: { status: "FAILED", lastError: r.message ?? "Error desconocido", lockedAt: null } });
    if (r.message?.startsWith("[out_of_stock]") && order.packageId) await hideOutOfStockPackage(order.packageId, order.number);
    // Tokens Evo dentro de su plazo de 24 h: no es un error de entrega. El pedido sigue en proceso, la tienda la
    // reintenta sola (retryWaitingTokenDeliveries) y no se le escribe a nadie. Queda anotado solo para el panel.
    if (tokenWaiting(order) && !isHardFailure(r.message)) {
      await db.order.updateMany({ where: { id: order.id, status: "PAID" }, data: { status: "PROCESSING" } });
      await addEvent(order.id, "DELIVERY_WAITING", `${r.message ?? "El proveedor no completó la entrega."} Está dentro del plazo de ${TOKEN_DELIVERY_MAX} de los fragmentos y cajas Evo: se reintenta sola, sin avisos.`, actor, { data: { providerRef: r.providerRef } });
      return;
    }
    // Con el reembolso ya solicitado o hecho no se repiten avisos: queda anotado que el proveedor no entregó.
    if (order.status === "REFUND_REQUESTED" || order.status === "REFUNDED") {
      await addEvent(order.id, "DELIVERY_FAILED", `${r.message ?? "El proveedor no pudo completar la entrega."} (El pedido ya está en «${ORDER_STATUS_META[order.status].label}».)`, actor, { data: { providerRef: r.providerRef } });
      return;
    }
    await db.order.updateMany({ where: { id: order.id, status: { in: ["PAID", "PROCESSING"] } }, data: { status: "DELIVERY_FAILED" } });
    await addEvent(order.id, "DELIVERY_FAILED", r.message ?? "El proveedor no pudo completar la entrega.", actor, { data: { providerRef: r.providerRef } });
    await addEvent(order.id, "DELIVERY_ISSUE", "La entrega se está demorando. Nuestro equipo ya la está revisando; tu pago está seguro.", "SYSTEM", { public: true });
    void notifyOrder(order.id, "delivery_failed").catch(() => {});
    void notifyStaffDeliveryIssue(order.id, r.message ?? "El proveedor no pudo completar la entrega.").catch(() => {});
    return;
  }

  await db.delivery.update({ where: { id: deliveryId }, data: { providerRef: r.providerRef ?? undefined } });
  await addEvent(order.id, "DELIVERY_PENDING", "El proveedor recibió la solicitud y está procesando la entrega.", actor, { public: true });
}

async function fulfillAccount(order: Order) {
  const now = new Date();
  const sold = await db.accountListing.updateMany({
    where: {
      id: order.accountId!,
      OR: [{ status: "RESERVED", reservedOrderId: order.id }, { status: "PUBLISHED" }],
    },
    data: { status: "SOLD", soldAt: now, reservedOrderId: order.id, reservedUntil: null },
  });

  if (sold.count !== 1) {
    await db.order.updateMany({ where: { id: order.id, status: "PAID" }, data: { status: "REFUND_REQUESTED" } });
    await addEvent(order.id, "ITEM_UNAVAILABLE", "La cuenta dejó de estar disponible antes de confirmarse el pago. Se gestionará el reembolso.", "SYSTEM", { public: true });
    return;
  }

  await db.order.updateMany({ where: { id: order.id, status: "PAID" }, data: { status: "PROCESSING" } });
  await addEvent(order.id, "ACCOUNT_HANDOVER_PENDING", "Cuenta asignada a tu pedido. Te entregamos los datos de acceso por el chat de este pedido.", "SYSTEM", { public: true });
  await postSystemMessage(order.id, "Pago confirmado. La cuenta ya es tuya: en breve te escribimos aquí con los datos de acceso.", { alertStaff: true });
  void notifyStaffAccountSold(order.id).catch(() => {});
}

// ---------------------------------------------------------------------
// Operaciones del panel (seguras)
// ---------------------------------------------------------------------

/**
 * Reintenta una entrega. `manual` (botón del panel): el equipo ya revisó en el proveedor, así que se reintenta en el
 * momento, sin la espera de 15 min. Siempre se consulta antes al proveedor la orden anterior: si se entregó o sigue en
 * proceso, no se compra otra vez (nunca dos cobros por la misma recarga).
 */
export async function retryDelivery(orderId: string, actor: string, opts: { manual?: boolean } = {}): Promise<{ ok: boolean; message: string }> {
  const order = await db.order.findUnique({ where: { id: orderId }, include: { delivery: true } });
  if (!order || order.type !== "TOPUP") return { ok: false, message: "Solo aplica a recargas." };
  if (order.status === "PAID" && !order.delivery) {
    await fulfillOrder(order.id, { force: true });
    return { ok: true, message: "Entrega iniciada." };
  }
  // Tokens Evo en espera: el pedido sigue «en proceso» aunque el último intento con el proveedor no se completó.
  const waiting = order.status === "PROCESSING" && order.delivery?.status === "FAILED";
  if (order.status !== "DELIVERY_FAILED" && !waiting) return { ok: false, message: "La orden no está en error de entrega." };

  const provider = activeTopUpProvider();
  if (!provider) return { ok: false, message: "No hay proveedor de recargas configurado." };

  if (!order.delivery) {
    await db.order.update({ where: { id: order.id }, data: { status: "PAID" } });
    await addEvent(order.id, "DELIVERY_RETRY", "Reintento de entrega solicitado.", actor);
    await fulfillOrder(order.id, { force: true });
    return { ok: true, message: "Entrega iniciada." };
  }

  const d = order.delivery;
  const providerForDelivery = getTopUpProvider(d.provider) ?? provider;
  // Con una transacción anterior, se espera a que el proveedor la dé por cerrada antes de comprar otra vez.
  const cooldown = d.providerRef && !opts.manual ? (providerForDelivery.retryCooldownMs ?? 0) : 0;
  const waitMs = d.updatedAt.getTime() + cooldown - Date.now();
  if (waitMs > 0) {
    return { ok: false, message: `Espera ${Math.ceil(waitMs / 60_000)} min antes de reintentar: el proveedor todavía puede completar la entrega anterior.` };
  }

  // Bloqueo optimista: solo un reintento a la vez.
  const locked = await db.delivery.updateMany({
    where: { id: d.id, status: "FAILED" },
    data: { status: "PROCESSING", attempts: { increment: 1 }, lockedAt: new Date() },
  });
  if (locked.count !== 1) return { ok: false, message: "Ya hay un reintento en curso." };
  await db.order.updateMany({ where: { id: order.id, status: "DELIVERY_FAILED" }, data: { status: "PROCESSING" } });
  await addEvent(order.id, "DELIVERY_RETRY", `Reintento de entrega #${d.attempts + 1}.`, actor);

  // Antes de reintentar, se confirma con el proveedor el estado de la transacción anterior.
  if (d.providerRef) {
    try {
      const current = await providerForDelivery.getTransactionStatus(d.providerRef);
      if (current.status !== "FAILED") {
        await applyDeliveryResult(d.id, current, actor);
        return { ok: true, message: current.status === "SUCCESS" ? "El proveedor ya había completado la entrega." : "La entrega sigue en proceso con el proveedor." };
      }
    } catch {
      // Si no se puede consultar, no se arriesga una segunda entrega.
      await db.delivery.update({ where: { id: d.id }, data: { status: "FAILED", lockedAt: null } });
      if (!waiting) await db.order.updateMany({ where: { id: order.id, status: "PROCESSING" }, data: { status: "DELIVERY_FAILED" } });
      return { ok: false, message: "No se pudo verificar la transacción anterior con el proveedor. No se reintentó." };
    }
  }

  // Con transacción anterior fallida (confirmado): clave nueva. Sin transacción registrada: misma clave,
  // así un pedido que sí llegó al proveedor (p. ej. tras un corte de red) no se cobra ni entrega dos veces.
  await runDelivery(d.id, providerForDelivery, d.providerRef ? `topup-${order.id}-r${d.attempts + 1}` : d.idempotencyKey);
  const after = await db.order.findUnique({ where: { id: order.id } });
  return { ok: after?.status === "DELIVERED", message: after ? ORDER_STATUS_META[after.status].label : "—" };
}

/** Estado de los cobros iniciados para una orden (links de pago guardados en CHECKOUT_STARTED). */
async function checkoutsOf(orderId: string, provider: NonNullable<ReturnType<typeof getPaymentProvider>>): Promise<VerifiedPayment[]> {
  if (!provider.getCheckout) return [];
  const events = await db.orderEvent.findMany({ where: { orderId, type: "CHECKOUT_STARTED" }, orderBy: { createdAt: "desc" }, take: 20, select: { data: true } });
  // Los links se consultan a la vez (antes uno tras otro): la página del pedido responde antes.
  const refs = events.map((e) => e.data as { provider?: string; checkoutRef?: string } | null).filter((d) => d?.provider === provider.id && !!d.checkoutRef);
  const found = await Promise.all(refs.map((d) => provider.getCheckout!(d!.checkoutRef!).catch(() => null)));
  return found.filter((v): v is VerifiedPayment => !!v);
}

/**
 * Webhook de pago aprobado: además de la firma, se confirma con la pasarela el estado real de los cobros
 * iniciados para esa orden (no se puede falsificar con la llave secreta). Las pasarelas sin consulta de
 * cobros (getCheckout) quedan solo con la verificación por firma.
 */
export async function confirmApprovedWebhook(providerId: string, p: VerifiedPayment): Promise<boolean> {
  if (p.status !== "APPROVED") return true;
  const provider = getPaymentProvider(providerId);
  if (!provider || (!provider.getCheckout && !provider.confirmByPayment)) return true;
  const order = await db.order.findUnique({ where: { number: p.reference }, select: { id: true } });
  if (!order) {
    // No debería pasar (el enlace de pago vence con el pedido), pero si llega un cobro de un pedido que ya no existe
    // (p. ej. se borró por estar cancelado), el equipo se entera para revisarlo en la pasarela y devolverlo.
    await alertUnknownPayment(providerId, p).catch(() => {});
    return false;
  }
  const fromGateway = await checkoutsOf(order.id, provider);
  // ePayco: el cobro se conoce por su referencia (ref_payco), que se consulta directamente a la pasarela.
  if (provider.confirmByPayment && !gatewayConfirms(p, fromGateway)) {
    const direct = await provider.getPayment(p.providerRef).catch(() => null);
    if (direct) fromGateway.push(direct);
  }
  return gatewayConfirms(p, fromGateway);
}

/** Aviso al equipo, una vez por referencia: cobro aprobado de un pedido que no existe en la tienda. */
async function alertUnknownPayment(providerId: string, p: VerifiedPayment) {
  const key = `${providerId}:${p.reference}`.slice(0, 190);
  if (await db.auditLog.count({ where: { action: "payment.unknown_order", entityId: key } })) return;
  await audit({ actorId: null, action: "payment.unknown_order", entity: "Payment", entityId: key, data: { amount: p.amount, currency: p.currency, providerRef: p.providerRef } });
  await notifyStaffUnknownPayment(p.reference, formatCharge(p.amount, p.currency), providerId);
}

const pendingChecks = new Map<string, number>();

/**
 * Pago pendiente: pregunta a la pasarela por los cobros iniciados y aplica solo los aprobados
 * (los rechazos los informa el webhook; así no se repiten avisos en cada consulta).
 * Se limita a una consulta cada 15 s por orden.
 */
export async function checkPendingPayment(orderId: string): Promise<boolean> {
  const last = pendingChecks.get(orderId) ?? 0;
  if (Date.now() - last < 15_000) return false;
  pendingChecks.set(orderId, Date.now());
  if (pendingChecks.size > 5000) pendingChecks.clear();

  const order = await db.order.findUnique({ where: { id: orderId }, select: { id: true, status: true, paymentProvider: true } });
  if (!order || order.status !== "PENDING_PAYMENT") return false;
  const provider = getPaymentProvider(order.paymentProvider);
  if (!provider?.isEnabled() || (!provider.getCheckout && !provider.confirmByPayment)) return false;
  const found = await checkoutsOf(order.id, provider);
  // Pasarelas con referencia por transacción (ePayco): los cobros que quedaron pendientes (p. ej. PSE) se vuelven a consultar.
  if (provider.confirmByPayment) {
    const pending = await db.payment.findMany({ where: { orderId: order.id, provider: provider.id, status: "PENDING" }, select: { providerRef: true }, take: 5 });
    for (const r of pending) {
      const v = await provider.getPayment(r.providerRef).catch(() => null);
      if (v) found.push(v);
    }
  }
  let applied = false;
  for (const v of found) {
    if (v.status !== "APPROVED") continue;
    await applyVerifiedPayment(provider.id, v, `POLL:${provider.id}`);
    applied = true;
  }
  return applied;
}

/**
 * El cliente volvió de la pasarela con la referencia del cobro (ePayco agrega ?ref_payco=…). La referencia sola no
 * prueba nada: se consulta a la pasarela y se aplica lo que ella informe (y solo si el cobro es de este pedido).
 * Devuelve el pedido si el enlace es válido.
 */
export async function applyGatewayReturn(number: string, token: string, providerRef: string | null) {
  const order = await db.order.findUnique({ where: { number }, select: { id: true, number: true, trackingToken: true, paymentProvider: true } });
  if (!order || !token || !safeEqual(order.trackingToken, token)) return null;
  const provider = getPaymentProvider(order.paymentProvider);
  if (providerRef && provider?.isEnabled() && provider.confirmByPayment) {
    const v = await provider.getPayment(providerRef).catch((e) => {
      console.warn(`[orders] no se pudo consultar el cobro al volver de ${provider.id}:`, (e as Error).message);
      return null;
    });
    if (v && v.reference === order.number) await applyVerifiedPayment(provider.id, v, `RETURN:${provider.id}`);
  }
  return order;
}

/**
 * Revisa pagos pendientes recientes por si el aviso de la pasarela se demora o no llega. El mantenimiento mira las
 * últimas 3 h; el vigilante de la tienda, cada 20 s, los pedidos de la última media hora (así se entregan al instante).
 */
export async function pollPendingPayments(opts: { sinceMs?: number } = {}): Promise<number> {
  const since = new Date(Date.now() - (opts.sinceMs ?? 3 * 3600_000));
  const orders = await db.order.findMany({
    where: { status: "PENDING_PAYMENT", createdAt: { gte: since }, events: { some: { type: "CHECKOUT_STARTED" } } },
    orderBy: { createdAt: "desc" },
    take: 25,
    select: { id: true },
  });
  let applied = 0;
  for (const o of orders) if (await checkPendingPayment(o.id).catch(() => false)) applied++;
  return applied;
}

/**
 * Pedido cancelado por falta de pago (vencido): se pregunta a la pasarela si el cliente igual pagó después. Los avisos
 * de pago (webhooks) pueden no llegar, y sin esta consulta ese dinero quedaría en la pasarela sin pedido. Si lo pagó,
 * applyVerifiedPayment lo pasa a pagado (verificando el monto) y lo entrega. Los pedidos que canceló el equipo no se
 * tocan. Devuelve true si se aplicó un pago.
 */
export async function recheckCancelledPayment(orderId: string): Promise<boolean> {
  const order = await db.order.findUnique({
    where: { id: orderId },
    select: { id: true, status: true, paymentProvider: true, payments: { select: { status: true } }, events: { where: { type: "EXPIRED" }, select: { id: true }, take: 1 } },
  });
  if (!order || order.status !== "CANCELLED" || !order.events.length) return false;
  if (order.payments.some((p) => p.status === "APPROVED" || p.status === "VOIDED")) return false;
  const provider = getPaymentProvider(order.paymentProvider);
  if (!provider?.isEnabled() || !provider.getCheckout) return false;
  let applied = false;
  for (const v of await checkoutsOf(order.id, provider)) {
    if (v.status !== "APPROVED") continue;
    await applyVerifiedPayment(provider.id, v, `POLL:${provider.id}`);
    applied = true;
  }
  return applied;
}

let lastCancelledSweep = 0;

/** Mantenimiento (cada 20 min): pagos que llegaron después de vencer el pedido (canceladas en las últimas 12 h). */
export async function pollCancelledPayments(): Promise<number> {
  if (Date.now() - lastCancelledSweep < 20 * 60_000) return 0;
  lastCancelledSweep = Date.now();
  const orders = await db.order.findMany({
    where: {
      status: "CANCELLED",
      cancelledAt: { gte: new Date(Date.now() - 12 * 3600_000) },
      AND: [{ events: { some: { type: "EXPIRED" } } }, { events: { some: { type: "CHECKOUT_STARTED" } } }],
    },
    orderBy: { cancelledAt: "desc" },
    take: 40,
    select: { id: true },
  });
  let applied = 0;
  for (const o of orders) if (await recheckCancelledPayment(o.id).catch(() => false)) applied++;
  return applied;
}

export async function reconcilePayment(orderId: string, actor: string): Promise<{ ok: boolean; message: string }> {
  const order = await db.order.findUnique({ where: { id: orderId }, include: { payments: true } });
  if (!order) return { ok: false, message: "Orden no encontrada." };
  const provider = getPaymentProvider(order.paymentProvider);
  if (!provider || provider.missingConfig().length) return { ok: false, message: "La pasarela de esta orden no está configurada." };

  const found: VerifiedPayment[] = [];
  for (const p of order.payments) {
    const v = await provider.getPayment(p.providerRef);
    if (v) found.push(v);
  }
  if (provider.findByReference) {
    for (const v of await provider.findByReference(order.number)) {
      if (!found.some((f) => f.providerRef === v.providerRef)) found.push(v);
    }
  }
  for (const v of await checkoutsOf(order.id, provider)) {
    if (!found.some((f) => f.providerRef === v.providerRef)) found.push(v);
  }
  await addEvent(order.id, "RECONCILE", `Conciliación consultada a ${provider.displayName}: ${found.length} transacción(es).`, actor);
  if (found.length === 0) return { ok: true, message: "La pasarela no reporta transacciones para esta orden." };
  for (const v of found) await applyVerifiedPayment(provider.id, v, `RECONCILE:${actor}`);
  return { ok: true, message: `Se aplicaron ${found.length} transacción(es) informadas por la pasarela.` };
}

export async function transitionOrder(orderId: string, to: OrderStatusValue, actor: string, reason: string) {
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order) return { ok: false, message: "Orden no encontrada." };
  if (!canTransitionManually(order.status, to)) {
    return { ok: false, message: `No se permite pasar de "${ORDER_STATUS_META[order.status].label}" a "${ORDER_STATUS_META[to].label}".` };
  }
  const now = new Date();
  const res = await db.order.updateMany({
    where: { id: order.id, status: order.status },
    data: { status: to, ...(to === "CANCELLED" ? { cancelledAt: now } : {}), ...(to === "REFUNDED" ? { refundedAt: now } : {}) },
  });
  if (res.count !== 1) return { ok: false, message: "La orden cambió mientras tanto. Recarga la página." };
  if (to === "CANCELLED") {
    if (order.type === "ACCOUNT") await releaseReservation(order.id);
    await releaseRedemption(order.id);
  }
  await addEvent(order.id, "STATUS_CHANGED", `${ORDER_STATUS_META[order.status].label} → ${ORDER_STATUS_META[to].label}. ${reason}`.trim(), actor);
  await addEvent(order.id, "STATUS_PUBLIC", ORDER_STATUS_META[to].customer, "SYSTEM", { public: true });
  if (to === "REFUNDED") void notifyOrder(order.id, "refunded").catch(() => {});
  if (to === "CANCELLED") void notifyOrder(order.id, "cancelled").catch(() => {});
  return { ok: true, message: "Estado actualizado." };
}

// ---------------------------------------------------------------------
// Recargas con error o detenidas: verificar en el proveedor o confirmar a mano
// ---------------------------------------------------------------------

/** Estados de una recarga pagada que todavía no figura como entregada. */
const UNDELIVERED_PAID = ["PAID", "PROCESSING", "DELIVERY_FAILED"] as const;

/** Registro de entrega de un pedido que no lo tiene (p. ej. se detuvo antes de llegar al proveedor). */
async function ensureDelivery(order: Order, providerId: string) {
  const existing = await db.delivery.findUnique({ where: { orderId: order.id } });
  if (existing) return existing;
  return db.delivery.create({ data: { orderId: order.id, provider: providerId, idempotencyKey: `manual-${order.id}`, status: "PROCESSING", simulated: false, attempts: 0 } });
}

/**
 * «Verificar en Central One»: busca la orden en el proveedor (por su referencia o, si no la tiene, por la nota
 * «Pedido VX-…» que lleva cada orden) y aplica lo que diga: completada → Entregado (con correo al cliente).
 */
export async function verifyDeliveryWithProvider(orderId: string, actor: string): Promise<{ ok: boolean; message: string }> {
  const order = await db.order.findUnique({ where: { id: orderId }, include: { delivery: true } });
  if (!order || order.type !== "TOPUP") return { ok: false, message: "Solo aplica a recargas." };
  if (!(UNDELIVERED_PAID as readonly string[]).includes(order.status)) return { ok: false, message: `El pedido está «${ORDER_STATUS_META[order.status].label}»: no hay nada que verificar.` };
  const provider = order.delivery ? getTopUpProvider(order.delivery.provider) ?? activeTopUpProvider() : activeTopUpProvider();
  if (!provider) return { ok: false, message: "No hay proveedor de recargas configurado." };

  let ref = order.delivery?.providerRef ?? null;
  if (!ref && provider.wholesale) {
    const recent = await provider.wholesale.orders(50).catch(() => []);
    ref = recent.find((o) => (o.note ?? "").includes(order.number))?.ref ?? null;
  }
  if (!ref) return { ok: false, message: `No encontramos el pedido ${order.number} entre las últimas 50 órdenes de ${provider.displayName}. Si en su portal aparece completado, márcalo como entregado a mano con su referencia.` };

  let r: TopUpResult;
  try {
    r = await provider.getTransactionStatus(ref);
  } catch (err) {
    return { ok: false, message: `No se pudo consultar a ${provider.displayName}: ${(err as Error).message}` };
  }
  const delivery = await ensureDelivery(order, provider.id);
  await addEvent(order.id, "DELIVERY_VERIFIED", `Verificado en ${provider.displayName} (${ref}): ${r.status === "SUCCESS" ? "completado" : r.status === "FAILED" ? "falló" : "en proceso"}.`, actor);
  if (r.status === "SUCCESS") {
    await applyDeliveryResult(delivery.id, r, actor);
    return { ok: true, message: `${provider.displayName} confirma la entrega (${r.message ?? ref}). El pedido quedó Entregado y el cliente recibió el correo.` };
  }
  if (r.status === "FAILED") {
    // Falló en el proveedor: el pedido pasa a «Entrega fallida» para que aparezca «Reintentar entrega» (antes se
    // quedaba «En procesamiento» y no había cómo reintentar). No se avisa de nuevo al cliente.
    await db.delivery.update({ where: { id: delivery.id }, data: { providerRef: ref, status: "FAILED", lastError: (r.message ?? "El proveedor no completó la orden").slice(0, 500), lockedAt: null } });
    await db.order.updateMany({ where: { id: order.id, status: { in: ["PAID", "PROCESSING"] } }, data: { status: "DELIVERY_FAILED" } });
    return { ok: false, message: `${provider.displayName} dice que la orden no se completó: ${r.message ?? "sin detalle"}. El pedido quedó en «Entrega fallida»: reintenta la entrega o reembolsa.` };
  }
  await db.delivery.update({ where: { id: delivery.id }, data: { providerRef: ref, status: "PROCESSING", lastError: null } });
  await db.order.updateMany({ where: { id: order.id, status: { in: ["PAID", "DELIVERY_FAILED"] } }, data: { status: "PROCESSING" } });
  return { ok: true, message: `${provider.displayName} todavía la está procesando. El pedido quedó «En procesamiento» y se actualiza solo cuando termine.` };
}

/**
 * «Marcar como entregado»: el equipo confirma a mano una recarga que en el portal del proveedor figura completada
 * (p. ej. el proveedor no respondió a tiempo). Exige la referencia del proveedor; no toca pagos.
 */
export async function markTopupDeliveredManually(orderId: string, actor: string, reference: string): Promise<{ ok: boolean; message: string }> {
  const ref = reference.trim().slice(0, 120);
  if (ref.length < 3) return { ok: false, message: "Escribe la referencia del pedido en Central One (la ves en su portal)." };
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order || order.type !== "TOPUP") return { ok: false, message: "Solo aplica a recargas." };
  if (!(UNDELIVERED_PAID as readonly string[]).includes(order.status)) return { ok: false, message: `Solo se puede marcar como entregado un pedido pagado sin entregar (este está «${ORDER_STATUS_META[order.status].label}»).` };
  const provider = activeTopUpProvider();
  const delivery = await ensureDelivery(order, provider?.id ?? "manual");
  const res = await db.order.updateMany({ where: { id: order.id, status: order.status }, data: { status: "DELIVERED", deliveredAt: new Date() } });
  if (res.count !== 1) return { ok: false, message: "El pedido cambió mientras tanto. Recarga la página." };
  await db.delivery.update({ where: { id: delivery.id }, data: { status: "SUCCESS", providerRef: delivery.providerRef ?? ref, lastError: null, lockedAt: null } });
  await addEvent(order.id, "STATUS_CHANGED", `${ORDER_STATUS_META[order.status].label} → Entregado (confirmado a mano en el portal del proveedor, ref. ${ref}).`, actor);
  await addEvent(order.id, "DELIVERED", "Nuestro equipo confirmó la entrega con el proveedor.", "SYSTEM", { public: true });
  void notifyOrder(order.id, "delivered").catch(() => {});
  return { ok: true, message: "Pedido marcado como Entregado. El cliente recibió el correo de entrega." };
}

/** Entrega de cuentas: la confirma el equipo tras el traspaso seguro (no implica pagos). */
export async function markAccountDelivered(orderId: string, actor: string, note: string) {
  const res = await db.order.updateMany({
    where: { id: orderId, type: "ACCOUNT", status: "PROCESSING" },
    data: { status: "DELIVERED", deliveredAt: new Date() },
  });
  if (res.count !== 1) return { ok: false, message: "La orden debe estar en procesamiento (pago confirmado)." };
  await addEvent(orderId, "ACCOUNT_DELIVERED", `Entrega confirmada por el equipo. ${note}`.trim(), actor);
  await addEvent(orderId, "DELIVERED", "La entrega de la cuenta fue completada.", "SYSTEM", { public: true });
  await postSystemMessage(orderId, "Entrega completada. Cambia la contraseña y el correo de recuperación si aún no lo hiciste. El chat sigue abierto 7 días por si necesitas algo.");
  void notifyOrder(orderId, "delivered").catch(() => {});
  return { ok: true, message: "Entrega registrada." };
}

async function releaseReservation(orderId: string) {
  await db.accountListing.updateMany({
    where: { reservedOrderId: orderId, status: "RESERVED" },
    data: { status: "PUBLISHED", reservedOrderId: null, reservedUntil: null },
  });
}

// ---------------------------------------------------------------------
// Mantenimiento (cron)
// ---------------------------------------------------------------------

/**
 * Recordatorio de pago: un correo por pedido que llegó a la pasarela pero no se pagó, cuando pasó un tercio
 * del tiempo para pagar (20 min en recargas) y todavía le quedan al menos 8 min. Una sola vez por pedido.
 */
export async function sendPaymentReminders(now = new Date()): Promise<number> {
  // En mantenimiento no se pide pagar: no se podría entregar.
  if (maintenanceNotice(await getSettings())) return 0;
  const candidates = await db.order.findMany({
    where: {
      status: "PENDING_PAYMENT",
      createdAt: { gte: new Date(now.getTime() - 3 * 3600_000), lte: new Date(now.getTime() - 7 * 60_000) },
      expiresAt: { gt: new Date(now.getTime() + 8 * 60_000) },
      events: { some: { type: "CHECKOUT_STARTED" } },
      notifications: { none: { template: "payment_reminder" } },
    },
    select: { id: true, createdAt: true, expiresAt: true },
    orderBy: { createdAt: "asc" },
    take: 50,
  });
  const due = candidates.filter((o) => now.getTime() - o.createdAt.getTime() >= (o.expiresAt.getTime() - o.createdAt.getTime()) / 3);
  for (const o of due) await notifyOrder(o.id, "payment_reminder").catch(() => {});
  return due.length;
}

export async function expireStaleOrders() {
  const stale = await db.order.findMany({
    where: { status: "PENDING_PAYMENT", expiresAt: { lt: new Date() } },
    select: { id: true, type: true, events: { where: { type: "CHECKOUT_STARTED" }, select: { id: true }, take: 1 } },
    take: 200,
  });
  let cancelled = 0;
  for (const o of stale) {
    // Última consulta a la pasarela antes de cancelar si el cliente llegó a abrir el pago (por si el aviso nunca llegó,
    // p. ej. si el mantenimiento estuvo detenido y el pedido ya salió de la revisión de las últimas 3 h).
    if (o.events.length && (await checkPendingPayment(o.id).catch(() => false))) continue;
    const r = await db.order.updateMany({ where: { id: o.id, status: "PENDING_PAYMENT" }, data: { status: "CANCELLED", cancelledAt: new Date() } });
    if (r.count) {
      cancelled++;
      if (o.type === "ACCOUNT") await releaseReservation(o.id);
      await releaseRedemption(o.id);
      await addEvent(o.id, "EXPIRED", "El tiempo para completar el pago terminó y el pedido se canceló automáticamente.", "SYSTEM", { public: true });
    }
  }
  return cancelled;
}

export async function pollPendingDeliveries() {
  const pending = await db.delivery.findMany({
    where: { status: "PROCESSING", providerRef: { not: null }, updatedAt: { lt: new Date(Date.now() - 60_000) } },
    take: 50,
  });
  let updated = 0;
  for (const d of pending) {
    const provider = getTopUpProvider(d.provider);
    if (!provider?.isEnabled()) continue;
    try {
      const r = await provider.getTransactionStatus(d.providerRef!);
      if (r.status !== "PENDING") {
        await applyDeliveryResult(d.id, r, `POLL:${provider.id}`);
        updated++;
      }
    } catch (err) {
      await db.delivery.update({ where: { id: d.id }, data: { lastError: (err as Error).message.slice(0, 500) } });
    }
  }
  return updated;
}

/** Consulta al proveedor una entrega en curso al abrir el pedido (sin esperar al cron ni al webhook). */
export async function refreshDeliveryIfStale(orderId: string, minAgeMs = 8_000) {
  const d = await db.delivery.findUnique({ where: { orderId } });
  if (!d || d.status !== "PROCESSING" || !d.providerRef || Date.now() - d.updatedAt.getTime() < minAgeMs) return;
  const provider = getTopUpProvider(d.provider);
  if (!provider?.isEnabled()) return;
  // Marca la consulta (updatedAt) para no repetirla en cada recarga de la página.
  const claimed = await db.delivery.updateMany({ where: { id: d.id, updatedAt: d.updatedAt }, data: { lockedAt: new Date() } });
  if (claimed.count !== 1) return;
  try {
    const r = await provider.getTransactionStatus(d.providerRef);
    if (r.status !== "PENDING") await applyDeliveryResult(d.id, r, `POLL:${provider.id}`);
  } catch (err) {
    await db.delivery.update({ where: { id: d.id }, data: { lastError: (err as Error).message.slice(0, 500) } });
  }
}

/** Reintenta solas las entregas que fallaron antes de llegar al proveedor (saldo, agotado, red), hasta 6 intentos. */
export async function retryStuckDeliveries() {
  const stuck = await db.delivery.findMany({
    where: {
      status: "FAILED",
      providerRef: null,
      attempts: { lt: 6 },
      updatedAt: { lt: new Date(Date.now() - 5 * 60_000) },
      order: { status: "DELIVERY_FAILED", type: "TOPUP" },
      OR: [{ lastError: { startsWith: "[insufficient_balance]" } }, { lastError: { startsWith: "[out_of_stock]" } }, { lastError: { startsWith: "[rate_limited]" } }, { lastError: { startsWith: "[network]" } }, { lastError: { startsWith: "[http_5" } }],
    },
    select: { orderId: true },
    take: 20,
  });
  let retried = 0;
  for (const d of stuck) {
    const r = await retryDelivery(d.orderId, "SYSTEM:auto-reintento");
    if (r.ok) retried++;
  }
  return retried;
}

/**
 * Fragmentos y cajas Evo dentro de su plazo de 24 h cuyo último intento no se completó: se reintentan solas, cada vez
 * más espaciado (15, 30 y luego cada 60 min), hasta que lleguen o venza el plazo. Como siempre, antes de comprar otra
 * vez se confirma con el proveedor que la orden anterior falló (nunca dos cobros por la misma entrega).
 */
export async function retryWaitingTokenDeliveries(now = Date.now()) {
  const waiting = await db.delivery.findMany({
    where: { status: "FAILED", updatedAt: { lt: new Date(now - 15 * 60_000) }, order: { status: "PROCESSING", type: "TOPUP", paidAt: { gte: new Date(now - TOKEN_DELIVERY_MAX_MS) } } },
    select: { orderId: true, attempts: true, updatedAt: true, order: { select: { type: true, itemSnapshot: true, paidAt: true, createdAt: true } } },
    orderBy: { updatedAt: "asc" },
    take: 30,
  });
  let retried = 0;
  for (const d of waiting) {
    if (!tokenWaiting(d.order, now)) continue;
    const waitMin = Math.min(60, 15 * 2 ** Math.max(0, d.attempts - 1));
    if (now - d.updatedAt.getTime() < waitMin * 60_000) continue;
    const r = await retryDelivery(d.orderId, "SYSTEM:auto-reintento-tokens").catch(() => ({ ok: false }));
    if (r.ok) retried++;
  }
  return retried;
}
