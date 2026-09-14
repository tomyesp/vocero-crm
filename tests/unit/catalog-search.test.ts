import { describe, expect, it } from "vitest";
import { searchCatalog, terminos } from "@/server/inventory/catalog-search";

/**
 * 017 — El catálogo tiene que entender cómo nombra las máquinas la gente.
 *
 * El caso que lo motivó: "retro 406" no devolvía nada, y el agente le dijo a un
 * lead "no tenemos la 406" con la 406 en el catálogo. El catálogo de acá es el
 * de RPM, con sus nombres y categorías reales.
 */

type Modelo = { name: string; category: string; brand: string | null };

const CATALOGO: Modelo[] = [
  { name: "Minicargadora 236C", category: "Minicargadoras", brand: "Caterpillar" },
  { name: "Minicargadora 246C", category: "Minicargadoras", brand: "Caterpillar" },
  { name: "Minicargadora 252B", category: "Minicargadoras", brand: "Caterpillar" },
  { name: "Retroexcavadora 406", category: "Retroexcavadoras", brand: "Randon" },
  { name: "Retroexcavadora 416E", category: "Retroexcavadoras", brand: "Caterpillar" },
  { name: "Excavadora 320 DL", category: "Excavadoras", brand: "Caterpillar" },
  { name: "Excavadora EC210 DL", category: "Excavadoras", brand: "Volvo" },
  { name: "Excavadora Kobelco SK210LC", category: "Excavadoras", brand: "Kobelco" },
  { name: "Motoniveladora 140H", category: "Motoniveladoras", brand: "Caterpillar" },
  { name: "Topadora D6T", category: "Topadoras", brand: "Caterpillar" },
  { name: "Cargadora 938H", category: "Cargadoras", brand: "Caterpillar" },
  { name: "Cargadora Shantui SL50W", category: "Cargadoras", brand: "Shantui" },
  { name: "Cargadora XGMA XG958H", category: "Cargadoras", brand: "XGMA" },
  { name: "Compactadora CS54B", category: "Compactadores", brand: "Caterpillar" },
  { name: "Rodillo compactador Shantui SRD800", category: "Compactadores", brand: "Shantui" },
  { name: "Ford Cargo 1317 - Volquete", category: "Camiones volquete", brand: "Ford" },
  { name: "Ford Cargo 1317 - Grúa N9000", category: "Hidrogrúas", brand: "Ford / Palfinger" },
  { name: "Ford Cargo 1722 - Grúa N35000", category: "Hidrogrúas", brand: "Ford / Palfinger" },
  { name: "Ford Cargo 915 - Grúa N7000", category: "Hidrogrúas", brand: "Ford" },
  { name: "Ford Cargo 1832 - Tractor", category: "Camiones tractor", brand: "Ford" },
  { name: "Mercedes-Benz Atron 1635 - Tractor C/CAB", category: "Camiones tractor", brand: "Mercedes-Benz" },
];

const buscar = (q: string) =>
  searchCatalog(q, CATALOGO, (m) => ({
    name: m.name,
    brand: m.brand,
    category: m.category,
    description: null,
  })).map((m) => m.name);

describe("búsqueda del catálogo por palabras", () => {
  it("'retro 406' trae la 406 (antes no traía nada)", () => {
    expect(buscar("retro 406")).toEqual(["Retroexcavadora 406"]);
  });

  it("gana la que coincide con más palabras, no la primera que coincide con alguna", () => {
    expect(buscar("la retro 416")).toEqual(["Retroexcavadora 416E"]);
  });

  it("'retropala' y 'retro' son las retroexcavadoras", () => {
    const retros = ["Retroexcavadora 406", "Retroexcavadora 416E"];
    expect(buscar("retropala")).toEqual(retros);
    expect(buscar("retro")).toEqual(retros);
    expect(buscar("Retroexcavadoras")).toEqual(retros);
  });

  it("'pala' trae las cargadoras y las retros, y el agente pregunta cuál", () => {
    expect(buscar("pala")).toEqual([
      "Retroexcavadora 406",
      "Retroexcavadora 416E",
      "Cargadora 938H",
      "Cargadora Shantui SL50W",
      "Cargadora XGMA XG958H",
    ]);
  });

  it("'excavadora' no trae las retroexcavadoras", () => {
    expect(buscar("excavadora")).toEqual([
      "Excavadora 320 DL",
      "Excavadora EC210 DL",
      "Excavadora Kobelco SK210LC",
    ]);
  });

  it("nombres de obra: bobcat, camión volcador, hidro", () => {
    expect(buscar("bobcat")).toEqual([
      "Minicargadora 236C",
      "Minicargadora 246C",
      "Minicargadora 252B",
    ]);
    expect(buscar("camión volcador")).toEqual(["Ford Cargo 1317 - Volquete"]);
    expect(buscar("hidro")).toHaveLength(3);
  });

  it("sin tildes ni mayúsculas, y con plural", () => {
    expect(buscar("GRÚAS")).toEqual(buscar("grua"));
    expect(buscar("grua")).toHaveLength(3);
  });

  it("un número se busca adentro del código: '35000' es la N35000", () => {
    expect(buscar("35000")).toEqual(["Ford Cargo 1722 - Grúa N35000"]);
  });

  it("las palabras que no nombran máquinas no vacían el resultado", () => {
    expect(buscar("necesito una retro para una zanja en Perico")).toEqual([
      "Retroexcavadora 406",
      "Retroexcavadora 416E",
    ]);
  });

  it("un pedido vago trae lo que sirve para eso", () => {
    const tierra = buscar("algo para mover tierra");
    expect(tierra).toContain("Topadora D6T");
    expect(tierra).toContain("Minicargadora 236C");
    expect(tierra).not.toContain("Ford Cargo 1832 - Tractor");
  });

  it("consulta vacía o de puro relleno = catálogo completo; nada que ver = nada", () => {
    expect(buscar("")).toHaveLength(CATALOGO.length);
    expect(terminos("necesito una máquina")).toEqual([]);
    expect(buscar("necesito una máquina")).toHaveLength(CATALOGO.length);
    expect(buscar("helicóptero")).toEqual([]);
  });
});
