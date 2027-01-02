import "server-only";
import { DELIVERY_TIME } from "@/domain/delivery-time";

/**
 * Plantillas de correo transaccional: HTML con estilos en línea y tablas (compatible con
 * Gmail, Outlook, Apple Mail y móviles) + versión de texto plano. Todo dato variable se escapa.
 * Nunca incluyen el contenido del chat ni contraseñas: solo avisos y enlaces.
 */

export type Brand = { storeName: string; appUrl: string; supportEmail?: string; whatsapp?: string };
export type Email = { subject: string; html: string; text: string };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

// Diseño oscuro de la marca (como la tienda): fondo casi negro, tarjeta grafito y acentos neón.
const C = {
  page: "#050608",
  card: "#0c1015",
  panel: "#080b0f",
  ink: "#ffffff",
  text: "#d7dde6",
  muted: "#98a2b1",
  faint: "#667180",
  line: "#1b222c",
  line2: "#242d39",
  volt: "#c8f04f",
  voltInk: "#0b0f05",
};
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const HEAD = "'Sora','Segoe UI',-apple-system,BlinkMacSystemFont,Roboto,Helvetica,Arial,sans-serif";
const MONO = "'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace";

type Tone = "brand" | "success" | "info" | "warning" | "danger" | "neutral";
// Colores sólidos (sin transparencias): Outlook no las entiende.
const TONE: Record<Tone, { fg: string; bg: string; line: string }> = {
  brand: { fg: "#c8f04f", bg: "#18210b", line: "#35491a" },
  success: { fg: "#c8f04f", bg: "#18210b", line: "#35491a" },
  info: { fg: "#7cb8ff", bg: "#0e1a2b", line: "#1f3a5e" },
  warning: { fg: "#fbbf24", bg: "#261c07", line: "#574011" },
  danger: { fg: "#ff8080", bg: "#2a0f12", line: "#5e1f24" },
  neutral: { fg: "#b4bdca", bg: "#151b23", line: "#2a333f" },
};

/** Ícono de estado (PNG en /brand/mail/, el color ya viene en la imagen). */
export type MailIcon = "check" | "box" | "gem" | "zap" | "spark" | "gift" | "trophy" | "key" | "clock" | "hourglass" | "alert" | "lock" | "bell" | "receipt" | "shield" | "chat" | "heart" | "mail" | "support" | "danger" | "x" | "refund";
const TONE_ICON: Record<Tone, MailIcon> = { brand: "spark", success: "check", info: "receipt", warning: "clock", danger: "danger", neutral: "x" };

export type Row = [label: string, value: string];
export type Steps = { labels: string[]; done: number; problem?: boolean };
export type Block = {
  title: string;
  intro: string;
  preheader: string;
  badge?: string; // etiqueta de estado arriba del título
  tone?: Tone;
  icon?: MailIcon; // ícono de estado (si no, el del tono)
  tag?: string; // dato a la derecha del encabezado (ej. número de pedido)
  steps?: Steps; // progreso del pedido
  rows?: Row[];
  cta?: { label: string; url: string };
  secondary?: { label: string; url: string };
  note?: string;
  code?: string;
  quote?: string;
  /** «¿Cómo te fue?»: cinco estrellas que abren el pedido con esa calificación marcada (el cliente confirma allá). */
  rate?: { url: string };
  internal?: boolean; // aviso al equipo: pie distinto, sin ayuda al cliente
  unsubscribeUrl?: string; // correo de ofertas: pie con «Darte de baja» (Ley 1581)
  shop?: { label: string; url: string }; // primer enlace del pie (por defecto «Recargar diamantes»)
};

function stepsHtml(s: Steps, tone: (typeof TONE)[Tone]): string {
  const n = s.labels.length;
  const cells = s.labels
    .map((label, i) => {
      const done = i < s.done;
      const current = i === s.done;
      const color = done ? C.volt : current ? (s.problem ? TONE.warning.fg : tone.fg === C.volt ? "#7cb8ff" : tone.fg) : C.line2;
      const glow = done || current ? `box-shadow:0 0 12px ${color};` : "";
      const mark = done ? "&#10003;&nbsp;" : current && s.problem ? "!&nbsp;" : current ? "&#9679;&nbsp;" : "";
      const tc = done ? C.ink : current ? color : C.faint;
      return `<td width="${Math.floor(100 / n)}%" style="padding:0 ${i < n - 1 ? 8 : 0}px 0 0;vertical-align:top"><div style="height:5px;line-height:5px;font-size:0;border-radius:5px;background:${color};${glow}">&nbsp;</div><div style="padding-top:10px;font:${done || current ? 700 : 500} 12px/1.3 ${FONT};color:${tc}">${mark}${esc(label)}</div></td>`;
    })
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:28px 0 4px"><tr>${cells}</tr></table>`;
}

function rowsHtml(rows: Row[]): string {
  const body = rows
    .map(([l, v], i) => {
      const total = /^total$/i.test(l);
      const top = i ? `border-top:1px dashed ${C.line2};` : "";
      return total
        ? `<tr><td style="padding:16px 18px;${top}font:700 14px ${FONT};color:${C.ink}">${esc(l)}</td><td align="right" style="padding:16px 18px;${top}font:800 22px/1 ${HEAD};letter-spacing:-0.3px;color:${C.volt}">${esc(v)}</td></tr>`
        : `<tr><td style="padding:13px 18px;${top}font:13px ${FONT};color:${C.muted};white-space:nowrap">${esc(l)}</td><td align="right" style="padding:13px 18px;${top}font:600 13.5px ${FONT};color:${C.ink}">${esc(v)}</td></tr>`;
    })
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:28px 0 4px;background:${C.panel};border:1px solid ${C.line};border-radius:16px;border-collapse:separate"><tr><td colspan="2" style="padding:14px 18px 4px;font:800 10.5px ${FONT};letter-spacing:2px;text-transform:uppercase;color:${C.faint}">Resumen</td></tr>${body}</table>`;
}

