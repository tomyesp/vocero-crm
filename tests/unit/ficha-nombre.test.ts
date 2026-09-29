import { describe, expect, it } from "vitest";
import { nombreDeFicha } from "@/server/bot/ficha";

/**
 * 017 — El nombre real que el agente anota en la ficha reemplaza al de perfil
 * de WhatsApp ("H", "mis hijos los amo mucho") en la Bandeja (2026-09-29).
 */
describe("nombreDeFicha", () => {
  it("toma el nombre real, prolijo", () => {
    expect(nombreDeFicha({ nombre: "  Juan   Pérez " })).toBe("Juan Pérez");
  });

  it("sin nombre en el parche, no toca el contacto", () => {
    expect(nombreDeFicha({ tipo_obra: "zanja" })).toBeNull();
  });

  it("borrar el nombre de la ficha no deja al contacto sin nombre", () => {
    expect(nombreDeFicha({ nombre: null })).toBeNull();
    expect(nombreDeFicha({ nombre: "   " })).toBeNull();
  });

  it("un número o un booleano no es un nombre", () => {
    expect(nombreDeFicha({ nombre: 42 })).toBeNull();
    expect(nombreDeFicha({ nombre: true })).toBeNull();
  });

  it("acota el largo", () => {
    expect(nombreDeFicha({ nombre: "x".repeat(200) })?.length).toBe(80);
  });
});
