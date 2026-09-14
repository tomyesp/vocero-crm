import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { apiError } from "@/lib/api";
import { requireBotKey, resolveInstanceOrg } from "@/server/bot/auth";
import { serializeFicha } from "@/server/bot/ficha";
import { isWindowOpen, windowRemainingMs } from "@/server/inbox/window";
// 017 (fork RPM) — origen de anuncio: contexto de apertura + ventana de 72h.
import { atribucionEnabled } from "@/server/attribution/flag";
import { getAttributionForConversation } from "@/server/attribution/store";
// 017 — la máquina que el lead ya tiene tomada, para que el agente no se la re-ofrezca.
import { inventoryEnabled } from "@/server/inventory/flag";
import { offerLabel } from "@/server/inventory/period-label";
import { FULL_DAY_HOURS } from "@/server/inventory/quote";
import { findActiveRentalWithModel } from "@/server/inventory/reservations";

export const dynamic = "force-dynamic";

/**
 * Contexto conversacional para un cerebro externo (solo lectura).
 * GET /api/bot/context?identity=... | ?waIdentity=... | ?conversationId=...
 *
 * `identity` es el nombre neutro (hay contactos que no son de WhatsApp).
 * `waIdentity` se mantiene aceptado y presente en la respuesta porque es
 * contrato publicado: hay cerebros externos en produccion que dependen de el.
 * No tiene fecha de retiro.
 *
 * NO devuelve el historial de mensajes: el bot lleva su propia memoria de la
 * conversación. Lo que aquí sale es lo que solo el CRM sabe — quién es la
 * persona, si un humano tomó el control y si la ventana de 24 h sigue abierta.
 */
export async function GET(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return denied;

  const organizationId = await resolveInstanceOrg();
  if (!organizationId) {
    return apiError(409, "no_org", "La instancia aún no tiene organización");
  }

  const url = new URL(req.url);
  const waIdentity =
    url.searchParams.get("identity") ?? url.searchParams.get("waIdentity");
  const conversationId = url.searchParams.get("conversationId");
  if (!waIdentity && !conversationId) {
    return apiError(422, "invalid", "Falta identity (o waIdentity) o conversationId");
  }

  const db = getDb();

  let contact: typeof schema.contact.$inferSelect | undefined;
  let conversation: typeof schema.conversation.$inferSelect | undefined;

  if (conversationId) {
    const rows = await db
      .select({ conversation: schema.conversation, contact: schema.contact })
      .from(schema.conversation)
      .innerJoin(
        schema.contact,
        eq(schema.conversation.contactId, schema.contact.id)
      )
      .where(
        and(
          eq(schema.conversation.organizationId, organizationId),
          eq(schema.conversation.id, conversationId)
        )
      )
      .limit(1);
    contact = rows[0]?.contact;
    conversation = rows[0]?.conversation;
  } else if (waIdentity) {
    const contacts = await db
      .select()
      .from(schema.contact)
      .where(
        and(
          eq(schema.contact.organizationId, organizationId),
          eq(schema.contact.waIdentity, waIdentity)
        )
      )
      .limit(1);
    contact = contacts[0];
    if (contact) {
      // La conversación del Laboratorio jamás se resuelve por identidad: ese
      // camino es para el bot de producción, que nunca debe hablarle a un
      // cliente simulado.
      const convs = await db
        .select()
        .from(schema.conversation)
        .where(
          and(
            eq(schema.conversation.organizationId, organizationId),
            eq(schema.conversation.contactId, contact.id),
            eq(schema.conversation.isTest, false)
          )
        )
        .limit(1);
      conversation = convs[0];
    }
  }

  if (!contact || !conversation) {
    return apiError(404, "not_found", "Conversación no encontrada");
  }

  // 017 — de qué anuncio vino la conversación (null si atribución apagada o
  // lead orgánico). Nea lo usa como contexto de apertura, y su `createdAt`
  // abre el free entry point de 72h.
  const attribution = atribucionEnabled()
    ? await getAttributionForConversation(organizationId, conversation.id)
    : null;
  const ctwaStart = attribution?.createdAt ?? null;

  const leadRows = await db
    .select({ lead: schema.lead, stage: schema.pipelineStage })
    .from(schema.lead)
    .innerJoin(
      schema.pipelineStage,
      eq(schema.lead.stageId, schema.pipelineStage.id)
    )
    .where(
      and(
        eq(schema.lead.organizationId, organizationId),
        eq(schema.lead.contactId, contact.id)
      )
    )
    .limit(1);

  // 017 — La máquina que este lead YA tiene en esta conversación. Sin esto el
  // agente no lo sabía en el turno siguiente a reservar: tomó una 416E y, a un
  // "sí, dale", le volvió a preguntar "¿te la dejo tomada?".
  const activa = inventoryEnabled()
    ? await findActiveRentalWithModel(organizationId, conversation.id)
    : null;

  return Response.json({
    contact: {
      id: contact.id,
      name: contact.name,
      /** Nombre neutro (014). Preferir este en clientes nuevos. */
      identity: contact.waIdentity,
      /** Alias heredado: sigue aqui para no romper bots ya desplegados. */
      waIdentity: contact.waIdentity,
      channel: contact.channel,
      phone: contact.phone,
      ficha: serializeFicha(contact),
    },
    conversation: {
      id: conversation.id,
      // Una sola verdad para el bot: si hay handoff, la IA está apagada
      // aunque el flag siga en true.
      aiEnabled: conversation.aiEnabled && !conversation.handoffAt,
      handoffAt: conversation.handoffAt?.toISOString() ?? null,
      windowOpen: isWindowOpen(conversation.lastInboundAt, new Date(), ctwaStart),
      windowRemainingMs: windowRemainingMs(
        conversation.lastInboundAt,
        new Date(),
        ctwaStart
      ),
    },
    lead: leadRows[0]
      ? { id: leadRows[0].lead.id, stageName: leadRows[0].stage.name }
      : null,
    // 017 — null = lead orgánico (o atribución apagada).
    ad: attribution
      ? {
          sourceId: attribution.sourceId,
          sourceType: attribution.sourceType,
          headline: attribution.headline,
          body: attribution.body,
          ctwaClid: attribution.ctwaClid,
          startedAt: attribution.createdAt.toISOString(),
        }
      : null,
    // 017 — null = no tiene ninguna máquina tomada, confirmada ni en curso.
    reservaActiva: activa
      ? {
          reservaId: activa.rental.id,
          estado: activa.rental.status,
          modeloId: activa.modelId,
          maquina: activa.modelName,
          etiqueta: offerLabel(
            activa.modelName,
            activa.rental.period.from,
            activa.rental.period.to,
            activa.rental.hoursPerDay ?? FULL_DAY_HOURS
          ),
          desde: activa.rental.period.from.toISOString().slice(0, 10),
          hasta: activa.rental.period.to.toISOString().slice(0, 10),
          horasPorDia: activa.rental.hoursPerDay,
          montoCotizadoCents: activa.rental.quotedAmountCents,
        }
      : null,
  });
}