function layout(b: Brand, k: Block): string {
  const tone = TONE[k.tone ?? "brand"];
  const icon = k.icon ?? (k.code ? "key" : TONE_ICON[k.tone ?? "brand"]);
  const img = (path: string) => `${esc(b.appUrl)}/brand/mail/${path}`;
  const long = (k.code?.length ?? 0) > 7;
  const code = k.code
    ? `<div style="margin:28px 0 6px;padding:22px 12px;border-radius:16px;background:${C.panel};border:1px dashed #3f5518;text-align:center;font:800 ${long ? "26px" : "40px"}/1.15 ${MONO};letter-spacing:${long ? 5 : 14}px;color:${C.volt};text-shadow:0 0 18px #6f8a1f;word-break:break-all">${esc(k.code)}</div>`
    : "";
  const quote = k.quote
    ? `<div style="margin:24px 0 4px;padding:16px 18px;border-left:3px solid ${tone.fg};background:${C.panel};border-radius:0 14px 14px 0;font:14px/1.65 ${FONT};color:${C.text};white-space:pre-line">${esc(k.quote)}</div>`
    : "";
  const cta = k.cta
    ? `<table role="presentation" cellpadding="0" cellspacing="0" class="btn" style="margin:30px 0 4px"><tr><td bgcolor="${C.volt}" style="border-radius:14px;background:${C.volt};box-shadow:0 10px 28px -8px #a6cc2e"><a href="${esc(k.cta.url)}" style="display:inline-block;padding:16px 30px;font:800 15px ${FONT};letter-spacing:0.2px;color:${C.voltInk};text-decoration:none;border-radius:14px">${esc(k.cta.label)} &nbsp;&rarr;</a></td></tr></table>${
        k.secondary ? `<p style="margin:16px 0 0;font:600 13.5px ${FONT}"><a href="${esc(k.secondary.url)}" style="color:${C.ink};text-decoration:none;border-bottom:1px solid ${C.volt};padding-bottom:1px">${esc(k.secondary.label)}</a></p>` : ""
      }<p style="margin:16px 0 0;font:11.5px/1.55 ${FONT};color:${C.faint}">¿El botón no funciona? Copia este enlace:<br><a href="${esc(k.cta.url)}" style="color:${C.faint};word-break:break-all">${esc(k.cta.url)}</a></p>`
    : "";
  const note = k.note ? `<p style="margin:26px 0 0;padding-top:18px;border-top:1px solid ${C.line};font:12.5px/1.65 ${FONT};color:${C.muted}">${esc(k.note)}</p>` : "";
  const rate = k.rate
    ? `<div style="margin:28px 0 0;padding:20px 14px 18px;border-radius:16px;background:${C.panel};border:1px solid ${C.line};text-align:center"><p style="margin:0;font:700 15px/1.4 ${HEAD};color:${C.ink}">¿Cómo te fue con tu compra?</p><p style="margin:5px 0 10px;font:13px/1.5 ${FONT};color:${C.muted}">Toca una estrella para calificarnos. Tu opinión ayuda a otros jugadores.</p><table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:0 auto"><tr>${[1, 2, 3, 4, 5]
        .map((n) => `<td style="padding:0 3px"><a href="${esc(rateUrl(k.rate!.url, n))}" title="${n} ${n === 1 ? "estrella" : "estrellas"}" style="display:inline-block;padding:2px 3px;font:34px/1 ${FONT};color:#ffc83d;text-decoration:none;text-shadow:0 0 12px #8a6a12">&#9733;</a></td>`)
        .join("")}</tr></table><p style="margin:8px 0 0;font:11.5px ${FONT};color:${C.faint}">1 = mala &nbsp;·&nbsp; 5 = excelente</p></div>`
    : "";

  // Arriba de la tarjeta: ícono de estado, etiqueta y (en pantallas anchas) el número de pedido.
  const meta = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    <td width="64" style="width:64px;vertical-align:middle"><img src="${img(`i-${icon}.png`)}" width="64" height="64" alt="" style="display:block;border:0;width:64px;height:64px"></td>
    <td style="vertical-align:middle;padding-left:6px">${k.badge ? `<span style="display:inline-block;padding:6px 12px;border-radius:999px;background:${tone.bg};border:1px solid ${tone.line};font:800 10.5px ${FONT};letter-spacing:1.6px;text-transform:uppercase;color:${tone.fg}">${esc(k.badge)}</span>` : ""}</td>
    ${k.tag ? `<td align="right" class="hide-sm" style="vertical-align:middle;white-space:nowrap"><span style="display:inline-block;padding:6px 10px;border-radius:8px;background:${C.panel};border:1px solid ${C.line};font:600 11.5px ${MONO};letter-spacing:1px;color:${C.muted}">${esc(k.tag)}</span></td>` : ""}
  </tr></table>`;

  const internalBar = k.internal
    ? `<tr><td bgcolor="#2a1f08" style="background:#2a1f08;border:1px solid #574011;border-top:0;border-bottom:0;padding:9px 36px;font:800 10.5px ${FONT};letter-spacing:2px;text-transform:uppercase;color:#fbbf24" class="px">&#9679;&nbsp; Aviso interno para el equipo</td></tr>`
    : "";

  const help = k.internal
    ? ""
    : `<tr><td style="padding-top:14px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.card};border:1px solid ${C.line};border-radius:20px;border-collapse:separate"><tr>
      <td width="52" style="width:52px;padding:18px 0 18px 18px;vertical-align:top"><img src="${img("i-support.png")}" width="44" height="44" alt="" style="display:block;border:0;width:44px;height:44px"></td>
      <td class="px-help" style="padding:18px 22px 18px 12px;font:13px/1.65 ${FONT};color:${C.muted}"><strong style="font:700 14px ${HEAD};color:${C.ink}">¿Necesitas ayuda?</strong><br>Entra al <a href="${esc(b.appUrl)}/ayuda" style="color:${C.volt};text-decoration:none;font-weight:600">Centro de ayuda</a>${
        b.supportEmail ? ` o escríbenos a <a href="mailto:${esc(b.supportEmail)}" style="color:${C.volt};text-decoration:none;font-weight:600">${esc(b.supportEmail)}</a>` : ""
      }${b.whatsapp ? ` · WhatsApp <span style="color:${C.ink};font-weight:600">${esc(b.whatsapp)}</span>` : ""}. Ten a mano tu número de pedido.</td></tr></table></td></tr>`;

  const host = esc(b.appUrl.replace(/^https?:\/\//, ""));
  const link = (url: string, label: string) => `<a href="${esc(url)}" style="color:${C.text};text-decoration:none;font-weight:600">${esc(label)}</a>`;
  const footer = k.internal
    ? `Aviso interno de ${esc(b.storeName)} para el equipo. No lo reenvíes a clientes.`
    : `${link(k.shop?.url ?? `${b.appUrl}/recargas`, k.shop?.label ?? "Recargar diamantes")} &nbsp;<span style="color:${C.line2}">|</span>&nbsp; ${link(`${b.appUrl}/pedido`, "Seguimiento")} &nbsp;<span style="color:${C.line2}">|</span>&nbsp; ${link(`${b.appUrl}/ayuda`, "Ayuda")}<br><br>
&#128274; Nunca te pediremos contraseñas, códigos de tu banco ni pagos fuera de <a href="${esc(b.appUrl)}" style="color:${C.muted}">${host}</a>.<br>
${esc(b.storeName)} es una tienda independiente. Free Fire es una marca de Garena; no estamos afiliados.<br>${
        k.unsubscribeUrl
          ? `Recibes este correo porque aceptaste recibir ofertas de ${esc(b.storeName)}. <a href="${esc(k.unsubscribeUrl)}" style="color:${C.muted}">Darte de baja</a>`
          : `Recibes este correo por tu actividad en ${esc(b.storeName)}.`
      }`;

  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="dark light"><meta name="supported-color-schemes" content="dark light"><title>${esc(k.title)}</title>
<style>:root{color-scheme:dark light;supported-color-schemes:dark light}@media (max-width:620px){.px{padding-left:22px!important;padding-right:22px!important}.h1{font-size:24px!important}.hide-sm{display:none!important}.btn,.btn tbody,.btn tr,.btn td,.btn a{display:block!important;width:100%!important;text-align:center!important;box-sizing:border-box}}</style></head>
<body style="margin:0;padding:0;background:${C.page};-webkit-text-size-adjust:100%">
<div style="display:none!important;visibility:hidden;opacity:0;height:0;width:0;max-height:0;overflow:hidden;mso-hide:all">${esc(k.preheader)}&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${C.page}" style="background:${C.page}"><tr><td align="center" style="padding:28px 12px 36px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
<tr><td bgcolor="#06080a" style="background:#06080a;border-radius:24px 24px 0 0;border:1px solid ${C.line};border-bottom:0;font-size:0;line-height:0"><a href="${esc(b.appUrl)}" style="display:block"><img src="${img("header.jpg")}" width="598" alt="${esc(b.storeName.toUpperCase())} · Recargas de Free Fire" style="display:block;border:0;width:100%;max-width:598px;height:auto;border-radius:24px 24px 0 0;font:800 18px ${HEAD};letter-spacing:4px;color:${C.volt}"></a></td></tr>
${internalBar}
<tr><td class="px" bgcolor="${C.card}" style="background:${C.card};border:1px solid ${C.line};border-top:0;border-radius:0 0 24px 24px;padding:30px 36px 36px">
  ${meta}
  <h1 class="h1" style="margin:20px 0 0;font:800 27px/1.22 ${HEAD};letter-spacing:-0.5px;color:${C.ink}">${esc(k.title)}</h1>
  <p style="margin:12px 0 0;font:15.5px/1.65 ${FONT};color:${C.text}">${esc(k.intro)}</p>
  ${k.steps ? stepsHtml(k.steps, tone) : ""}${code}${quote}${k.rows?.length ? rowsHtml(k.rows) : ""}${cta}${rate}${note}
</td></tr>
${help}
<tr><td align="center" style="padding:28px 16px 0"><img src="${img("v-mark.png")}" width="36" height="25" alt="" style="display:block;border:0;width:36px;height:25px;margin:0 auto 14px"></td></tr>
<tr><td style="padding:0 16px;text-align:center;font:12px/1.75 ${FONT};color:${C.faint}">${footer}</td></tr>
</table>
</td></tr></table></body></html>`;
}

function plain(b: Brand, k: Block): string {
  return [
    k.badge ? `[${k.badge.toUpperCase()}]` : "",
    k.title,
    "",
    k.intro,
    k.steps ? `\nProgreso: ${k.steps.labels.map((l, i) => `${i < k.steps!.done ? "✓" : i === k.steps!.done ? "→" : "·"} ${l}`).join("  ")}` : "",
    k.code ? `\nCódigo: ${k.code}` : "",
    k.quote ? `\n${k.quote}` : "",
    k.rows?.length ? `\n${k.rows.map(([l, v]) => `${l}: ${v}`).join("\n")}` : "",
    k.cta ? `\n${k.cta.label}: ${k.cta.url}` : "",
    k.secondary ? `${k.secondary.label}: ${k.secondary.url}` : "",
    k.rate ? `\n¿Cómo te fue con tu compra? Califícanos aquí: ${k.rate.url}#calificar` : "",
    k.note ? `\n${k.note}` : "",
    "",
    k.internal ? `— Aviso interno de ${b.storeName}` : `¿Ayuda? ${b.appUrl}/ayuda${b.supportEmail ? ` · ${b.supportEmail}` : ""}\n— ${b.storeName}`,
    k.unsubscribeUrl ? `\nRecibes este correo porque aceptaste recibir ofertas. Darte de baja: ${k.unsubscribeUrl}` : "",
  ]
    .filter((x) => x !== "")
    .join("\n");
}

