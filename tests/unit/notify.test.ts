import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clientLine,
  excerpt,
  handoffLabel,
  hourIn,
  isQuietHour,
  messageLine,
} from "@/server/notify/format";

/** 018 — Avisos por Telegram: qué se dice, cuándo se manda y qué NO rompe. */

const selectRows: unknown[][] = [];
function chain(rows: unknown[]) {
  const c: Record<string, unknown> = {};
  for (const m of ["from", "innerJoin", "where", "orderBy"]) c[m] = () => c;
  c.limit = () => Promise.resolve(rows);
  return c;
}
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  getDb: () => ({ select: () => chain(selectRows.shift() ?? []) }),
}));

const fetchMock = vi.fn();
const CONV = { isTest: false, contactId: "ct_1", name: "Carlos Mamani", phone: "5493875551234" };
const ENV = {
  APP_BASE_URL: "https://crm.example.com",
  DATABASE_URL: "postgresql://x",
  BETTER_AUTH_SECRET: "x".repeat(16),
  ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
  META_WEBHOOK_VERIFY_TOKEN: "x".repeat(8),
  TELEGRAM_BOT_TOKEN: "SECRETO",
  TELEGRAM_CHAT_ID: "-100",
};
const NOON = new Date("2026-12-01T15:00:00Z"); // 12 h en Argentina
const NIGHT = new Date("2026-12-02T02:00:00Z"); // 23 h en Argentina
const reply = (b: unknown) => ({ json: () => Promise.resolve(b) });
const sent = (i = 0) => JSON.parse(fetchMock.mock.calls[i]![1].body);
const base = { organizationId: "org_1", conversationId: "cv_1" };
const load = () => import("@/server/notify");

beforeEach(() => {
  vi.resetModules();
  selectRows.length = 0;
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  fetchMock.mockReset().mockResolvedValue(reply({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("texto del aviso", () => {
  it("del teléfono salen solo los últimos 4 dígitos", () => {
    expect(clientLine(CONV)).toBe("Carlos Mamani · termina en 1234");
  });
  it("un contacto que se llama como su número no lo filtra", () => {
    expect(clientLine({ name: "+54 9 387 555-1234", phone: "5493875551234" })).toBe(
      "Sin nombre · termina en 1234"
    );
  });
  it("escapa el HTML que escriba el cliente", () => {
    expect(messageLine("text", "<b>hola</b> & chau")).toBe(
      "“&lt;b&gt;hola&lt;/b&gt; &amp; chau”"
    );
  });
  it("recorta y aplana; sin texto dice qué mandó", () => {
    expect(excerpt("a".repeat(300)).length).toBe(140);
    expect(excerpt("hola\n\n  chau")).toBe("hola chau");
    expect(messageLine("audio", null)).toBe("[audio]");
  });
  it("prefiere el motivo en palabras del agente", () => {
    expect(handoffLabel("modelo", "pide descuento")).toBe("pide descuento");
    expect(handoffLabel("cliente")).toBe("pidió hablar con una persona");
  });
  it("horario silencioso, cruzando medianoche", () => {
    expect([20, 21, 0, 6, 7].map((h) => isQuietHour("21-7", h))).toEqual([
      false, true, true, true, false,
    ]);
    expect(isQuietHour("no", 3)).toBe(false);
    expect(hourIn("America/Argentina/Buenos_Aires", NOON)).toBe(12);
    expect(hourIn("America/Argentina/Buenos_Aires", new Date("2026-12-01T03:00:00Z"))).toBe(0);
  });
});

describe("entrega", () => {
  it("lead nuevo: texto, botón al chat y con sonido de día", async () => {
    selectRows.push([CONV]);
    const { deliver } = await load();
    expect(await deliver({ ...base, kind: "lead", type: "text", text: "Hola" }, NOON)).toBe(true);
    expect(sent()).toMatchObject({
      chat_id: "-100",
      text: "<b>🟢 Lead nuevo</b>\nCarlos Mamani · termina en 1234\n“Hola”",
      disable_notification: false,
      reply_markup: {
        inline_keyboard: [[{ url: "https://crm.example.com/inbox?contact=ct_1" }]],
      },
    });
    expect(JSON.stringify(sent())).not.toContain("5493875551234");
  });

  it("de noche llega en silencio", async () => {
    selectRows.push([CONV]);
    const { deliver } = await load();
    await deliver({ ...base, kind: "lead", type: "text", text: "Hola" }, NIGHT);
    expect(sent().disable_notification).toBe(true);
  });

  it("atención humana cita el último mensaje del cliente", async () => {
    selectRows.push([CONV], [{ type: "text", text: "¿Me llaman?" }]);
    const { deliver } = await load();
    await deliver({ ...base, kind: "handoff", reason: "cliente" }, NOON);
    expect(sent().text).toContain("Motivo: pidió hablar con una persona\n“¿Me llaman?”");
  });

  it("reserva: máquina y días de uso", async () => {
    selectRows.push([CONV], [{ name: "Retro 416E" }]);
    const { deliver } = await load();
    await deliver(
      {
        ...base,
        kind: "reserva",
        unitId: "u1",
        period: { from: new Date("2026-12-12T00:00:00Z"), to: new Date("2026-12-14T00:00:00Z") },
      },
      NOON
    );
    expect(sent().text).toContain("Retro 416E\nsáb 12 al dom 13 dic (2 días)");
  });

  it("el Laboratorio no avisa", async () => {
    selectRows.push([{ ...CONV, isTest: true }]);
    const { deliver } = await load();
    expect(await deliver({ ...base, kind: "handoff", reason: "modelo" }, NOON)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sin token o sin chat no existe", async () => {
    vi.stubEnv("TELEGRAM_CHAT_ID", "");
    const { deliver } = await load();
    expect(await deliver({ ...base, kind: "fallo", error: "x" }, NOON)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("los reintentos no repiten el aviso, y pasados 10 min vuelve a avisar", async () => {
    selectRows.push([CONV], [CONV], [CONV]);
    const { deliver } = await load();
    const fallo = { ...base, kind: "fallo" as const, error: "x" };
    await deliver(fallo, NOON);
    expect(await deliver(fallo, NOON)).toBe(false);
    expect(await deliver(fallo, new Date(NOON.getTime() + 11 * 60_000))).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("si Telegram se cae no lanza, no filtra el token y se puede volver a avisar", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockRejectedValueOnce(new Error("https://api.telegram.org/botSECRETO/x"));
    selectRows.push([CONV], [CONV]);
    const { deliver } = await load();
    const fallo = { ...base, kind: "fallo" as const, error: "x" };
    expect(await deliver(fallo, NOON)).toBe(false);
    expect(JSON.stringify(log.mock.calls)).not.toContain("SECRETO");
    expect(await deliver(fallo, NOON)).toBe(true);
  });

  it("si el grupo pasa a supergrupo sigue avisando al id nuevo", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(
      reply({ ok: false, parameters: { migrate_to_chat_id: -200 } })
    );
    selectRows.push([CONV]);
    const { deliver } = await load();
    expect(await deliver({ ...base, kind: "fallo", error: "x" }, NOON)).toBe(true);
    expect(sent(1).chat_id).toBe("-200");
  });

  it("notify nunca lanza, ni con el entorno roto", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("APP_BASE_URL", "");
    const { notify } = await load();
    expect(() => notify({ ...base, kind: "fallo", error: "x" })).not.toThrow();
    await new Promise((r) => setTimeout(r, 10));
  });
});
