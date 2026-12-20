import { describe, expect, it } from "vitest";
import { runTool } from "../src/core/http";
import type { Env } from "../src/env";
import { naturalDateTool } from "../src/tools/natural-date";
import { wallTimeToUtc } from "../src/tools/shared";

const env = {} as Env;
const noop = () => {};

type Result = { text: string; start_utc: string; start_local: string; end_utc: string | null; end_local: string | null; certain: boolean };
const parse = async (input: Record<string, unknown>) => {
  const res = await runTool(naturalDateTool, input, env, noop);
  expect(res.status).toBe(200);
  return (res.body as { results: Result[] }).results;
};

describe("#2 fechas en lenguaje natural", () => {
  it("coincide con el ejemplo del registro", async () => {
    const res = await runTool(naturalDateTool, naturalDateTool.example.input, env, noop);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(naturalDateTool.example.output);
  });

  it("usa el horario de verano de la fecha resultante, no el de hoy (Nueva York)", async () => {
    // Referencia en invierno (UTC-5); el 20 de marzo de 2027 ya es horario de verano (UTC-4).
    const [r] = await parse({ text: "March 20 at 9am", timezone: "America/New_York", reference: "2026-12-20T12:00:00Z" });
    expect(r).toMatchObject({ start_utc: "2027-03-20T13:00:00.000Z", start_local: "2027-03-20T09:00:00-04:00" });
  });

  it("respeta una zona explícita en el texto", async () => {
    const [r] = await parse({ text: "Friday 3pm EST", timezone: "America/Mexico_City", reference: "2026-12-20T16:00:00Z" });
    expect(r).toMatchObject({ start_utc: "2026-12-25T20:00:00.000Z", start_local: "2026-12-25T14:00:00-06:00" });
  });

  it("expresiones relativas y fechas completas son ciertas", async () => {
    const [rel] = await parse({ text: "in 2 hours", timezone: "Europe/Madrid", reference: "2026-12-20T10:00:00Z" });
    expect(rel).toMatchObject({ start_utc: "2026-12-20T12:00:00.000Z", start_local: "2026-12-20T13:00:00+01:00", certain: true });
    const [full] = await parse({ text: "15 de enero de 2027 a las 10:30", locale: "es", timezone: "America/Bogota", reference: "2026-12-20T10:00:00Z" });
    expect(full).toMatchObject({ start_local: "2027-01-15T10:30:00-05:00", certain: true });
  });

  it("devuelve rangos con inicio y fin", async () => {
    const [r] = await parse({ text: "from Monday 9am to Friday 5pm", timezone: "UTC", reference: "2026-12-20T10:00:00Z" });
    expect(r).toMatchObject({ start_utc: "2026-12-21T09:00:00.000Z", end_utc: "2026-12-25T17:00:00.000Z" });
  });

  it("sin fecha reconocible devuelve una lista vacía", async () => {
    expect(await parse({ text: "hola, ¿cómo estás?", locale: "es" })).toEqual([]);
  });

  it("zona horaria desconocida → 400", async () => {
    expect((await runTool(naturalDateTool, { text: "tomorrow", timezone: "Mars/Olympus" }, env, noop)).status).toBe(400);
  });
});

describe("wallTimeToUtc", () => {
  const at = (s: string) => {
    const [d, t] = s.split("T");
    const [year, month, day] = d!.split("-").map(Number);
    const [hour, minute] = t!.split(":").map(Number);
    return { year: year!, month: month!, day: day!, hour: hour!, minute: minute!, second: 0 };
  };

  it("hora repetida en otoño → la primera (Berlín, 25 oct 2026, 02:30)", () => {
    expect(wallTimeToUtc(at("2026-10-25T02:30"), "Europe/Berlin").toISOString()).toBe("2026-10-25T00:30:00.000Z");
  });

  it("hora inexistente en primavera → se recorre hacia adelante (Nueva York, 8 mar 2026, 02:30)", () => {
    expect(wallTimeToUtc(at("2026-03-08T02:30"), "America/New_York").toISOString()).toBe("2026-03-08T07:30:00.000Z");
  });
});