/** Enlace del pedido con la calificación marcada: …/pedido/N?t=…&calificar=5#calificar. */
export const rateUrl = (link: string, stars: number) => `${link}${link.includes("?") ? "&" : "?"}calificar=${stars}#calificar`;

export const build = (b: Brand, subject: string, k: Block): Email => ({ subject, html: layout(b, k), text: plain(b, k) });

// ---------------------------------------------------------------------
// Cuenta
// ---------------------------------------------------------------------

export function codeEmail(b: Brand, p: { code: string; purpose: "LOGIN" | "VERIFY"; minutes: number }): Email {
  const login = p.purpose === "LOGIN";
  return build(b, `${p.code} es tu código de ${b.storeName}`, {
    badge: login ? "Código de acceso" : "Verificación",
    tone: "brand",
    title: login ? "Tu código para ingresar" : "Confirma tu correo",
    intro: login ? `Escribe este código en ${b.storeName} para entrar a tu cuenta.` : "Escribe este código para confirmar que este correo es tuyo.",
    preheader: `${p.code} · vence en ${p.minutes} minutos`,
    code: p.code,
    note: `Vence en ${p.minutes} minutos y sirve una sola vez. Si no lo pediste, ignora este correo: nadie puede entrar sin el código. Nunca lo compartas, ni siquiera con nuestro equipo.`,
  });
}

