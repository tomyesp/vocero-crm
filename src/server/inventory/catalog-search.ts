/**
 * 017 — Búsqueda del catálogo con las palabras que usa la gente en obra.
 *
 * La búsqueda anterior pedía que la consulta apareciera TAL CUAL en el nombre:
 * "retro 406" no es un pedazo de "Retroexcavadora 406", así que no devolvía
 * nada, y el agente le dijo a un lead "no tenemos la 406" teniéndola. Además,
 * casi nadie dice "retroexcavadora": dicen retro, retropala o pala; a la
 * minicargadora le dicen bobcat; al volquete, camión volcador.
 *
 * Cómo busca:
 * - Por palabras, sin tildes ni mayúsculas, salteando el relleno ("necesito una
 *   máquina para…").
 * - Una palabra de la consulta cuenta si alguna palabra del modelo (nombre,
 *   marca, categoría o descripción) EMPIEZA con ella o con uno de sus nombres
 *   de obra. Empieza, no contiene: "excavadora" no tiene que traer las
 *   retroexcavadoras. Los números sí se buscan adentro: "35000" encuentra la
 *   "N35000".
 * - Gana el modelo que coincide con MÁS palabras: "retro 406" trae la 406 y no
 *   la 416E; "retropala" trae las dos retros. Una palabra que no coincide con
 *   nada ("zanja en Perico") no vacía el resultado: simplemente no suma.
 *
 * Los nombres de obra son del negocio y se editan acá, en FRASES y SINONIMOS.
 */

export type Searchable = {
  name: string;
  brand: string | null;
  category: string | null;
  description: string | null;
};

/** Frases que valen por una sola palabra. Se aplican antes de separar. */
const FRASES: [string, string][] = [
  ["pala cargadora", "cargadora"],
  ["pala frontal", "cargadora"],
  ["pala retro", "retroexcavadora"],
  ["pata de cabra", "compactadora"],
  ["brazo hidraulico", "hidrogrua"],
  ["camion grua", "hidrogrua"],
  ["camion volcador", "volquete"],
  ["mover tierra", "movertierra"],
  ["movimiento de suelos", "movertierra"],
  ["movimiento de suelo", "movertierra"],
  ["movimiento de tierra", "movertierra"],
];

/**
 * Nombre de obra → cómo EMPIEZA alguna palabra del catálogo. La palabra del
 * lead también se busca tal cual, así que acá solo va lo que no se parece.
 */
const SINONIMOS: Record<string, string[]> = {
  retro: ["retroexcavadora"],
  retropala: ["retroexcavadora"],
  retroexcavadora: ["retroexcavadora"],
  // "La pala" es la cargadora frontal para casi todos, pero a la retro también
  // le dicen así: se traen las dos y el agente pregunta cuál.
  pala: ["cargadora", "retroexcavadora"],
  frontal: ["cargadora"],
  payloader: ["cargadora"],
  bobcat: ["minicargadora"],
  minipala: ["minicargadora"],
  giratoria: ["excavadora"],
  oruga: ["excavadora", "topadora"],
  niveladora: ["motoniveladora"],
  bulldozer: ["topadora"],
  dozer: ["topadora"],
  topador: ["topadora"],
  aplanadora: ["compactad", "rodillo"],
  compactador: ["compactad", "rodillo"],
  compactadora: ["compactad", "rodillo"],
  rodillo: ["compactad"],
  vibro: ["compactad", "rodillo"],
  volcador: ["volquete"],
  volcadora: ["volquete"],
  batea: ["volquete"],
  camion: ["grua"],
  grua: ["hidrogrua"],
  hidro: ["hidrogrua", "grua"],
  hidrogrua: ["grua"],
  hiab: ["hidrogrua", "grua"],
  semi: ["tractor"],
  semirremolque: ["tractor"],
  carreton: ["tractor"],
  // Para qué es, cuando el lead no nombra la máquina.
  zanja: ["retroexcavadora", "excavadora"],
  zanjeo: ["retroexcavadora", "excavadora"],
  compactar: ["compactad", "rodillo"],
  nivelar: ["motoniveladora"],
  izar: ["grua", "hidrogrua"],
  movertierra: ["retroexcavadora", "cargadora", "excavadora", "topadora", "minicargadora"],
};

/** Palabras que no dicen qué máquina: no suman ni restan. */
const RELLENO = new Set([
  "a", "al", "algo", "alguna", "alguno", "alquilar", "alquiler", "busco",
  "chica", "chico", "con", "de", "del", "el", "en", "es", "esta", "este",
  "grande", "hay", "la", "las", "lo", "los", "maquina", "maquinas", "me", "mi",
  "necesito", "o", "para", "por", "que", "quiero", "se", "su", "tenes",
  "tiene", "tienen", "un", "una", "uno", "unos", "unas", "y",
]);

export function normalizar(texto: string): string {
  return texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function palabras(texto: string): string[] {
  return normalizar(texto).split(/[^a-z0-9]+/).filter(Boolean);
}

/** "retroexcavadoras" → también "retroexcavadora": el plural no puede dejar afuera. */
function variantes(palabra: string): string[] {
  const out = [palabra];
  if (palabra.length > 4 && palabra.endsWith("es")) out.push(palabra.slice(0, -2));
  if (palabra.length > 3 && palabra.endsWith("s")) out.push(palabra.slice(0, -1));
  return out;
}

/** Cada palabra útil de la consulta, con todas las formas que la hacen coincidir. */
export function terminos(consulta: string): string[][] {
  let texto = ` ${palabras(consulta).join(" ")} `;
  for (const [frase, una] of FRASES) {
    texto = texto.split(` ${frase} `).join(` ${una} `);
  }
  const out: string[][] = [];
  for (const p of texto.split(" ")) {
    if (p.length < 2 || RELLENO.has(p)) continue;
    const formas = new Set<string>();
    for (const v of variantes(p)) {
      formas.add(v);
      for (const s of SINONIMOS[v] ?? []) formas.add(s);
    }
    out.push([...formas]);
  }
  return out;
}

function coincide(forma: string, palabrasDelModelo: string[]): boolean {
  if (/^\d+$/.test(forma)) return palabrasDelModelo.some((w) => w.includes(forma));
  return palabrasDelModelo.some((w) => w.startsWith(forma));
}

/**
 * Los modelos que mejor coinciden con la consulta, en el orden del catálogo.
 * Consulta vacía (o solo relleno) = todo el catálogo; ninguna coincidencia = [].
 */
export function searchCatalog<T>(
  consulta: string,
  items: T[],
  campos: (item: T) => Searchable
): T[] {
  const ts = terminos(consulta);
  if (ts.length === 0) return items;
  const puntajes = items.map((item) => {
    const c = campos(item);
    const ws = palabras([c.name, c.brand ?? "", c.category ?? "", c.description ?? ""].join(" "));
    return ts.filter((formas) => formas.some((f) => coincide(f, ws))).length;
  });
  const max = Math.max(0, ...puntajes);
  if (max === 0) return [];
  return items.filter((_, i) => puntajes[i] === max);
}
