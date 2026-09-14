import { describe, expect, it } from "vitest";
import {
  fmtHours,
  offerLabel,
  periodLabel,
  usageDays,
} from "@/server/inventory/period-label";

/**
 * 017 — La etiqueta que lee el lead cuando se le propone tomar una máquina.
 *
 * El defecto que la motivó salió de una conversación real: "sábado y domingo"
 * se consultó como `[12, 13)`, un solo día, y la etiqueta vieja lo mostraba
 * como "12 sept al 13 sept". Dos días a la vista, uno cobrado.
 */

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe("etiqueta del período", () => {
  it("sábado y domingo son DOS días, y la etiqueta lo dice", () => {
    // [12, 14): la máquina vuelve el lunes.
    expect(periodLabel(d("2026-09-12"), d("2026-09-14"))).toBe(
      "sáb 12 al dom 13 sept (2 días)"
    );
  });

  it("un día solo no nombra la devolución como si fuera otro día de uso", () => {
    expect(periodLabel(d("2026-09-12"), d("2026-09-13"))).toBe("sáb 12 sept (1 día)");
  });

  it("nombra el último día de USO, no el de devolución", () => {
    expect(periodLabel(d("2026-09-12"), d("2026-09-15"))).toBe(
      "sáb 12 al lun 14 sept (3 días)"
    );
  });

  it("si cruza de mes nombra los dos meses", () => {
    expect(periodLabel(d("2026-09-29"), d("2026-10-02"))).toBe(
      "mar 29 sept al jue 1 oct (3 días)"
    );
  });

  it("si cruza de año nombra los dos años", () => {
    expect(periodLabel(d("2026-12-31"), d("2027-01-02"))).toBe(
      "jue 31 dic 2026 al vie 1 ene 2027 (2 días)"
    );
  });

  it("los días de la etiqueta son los que se cobran", () => {
    expect(usageDays(d("2026-10-05"), d("2026-10-12"))).toBe(7);
    expect(periodLabel(d("2026-10-05"), d("2026-10-12"))).toBe(
      "lun 5 al dom 11 oct (7 días)"
    );
  });
});

describe("etiqueta de la oferta", () => {
  it("lleva máquina, período con los días contados y horas", () => {
    expect(offerLabel("Retroexcavadora 416E", d("2026-09-12"), d("2026-09-14"), 8)).toBe(
      "Retroexcavadora 416E, sáb 12 al dom 13 sept (2 días), 8 hs/día"
    );
  });

  it("media jornada va con coma y la entera sin decimales", () => {
    expect(fmtHours(4.5)).toBe("4,5");
    expect(fmtHours(8)).toBe("8");
  });
});