export function passwordResetEmail(b: Brand, p: { link: string; minutes: number }): Email {
  return build(b, `Crea una nueva contraseña · ${b.storeName}`, {
    badge: "Seguridad",
    tone: "info", icon: "shield",
    title: "Crea una nueva contraseña",
    intro: "Recibimos una solicitud para cambiar la contraseña de tu cuenta. Usa el botón para elegir una nueva.",
    preheader: "Enlace para crear una nueva contraseña",
    cta: { label: "Crear nueva contraseña", url: p.link },
    note: `El enlace vence en ${p.minutes} minutos y se usa una sola vez. Si no fuiste tú, ignora este correo: tu contraseña no cambia.`,
  });
}

export function welcomeEmail(b: Brand, p: { name?: string | null }): Email {
  return build(b, `Bienvenido a ${b.storeName}`, {
    badge: "Bienvenida",
    tone: "brand", icon: "spark",
    title: `¡Bienvenido${p.name ? `, ${p.name.split(" ")[0]}` : ""}!`,
    intro: "Tu cuenta está lista. Recarga diamantes con tu ID en minutos y sigue cada pedido desde Mi cuenta.",
    preheader: "Tu cuenta está lista",
    rows: [
      ["Recargas", "Directo a tu ID, sin contraseñas"],
      ["Pagos", "En pesos colombianos"],
      ["Seguimiento", "Estado real de cada pedido"],
    ],
    cta: { label: "Recargar diamantes", url: `${b.appUrl}/recargas` },
    secondary: { label: "Ir a Mi cuenta", url: `${b.appUrl}/cuenta` },
  });
}

// ---------------------------------------------------------------------
// Ofertas (solo a quien aceptó recibirlas; siempre con «Darte de baja»)
// ---------------------------------------------------------------------

export type MarketingKind = "first_purchase" | "winback";
export type MarketingEmailData = {
  name?: string | null;
  playerId?: string | null;
  /** Enlace a recargas (con el ID guardado y marcas de campaña). */
  url: string;
  /** Código de descuento opcional, ya descrito: «10 % de descuento», «$2.000 de descuento». */
  promo?: { code: string; text: string; until?: string } | null;
  unsubscribeUrl: string;
};

export function marketingEmail(b: Brand, kind: MarketingKind, p: MarketingEmailData): Email {
  const first = p.name ? p.name.split(" ")[0] : "";
  const promoNote = p.promo ? `Usa el código ${p.promo.code} al pagar: ${p.promo.text}${p.promo.until ? ` hasta el ${p.promo.until}` : ""}.` : undefined;
  if (kind === "first_purchase") {
    return build(b, p.promo ? `Tu primera recarga con ${p.promo.text} · ${b.storeName}` : `Tu primera recarga te espera · ${b.storeName}`, {
      badge: p.promo ? "Regalo de bienvenida" : "Primera recarga",
      tone: "brand",
      icon: "gift",
      title: `${first ? `${first}, tu` : "Tu"} primera recarga te espera`,
      intro: "Recarga diamantes de Free Fire en un minuto: escribe tu ID, verificamos la cuenta antes de que pagues y la entrega es automática. Pagas en pesos con Nequi, PSE o tarjeta.",
      preheader: p.promo ? `Código ${p.promo.code}: ${p.promo.text}` : "Diamantes directo a tu ID en un minuto",
      code: p.promo?.code,
      rows: [
        ["Entrega", "Automática, directo a tu ID"],
        ["Sin contraseñas", "Solo necesitamos tu ID de jugador"],
        ["Pagos", "Nequi, PSE o tarjeta, en pesos"],
      ],
      cta: { label: "Recargar ahora", url: p.url },
      note: promoNote,
      unsubscribeUrl: p.unsubscribeUrl,
    });
  }
  return build(b, p.promo ? `${first ? `${first}, ` : ""}vuelve con ${p.promo.text} · ${b.storeName}` : `¿Te quedaste sin diamantes? · ${b.storeName}`, {
    badge: p.promo ? "Tienes un descuento" : "Te extrañamos",
    tone: "brand",
    icon: p.promo ? "gift" : "gem",
    title: "¿Te quedaste sin diamantes?",
    intro: p.playerId
      ? `Tu ID ${p.playerId} sigue guardado: recargas en un clic y la entrega es automática.`
      : "Recarga en un minuto con tu ID: verificamos la cuenta antes de que pagues y la entrega es automática.",
    preheader: p.promo ? `Código ${p.promo.code}: ${p.promo.text}` : "Recarga en un clic con tu ID guardado",
    code: p.promo?.code,
    cta: { label: p.playerId ? "Recargar a mi ID" : "Recargar ahora", url: p.url },
    note: promoNote,
    unsubscribeUrl: p.unsubscribeUrl,
  });
}

