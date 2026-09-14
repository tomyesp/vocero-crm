import { and, eq, inArray, isNull } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import type { Period } from "@/server/inventory/availability";

/**
 * 017 — Emisión y consumo de ofertas de alquiler, calcando el protocolo de
 * `agenda/offers.ts`: sin fila aquí no hay reserva. La oferta expira a los
 * 30 minutos y se consume UNA sola vez; el LLM solo puede elegir un
 * `offerId` que este servidor emitió en ESA conversación.
 */

export const OFFER_TTL_MS = 30 * 60 * 1000;

export type IssuedOffer = {
  offerId: string;
  modelId: string;
  unitId: string;
  period: Period;
  hoursPerDay: number;
  quotedAmountCents: number;
  label: string;
  expiresAt: Date;
};

export type OfferDraft = {
  modelId: string;
  unitId: string;
  period: Period;
  /** Las horas por día con las que se calculó el monto; sin ellas el precio
   *  ofrecido no se puede reproducir ni explicar. */
  hoursPerDay: number;
  quotedAmountCents: number;
  /** La etiqueta EXACTA que verá el cliente; la reserva la hereda. */
  label: string;
};

/**
 * Emite ofertas para la conversación.
 *
 * Reemplaza solo las vigentes de los MISMOS modelos (`supersedeModelIds` más
 * los modelos de los drafts): una consulta nueva por la misma máquina deja sin
 * efecto la anterior —cambiaron las fechas o las horas—, pero las ofertas de
 * OTRAS máquinas siguen reservables.
 *
 * Antes se borraba todo, y eso rompía la comparación más común del negocio: el
 * lead pregunta por dos retros, el agente consulta una y después la otra, y la
 * segunda consulta mataba la oferta de la primera. Cuando el lead eligió la
 * primera ya no se podía tomar, y el agente terminó tomando la otra.
 *
 * Las consumidas no se tocan: son historia de reservas reales.
 */
export async function issueRentalOffers(
  organizationId: string,
  conversationId: string,
  drafts: OfferDraft[],
  supersedeModelIds: string[] = []
): Promise<IssuedOffer[]> {
  const db = getDb();
  const expiresAt = new Date(Date.now() + OFFER_TTL_MS);
  const rows = drafts.map((d) => ({
    id: newId("rentalOffer"),
    organizationId,
    conversationId,
    modelId: d.modelId,
    unitId: d.unitId,
    period: d.period,
    hoursPerDay: d.hoursPerDay,
    quotedAmountCents: d.quotedAmountCents,
    label: d.label,
    expiresAt,
  }));
  const superseded = [
    ...new Set([...supersedeModelIds, ...drafts.map((d) => d.modelId)]),
  ];
  await db.transaction(async (tx) => {
    if (superseded.length > 0) {
      await tx
        .delete(schema.rentalOffer)
        .where(
          scoped(
            schema.rentalOffer.organizationId,
            organizationId,
            eq(schema.rentalOffer.conversationId, conversationId),
            inArray(schema.rentalOffer.modelId, superseded),
            isNull(schema.rentalOffer.consumedAt)
          )
        );
    }
    if (rows.length > 0) await tx.insert(schema.rentalOffer).values(rows);
  });
  return rows.map((r) => ({
    offerId: r.id,
    modelId: r.modelId,
    unitId: r.unitId,
    period: r.period,
    hoursPerDay: r.hoursPerDay,
    quotedAmountCents: r.quotedAmountCents,
    label: r.label,
    expiresAt,
  }));
}

export type OfferValidation =
  | { ok: true; offer: typeof schema.rentalOffer.$inferSelect }
  | { ok: false; reason: "oferta_desconocida" | "oferta_vencida" };

/**
 * Valida un offerId contra SU conversación. La distinción de motivos importa
 * para el LLM: `oferta_vencida` se arregla re-consultando disponibilidad;
 * `oferta_desconocida` es un id alucinado o ajeno y merece el reto completo.
 */
export async function validateOffer(
  organizationId: string,
  conversationId: string,
  offerId: string,
  now: Date = new Date()
): Promise<OfferValidation> {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.rentalOffer)
    .where(scoped(schema.rentalOffer.organizationId, organizationId, eq(schema.rentalOffer.id, offerId)))
    .limit(1);
  const offer = rows[0];
  // Ajena a esta conversación == inexistente: no se filtra que el id existe.
  if (!offer || offer.conversationId !== conversationId || offer.consumedAt) {
    return { ok: false, reason: "oferta_desconocida" };
  }
  if (offer.expiresAt.getTime() <= now.getTime()) {
    return { ok: false, reason: "oferta_vencida" };
  }
  return { ok: true, offer };
}

/**
 * Consumo único y atómico: el UPDATE condicional (`consumed_at IS NULL`) es
 * el candado — dos reservas simultáneas de la misma oferta no pueden ganar
 * las dos, gane quien gane la fila.
 */
export async function consumeOffer(
  tx: Pick<ReturnType<typeof getDb>, "update">,
  organizationId: string,
  offerId: string
): Promise<boolean> {
  const updated = await tx
    .update(schema.rentalOffer)
    .set({ consumedAt: new Date() })
    .where(
      and(
        scoped(schema.rentalOffer.organizationId, organizationId, eq(schema.rentalOffer.id, offerId)),
        isNull(schema.rentalOffer.consumedAt)
      )
    )
    .returning({ id: schema.rentalOffer.id });
  return updated.length === 1;
}
