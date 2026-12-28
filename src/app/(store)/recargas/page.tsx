/* eslint-disable @next/next/no-img-element */
import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRight, CircleAlert, Clock, KeyRound, Wallet } from "lucide-react";
import { TopUpCheckout } from "@/components/checkout/topup-checkout";
import { JsonLd } from "@/components/seo/json-ld";
import { Container, EmptyState } from "@/components/ui/primitives";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { formatMoney } from "@/lib/money";
import { evoVisible, getPackages, getTopupRegions, mainTopupRegion } from "@/server/catalog";
import { getDeliveryDelay } from "@/server/delivery-delay";
import { delayCopy, NO_DELAY } from "@/domain/delivery-delay";
import { publicPaymentOptions } from "@/server/integrations/payments";
import { activeTopUpProvider } from "@/server/integrations/topup";
import { getSettings } from "@/server/settings";
import { BannerSlot } from "@/components/store/banner-slot";
import { FindPlayerId } from "@/components/store/find-player-id";
import { redirect } from "next/navigation";
import { isEvoKind } from "@/domain/packs";
import { EVO_REGION } from "@/domain/topup-regions";
import { parsePaymentMethods } from "@/domain/payment-methods";
import { maintenanceNotice } from "@/domain/maintenance";
import { regionForCountry } from "@/domain/market";
import { visitorCountry } from "@/server/geo";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Recargar diamantes Free Fire en Colombia",
  description:
    "Compra diamantes de Free Fire con tu ID de jugador y paga en pesos colombianos. Verificación del ID antes de pagar y seguimiento del pedido hasta la entrega.",
  alternates: { canonical: "/recargas" },
};

