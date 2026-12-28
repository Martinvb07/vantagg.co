import Link from "next/link";
import { ChevronRight, ClipboardList, CreditCard, Gem as GemIcon, LifeBuoy, Radar, Users } from "lucide-react";
import { JsonLd } from "@/components/seo/json-ld";
import { HeroCarousel } from "@/components/store/hero-carousel";
import { PackCover } from "@/components/brand/covers";
import { currentSeason, seasonalBanner, seasonBanner } from "@/domain/season";
import { activeEventBanners } from "@/content/event-banners";
import { isEvoKind, packDetail, packPath, packTitle, passGroup } from "@/domain/packs";
import { EVO_REGION } from "@/domain/topup-regions";
import { ProductTile } from "@/components/store/product-tile";
import { formatNumber, packageTitle } from "@/lib/money";
import { db } from "@/lib/db";
import { BannerSlot } from "@/components/store/banner-slot";
import { LivePurchases } from "@/components/store/live-purchases";
import { TopMonth } from "@/components/store/top-month";
import { Container } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { env } from "@/lib/env";
import { accountsVisible, evoVisible, getPackages, getLiveDeliveries } from "@/server/catalog";
import { getSettings } from "@/server/settings";
import { getPublicRanking } from "@/server/ranking";
import { getPublicReviews, getReviewSummary } from "@/server/reviews";
import { ReviewsSection } from "@/components/reviews/reviews-section";
import { REVIEW_MIN_TO_SHOW } from "@/domain/reviews";
import type { Metadata } from "next";

// Canónica solo en el inicio (antes la heredaban todas las páginas sin canónica propia).
export const metadata: Metadata = { alternates: { canonical: "/" } };

export const dynamic = "force-dynamic";

function PackGrid({ packs }: { packs: Awaited<ReturnType<typeof getPackages>> }) {
  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-5 min-[480px]:grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 lg:gap-x-4">
      {packs.map((p) => (
        <ProductTile
          key={p.id}
          href={packPath(p)}
          cover={<PackCover p={p} />}
          title={packTitle(p, packageTitle)}
          meta={packDetail(p, formatNumber)}
          price={p.quote.price}
          original={p.quote.original}
          currency={p.currency}
          label={p.label}
          isDemo={p.isDemo}
          disabled={!p.available}
        />
      ))}
    </div>
  );
}

function RowHead({ title, sub, href, cta }: { title: string; sub?: string; href?: string; cta?: string }) {
  return (
    <div className="mb-4 flex items-end justify-between gap-4 sm:mb-5">
      <div>
        {/* xmas-title: ramita de acebo antes del título en Navidad (globals.css) */}
        <h2 className="xmas-title text-[20px] font-extrabold leading-tight tracking-tight sm:text-[26px]">{title}</h2>
        {sub && <p className="mt-0.5 text-[13px] text-fg-subtle">{sub}</p>}
      </div>
      {href && (
        <Link href={href} className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full bg-white/[0.05] pl-3.5 pr-2.5 text-[13px] font-medium text-fg-muted ring-1 ring-white/[0.08] hover:bg-white/10 hover:text-fg">
          {cta ?? "Ver todo"} <ChevronRight className="size-4" />
        </Link>
      )}
    </div>
  );
}

const SHORTCUTS = [
  { href: "/recargas", icon: GemIcon, label: "Diamantes" },
  { href: "/cuentas", icon: Users, label: "Cuentas" },
  { href: "/pedido", icon: Radar, label: "Rastrear pedido" },
  { href: "/cuenta", icon: ClipboardList, label: "Mis pedidos" },
  { href: "/medios-de-pago", icon: CreditCard, label: "Medios de pago" },
  { href: "/ayuda", icon: LifeBuoy, label: "Ayuda" },
];

