/**
 * Texto de los avisos. Puro, sin base ni red.
 *
 * Privacidad (decisión del dueño): lo que se manda queda guardado en Telegram,
 * así que del cliente salen el nombre, los últimos 4 dígitos y un extracto
 * corto. Nunca el teléfono completo.
 */

export const EXCERPT_MAX = 140;

export type ClientInfo = { name: string | null; phone: string | null };

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function excerpt(text: string, max = EXCERPT_MAX): string {
  const flat = text.trim().replace(/\s+/g, " ");
  const chars = Array.from(flat);
  return chars.length <= max ? flat : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

/** Sin nombre de perfil, el contacto puede llamarse como su número. */
function looksLikePhone(name: string): boolean {
  return /^[+\d\s().-]+$/.test(name) && name.replace(/\D/g, "").length >= 6;
}

export function clientLine({ name, phone }: ClientInfo): string {
  const clean = name?.trim() ?? "";
  const who = clean && !looksLikePhone(clean) ? excerpt(clean, 60) : "Sin nombre";
  const digits = phone?.replace(/\D/g, "") ?? "";
  const tail = digits.length >= 4 ? ` · termina en ${digits.slice(-4)}` : "";
  return `${escapeHtml(who)}${tail}`;
}

const TYPE_LABELS: Record<string, string> = {
  image: "[imagen]",
  audio: "[audio]",
  video: "[video]",
  document: "[documento]",
  sticker: "[sticker]",
  location: "[ubicación]",
  contacts: "[contacto]",
};

/** Extracto entre comillas, o qué mandó si no fue texto. */
export function messageLine(type: string, text: string | null): string {
  if (text?.trim()) return `“${escapeHtml(excerpt(text))}”`;
  return TYPE_LABELS[type] ?? "[mensaje]";
}

const HANDOFF_LABELS: Record<string, string> = {
  cliente: "pidió hablar con una persona",
  modelo: "el agente necesita que siga una persona",
  error: "el agente no pudo responder",
  ventana: "se cerró la ventana de 24 h de WhatsApp",
  hostilidad: "el cliente se puso agresivo",
};

/** El motivo en palabras del agente dice más que la categoría, si vino. */
export function handoffLabel(reason: string, detail?: string | null): string {
  const own = detail?.trim();
  const label =
    own && (reason === "modelo" || reason === "cliente")
      ? excerpt(own, 120)
      : (HANDOFF_LABELS[reason] ?? HANDOFF_LABELS.modelo!);
  return escapeHtml(label);
}

/**
 * Horario silencioso "21-7": desde las 21 hasta las 7, cruzando medianoche.
 * El aviso llega igual, sin sonido. Formato inválido = siempre con sonido.
 */
export function isQuietHour(range: string, hour: number): boolean {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(range.trim());
  if (!m) return false;
  const from = Number(m[1]);
  const to = Number(m[2]);
  if (from > 23 || to > 23 || from === to) return false;
  return from < to ? hour >= from && hour < to : hour >= from || hour < to;
}

export function hourIn(timeZone: string, now: Date): number {
  return Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(now)
  );
}
