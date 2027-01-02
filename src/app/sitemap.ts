import type { MetadataRoute } from "next";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { LEGAL, legalVisible } from "@/content/legal";
import { getSettings } from "@/server/settings";
import { accountsVisible, evoVisible } from "@/server/catalog";

export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = env.appUrl;
  const now = new Date();
  const [withAccounts, withEvo, settings] = await Promise.all([accountsVisible(), evoVisible(), getSettings()]);
  const statics: MetadataRoute.Sitemap = [
    { url: `${base}/`, lastModified: now, changeFrequency: "daily", priority: 1 },
    { url: `${base}/recargas`, lastModified: now, changeFrequency: "daily", priority: 0.9 },
    ...(withEvo ? [{ url: `${base}/fragmentos`, lastModified: now, changeFrequency: "daily" as const, priority: 0.8 }] : []),
    ...(withAccounts ? [{ url: `${base}/cuentas`, lastModified: now, changeFrequency: "daily" as const, priority: 0.9 }] : []),
    { url: `${base}/ayuda`, lastModified: now, changeFrequency: "monthly", priority: 0.5 },
    { url: `${base}/medios-de-pago`, lastModified: now, changeFrequency: "monthly", priority: 0.5 },
    { url: `${base}/opiniones`, lastModified: now, changeFrequency: "daily", priority: 0.5 },
    { url: `${base}/pedido`, lastModified: now, changeFrequency: "yearly", priority: 0.3 },
    ...Object.keys(LEGAL).filter((s) => legalVisible(s, settings)).map((s) => ({ url: `${base}/legal/${s}`, changeFrequency: "yearly" as const, priority: 0.2 })),
  ];
  if (!withAccounts) return statics;
  try {
    const accounts = await db.accountListing.findMany({
      where: { status: { in: ["PUBLISHED", "RESERVED"] }, isDemo: false },
      select: { slug: true, updatedAt: true },
    });
    return [...statics, ...accounts.map((a) => ({ url: `${base}/cuentas/${a.slug}`, lastModified: a.updatedAt, changeFrequency: "weekly" as const, priority: 0.7 }))];
  } catch {
    return statics;
  }
}