export default async function HomePage() {
  const [packages, recent, settings, heroBanners, ranking] = await Promise.all([getPackages(), getLiveDeliveries(10).catch(() => ({ items: [], stats: { today: 0, diamondsTotal: 0 } })), getSettings(), db.promoBanner.findMany({ where: { placement: "TOP", active: true }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }], select: { id: true, title: true, imageUrl: true, imageMobileUrl: true, href: true } }).catch(() => []), getPublicRanking().catch(() => null)]);
  const [showAccounts, showEvo] = await Promise.all([accountsVisible(), evoVisible()]);
  // Opiniones: se muestran desde que hay REVIEW_MIN_TO_SHOW calificaciones (si la consulta falla, la sección no sale).
  const [reviewSummary, reviews] = await Promise.all([getReviewSummary().catch(() => null), getPublicReviews({ take: 6 }).catch(() => null)]);
  // Carrusel: los eventos de Free Fire vigentes (src/content/event-banners.ts, se apagan solos), el banner de la
  // temporada (Halloween o Navidad) y detrás los del panel, igual que siempre.
  // En Navidad, los banners del panel se ven en su versión navideña (sin tocar lo guardado).
  const seasonNow = currentSeason(settings.seasonTheme);
  const season = seasonBanner(seasonNow);
  // Orden: eventos de Free Fire vigentes (lo nuevo vende), luego el de la temporada y detrás los del panel.
  const banners = [...activeEventBanners().map((b) => seasonalBanner(b, seasonNow)), ...(season ? [season] : []), ...heroBanners.map((b) => seasonalBanner(b, seasonNow))];
  const shortcuts = showAccounts ? SHORTCUTS : SHORTCUTS.filter((s) => s.href !== "/cuentas");
  const diamondPacks = packages.filter((p) => !p.pass);
  const passes = packages.filter((p) => p.pass && !isEvoKind(p.pass));
  // Fragmentos y cajas Evo: solo los de LATAM y solo mientras haya a la venta (la sección se oculta y vuelve sola).
  const evo = showEvo ? packages.filter((p) => p.region === EVO_REGION) : [];
  const evoFrags = evo.filter((p) => p.pass && passGroup(p.pass) === "evo-frag");
  const evoBoxes = evo.filter((p) => p.pass && passGroup(p.pass) === "evo-box");
  const bonusPct = diamondPacks[0]?.diamonds ? Math.round((diamondPacks[0].bonusDiamonds / diamondPacks[0].diamonds) * 100) : 0;

  return (
    <>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "Organization",
          name: settings.legalName || settings.storeName,
          url: env.appUrl,
          ...(settings.instagram ? { sameAs: [settings.instagram] } : {}),
          ...(settings.supportEmail ? { email: settings.supportEmail } : {}),
        }}
      />
      <h1 className="sr-only">{showAccounts ? "Diamantes y cuentas de Free Fire en Colombia" : "Recarga de diamantes de Free Fire en Colombia"}</h1>

      <Container className="space-y-8 pb-2 pt-4 sm:space-y-12 sm:pb-6 sm:pt-7">
        <div className="space-y-5">
          {banners.length > 0 && <HeroCarousel banners={banners} />}

          {/* Accesos rápidos */}
          {/* Celular: fila deslizable de íconos tipo app. Escritorio: rejilla de tarjetas. */}
          <nav
            aria-label="Accesos rápidos"
            className={cn(
              "-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:grid sm:gap-3 sm:overflow-visible sm:px-0 sm:pb-0",
              shortcuts.length === 6 ? "sm:grid-cols-6" : "sm:grid-cols-5",
            )}
          >
            {shortcuts.map(({ href, icon: Icon, label }) => (
              <Link
                key={label}
                href={href}
                className="group flex w-[76px] shrink-0 snap-start flex-col items-center gap-2 text-center sm:relative sm:w-auto sm:justify-center sm:overflow-hidden sm:rounded-[14px] sm:bg-ink-850 sm:px-2 sm:py-4 sm:ring-1 sm:ring-white/[0.06] sm:transition sm:hover:bg-ink-800 sm:hover:ring-white/15"
              >
                <span aria-hidden className="season-cap max-sm:hidden" />
                <span className="grid size-14 place-items-center rounded-[18px] bg-gradient-to-b from-ink-750 to-ink-850 shadow-[0_1px_0_0_rgb(255_255_255/0.06)_inset] ring-1 ring-white/[0.07] transition active:scale-95 sm:size-auto sm:bg-none sm:shadow-none sm:ring-0">
                  <Icon className="size-6 text-volt-300 transition-transform group-hover:-translate-y-0.5" strokeWidth={2.2} />
                </span>
                <span className="text-[12px] font-medium leading-tight text-fg-muted sm:text-[13px] sm:text-fg">{label}</span>
              </Link>
            ))}
          </nav>
        </div>

        {/* Recargas */}
        {diamondPacks.length > 0 && (
          <section id="diamantes" className="scroll-mt-24">
            <RowHead title="Recargas de diamantes" sub={bonusPct ? `Todos con +${bonusPct}% de bonus · precio final en pesos` : "Precio final en pesos"} href="/recargas" cta="Ver todo" />
            <PackGrid packs={diamondPacks} />
          </section>
        )}

        {/* Tarjetas y pases (membresías del juego), si están activas */}
        {passes.length > 0 && (
          <section id="tarjetas" className="scroll-mt-24">
            <RowHead title="Tarjetas y pases" sub="Membresías y pase Booyah · directo a tu ID" href="/recargas" cta="Ver todo" />
            <PackGrid packs={passes} />
          </section>
        )}

        {/* Armas Evo: fragmentos y, debajo, las cajas (como diamantes y tarjetas) */}
        {evoFrags.length > 0 && (
          <section id="fragmentos-evo" className="scroll-mt-24">
            <RowHead title="Fragmentos Evo" sub="Tokens para tus armas Evo · directo a tu ID" href="/fragmentos" cta="Ver todo" />
            <PackGrid packs={evoFrags} />
          </section>
        )}
        {evoBoxes.length > 0 && (
          <section id="cajas-evo" className="scroll-mt-24">
            <RowHead title="Cajas de fragmentos Evo" sub="Ábrelas en el juego y recibe tokens · directo a tu ID" href="/fragmentos" cta="Ver todo" />
            <PackGrid packs={evoBoxes} />
          </section>
        )}

        {/* Compras en vivo: últimas 10 compras pagadas (reales), se actualiza sola */}
        <LivePurchases initial={recent} />

        {/* Opiniones de compras verificadas (promedio real de todas las calificaciones) */}
        {reviewSummary && reviewSummary.count >= REVIEW_MIN_TO_SHOW && <ReviewsSection summary={reviewSummary} reviews={reviews?.items ?? []} />}

        <BannerSlot slot="HOME_TRUST" variant="wide" label="Cómo comprar" />

        {/* Top 3 del mes: entre los banners, en el lugar que antes ocupaban las cuentas (el catálogo sigue en /cuentas) */}
        {ranking && <TopMonth data={ranking} />}

        <BannerSlot slot="HOME_BOTTOM" variant="wide" label="Compra con confianza" />
      </Container>
    </>
  );
}
