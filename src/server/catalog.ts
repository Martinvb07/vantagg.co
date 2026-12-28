import "server-only";
import { cache } from "react";
import type { AccountListing, AccountImage, AccountTag, DiamondPackage, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { hmacSha256Hex } from "@/lib/crypto";
import { getAuthSecret } from "@/lib/env";
import { quotePrice, type PriceQuote } from "@/domain/pricing";
import { evoSectionVisible, PASS_INFO, passKindOf, passOf, type PassKind } from "@/domain/packs";
import { compareRegions, DEFAULT_TOPUP_REGION, EVO_REGION, parseRegionList, regionFlag, regionLabel } from "@/domain/topup-regions";
import { formatNumber } from "@/lib/money";
import { medianSeconds } from "@/domain/reviews";
import { getSettings } from "./settings";

// ---------------------------------------------------------------------
// Paquetes de diamantes
// ---------------------------------------------------------------------

export type PackageView = Pick<
  DiamondPackage,
  "id" | "slug" | "name" | "diamonds" | "bonusDiamonds" | "currency" | "label" | "available" | "featured" | "isDemo" | "region"
> & { quote: PriceQuote; /** Tarjeta o pase (null en paquetes de diamantes). */ pass: PassKind | null };

export type TopupRegionView = { slug: string; label: string; flag: string | null; packages: number };

/** Regiones activas en la tienda (Panel → Proveedor) que tienen al menos un paquete visible. LATAM va primero. */
export async function getTopupRegions(): Promise<TopupRegionView[]> {
  const enabled = parseRegionList((await getSettings()).topupRegions);
  if (enabled.length === 0) return [];
  const counts = await db.diamondPackage.groupBy({ by: ["region"], where: { ...SELLABLE, region: { in: enabled } }, _count: { _all: true } });
  const names = await db.supplierProduct.findMany({ where: { regionSlug: { in: enabled } }, distinct: ["regionSlug"], select: { regionSlug: true, regionName: true } }).catch(() => []);
  return enabled
    .map((slug) => ({
      slug,
      label: regionLabel(slug, names.find((n) => n.regionSlug === slug)?.regionName),
      flag: regionFlag(slug),
      packages: counts.find((c) => c.region === slug)?._count._all ?? 0,
    }))
    .filter((r) => r.packages > 0)
    .sort(compareRegions);
}

/** Región principal (inicio, buscador): LATAM si está activa; si no, la primera activa. */
export async function mainTopupRegion(): Promise<string> {
  const enabled = parseRegionList((await getSettings()).topupRegions);
  return enabled.includes(DEFAULT_TOPUP_REGION) || enabled.length === 0 ? DEFAULT_TOPUP_REGION : enabled[0];
}

/**
 * Regla de la tienda: lo que no se puede comprar no se muestra. Un paquete inactivo, marcado «no disponible» en el
 * panel o agotado en el proveedor se oculta solo de la tienda (inicio, recargas, buscador, regiones) y vuelve a
 * aparecer solo cuando el proveedor lo tiene de nuevo (la sincronización del catálogo corre cada pocos minutos).
 */
export const SELLABLE = { active: true, available: true, supplierOutOfStock: false } satisfies Prisma.DiamondPackageWhereInput;

/** Paquetes visibles (solo los que se pueden comprar). Sin `regions`, solo los de la región principal. */
export async function getPackages(opts: { featuredOnly?: boolean; regions?: string[] } = {}): Promise<PackageView[]> {
  const regions = opts.regions ?? [await mainTopupRegion()];
  const rows = await db.diamondPackage.findMany({
    where: { ...SELLABLE, region: { in: regions }, ...(opts.featuredOnly ? { featured: true } : {}) },
    orderBy: [{ sortOrder: "asc" }, { diamonds: "asc" }],
  });
  const views = rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    diamonds: r.diamonds,
    bonusDiamonds: r.bonusDiamonds,
    currency: r.currency,
    label: r.label,
    available: r.available && !r.supplierOutOfStock,
    featured: r.featured,
    isDemo: r.isDemo,
    region: r.region,
    quote: quotePrice(r.price, r.compareAtPrice),
    pass: passOf(r),
  }));
  // Primero los diamantes (en su orden) y al final las tarjetas y pases.
  const rank = (v: PackageView) => (v.pass ? 1000 + PASS_INFO[v.pass].sort : 0);
  return views.map((v, i) => ({ v, i })).sort((a, b) => rank(a.v) - rank(b.v) || a.i - b.i).map(({ v }) => v);
}

