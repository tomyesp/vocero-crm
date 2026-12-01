import { getEnv } from "@/lib/env";

/**
 * Salida a Telegram. Apagada por defecto: sin token Y chat, no existe (mismo
 * criterio que las demás banderas, ADR-001).
 *
 * UN intento con timeout corto, sin cola: un aviso perdido es preferible a
 * diez atrasados llegando juntos cuando Telegram vuelve. Nunca lanza.
 */

const TIMEOUT_MS = 5000;

export type TelegramAlert = {
  /** HTML de Telegram, ya escapado. */
  html: string;
  button?: { text: string; url: string };
  silent?: boolean;
};

export function telegramEnabled(): boolean {
  const env = getEnv();
  return Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID);
}

/**
 * Un grupo que pasa a supergrupo cambia de id y Telegram lo informa en el
 * rechazo. Se recuerda en memoria para no perder avisos hasta que alguien
 * actualice la variable.
 */
const migrated = new Map<string, string>();

type TelegramReply = {
  ok?: boolean;
  description?: string;
  parameters?: { migrate_to_chat_id?: number };
};

async function post(
  token: string,
  chatId: string,
  alert: TelegramAlert
): Promise<TelegramReply> {
  const base = getEnv().TELEGRAM_BASE_URL.replace(/\/+$/, "");
  const res = await fetch(`${base}/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    body: JSON.stringify({
      chat_id: chatId,
      text: alert.html,
      parse_mode: "HTML",
      disable_notification: alert.silent ?? false,
      link_preview_options: { is_disabled: true },
      ...(alert.button
        ? { reply_markup: { inline_keyboard: [[alert.button]] } }
        : {}),
    }),
  });
  return (await res.json()) as TelegramReply;
}

export async function sendTelegram(alert: TelegramAlert): Promise<boolean> {
  try {
    const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: configured } = getEnv();
    if (!token || !configured) return false;

    const chatId = migrated.get(configured) ?? configured;
    let reply = await post(token, chatId, alert);
    const newId = reply.parameters?.migrate_to_chat_id;
    if (!reply.ok && newId) {
      migrated.set(configured, String(newId));
      console.warn(
        `[telegram] el grupo cambió de id: actualizá TELEGRAM_CHAT_ID a ${newId}`
      );
      reply = await post(token, String(newId), alert);
    }
    if (!reply.ok) {
      console.error(`[telegram] aviso rechazado: ${reply.description ?? "sin detalle"}`);
      return false;
    }
    return true;
  } catch (err) {
    // Solo el nombre: el token viaja en la URL y no puede terminar en el log.
    console.error(
      `[telegram] aviso no enviado (${err instanceof Error ? err.name : "error"})`
    );
    return false;
  }
}