export function passwordChangedEmail(b: Brand, p: { when: string; how: "reset" | "perfil" }): Email {
  return build(b, `Tu contraseña fue cambiada · ${b.storeName}`, {
    badge: "Aviso de seguridad",
    tone: "warning", icon: "lock",
    title: "Tu contraseña fue cambiada",
    intro: p.how === "reset" ? "Creaste una nueva contraseña con el enlace de recuperación y cerramos las demás sesiones abiertas." : "Cambiaste la contraseña desde Mi cuenta y cerramos las demás sesiones abiertas.",
    preheader: "Aviso de seguridad de tu cuenta",
    rows: [["Fecha", p.when]],
    cta: { label: "No fui yo: recuperar mi cuenta", url: `${b.appUrl}/recuperar` },
    note: "Si fuiste tú, no tienes que hacer nada. Si no reconoces este cambio, recupera tu cuenta de inmediato y escríbenos.",
  });
}

// ---------------------------------------------------------------------
// Pedidos
// ---------------------------------------------------------------------

export type OrderTemplate = "order_created" | "payment_reminder" | "payment_confirmed" | "delivered" | "delivery_failed" | "refunded" | "cancelled" | "order_recovery" | "delay_apology" | "ranking_prize";
/** expiresAt: hora límite para pagar, ya en texto (ej. «3:45 p. m.»). buyAgainUrl: «comprar de nuevo» (pedido vencido). */
export type OrderEmailData = { number: string; type: "TOPUP" | "ACCOUNT"; item: string; total: string; playerId?: string | null; link: string; isTest: boolean; expiresAt?: string; /** Tarjeta o pase (no diamantes). */ isPass?: boolean; buyAgainUrl?: string; /** El pago se confirmó tarde por una falla de la tienda: se pide perdón por la demora. */ late?: boolean; /** Premio del Top 3 del mes (p. ej. «puesto #1 del Top 3 de noviembre»): pedido sin cobro. */ prize?: string; /** Tokens Evo: pasó el plazo y quedó registrada la solicitud de reembolso (la aprueba el equipo). */ refundRequested?: boolean; /** Hay retrasos generales en las entregas: texto del aviso para el correo de pago confirmado. */ delayNote?: string };

