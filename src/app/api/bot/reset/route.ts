import { z } from "zod";
import { apiError, parseBody } from "@/lib/api";
import { requireBotKey, resolveInstanceOrg } from "@/server/bot/auth";
import { resetTestConversation } from "@/server/bot/reset";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  conversationId: z.string().min(1),
});

/**
 * Reinicio de UNA conversación para la línea de pruebas del operador. Lo
 * invoca el cerebro externo cuando un número de su lista de testers manda
 * `/reset`. Qué se reinicia y por qué: `src/server/bot/reset.ts`.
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

  const result = await resetTestConversation({
    organizationId,
    conversationId: body.data.conversationId,
  });
  if (!result) return apiError(404, "not_found", "Conversación no encontrada");
  return Response.json({ ok: true, reservasCanceladas: result.cancelledRentals });
}
