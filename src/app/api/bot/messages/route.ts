import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/lib/db";
import { apiError, parseBody } from "@/lib/api";
import { requireBotKey, resolveInstanceOrg } from "@/server/bot/auth";
import { SendError, sendText } from "@/server/inbox/send";
import { notify } from "@/server/notify";
import { persistSandboxOutbound } from "@/server/lab/sandbox";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  conversationId: z.string().min(1),
  text: z.string().min(1).max(4096),
});

/**
 * Envío del cerebro externo A TRAVÉS del CRM: el token de WhatsApp nunca sale
 * de aquí. Usa el mismo camino que el composer de la bandeja (`sendText`), así
 * que el mensaje queda en el hilo marcado como IA, respeta la ventana de 24 h
 * y hereda el guard de sandbox del Laboratorio.
 *
 * 409 tipados: ai_paused (un humano tomó la conversación) · window_closed.
 *
 * 017 Fase 7 — Conversación del Laboratorio: la respuesta se PERSISTE en el
 * hilo y no sale a Meta. Antes esto era un 409 sandbox_violation, lo que
 * dejaba al agente real sin forma de contestar en el banco de pruebas: el
 * Laboratorio solo podía evaluar al agente in-process, que en esta instancia
 * ni siquiera es el que atiende. La aserción dura sigue viva un piso más
 * abajo (`sendText` lanza), así que a la API de WhatsApp no llega jamás una
 * conversación de prueba.
 */
export async function POST(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return denied;

  const organizationId = await resolveInstanceOrg();
  if (!organizationId) {
    return apiError(409, "no_org", "La instancia aún no tiene organización");
  }

  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;

  // Gate de handoff: el bot JAMÁS habla sobre una conversación pausada. Se
  // relee aquí porque entre que el bot pidió el contexto y armó su respuesta
  // (segundos de un LLM) el dueño pudo haber tomado la conversación.
  const db = getDb();
  const convs = await db
    .select({
      aiEnabled: schema.conversation.aiEnabled,
      handoffAt: schema.conversation.handoffAt,
      isTest: schema.conversation.isTest,
    })
    .from(schema.conversation)
    .where(
      and(
        eq(schema.conversation.organizationId, organizationId),
        eq(schema.conversation.id, body.data.conversationId)
      )
    )
    .limit(1);
  const conv = convs[0];
  if (!conv) return apiError(404, "not_found", "Conversación no encontrada");
  if (!conv.aiEnabled || conv.handoffAt) {
    return apiError(409, "ai_paused", "La IA está en pausa en esta conversación");
  }

  // El gate de handoff corre ANTES: una conversación simulada tomada por un
  // humano también silencia al agente — eso es parte de lo que se evalúa.
  if (conv.isTest) {
    const result = await persistSandboxOutbound({
      conversationId: body.data.conversationId,
      organizationId,
      text: body.data.text,
    });
    return Response.json({ messageId: result.messageId, sandbox: true });
  }

  try {
    const result = await sendText({
      conversationId: body.data.conversationId,
      organizationId,
      text: body.data.text,
      aiGenerated: true,
    });
    return Response.json({ messageId: result.messageId });
  } catch (err) {
    if (err instanceof SendError) {
      // 018 — Rechazado antes de salir: no habrá webhook `failed` que avise.
      if (err.code !== "sandbox_violation") {
        notify({
          kind: "fallo",
          organizationId,
          conversationId: body.data.conversationId,
          error: err.message,
        });
      }
      if (err.code === "window_closed") {
        return apiError(409, "window_closed", err.message);
      }
      if (err.code === "sandbox_violation") {
        return apiError(409, "sandbox_violation", err.message);
      }
      return apiError(502, err.code, err.message);
    }
    throw err;
  }
}