export function orderEmail(b: Brand, t: OrderTemplate, o: OrderEmailData): Email {
  const account = o.type === "ACCOUNT";
  const rows: Row[] = [["Pedido", o.number], ["Producto", o.item], ...(o.playerId ? ([["ID de jugador", o.playerId]] as Row[]) : []), ["Total", o.total]];
  const test = o.isTest ? "Pedido de prueba: no hubo cobro real ni entrega real." : undefined;
  const view = { label: "Ver mi pedido", url: o.link };
  const chat = { label: "Abrir chat de entrega", url: `${o.link}#chat` };
  const labels = account ? ["Pedido", "Pago", "Cuenta entregada"] : ["Pedido", "Pago", o.isPass ? "Entregado" : "Diamantes entregados"];
  const steps = (done: number, problem = false): Steps => ({ labels, done, problem });
  const sorry = o.late ? "Te pedimos disculpas por la demora: hubo un retraso en nuestro sistema, ya resuelto. Tu pago siempre estuvo seguro. " : "";
  // Calificar la compra: solo pedidos reales (no de prueba ni premios del Top 3).
  const rate = !o.isTest && !o.prize ? { url: o.link } : undefined;

  const map: Record<OrderTemplate, { subject: string; block: Omit<Block, "rows"> }> = {
    order_created: {
      subject: `Recibimos tu pedido ${o.number}`,
      block: { badge: "Pedido recibido", tone: "info", icon: "receipt", steps: steps(1), title: "Recibimos tu pedido", intro: "Tu pedido quedó registrado. Apenas la pasarela confirme el pago empezamos la entrega.", preheader: `Pedido ${o.number} · ${o.total}`, cta: view, note: test },
    },
    payment_reminder: {
      subject: `Tu pedido te espera · ${o.number}`,
      block: {
        badge: "Pago pendiente",
        tone: "warning", icon: "hourglass",
        steps: steps(1),
        title: "Tu pedido te espera",
        intro: `${account ? "La cuenta sigue reservada para ti, pero aún no recibimos el pago." : "Aún no recibimos el pago de tu recarga."}${o.expiresAt ? ` Puedes completarlo hasta las ${o.expiresAt}; después el pedido se cancela solo.` : ""}`,
        preheader: `Completa el pago de ${o.item}`,
        cta: { label: "Completar pago", url: o.link },
        note: test ?? "Si ya pagaste, ignora este correo: la confirmación de la pasarela puede tardar unos minutos.",
      },
    },
    payment_confirmed: {
      subject: `Pago confirmado · ${o.number}`,
      block: account
        ? { badge: "Pago confirmado", tone: "success", icon: "zap", steps: steps(2), title: "¡Pago confirmado! La cuenta ya es tuya", intro: sorry + "Te entregamos los datos de acceso por el chat de tu pedido. Te avisamos por correo cuando te escribamos.", preheader: "Abre el chat de entrega de tu cuenta", cta: chat, note: test }
        : { badge: "Pago confirmado", tone: "success", icon: "zap", steps: steps(2), title: "¡Pago confirmado!", intro: `${sorry}${o.isPass ? `Estamos activando tu ${o.item} en tu ID.` : "Estamos enviando los diamantes a tu ID."} ${o.delayNote ?? DELIVERY_TIME.processing}`, preheader: o.isPass ? "Estamos activando tu compra" : "Estamos enviando tus diamantes", cta: view, note: test },
    },
    delivered: {
      subject: account ? `Entrega completada · ${o.number}` : o.isPass ? `¡Tu compra llegó! · ${o.number}` : `¡Tus diamantes llegaron! · ${o.number}`,
      block: account
        ? { badge: "Entregado", tone: "success", icon: "gem", steps: steps(3), title: "Entrega completada", intro: sorry + "Cambia la contraseña y el correo de recuperación de la cuenta si aún no lo hiciste. El chat sigue abierto 7 días por si necesitas algo.", preheader: "Tu cuenta fue entregada", cta: view, note: test, rate }
        : o.prize
          ? { badge: "Premio entregado", tone: "success", icon: "trophy", steps: steps(3), title: "¡Tu premio llegó!", intro: `Abre Free Fire y revisa tu saldo: ya tienes tus diamantes del ${o.prize}. Gracias por ser de los que más recargan con nosotros.`, preheader: "Tu premio ya está en tu cuenta", cta: { label: "Volver a recargar", url: `${b.appUrl}/recargas` }, secondary: { label: "Ver el detalle", url: o.link }, note: test }
          : { badge: "Entregado", tone: "success", icon: "gem", steps: steps(3), title: o.isPass ? "¡Tu compra llegó!" : "¡Tus diamantes llegaron!", intro: sorry + (o.isPass ? `Abre Free Fire: ${o.item} ya está en tu cuenta. Gracias por comprar con nosotros.` : "Abre Free Fire y revisa tu saldo. Gracias por comprar con nosotros."), preheader: "Recarga entregada", cta: { label: "Volver a recargar", url: `${b.appUrl}/recargas` }, secondary: { label: "Ver el detalle del pedido", url: o.link }, note: test, rate },
    },
    delivery_failed: {
      subject: account ? `Estamos revisando tu entrega · ${o.number}` : `Tu recarga se está demorando · ${o.number}`,
      block: account
        ? { badge: "En revisión", tone: "warning", icon: "alert", steps: steps(2, true), title: "Estamos revisando tu entrega", intro: "Hubo un inconveniente con la entrega. Tu pago está seguro: lo resolvemos o te devolvemos el dinero.", preheader: "Tu pago está seguro", cta: view, note: test }
        : { badge: "Demorada", tone: "warning", icon: "clock", steps: steps(2, true), title: "Tu recarga se está demorando", intro: DELIVERY_TIME.delayed, preheader: "Tu pago está seguro", cta: view, note: test },
    },
    refunded: {
      subject: `Reembolso procesado · ${o.number}`,
      block: { badge: "Reembolsado", tone: "neutral", icon: "refund", title: "Reembolso procesado", intro: "Devolvimos el dinero por el mismo medio de pago. Según tu banco puede tardar algunos días en verse.", preheader: "Te devolvimos el dinero", cta: view, note: test },
    },
    // Pedido que venció sin pagar: un solo recordatorio, con el ID ya escrito para comprar de nuevo.
    // Premio del Top 3 del mes: se avisa al ganador apenas se crea el pedido de premio (sin cobro).
    ranking_prize: {
      subject: `¡Ganaste en el Top 3 del mes! · ${o.number}`,
      block: {
        badge: "Premio",
        tone: "success", icon: "trophy",
        title: "¡Felicitaciones, ganaste!",
        intro: `Quedaste en el ${o.prize ?? "Top 3 del mes"}. Tu premio, ${o.item}, va en camino a tu ID: te avisamos apenas llegue. Gracias por confiar en nosotros.`,
        preheader: "Tu premio va en camino a tu ID",
        cta: { label: "Ver mi premio", url: o.link },
        note: test,
      },
    },
    // Disculpa por una entrega que tardó (retraso del sistema). Va sola, a pedidos ya entregados.
    delay_apology: {
      subject: `Te pedimos disculpas por la demora · ${o.number}`,
      block: {
        badge: "Disculpas",
        tone: "info", icon: "heart",
        steps: steps(3),
        title: "Te pedimos disculpas por la demora",
        intro: `${o.isPass ? `Tu ${o.item}` : account ? "Tu cuenta" : "Tu recarga"} llegó más tarde de lo normal porque hubo un retraso en nuestro sistema. Ya lo resolvimos para que no vuelva a pasar. Gracias por tu paciencia y por confiar en nosotros.`,
        preheader: "Hubo un retraso en nuestro sistema",
        cta: { label: "Volver a recargar", url: `${b.appUrl}/recargas` },
        secondary: { label: "Ver mi pedido", url: o.link },
        note: test,
      },
    },
    order_recovery: {
      subject: account ? `La cuenta que elegiste sigue disponible · ${o.number}` : `¿Aún quieres ${o.isPass ? "tu compra" : "tus diamantes"}? · ${o.number}`,
      block: {
        badge: "Pedido sin pagar",
        tone: "info", icon: "bell",
        title: account ? "La cuenta que elegiste sigue disponible" : o.isPass ? `Tu ${o.item} te espera` : "Tus diamantes te esperan",
        intro: account
          ? "Tu pedido se canceló porque no se completó el pago, así que no se te cobró nada. La cuenta volvió a estar a la venta: si todavía la quieres, cómprala antes de que alguien más lo haga."
          : `Tu pedido se canceló porque no se completó el pago, así que no se te cobró nada. Si todavía lo quieres, te dejamos ${o.playerId ? "tu ID listo" : "todo listo"}: es un minuto y pagas con Nequi, PSE o tarjeta.`,
        preheader: account ? "Todavía puedes comprarla" : "Termina tu recarga en un minuto",
        cta: { label: account ? "Ver la cuenta" : "Comprar de nuevo", url: o.buyAgainUrl ?? `${b.appUrl}/recargas` },
        note: test ?? "No te enviaremos más recordatorios sobre este pedido. Antes de pagar ves el precio actual.",
      },
    },
    cancelled: {
      subject: `Pedido cancelado · ${o.number}`,
      block: { badge: "Cancelado", tone: "neutral", icon: "x", title: "Pedido cancelado", intro: "El pedido se canceló porque no se completó el pago. No se realizó ningún cobro.", preheader: "No se realizó ningún cobro", cta: { label: "Hacer un nuevo pedido", url: `${b.appUrl}/recargas` }, note: test },
    },
  };
  const m = map[t];
  // En el recordatorio de un pedido vencido no se repite el total viejo: el precio puede haber cambiado.
  return build(b, m.subject, { ...m.block, tag: o.number, rows: t === "order_recovery" ? rows.filter(([k]) => k !== "Total") : rows });
}

export function chatMessageEmail(b: Brand, p: { number: string; link: string }): Email {
  return build(b, `Tienes un mensaje nuevo · pedido ${p.number}`, {
    badge: "Mensaje nuevo",
    tone: "info", icon: "chat",
    tag: p.number,
    title: "Te escribimos en el chat de tu pedido",
    intro: `Hay un mensaje nuevo en el chat de entrega del pedido ${p.number}. Por seguridad, el mensaje solo se ve dentro de la tienda.`,
    preheader: "Abre el chat de tu pedido",
    cta: { label: "Abrir chat de entrega", url: `${p.link}#chat` },
  });
}

