import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { clearFicha } from "@/server/bot/ficha";
import { publish } from "@/server/events/bus";
import { moveLeadToStage } from "@/server/leads/stage-history";

/**
 * Reinicio de UNA conversación para las líneas de prueba (`/reset` de Nea).
 *
 * La promesa del comando es "te trato como lead nuevo", y un lead nuevo no
 * arrastra nada de la charla anterior. Además de reactivar la IA y devolver
 * el lead a la primera etapa:
 *
 * - **Se vacía la ficha.** Nea borra su memoria, pero la ficha le llega en el
 *   contexto de cada turno ("Ficha actual del lead: …"). Sin vaciarla, el
 *   agente se olvidaba de la conversación y seguía sabiendo que ese lead ya
 *   había reservado una retro para Palpalá.
 * - **Se cancelan las tentativas que tomó el agente.** Una tentativa viva
 *   bloquea la máquina en el calendario real y hace que la próxima reserva
 *   del mismo lead rebote con `ya_tiene_reserva`: la prueba siguiente no
 *   podía llegar al final. Las confirmadas no se tocan: esas las decidió una
 *   persona.
 *
 * El historial del inbox NO se borra: es auditoría.
 *
 * Devuelve `null` si la conversación no existe en esa organización.
 */
export async function resetTestConversation(input: {
  organizationId: string;
  conversationId: string;
}): Promise<{ cancelledRentals: number } | null> {
  const { organizationId, conversationId } = input;
  const db = getDb();

  const rows = await db
    .select({
      id: schema.conversation.id,
      contactId: schema.conversation.contactId,
    })
    .from(schema.conversation)
    .where(
      and(
        eq(schema.conversation.organizationId, organizationId),
        eq(schema.conversation.id, conversationId)
      )
    )
    .limit(1);
  const conv = rows[0];
  if (!conv) return null;

  const now = new Date();
  await db
    .update(schema.conversation)
    .set({
      aiEnabled: true,
      handoffAt: null,
      handoffReason: null,
      updatedAt: now,
    })
    .where(eq(schema.conversation.id, conv.id));

  // Por la puerta única de la ficha, que acota por organización por sí misma.
  await clearFicha({ organizationId, contactId: conv.contactId });

  const cancelled = await db
    .update(schema.rental)
    .set({ status: "cancelada", updatedAt: now })
    .where(
      and(
        eq(schema.rental.organizationId, organizationId),
        eq(schema.rental.conversationId, conv.id),
        eq(schema.rental.status, "tentativa"),
        eq(schema.rental.createdBy, "agente")
      )
    )
    .returning({ id: schema.rental.id });
  for (const r of cancelled) {
    publish(organizationId, { type: "rental.updated", data: { rentalId: r.id } });
  }

  // Etapa al inicio del funnel (best-effort: sin etapas no revienta el reset).
  try {
    const stages = await db
      .select()
      .from(schema.pipelineStage)
      .where(eq(schema.pipelineStage.organizationId, organizationId));
    const first = [...stages].sort((a, b) => a.position - b.position)[0];
    const leadRows = await db
      .select({ id: schema.lead.id })
      .from(schema.lead)
      .where(
        and(
          eq(schema.lead.organizationId, organizationId),
          eq(schema.lead.contactId, conv.contactId)
        )
      )
      .limit(1);
    if (first && leadRows[0]) {
      // Por la puerta única: devolver la conversación de pruebas al inicio
      // también es un movimiento, y la bitácora tiene que poder explicar por
      // qué un lead retrocedió de etapa.
      await moveLeadToStage({
        organizationId,
        leadId: leadRows[0].id,
        toStageId: first.id,
        source: "sistema",
      });
    }
  } catch (err) {
    console.warn(`[bot/reset] reinicio de etapa falló: ${err}`);
  }

  publish(organizationId, {
    type: "conversation.updated",
    data: { conversation: { id: conv.id } },
  });
  return { cancelledRentals: cancelled.length };
}
