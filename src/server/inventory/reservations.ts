import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { publish } from "@/server/events/bus";
import { notify } from "@/server/notify";
import {
  findAlternatives,
  findAvailableUnits,
  TRANSFER_BUFFER_DAYS,
  type Period,
} from "@/server/inventory/availability";
import {
  consumeOffer,
  issueRentalOffers,
  validateOffer,
  type IssuedOffer,
} from "@/server/inventory/offers";
import { getCurrentRate } from "@/server/inventory/quote";

/**
 * 017 — Creación y movimiento de reservas TENTATIVAS. El agente llega hasta
 * acá y no más: confirmar, cancelar y modificar son acciones humanas de UI.
 *
 * La carrera real la gana la BASE (constraint `rental_no_overlap`): entre
 * validar la oferta y escribir la reserva cabe otro lead, y cuando eso pasa
 * el 23P01 se traduce a `recien_tomada` CON alternativas frescas — el mismo
 * criterio que `slot_taken` en la agenda.
 */

/** Una tentativa sin confirmación humana se libera sola pasado este plazo. */
export const TENTATIVE_TTL_MS = 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Alternativa informativa de otra máquina (requiere re-consultar disponibilidad). */
export type ModelAlternative = {
  modelId: string;
  name: string;
  brand: string | null;
  hourlyCents: number | null;
};

/** Error tipado; `code` mapea a HTTP en la capa de API (como SendError). */
export class RentalError extends Error {
  code:
    | "oferta_desconocida"
    | "oferta_vencida"
    | "recien_tomada"
    | "reserva_inexistente"
    | "conversacion_inexistente"
    | "ya_tiene_reserva";
  /** `ya_tiene_reserva`: la tentativa viva de esta conversación. */
  existing?: typeof schema.rental.$inferSelect;
  /** `recien_tomada`: ofertas frescas de la MISMA máquina, reservables ya. */
  offers?: IssuedOffer[];
  /** `recien_tomada`: otras máquinas de la categoría (info, no reservables). */
  alternatives?: ModelAlternative[];

  constructor(code: RentalError["code"], message: string) {
    super(message);
    this.name = "RentalError";
    this.code = code;
  }
}

/** El 23P01 del EXCLUDE, venga pelado o envuelto por el driver en `cause`. */
function isExclusionViolation(err: unknown): boolean {
  const code =
    (err as { code?: string })?.code ??
    ((err as { cause?: { code?: string } })?.cause?.code);
  return code === "23P01";
}

function periodDays(period: Period): number {
  return Math.max(1, Math.round((period.to.getTime() - period.from.getTime()) / DAY_MS));
}

/**
 * Ante `recien_tomada`, armar la salida: si queda otra unidad del MISMO
 * modelo en el MISMO rango, se emiten ofertas nuevas (mismo precio: misma
 * tarifa) listas para reservar en el próximo turno; si no, se listan otras
 * máquinas de la categoría para re-consultar. Nunca un "no hay" seco.
 */
async function buildRaceRecovery(
  organizationId: string,
  conversationId: string,
  offer: typeof schema.rentalOffer.$inferSelect,
  // Fase 7 — la recuperación se busca en el MISMO mundo donde se perdió la
  // carrera: al Laboratorio no se le ofrecen huecos del calendario real.
  isTest: boolean
): Promise<{ offers: IssuedOffer[]; alternatives: ModelAlternative[] }> {
  const db = getDb();
  const freeUnits = await findAvailableUnits(
    organizationId,
    offer.modelId,
    offer.period,
    TRANSFER_BUFFER_DAYS,
    isTest
  );
  if (freeUnits.length > 0) {
    const unit = freeUnits[0]!;
    const fresh = await issueRentalOffers(organizationId, conversationId, [
      {
        modelId: offer.modelId,
        unitId: unit.id,
        period: offer.period,
        hoursPerDay: offer.hoursPerDay,
        quotedAmountCents: offer.quotedAmountCents,
        label: offer.label,
      },
    ]);
    return { offers: fresh, alternatives: [] };
  }

  const models = await db
    .select({ categoryId: schema.machineModel.categoryId })
    .from(schema.machineModel)
    .where(scoped(schema.machineModel.organizationId, organizationId, eq(schema.machineModel.id, offer.modelId)))
    .limit(1);
  const categoryId = models[0]?.categoryId;
  if (!categoryId) return { offers: [], alternatives: [] };

  const alts = await findAlternatives(
    organizationId,
    categoryId,
    offer.modelId,
    offer.period,
    TRANSFER_BUFFER_DAYS,
    isTest
  );
  const out: ModelAlternative[] = [];
  for (const a of alts) {
    const rate = await getCurrentRate(organizationId, a.modelId);
    out.push({
      modelId: a.modelId,
      name: a.name,
      brand: a.brand,
      hourlyCents: rate?.hourlyCents ?? null,
    });
  }
  return { offers: [], alternatives: out };
}

