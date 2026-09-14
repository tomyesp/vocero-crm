/**
 * 017 — Cómo se nombra un período de alquiler delante del lead.
 *
 * El período se guarda `[desde, hasta)`: `hasta` es el día que la máquina
 * VUELVE, y ese día ya se puede alquilar. Es la forma correcta de guardarlo y
 * la peor de decirlo: "del 12 al 13" en boca de cualquiera son dos días, y
 * `[12, 13)` es uno. Así pasó con un lead real: pidió sábado y domingo, el
 * agente consultó `hasta=13`, y la etiqueta "12 sept al 13 sept" mostró dos
 * días cotizados a precio de uno sin que nadie pudiera notar la diferencia.
 *
 * Por eso la etiqueta nombra el ÚLTIMO DÍA DE USO —no el de devolución—, con
 * el día de la semana y los días contados: "sáb 12 al dom 13 sept (2 días)".
 * Si el rango no es el que el lead quiso, el número lo delata en el mismo
 * mensaje en que se le propone.
 *
 * Nombres escritos a mano y en UTC: las fechas del período son medianoches
 * UTC (así las parsea la API), y `toLocaleDateString` cambia de forma según la
 * versión de ICU del runtime ("sep" o "sept", con coma o sin ella).
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const DIAS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"] as const;
const MESES = [
  "ene", "feb", "mar", "abr", "may", "jun",
  "jul", "ago", "sept", "oct", "nov", "dic",
] as const;

/** Días de uso de un período `[from, to)`: los que se cobran. */
export function usageDays(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / DAY_MS);
}

function dia(d: Date): string {
  return `${DIAS[d.getUTCDay()]} ${d.getUTCDate()}`;
}

function mes(d: Date): string {
  return MESES[d.getUTCMonth()]!;
}

/**
 * "sáb 12 sept (1 día)", "sáb 12 al dom 13 sept (2 días)",
 * "mar 29 sept al jue 1 oct (3 días)"; el año, solo si el rango lo cruza.
 */
export function periodLabel(from: Date, to: Date): string {
  const days = Math.max(1, usageDays(from, to));
  const last = new Date(from.getTime() + (days - 1) * DAY_MS);
  const cuenta = `(${days} ${days === 1 ? "día" : "días"})`;
  if (days === 1) return `${dia(from)} ${mes(from)} ${cuenta}`;
  if (from.getUTCFullYear() !== last.getUTCFullYear()) {
    return (
      `${dia(from)} ${mes(from)} ${from.getUTCFullYear()} al ` +
      `${dia(last)} ${mes(last)} ${last.getUTCFullYear()} ${cuenta}`
    );
  }
  if (from.getUTCMonth() === last.getUTCMonth()) {
    return `${dia(from)} al ${dia(last)} ${mes(last)} ${cuenta}`;
  }
  return `${dia(from)} ${mes(from)} al ${dia(last)} ${mes(last)} ${cuenta}`;
}

/** 8, no "8.0"; 4,5 con coma, que es como se escribe media jornada acá. */
export function fmtHours(h: number): string {
  return Number.isInteger(h) ? String(h) : h.toFixed(1).replace(".", ",");
}

/**
 * La etiqueta EXACTA de una oferta: la lee el lead y la hereda la reserva.
 * Las horas van al lado porque un precio por hora sin las horas no se puede
 * ni verificar ni discutir.
 */
export function offerLabel(
  modelName: string,
  from: Date,
  to: Date,
  hoursPerDay: number
): string {
  return `${modelName}, ${periodLabel(from, to)}, ${fmtHours(hoursPerDay)} hs/día`;
}