// ---------------------------------------------------------------------
// Soporte y reclamos
// ---------------------------------------------------------------------

export function supportReplyEmail(b: Brand, p: { ref: string; body: string; orderLink?: string; accountLink?: string }): Email {
  const order = p.orderLink ? { label: "Ver mi pedido", url: p.orderLink } : undefined;
  return build(b, `Re: tu solicitud #${p.ref} · ${b.storeName}`, {
    badge: "Respuesta de soporte",
    tone: "info", icon: "mail",
    tag: `#${p.ref}`,
    title: "Respondimos tu solicitud",
    intro: `Esta es la respuesta a tu caso #${p.ref}:`,
    preheader: p.body.slice(0, 90),
    quote: p.body,
    cta: p.accountLink ? { label: "Ver y responder", url: p.accountLink } : order,
    secondary: p.accountLink ? order : undefined,
    note: p.accountLink ? "Puedes contestar desde tu cuenta (Mi cuenta → Soporte) o respondiendo este correo." : "Puedes responder este correo si necesitas algo más.",
  });
}

export function ticketReceivedEmail(b: Brand, p: { ref: string; topic: string; excerpt: string; accountLink?: string }): Email {
  return build(b, `Recibimos tu solicitud #${p.ref} · ${b.storeName}`, {
    badge: "Caso abierto",
    tone: "info", icon: "support",
    tag: `#${p.ref}`,
    title: "Recibimos tu solicitud",
    intro: `Tu caso quedó registrado con el número #${p.ref}. Te responderemos a este correo lo antes posible${p.accountLink ? " y también lo verás en tu cuenta" : ""}.`,
    cta: p.accountLink ? { label: "Ver mi solicitud", url: p.accountLink } : undefined,
    preheader: `Caso #${p.ref} · ${p.topic}`,
    rows: [["Caso", `#${p.ref}`], ["Tema", p.topic]],
    quote: p.excerpt,
    note: "Si es sobre un pedido, ten a mano su número (VX-…). No compartas contraseñas ni códigos por ningún medio.",
  });
}

export function claimReceivedEmail(b: Brand, p: { ref: string; listing: string }): Email {
  return build(b, `Recibimos tu reclamo #${p.ref} · ${b.storeName}`, {
    badge: "Reclamo recibido",
    tone: "info", icon: "shield",
    tag: `#${p.ref}`,
    title: "Recibimos tu reclamo",
    intro: `Revisaremos tu reclamo sobre la publicación «${p.listing}». Mientras lo revisamos, la publicación puede quedar pausada.`,
    preheader: `Reclamo #${p.ref}`,
    rows: [["Reclamo", `#${p.ref}`], ["Publicación", p.listing]],
    note: "Te escribiremos a este correo con el resultado. Si tienes pruebas de propiedad (correos de Garena, compras), tenlas a mano.",
  });
}

// ---------------------------------------------------------------------
// Avisos al equipo
// ---------------------------------------------------------------------

export function staffAccountSoldEmail(b: Brand, p: { number: string; item: string; total: string; adminLink: string }): Email {
  return build(b, `Cuenta vendida: entrega pendiente · ${p.number}`, {
    internal: true,
    badge: "Venta · entregar",
    tone: "success", icon: "box",
    tag: p.number,
    title: "Vendiste una cuenta",
    intro: "El pago fue confirmado por la pasarela. Entrega los datos por el chat del pedido.",
    preheader: `${p.item} · ${p.total}`,
    rows: [["Pedido", p.number], ["Cuenta", p.item], ["Total", p.total]],
    cta: { label: "Abrir chat de entrega", url: p.adminLink },
  });
}

export function staffTicketEmail(b: Brand, p: { ref: string; topic: string; email: string; excerpt: string; adminLink: string; followUp?: boolean }): Email {
  return build(b, p.followUp ? `El cliente respondió la solicitud #${p.ref}` : `Nueva solicitud de soporte #${p.ref}`, {
    internal: true,
    badge: p.followUp ? "Respuesta del cliente" : "Soporte",
    tone: p.followUp ? "warning" : "info", icon: "chat",
    tag: `#${p.ref}`,
    title: p.followUp ? "El cliente respondió" : "Nueva solicitud de soporte",
    intro: p.followUp ? `${p.email} respondió en su solicitud sobre «${p.topic}»:` : `${p.email} escribió sobre «${p.topic}»:`,
    preheader: p.excerpt.slice(0, 90),
    quote: p.excerpt,
    cta: { label: "Responder desde el panel", url: p.adminLink },
  });
}

export function staffClaimEmail(b: Brand, p: { ref: string; listing: string; email: string; excerpt: string; adminLink: string }): Email {
  return build(b, `Nuevo reclamo de cuenta #${p.ref}`, {
    internal: true,
    badge: "Reclamo",
    tone: "warning", icon: "alert",
    tag: `#${p.ref}`,
    title: "Nuevo reclamo sobre una cuenta",
    intro: `${p.email} dice ser dueño de «${p.listing}»:`,
    preheader: p.excerpt.slice(0, 90),
    quote: p.excerpt,
    cta: { label: "Revisar reclamo", url: p.adminLink },
  });
}

export function staffChatEmail(b: Brand, p: { number: string; adminLink: string }): Email {
  return build(b, `Mensaje nuevo del cliente · ${p.number}`, {
    internal: true,
    badge: "Chat de entrega",
    tone: "info", icon: "chat",
    tag: p.number,
    title: "El cliente te escribió",
    intro: `Hay un mensaje nuevo en el chat de entrega del pedido ${p.number}. Por seguridad, el contenido solo se ve en el panel.`,
    preheader: `Chat del pedido ${p.number}`,
    cta: { label: "Responder en el panel", url: p.adminLink },
  });
}