// ---------------------------------------------------------------------
// Cuentas
// ---------------------------------------------------------------------

type ListingWithRels = AccountListing & { images: AccountImage[]; tags: AccountTag[] };

export type AccountCardView = {
  id: string;
  slug: string;
  title: string;
  level: number | null;
  skinsCount: number | null;
  chestsCount: number | null;
  rank: string | null;
  region: string;
  label: AccountListing["label"];
  status: AccountListing["status"];
  available: boolean;
  reservedTemporarily: boolean;
  inventoryVerified: boolean;
  isDemo: boolean;
  featured: boolean;
  image: { url: string; alt: string } | null;
  /** Fotos para deslizar en la tarjeta (las primeras 8, en orden). */
  images: Array<{ url: string; alt: string }>;
  imagesCount: number;
  tags: string[];
  currency: string;
  quote: PriceQuote;
};

export function listingAvailability(l: Pick<AccountListing, "status" | "reservedUntil">, now = new Date()) {
  const reservationExpired = l.status === "RESERVED" && (!l.reservedUntil || l.reservedUntil < now);
  return {
    available: l.status === "PUBLISHED" || reservationExpired,
    reservedTemporarily: l.status === "RESERVED" && !reservationExpired,
  };
}

function toCard(l: ListingWithRels): AccountCardView {
  const sorted = [...l.images].sort((a, b) => a.sortOrder - b.sortOrder);
  const img = sorted[0];
  return {
    id: l.id,
    slug: l.slug,
    title: l.title,
    level: l.level,
    skinsCount: l.skinsCount,
    chestsCount: l.chestsCount,
    rank: l.rank,
    region: l.region,
    label: l.label,
    status: l.status,
    ...listingAvailability(l),
    inventoryVerified: l.inventoryVerified,
    isDemo: l.isDemo,
    featured: l.featured,
    image: img ? { url: img.url, alt: img.alt || l.title } : null,
    images: sorted.slice(0, 8).map((i) => ({ url: i.url, alt: i.alt || l.title })),
    imagesCount: l.images.length,
    tags: l.tags.map((t) => t.tag),
    currency: l.currency,
    quote: quotePrice(l.price, l.compareAtPrice),
  };
}

export type AccountFilters = {
  q?: string;
  minPrice?: number;
  maxPrice?: number;
  minLevel?: number;
  maxLevel?: number;
  regions?: string[];
  verifiedOnly?: boolean;
  ranks?: string[];
  tags?: string[];
  sort?: "recent" | "price_asc" | "price_desc" | "level_desc";
  featuredOnly?: boolean;
  take?: number;
};

/**
 * Cuentas que se pueden comprar ahora: publicadas, o reservadas cuya reserva ya venció (igual que listingAvailability).
 * Las reservadas en otro checkout y las vendidas no se muestran en la tienda; si la reserva vence, vuelven solas.
 */
export function buyableAccountsWhere(now = new Date()): Prisma.AccountListingWhereInput {
  return { OR: [{ status: "PUBLISHED" }, { status: "RESERVED", OR: [{ reservedUntil: null }, { reservedUntil: { lt: now } }] }] };
}

