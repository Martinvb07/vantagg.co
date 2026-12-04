/**
 * Opiniones de los clientes: reglas puras (sin base de datos), probadas en tests/reviews.test.ts.
 *
 * Quién opina: solo quien recibió su pedido (compra verificada), una vez por pedido, y puede cambiarla durante
 * REVIEW_WINDOW_DAYS días después de la entrega.
 * Qué se publica: el comentario sale solo si no trae enlaces, correos, teléfonos/IDs ni groserías; si trae algo de
 * eso, espera a que el equipo lo revise. Las estrellas cuentan siempre en el promedio (también las bajas), para
 * que el promedio sea el real.
 */

export const REVIEW_WINDOW_DAYS = 30;
/** Con menos calificaciones que esto, la tienda no muestra promedio (un 5,0 de 1 opinión no dice nada). */
export const REVIEW_MIN_TO_SHOW = 5;
export const REVIEW_COMMENT_MAX = 300;
export const REVIEW_NAME_MAX = 20;
export const REVIEW_REPLY_MAX = 400;
export const ANONYMOUS_NAME = "Jugador";

export type ReviewFlag = "enlace" | "correo" | "numero" | "usuario" | "groseria";
export type ScreenedComment = { comment: string | null; flag: ReviewFlag | null };

/** Minúsculas, sin tildes y con los reemplazos típicos para esquivar filtros (h1jueputa, m13rda…). */
function fold(s: string) {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/0/g, "o")
    .replace(/[@4]/g, "a")
    .replace(/1/g, "i")
    .replace(/3/g, "e")
    .replace(/\$|5/g, "s");
}

// Groserías e insultos comunes en Colombia. Una queja sin groserías («no me llegó», «estafa») NO se filtra:
// las opiniones negativas también se publican.
const SWEAR_WORDS = [
  "hijueputa", "hijuemadre", "hpta", "hp", "jueputa", "triplehp", "gonorrea", "malparido", "malparida", "marica", "maricon", "puta", "puto",
  "putas", "mierda", "verga", "careverga", "culo", "culiado", "pirobo", "piroba", "carechimba", "chimbo", "pendejo", "pendeja", "imbecil",
  "idiota", "estupido", "estupida", "perra", "zorra", "cabron", "coño", "mamaguevo", "malnacido",
];
const SWEAR_RE = new RegExp(`(^|[^a-z])(${SWEAR_WORDS.map(fold).join("|")})(?=$|[^a-z])`);

const URL_RE = /(https?:\/\/|www\.|\b[a-z0-9-]{2,}\.(com|co|net|org|io|me|gg|xyz|app|link|ly|store|shop|online|site)\b|t\.me\/|wa\.me\/)/i;
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
const HANDLE_RE = /(^|\s)@[a-z0-9_.]{3,}/i;
/** 6 o más dígitos seguidos (con espacios, puntos o guiones en medio): teléfonos e IDs de jugador. */
const NUMBER_RE = /\d(?:[\s.-]?\d){5,}/;

export function hasSwearWord(text: string): boolean {
  return SWEAR_RE.test(fold(text));
}

/** Limpia el comentario (espacios, largo) y dice si necesita revisión antes de publicarse. */
export function screenComment(raw: string | null | undefined): ScreenedComment {
  const comment = (raw ?? "")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, REVIEW_COMMENT_MAX)
    .trim();
  if (!comment) return { comment: null, flag: null };
  const flag: ReviewFlag | null = EMAIL_RE.test(comment)
    ? "correo"
    : URL_RE.test(comment)
      ? "enlace"
      : NUMBER_RE.test(comment)
        ? "numero"
        : HANDLE_RE.test(comment)
          ? "usuario"
          : hasSwearWord(comment)
            ? "groseria"
            : null;
  return { comment, flag };
}

export const FLAG_LABEL: Record<ReviewFlag, string> = {
  enlace: "Trae un enlace",
  correo: "Trae un correo",
  numero: "Trae un número largo (teléfono o ID)",
  usuario: "Menciona un usuario (@)",
  groseria: "Trae groserías",
};

/**
 * Nombre público: solo el primer nombre (letras), con mayúscula inicial. Sin nombre, con números o groserías:
 * «Jugador». Nunca el correo ni el apellido completo.
 */
export function publicName(raw: string | null | undefined): string {
  const first = (raw ?? "").trim().split(/\s+/)[0] ?? "";
  if (/[\d@]/.test(first)) return ANONYMOUS_NAME;
  const clean = first.replace(/[^\p{L}'-]/gu, "").slice(0, REVIEW_NAME_MAX);
  if (clean.length < 2 || hasSwearWord(clean)) return ANONYMOUS_NAME;
  return clean.charAt(0).toLocaleUpperCase("es-CO") + clean.slice(1).toLocaleLowerCase("es-CO");
}

export function parseRating(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
}

/** ¿Este pedido puede calificarse (o cambiar su calificación) ahora? Los premios del Top 3 (sin cobro) no. */
export function canReview(o: { status: string; isTest: boolean; deliveredAt: Date | null; paymentProvider?: string }, now = new Date()): boolean {
  if (o.status !== "DELIVERED" || o.isTest || !o.deliveredAt || o.paymentProvider === "premio") return false;
  return now.getTime() - o.deliveredAt.getTime() <= REVIEW_WINDOW_DAYS * 86_400_000;
}

export type ReviewSummary = { count: number; average: number; /** Cuántas hay de 5, 4, 3, 2 y 1 estrellas (en ese orden). */ stars: [number, number, number, number, number] };

export function summarize(groups: { rating: number; count: number }[]): ReviewSummary {
  const stars: ReviewSummary["stars"] = [0, 0, 0, 0, 0];
  let total = 0;
  let sum = 0;
  for (const g of groups) {
    if (!Number.isInteger(g.rating) || g.rating < 1 || g.rating > 5 || g.count <= 0) continue;
    stars[5 - g.rating] += g.count;
    total += g.count;
    sum += g.rating * g.count;
  }
  return { count: total, average: total ? Math.round((sum / total) * 10) / 10 : 0, stars };
}

/** «4,8» (coma decimal, como se escribe en Colombia). */
export const formatAverage = (n: number) => n.toLocaleString("es-CO", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Tiempo típico de entrega (la mediana): la mitad de las entregas tarda esto o menos. */
export function medianSeconds(values: number[]): number | null {
  const v = values.filter((x) => Number.isFinite(x) && x >= 0).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return Math.round(v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2);
}

/** «45 s», «2 min», «1 h 5 min». */
export function formatDuration(sec: number): string {
  if (sec < 60) return `${Math.max(1, sec)} s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return `${h} h${min % 60 ? ` ${min % 60} min` : ""}`;
}