/** Aviso interno: algo inusual con el pago de un pedido (cobro duplicado, anulación, monto distinto). */
export function staffPaymentIssueEmail(b: Brand, p: { number: string; item: string; title: string; reason: string; adminLink: string }): Email {
  return build(b, `${p.title} · ${p.number}`, {
    internal: true,
    badge: "Revisar pago",
    tone: "danger", icon: "danger",
    tag: p.number,
    title: p.title,
    intro: "Bold informó algo inusual sobre el pago de este pedido.",
    preheader: p.reason.slice(0, 90),
    rows: [["Pedido", p.number], ["Producto", p.item]],
    quote: p.reason,
    cta: { label: "Abrir el pedido", url: p.adminLink },
    note: "La tienda no movió dinero por su cuenta: revisa el cobro en Bold y decide (reembolso, contracargo o nada).",
  });
}

/** Aviso urgente al equipo: un pago sin entregar, un pago que se confirmó tarde o el mantenimiento automático detenido. */
export function staffAlertEmail(b: Brand, p: { title: string; reason: string; number?: string; item?: string; adminLink: string; note?: string }): Email {
  const rows: Row[] = [];
  if (p.number) rows.push(["Pedido", p.number]);
  if (p.item) rows.push(["Producto", p.item]);
  return build(b, p.number ? `${p.title} · ${p.number}` : p.title, {
    internal: true,
    badge: "Revisar ahora",
    tone: "danger", icon: "danger",
    ...(p.number ? { tag: p.number } : {}),
    title: p.title,
    intro: p.number ? "La tienda detectó algo que puede afectar a este cliente." : "La tienda detectó algo que puede afectar las ventas.",
    preheader: p.reason.slice(0, 90),
    rows,
    quote: p.reason,
    cta: { label: p.number ? "Abrir el pedido" : "Abrir el panel", url: p.adminLink },
    ...(p.note ? { note: p.note } : {}),
  });
}

export function staffDeliveryIssueEmail(b: Brand, p: { number: string; item: string; reason: string; adminLink: string }): Email {
  return build(b, `Recarga detenida · ${p.number}`, {
    internal: true,
    badge: "Recarga detenida",
    tone: "danger", icon: "danger",
    tag: p.number,
    title: "Una recarga necesita tu atención",
    intro: "El pago está confirmado pero la recarga no se completó.",
    preheader: p.reason.slice(0, 90),
    rows: [["Pedido", p.number], ["Producto", p.item]],
    quote: p.reason,
    cta: { label: "Abrir el pedido", url: p.adminLink },
    note: "Si el motivo es saldo del proveedor o paquete agotado, la tienda reintenta sola cada 5 minutos con la misma referencia (no cobra dos veces).",
  });
}

export type StaffSecurityEvent = "login" | "2fa_enabled" | "2fa_reset" | "recovery_regenerated" | "password_changed";

export function staffSecurityEmail(b: Brand, p: { event: StaffSecurityEvent; when: string; device: string; method?: string }): Email {
  const T: Record<StaffSecurityEvent, { subject: string; title: string; intro: string }> = {
    login: { subject: "Nuevo ingreso al panel", title: "Nuevo ingreso al panel", intro: "Alguien entró al panel de control con tu cuenta del equipo." },
    "2fa_enabled": { subject: "Verificación en dos pasos activada", title: "Verificación en dos pasos activada", intro: "Activaste la verificación en dos pasos de tu cuenta del equipo." },
    "2fa_reset": { subject: "Tu verificación en dos pasos fue restablecida", title: "Verificación en dos pasos restablecida", intro: "Un administrador restableció tu verificación en dos pasos. En tu próximo ingreso tendrás que configurarla de nuevo." },
    recovery_regenerated: { subject: "Códigos de recuperación nuevos", title: "Generaste códigos de recuperación nuevos", intro: "Los códigos anteriores ya no sirven." },
    password_changed: { subject: "Cambiaste la contraseña del panel", title: "Cambiaste la contraseña del panel", intro: "Se cerraron las demás sesiones abiertas con tu cuenta del equipo." },
  };
  const t = T[p.event];
  const rows: Row[] = [["Fecha", p.when], ["Dispositivo", p.device]];
  if (p.method) rows.push(["Método", p.method]);
  return build(b, `${t.subject} · ${b.storeName}`, {
    internal: true,
    badge: "Seguridad del panel",
    tone: p.event === "2fa_reset" ? "danger" : "warning", icon: "lock",
    title: t.title,
    intro: t.intro,
    preheader: "Aviso de seguridad del panel",
    rows,
    note: "Si no fuiste tú, cambia tu contraseña de inmediato y pide a un administrador que restablezca tu verificación en dos pasos.",
  });
}

/** Error del servidor en producción (se agrupan: un aviso por tipo de error cada cierto tiempo). */
export function staffServerErrorEmail(b: Brand, p: { path: string; method: string; message: string; digest?: string; when: string; count: number; adminLink: string }): Email {
  const rows: Row[] = [["Fecha", p.when], ["Página", `${p.method} ${p.path}`]];
  if (p.digest) rows.push(["Código", p.digest]);
  if (p.count > 1) rows.push(["Repeticiones", `${p.count} desde el último aviso`]);
  return build(b, `Error en la tienda: ${p.path}`, {
    internal: true,
    badge: "Error del servidor",
    tone: "danger", icon: "danger",
    title: "La tienda tuvo un error",
    intro: "Un cliente vio una página de error. Revisa el registro del servidor con el código de abajo.",
    preheader: p.message.slice(0, 90),
    rows,
    quote: p.message.slice(0, 600),
    cta: { label: "Abrir el panel", url: p.adminLink },
    note: "Recibes como máximo un aviso por error cada 30 minutos.",
  });
}

export function testEmail(b: Brand): Email {
  return build(b, `Correo de prueba · ${b.storeName}`, {
    badge: "Prueba",
    tone: "success", icon: "check",
    title: "El correo funciona",
    intro: "Si lees esto, los correos de la tienda están configurados correctamente: códigos, pedidos, soporte y avisos.",
    preheader: "Prueba de configuración",
    cta: { label: "Ir a la tienda", url: b.appUrl },
  });
}