export async function getAccounts(f: AccountFilters = {}): Promise<AccountCardView[]> {
  const where: Prisma.AccountListingWhereInput = {
    AND: [buyableAccountsWhere()],
    ...(f.featuredOnly ? { featured: true } : {}),
    ...(f.minPrice != null || f.maxPrice != null ? { price: { gte: f.minPrice, lte: f.maxPrice } } : {}),
    ...(f.minLevel != null || f.maxLevel != null ? { level: { gte: f.minLevel, lte: f.maxLevel } } : {}),
    ...(f.regions?.length ? { region: { in: f.regions } } : {}),
    ...(f.verifiedOnly ? { inventoryVerified: true } : {}),
    ...(f.ranks?.length ? { rank: { in: f.ranks } } : {}),
    ...(f.tags?.length ? { tags: { some: { tag: { in: f.tags } } } } : {}),
    ...(f.q ? { OR: [{ title: { contains: f.q } }, { description: { contains: f.q } }, { rank: { contains: f.q } }] } : {}),
  };
  const orderBy: Prisma.AccountListingOrderByWithRelationInput[] =
    f.sort === "price_asc"
      ? [{ price: "asc" }]
      : f.sort === "price_desc"
        ? [{ price: "desc" }]
        : f.sort === "level_desc"
          ? [{ level: "desc" }]
          : [{ featured: "desc" }, { createdAt: "desc" }];

  const rows = await db.accountListing.findMany({ where, orderBy, take: f.take ?? 60, include: { images: true, tags: true } });
  return rows.map((r) => toCard(r)).filter((c) => c.available);
}

export async function getAccountFacets() {
  const rows = await db.accountListing.findMany({
    where: buyableAccountsWhere(),
    select: { rank: true, price: true, region: true, tags: { select: { tag: true } } },
  });
  const tally = (list: Array<string | null>) => {
    const m: Record<string, number> = {};
    for (const x of list) if (x) m[x] = (m[x] ?? 0) + 1;
    return m;
  };
  const tagCounts = tally(rows.flatMap((r) => r.tags.map((t) => t.tag)));
  const rankCounts = tally(rows.map((r) => r.rank));
  const top = (m: Record<string, number>, n: number) => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
  return {
    total: rows.length,
    rankCounts,
    regionCounts: tally(rows.map((r) => r.region)),
    tags: Object.keys(tagCounts).sort(),
    tagCounts,
    popular: [
      ...top(tagCounts, 4).map((v) => ({ kind: "caracteristica" as const, value: v })),
      ...top(rankCounts, 2).map((v) => ({ kind: "rango" as const, value: v })),
    ],
  };
}

export type AccountFacets = Awaited<ReturnType<typeof getAccountFacets>>;

export async function getAccountBySlug(slug: string) {
  const l = await db.accountListing.findUnique({
    where: { slug },
    include: { images: { orderBy: { sortOrder: "asc" } }, tags: true },
  });
  if (!l || !["PUBLISHED", "RESERVED", "SOLD"].includes(l.status)) return null;
  return {
    ...toCard(l),
    description: l.description,
    emailStatus: l.emailStatus === "CONFIRMED" || l.emailStatus === "PENDING" ? l.emailStatus : null,
    inventoryVerifiedAt: l.inventoryVerifiedAt,
    images: l.images.map((i) => ({ url: i.url, alt: i.alt || l.title })),
    sold: l.status === "SOLD",
    updatedAt: l.updatedAt,
  };
}

export type AccountDetail = NonNullable<Awaited<ReturnType<typeof getAccountBySlug>>>;

export async function getRelatedAccounts(excludeId: string, take = 3) {
  const all = await getAccounts({ take: take + 1 });
  return all.filter((a) => a.id !== excludeId).slice(0, take);
}

// ---------------------------------------------------------------------
// Entregas recientes (datos reales, anonimizados)
// ---------------------------------------------------------------------

/**
 * Últimas entregas confirmadas. Solo se muestra el producto, el ID de jugador
 * enmascarado y el tiempo transcurrido. Nunca incluye pedidos de prueba.
 */