export default async function RecargasPage({ searchParams }: { searchParams: Promise<{ paquete?: string; id?: string; region?: string }> }) {
  const { paquete, id, region } = await searchParams;
  const [regions, mainRegion, user, settings, hasEvo] = await Promise.all([getTopupRegions(), mainTopupRegion(), getCurrentUser(), getSettings(), evoVisible()]);
  // Todas las regiones activas (el cliente elige); si no hay ninguna configurada, la principal.
  const all = await getPackages({ regions: regions.length ? regions.map((r) => r.slug) : [mainRegion] });
  // Las Armas Evo (fragmentos, cajas y acceso Evo de LATAM) tienen su propia página: los enlaces viejos a uno de ellos
  // llevan allá mientras esté a la venta (si no, se queda aquí, en los diamantes).
  if (hasEvo && paquete && all.some((p) => p.slug === paquete && isEvoKind(p.pass) && p.region === EVO_REGION)) {
    redirect(`/fragmentos?${new URLSearchParams(Object.entries({ paquete, id, region }).filter(([, v]) => v) as [string, string][]).toString()}`);
  }
  const packages = all.filter((p) => !isEvoKind(p.pass));
  // Región: la del enlace; si no, la que corresponde al país del visitante (Brasil → Brasil, España → Europa…); si no, la principal.
  const { country } = await visitorCountry();
  const byCountry = regionForCountry(country, regions.map((r) => r.slug));
  const initialRegion = regions.find((r) => r.slug === region)?.slug ?? byCountry ?? (regions.some((r) => r.slug === mainRegion) ? mainRegion : (regions[0]?.slug ?? mainRegion));
  // Con sesión, se usa el ID de Free Fire guardado en el perfil si el enlace no trae uno.
  const profile = user ? await db.user.findUnique({ where: { id: user.id }, select: { ffPlayerId: true, marketingOptIn: true } }) : null;
  const savedId = !id ? profile?.ffPlayerId : null;
  const methods = parsePaymentMethods(settings.paymentMethods);
  const payments = publicPaymentOptions();
  const topup = activeTopUpProvider();
  const paused = maintenanceNotice(settings);
  // Retrasos generales en las entregas ahora mismo: aviso en el pago (se prende y se apaga solo).
  const delay = await getDeliveryDelay().catch(() => NO_DELAY);
  // «Desde $X» y datos para buscadores: diamantes de la región principal (las tarjetas y pases van aparte).
  const prices = packages.filter((p) => p.available && p.region === mainRegion && !p.pass).map((p) => p.quote.price);

  return (
    <>
      {prices.length > 0 && !packages.every((p) => p.isDemo) && (
        <JsonLd
          data={{
            "@context": "https://schema.org",
            "@type": "Product",
            name: "Diamantes Free Fire",
            description: "Recarga de diamantes de Free Fire por ID de jugador, con pago en pesos colombianos.",
            offers: { "@type": "AggregateOffer", priceCurrency: "COP", lowPrice: Math.min(...prices), highPrice: Math.max(...prices), offerCount: prices.length, url: `${env.appUrl}/recargas` },
          }}
        />
      )}
      <Container className="pb-4 pt-5 lg:pb-14 [body:has([data-paybar])_&]:pb-28 lg:[body:has([data-paybar])_&]:pb-14">
        <nav aria-label="Ruta" className="mb-5 flex items-center gap-1 text-[12.5px] text-fg-subtle">
          <Link href="/" className="hover:text-fg">
            Inicio
          </Link>
          <ChevronRight className="size-3.5" />
          <span className="text-fg-muted">Diamantes Free Fire</span>
        </nav>

        <div className="grid gap-6 lg:grid-cols-[360px_minmax(0,1fr)] lg:gap-8">
          {/* Producto (en celular sus bloques se reparten: ficha → compra → ayuda) */}
          <div className="contents lg:sticky lg:top-24 lg:block lg:self-start">
            <div className="flex gap-4 lg:block">
              <div className="relative aspect-square w-24 shrink-0 self-start overflow-hidden rounded-[14px] bg-[#0b0f14] ring-1 ring-white/[0.08] sm:w-32 lg:w-full">
                <span aria-hidden className="season-cap" />
                {settings.topupCoverUrl ? (
                  <img src={settings.topupCoverUrl} alt="Diamantes Free Fire" decoding="async" className="absolute inset-0 size-full object-cover" />
                ) : (
                  // En el celular se ve pequeña (96 px): se descarga la versión liviana; la grande solo en escritorio.
                  <img
                    src="/brand/diamantes-vantagg-720.webp"
                    srcSet="/brand/diamantes-vantagg-256.webp 256w, /brand/diamantes-vantagg-720.webp 720w"
                    sizes="(min-width: 1024px) 360px, (min-width: 640px) 128px, 96px"
                    alt="Diamantes Free Fire"
                    decoding="async"
                    className="absolute inset-0 size-full object-cover"
                  />
                )}
              </div>
              <div className="min-w-0 lg:mt-5">
                <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Diamantes Free Fire</h1>
                <p className="mt-1 text-[13.5px] text-fg-muted">
                  Recarga directa a tu ID{prices.length ? ` · desde ${formatMoney(Math.min(...prices))}` : ""}
                </p>
                <ul className="mt-3 flex flex-wrap gap-1.5 text-[12px]">
                  <li className="inline-flex items-center gap-1 rounded-md bg-white/[0.06] px-2 py-1 text-fg-muted">
                    <KeyRound className="size-3.5" /> Sin contraseña
                  </li>
                  <li className="inline-flex items-center gap-1 rounded-md bg-white/[0.06] px-2 py-1 text-fg-muted">
                    <Wallet className="size-3.5" /> Pago en COP
                  </li>
                  <li className="inline-flex items-center gap-1 rounded-md bg-white/[0.06] px-2 py-1 text-fg-muted">
                    <Clock className="size-3.5" /> Entrega automática
                  </li>
                </ul>
              </div>
            </div>

            <FindPlayerId className="max-lg:order-2 lg:mt-5" />

            {hasEvo && (
              <Link href="/fragmentos" className="group flex items-center gap-3 rounded-[12px] bg-ink-850 p-2.5 pr-4 ring-1 ring-white/[0.07] transition hover:ring-volt-400/40 max-lg:order-3 lg:mt-5">
                <img src="/brand/fragmentos-evo-256.webp" alt="" decoding="async" className="size-14 shrink-0 rounded-[10px] object-cover" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] font-semibold">Fragmentos Evo</span>
                  <span className="block text-[12.5px] text-fg-muted">Fragmentos y cajas Evo a tu ID</span>
                </span>
                <ChevronRight className="size-4 text-fg-subtle transition-transform group-hover:translate-x-0.5" />
              </Link>
            )}

            <BannerSlot slot="TOPUP_SIDE" variant="stack" label="Recordatorio" className="max-lg:order-3 lg:mt-5" />

            <p className="mt-3 hidden items-start gap-2 px-1 text-[12px] leading-relaxed text-fg-subtle lg:flex">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
              Tu pedido se marca como pagado solo cuando la pasarela lo confirma, y como entregado solo cuando el proveedor lo confirma.
            </p>
          </div>

          {/* Compra */}
          <div className="min-w-0 max-lg:order-1 lg:col-start-2 lg:row-start-1">
            {packages.length === 0 ? (
              <EmptyState title="No hay paquetes disponibles" description="El catálogo de recargas se está actualizando. Intenta más tarde." />
            ) : (
              <TopUpCheckout packages={packages} regions={regions} initialRegion={initialRegion} payments={payments} topupEnabled={!!topup && !paused} pausedNotice={paused} delayNotice={delay.active ? delayCopy(delay).checkout : null} askMarketing={!profile?.marketingOptIn} initialSlug={paquete} initialPlayerId={(id ?? savedId ?? undefined)?.slice(0, 12)} defaultEmail={user?.email} methods={methods} />
            )}
          </div>
        </div>
      </Container>
    </>
  );
}
