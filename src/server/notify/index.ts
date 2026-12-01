import { and, desc, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { getEnv } from "@/lib/env";
import { periodLabel } from "@/server/inventory/period-label";
import {
  clientLine,
  escapeHtml,
  excerpt,
  handoffLabel,
  hourIn,
  isQuietHour,
  messageLine,
} from "@/server/notify/format";
import { sendTelegram, telegramEnabled } from "@/server/notify/telegram";

/**
 * Avisos al equipo. Se disparan en el punto donde ocurre el hecho (no hay
 * sondeo) y NUNCA frenan ni rompen a quien los llama: no se esperan y no
 * lanzan. Las conversaciones del Laboratorio no avisan.
 */

export type AlertEvent =
  | { kind: "lead"; type: string; text: string | null }
  | { kind: "handoff"; reason: string; detail?: string | null }
  | {
      kind: "reserva";
      unitId: string;
      period: { from: Date; to: Date };
      moved?: boolean;
    }
  | { kind: "fallo"; error: string };

type Alert = AlertEvent & { organizationId: string; conversationId: string };

/** Los reintentos de envío y los webhooks repetidos no multiplican el aviso. */
const DEDUPE_MS = 10 * 60 * 1000;
const recent = new Map<string, number>();

function dedupeKey(a: Alert): string | null {
  // Cada reserva escrita es un hecho distinto, ya único en la base.
  return a.kind === "reserva" ? null : `${a.kind}:${a.conversationId}`;
}

function alreadySent(key: string, now: number): boolean {
  for (const [k, at] of recent) if (now - at >= DEDUPE_MS) recent.delete(k);
  if (recent.has(key)) return true;
  recent.set(key, now);
  return false;
}

export function notify(alert: Alert): void {
  void deliver(alert).catch((err) => {
    console.error(
      `[avisos] ${alert.kind} no enviado (${err instanceof Error ? err.name : "error"})`
    );
  });
}

/** Exportado para tests; el resto del código usa `notify`. */
export async function deliver(alert: Alert, now = new Date()): Promise<boolean> {
  if (!telegramEnabled()) return false;
  const { organizationId, conversationId } = alert;

  const rows = await getDb()
    .select({
      isTest: schema.conversation.isTest,
      contactId: schema.contact.id,
      name: schema.contact.name,
      phone: schema.contact.phone,
    })
    .from(schema.conversation)
    .innerJoin(schema.contact, eq(schema.conversation.contactId, schema.contact.id))
    .where(
      scoped(
        schema.conversation.organizationId,
        organizationId,
        eq(schema.conversation.id, conversationId)
      )
    )
    .limit(1);
  const conv = rows[0];
  if (!conv || conv.isTest) return false;

  const key = dedupeKey(alert);
  if (key && alreadySent(key, now.getTime())) return false;

  const { title, lines } = await body(alert);
  const env = getEnv();
  const ok = await sendTelegram({
    html: [`<b>${title}</b>`, clientLine(conv), ...lines].join("\n"),
    button: {
      text: "Abrir chat",
      url: `${env.APP_BASE_URL.replace(/\/+$/, "")}/inbox?contact=${encodeURIComponent(conv.contactId)}`,
    },
    silent: isQuietHour(env.TELEGRAM_QUIET_HOURS, hourIn(env.ALERTS_TIMEZONE, now)),
  });
  // Si no salió, el próximo hecho igual de esta conversación puede avisar.
  if (!ok && key) recent.delete(key);
  return ok;
}

async function body(a: Alert): Promise<{ title: string; lines: string[] }> {
  switch (a.kind) {
    case "lead":
      return { title: "🟢 Lead nuevo", lines: [messageLine(a.type, a.text)] };
    case "handoff": {
      const last = await lastInbound(a.organizationId, a.conversationId);
      return {
        title: "🔴 Necesita atención humana",
        lines: [
          `Motivo: ${handoffLabel(a.reason, a.detail)}`,
          ...(last ? [messageLine(last.type, last.text)] : []),
        ],
      };
    }
    case "reserva":
      return {
        title: a.moved ? "🟡 Reserva tentativa modificada" : "🟡 Reserva tentativa",
        lines: [
          escapeHtml(await modelName(a.organizationId, a.unitId)),
          periodLabel(a.period.from, a.period.to),
          "Falta que una persona la confirme: se libera sola en 24 h.",
        ],
      };
    case "fallo":
      return {
        title: "⚠️ Mensaje no entregado",
        lines: [escapeHtml(excerpt(a.error, 250))],
      };
  }
}

async function lastInbound(organizationId: string, conversationId: string) {
  const rows = await getDb()
    .select({ type: schema.message.type, text: schema.message.text })
    .from(schema.message)
    .where(
      scoped(
        schema.message.organizationId,
        organizationId,
        and(
          eq(schema.message.conversationId, conversationId),
          eq(schema.message.direction, "in")
        )!
      )
    )
    .orderBy(desc(schema.message.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

async function modelName(organizationId: string, unitId: string): Promise<string> {
  const rows = await getDb()
    .select({ name: schema.machineModel.name })
    .from(schema.machineUnit)
    .innerJoin(schema.machineModel, eq(schema.machineUnit.modelId, schema.machineModel.id))
    .where(
      scoped(schema.machineUnit.organizationId, organizationId, eq(schema.machineUnit.id, unitId))
    )
    .limit(1);
  return rows[0]?.name ?? "Máquina";
}