/** Entrega pública de «Entregas en vivo»: sin datos personales (ID de jugador enmascarado). */
export type LivePurchase = {
  key: string;
  kind: "TOPUP" | "ACCOUNT";
  diamonds: number | null; // total recibido (base + bonus); null en cuentas y tarjetas
  bonus: number | null;
  /** Nombre de la tarjeta, el pase o el fragmento/caja Evo (null en diamantes y cuentas). */
  title: string | null;
  /** Fragmentos o cajas Evo (salen en el feed con su ícono; no cuentan en las cifras). */
  evo: boolean;
  player: string | null;
  at: string; // momento de la compra (pago; ISO)
  deliverySec: number | null; // del pago a la entrega
};
/** typicalSec: mediana de pago → entrega de los últimos 30 días (null si hay pocas entregas para decirlo). */
/** diamondsTotal: todos los diamantes entregados desde que abrió la tienda (solo sube; antes era una ventana de 30 días que bajaba sola). */
export type LiveStats = { today: number; diamondsTotal: number; typicalSec?: number | null };
export type LiveData = { items: LivePurchase[]; stats: LiveStats };

/** «12****89»: solo los dos primeros y los dos últimos dígitos del ID de jugador (largo fijo, no revela cuántos tiene). */
function maskPlayerId(id: string | null): string | null {
  const d = (id ?? "").replace(/\D/g, "");
  if (d.length < 6) return null;
  return `${d.slice(0, 2)}****${d.slice(-2)}`;
}

type Snap = { name?: string; diamonds?: number; bonusDiamonds?: number };
/** Pedido de fragmentos o cajas Evo (por el nombre guardado en el pedido). */
const isEvoStockOrder = (type: string, snap: Snap) => type === "TOPUP" && !snap.diamonds && /^evo-(frag|box)-/.test(passKindOf(snap.name ?? "") ?? "");
const DELIVERED = { status: "DELIVERED", isTest: false, deliveredAt: { not: null }, paidAt: { not: null } } as const;

/**
 * Diamantes entregados en total (diamantes + bonus de cada recarga real entregada, sin pedidos de prueba). Se suma en
 * la base de datos para no traer todos los pedidos; tarjetas, pases y Evo no suman diamantes.
 */
export async function deliveredDiamondsTotal(): Promise<number> {
  const rows = await db.$queryRaw<{ total: bigint | number | string | null }[]>`
    SELECT COALESCE(SUM(
      COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(itemSnapshot, '$.diamonds')) AS UNSIGNED), 0) +
      COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(itemSnapshot, '$.bonusDiamonds')) AS UNSIGNED), 0)
    ), 0) AS total
    FROM \`Order\`
    WHERE status = 'DELIVERED' AND isTest = false AND type = 'TOPUP' AND deliveredAt IS NOT NULL`;
  return Number(rows[0]?.total ?? 0);
}

/** Entregas mínimas en 30 días para mostrar el tiempo típico de entrega. */
export const TYPICAL_MIN_SAMPLES = 10;

/**
 * Últimas compras entregadas (reales, no de prueba) y cifras de confianza para la tienda. Van en el orden en que se
 * PAGARON (igual que en Bold y en Panel → Pedidos): un pago que la tienda confirmó tarde no aparece como compra de hoy.
 */