/** La tentativa viva de una conversación (a lo sumo una, por diseño). */
export async function findActiveTentative(
  organizationId: string,
  conversationId: string
): Promise<typeof schema.rental.$inferSelect | null> {
  const rows = await getDb()
    .select()
    .from(schema.rental)
    .where(
      scoped(
        schema.rental.organizationId,
        organizationId,
        eq(schema.rental.conversationId, conversationId),
        eq(schema.rental.status, "tentativa")
      )
    )
    .orderBy(desc(schema.rental.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * La reserva viva de la conversación —tentativa, confirmada o en curso— con el
 * nombre de la máquina, para el contexto del agente. Solo alquileres: un
 * bloqueo de mantenimiento no tiene conversación.
 */
export async function findActiveRentalWithModel(
  organizationId: string,
  conversationId: string
): Promise<{
  rental: typeof schema.rental.$inferSelect;
  modelId: string;
  modelName: string;
} | null> {
  const rows = await getDb()
    .select({
      rental: schema.rental,
      modelId: schema.machineModel.id,
      modelName: schema.machineModel.name,
    })
    .from(schema.rental)
    .innerJoin(schema.machineUnit, eq(schema.rental.unitId, schema.machineUnit.id))
    .innerJoin(schema.machineModel, eq(schema.machineUnit.modelId, schema.machineModel.id))
    .where(
      scoped(
        schema.rental.organizationId,
        organizationId,
        eq(schema.rental.conversationId, conversationId),
        eq(schema.rental.kind, "alquiler"),
        inArray(schema.rental.status, ["tentativa", "confirmada", "en_curso"])
      )
    )
    .orderBy(desc(schema.rental.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

async function loadConversation(organizationId: string, conversationId: string) {
  const db = getDb();
  const rows = await db
    .select({
      id: schema.conversation.id,
      contactId: schema.conversation.contactId,
      isTest: schema.conversation.isTest,
    })
    .from(schema.conversation)
    .where(scoped(schema.conversation.organizationId, organizationId, eq(schema.conversation.id, conversationId)))
    .limit(1);
  return rows[0] ?? null;
}

export type CreateTentativeInput = {
  organizationId: string;
  conversationId: string;
  offerId: string;
  createdBy: "agente" | "humano";
  siteLocation?: string;
  withTransfer?: boolean;
  notes?: string;
};

export async function createTentativeRental(
  input: CreateTentativeInput
): Promise<typeof schema.rental.$inferSelect> {
  const { organizationId, conversationId, offerId } = input;
  const db = getDb();

  const conversation = await loadConversation(organizationId, conversationId);
  if (!conversation) {
    throw new RentalError("conversacion_inexistente", "La conversación no existe");
  }

  // Una conversación sostiene UNA tentativa. La regla ya estaba escrita en la
  // descripción de `cambiar_reserva_tentativa` ("si creás otra, el negocio
  // queda con dos máquinas bloqueadas para el mismo cliente"), pero pedida al
  // modelo. Acá se vuelve imposible de desobedecer, igual que el contador de
  // hostilidad o la validación de ofertas: lo que tiene que valer siempre no
  // se le pide al LLM.
  //
  // Sin esto, además, el segundo intento moría con `recien_tomada` — "otra
  // reserva ganó esa unidad" — que es directamente falso cuando el que la
  // tiene es el mismo lead, y mandaba al agente a buscar alternativas que no
  // hacían falta.
  const existing = await findActiveTentative(organizationId, conversationId);
  if (existing) {
    const err = new RentalError(
      "ya_tiene_reserva",
      "Esta conversación ya tiene una reserva tentativa: hay que moverla, no crear otra"
    );
    err.existing = existing;
    throw err;
  }

  const validation = await validateOffer(organizationId, conversationId, offerId);
  if (!validation.ok) {
    throw new RentalError(validation.reason, `Oferta rechazada: ${validation.reason}`);
  }
  const offer = validation.offer;

  try {
    const rental = await db.transaction(async (tx) => {
      // El UPDATE condicional es el candado del consumo único: si otra
      // petición consumió la oferta un instante antes, acá se corta.
      const consumed = await consumeOffer(tx, organizationId, offerId);
      if (!consumed) {
        throw new RentalError("oferta_desconocida", "La oferta ya fue consumida");
      }
      const inserted = await tx
        .insert(schema.rental)
        .values({
          id: newId("rental"),
          organizationId,
          unitId: offer.unitId,
          kind: "alquiler",
          contactId: conversation.contactId,
          conversationId,
          period: offer.period,
          status: "tentativa",
          expiresAt: new Date(Date.now() + TENTATIVE_TTL_MS),
          createdBy: input.createdBy,
          hoursPerDay: offer.hoursPerDay,
          quotedAmountCents: offer.quotedAmountCents,
          withTransfer: input.withTransfer ?? false,
          siteLocation: input.siteLocation ?? null,
          isTest: conversation.isTest,
          notes: input.notes ?? null,
        })
        .returning();
      return inserted[0]!;
    });
    publish(organizationId, { type: "rental.updated", data: { rentalId: rental.id } });
    if (input.createdBy === "agente") {
      notify({
        kind: "reserva",
        organizationId,
        conversationId,
        unitId: rental.unitId,
        period: offer.period,
      });
    }
    return rental;
  } catch (err) {
    if (!isExclusionViolation(err)) throw err;
    const recovery = await buildRaceRecovery(
      organizationId,
      conversationId,
      offer,
      conversation.isTest
    );
    const raceErr = new RentalError(
      "recien_tomada",
      "Otra reserva ganó esa unidad en ese rango"
    );
    raceErr.offers = recovery.offers;
    raceErr.alternatives = recovery.alternatives;
    throw raceErr;
  }
}

export type MoveTentativeInput = {
  organizationId: string;
  conversationId: string;
  offerId: string;
};

/**
 * Mueve LA tentativa de la conversación a otra oferta (PATCH del bot). Solo
 * tentativas: una reserva confirmada la mueve un humano desde la UI.
 */
export async function moveTentativeRental(
  input: MoveTentativeInput
): Promise<typeof schema.rental.$inferSelect> {
  const { organizationId, conversationId, offerId } = input;
  const db = getDb();

  const rows = await db
    .select()
    .from(schema.rental)
    .where(
      scoped(
        schema.rental.organizationId,
        organizationId,
        eq(schema.rental.conversationId, conversationId),
        eq(schema.rental.status, "tentativa")
      )
    )
    .orderBy(desc(schema.rental.createdAt))
    .limit(1);
  const current = rows[0];
  if (!current) {
    throw new RentalError("reserva_inexistente", "No hay tentativa que mover");
  }

  const validation = await validateOffer(organizationId, conversationId, offerId);
  if (!validation.ok) {
    throw new RentalError(validation.reason, `Oferta rechazada: ${validation.reason}`);
  }
  const offer = validation.offer;

  try {
    const rental = await db.transaction(async (tx) => {
      const consumed = await consumeOffer(tx, organizationId, offerId);
      if (!consumed) {
        throw new RentalError("oferta_desconocida", "La oferta ya fue consumida");
      }
      const updated = await tx
        .update(schema.rental)
        .set({
          unitId: offer.unitId,
          period: offer.period,
          hoursPerDay: offer.hoursPerDay,
          quotedAmountCents: offer.quotedAmountCents,
          expiresAt: new Date(Date.now() + TENTATIVE_TTL_MS),
          updatedAt: new Date(),
        })
        .where(
          and(
            scoped(schema.rental.organizationId, organizationId, eq(schema.rental.id, current.id)),
            eq(schema.rental.status, "tentativa")
          )
        )
        .returning();
      const row = updated[0];
      if (!row) {
        // Entre el SELECT y el UPDATE alguien la confirmó/canceló: no pisarla.
        throw new RentalError("reserva_inexistente", "La tentativa ya no existe");
      }
      return row;
    });
    publish(organizationId, { type: "rental.updated", data: { rentalId: rental.id } });
    notify({
      kind: "reserva",
      organizationId,
      conversationId,
      unitId: rental.unitId,
      period: offer.period,
      moved: true,
    });
    return rental;
  } catch (err) {
    if (!isExclusionViolation(err)) throw err;
    const recovery = await buildRaceRecovery(
      organizationId,
      conversationId,
      offer,
      current.isTest
    );
    const raceErr = new RentalError(
      "recien_tomada",
      "Otra reserva ganó esa unidad en ese rango"
    );
    raceErr.offers = recovery.offers;
    raceErr.alternatives = recovery.alternatives;
    throw raceErr;
  }
}

/** Días del período, expuesto para la capa de API y los tests. */
export { periodDays };