export async function getLiveDeliveries(take = 10): Promise<LiveData> {
  // Inicio del día en Colombia (UTC−5, sin horario de verano).
  const bogotaNow = new Date(Date.now() - 5 * 3600_000);
  const todayStart = new Date(Date.UTC(bogotaNow.getUTCFullYear(), bogotaNow.getUTCMonth(), bogotaNow.getUTCDate()) + 5 * 3600_000);
  const [rows, today, month, diamondsTotal] = await Promise.all([
    db.order.findMany({
      where: DELIVERED,
      orderBy: { paidAt: "desc" },
      take,
      select: { number: true, type: true, itemSnapshot: true, playerId: true, paidAt: true, deliveredAt: true },
    }),
    db.order.findMany({ where: { ...DELIVERED, paidAt: { gte: todayStart } }, select: { type: true, itemSnapshot: true }, take: 5000 }),
    db.order.findMany({
      where: { ...DELIVERED, type: "TOPUP", paidAt: { gte: new Date(Date.now() - 30 * 86400_000) } },
      orderBy: { paidAt: "desc" },
      take: 5000,
      select: { type: true, itemSnapshot: true, paidAt: true, deliveredAt: true },
    }),
    deliveredDiamondsTotal(),
  ]);
  // Del pago a la entrega; si pasó más de una hora (pago confirmado tarde) no se muestra como tiempo de entrega.
  const secs = (paid: Date | null, done: Date | null) => {
    const s = paid && done ? Math.max(0, Math.round((done.getTime() - paid.getTime()) / 1000)) : null;
    return s !== null && s <= 3600 ? s : null;
  };
  const items = rows.map((r): LivePurchase => {
    const snap = (r.itemSnapshot ?? {}) as Snap;
    const topup = r.type === "TOPUP" && typeof snap.diamonds === "number" && snap.diamonds > 0;
    // «Tarjeta Semanal Free Fire» → «Tarjeta Semanal» (el registro ya es de Free Fire; así no se repite ni se alarga).
    const pass = r.type === "TOPUP" && snap.diamonds === 0 ? (snap.name ?? "Tarjeta").replace(/\s+Free\s*Fire\s*$/i, "").trim() || "Tarjeta" : null;
    return {
      // Clave estable para la lista sin exponer el número de pedido (con llave: no se puede adivinar el número).
      key: hmacSha256Hex(getAuthSecret(), `entrega:${r.number}`).slice(0, 16),
      kind: r.type,
      diamonds: topup ? snap.diamonds! + (snap.bonusDiamonds ?? 0) : null,
      bonus: topup ? (snap.bonusDiamonds ?? 0) : null,
      title: pass,
      evo: isEvoStockOrder(r.type, snap),
      player: maskPlayerId(r.playerId),
      at: (r.paidAt ?? r.deliveredAt)!.toISOString(),
      deliverySec: secs(r.paidAt, r.deliveredAt),
    };
  });
  // Tiempo típico de entrega (mediana de los últimos 30 días, sin Evo, que tiene su propio plazo): dato real, no
  // una promesa; las entregas lentas también cuentan. Con pocas entregas no se calcula.
  const times = month.filter((o) => !isEvoStockOrder(o.type, (o.itemSnapshot ?? {}) as Snap)).flatMap((o) => (o.paidAt && o.deliveredAt ? [Math.max(0, Math.round((o.deliveredAt.getTime() - o.paidAt.getTime()) / 1000))] : []));
  const typicalSec = times.length >= TYPICAL_MIN_SAMPLES ? medianSeconds(times) : null;
  // «Entregas hoy»: sin fragmentos ni cajas Evo (salen en el feed, pero no se cuentan).
  return { items, stats: { today: today.filter((o) => !isEvoStockOrder(o.type, (o.itemSnapshot ?? {}) as Snap)).length, diamondsTotal, typicalSec } };
}

/**
 * ¿Se muestra la sección de cuentas? «auto» (predeterminado): solo si hay cuentas que se pueden comprar ahora,
 * así la tienda nunca muestra un catálogo vacío; «on» siempre; «off» nunca.
 */
export const accountsVisible = cache(async (): Promise<boolean> => {
  const s = await getSettings();
  if (s.accountsMode === "on") return true;
  if (s.accountsMode === "off") return false;
  return (await db.accountListing.count({ where: buyableAccountsWhere() }).catch(() => 0)) > 0;
});

/**
 * ¿Se muestra la sección «Fragmentos Evo» (menú, pie, inicio, buscador y su página)? Solo si en LATAM hay fragmentos
 * o cajas Evo que se pueden comprar ahora: activos y con existencias en el proveedor. Se oculta sola cuando se agotan
 * y vuelve sola en cuanto el proveedor los tiene otra vez (la copia de su catálogo se actualiza cada 15 min). El acceso
 * Evo y las Armas Evo de otras regiones (p. ej. Brasil) no cuentan: no se venden.
 */
export const evoVisible = cache(async (): Promise<boolean> => {
  const enabled = parseRegionList((await getSettings()).topupRegions);
  const rows = await db.diamondPackage.findMany({ where: { ...SELLABLE, region: EVO_REGION, diamonds: 0 }, select: { region: true, name: true, diamonds: true } }).catch(() => []);
  return evoSectionVisible(rows, EVO_REGION, enabled);
});
