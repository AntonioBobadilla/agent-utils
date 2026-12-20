import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runTool } from "../src/core/http";
import { buildEolIndex, EOL_KV_KEY, eolTool, resetEolMemo } from "../src/tools/eol";
import { json, mockFetch, testEnv } from "./helpers";

// Recorte con la misma forma que https://endoflife.date/api/v1/products/full.
const rel = (name: string, eolFrom: string | null, extra: Record<string, unknown> = {}) => ({
  name,
  eolFrom,
  isEol: false,
  isLts: false,
  latest: { name: `${name}.9` },
  ...extra,
});
const fixture = {
  result: [
    {
      name: "nodejs",
      aliases: ["node"],
      releases: [
        rel("26", "2029-04-30", { isLts: true }),
        rel("25", "2026-06-01", { isEol: true }),
        rel("24", "2028-04-30", { isLts: true }),
        rel("18", "2025-04-30", { isLts: true, isEol: true, latest: { name: "18.20.8" } }),
      ],
    },
    { name: "python", releases: [rel("3.14", "2030-10-31"), rel("3.12", "2028-10-31", { eoasFrom: "2025-04-02", isEoas: true })] },
    { name: "ubuntu", releases: [rel("26.04", "2031-05-29", { isLts: true }), rel("22.04", "2027-06-01", { isLts: true })] },
    { name: "php", releases: [rel("8.4", "2028-12-31"), rel("8.3", "2027-12-31")] },
    // Vence "mañana" respecto a la sincronización; con la fecha de hoy ya está vencido.
    { name: "edge-case", releases: [rel("1", "2026-12-20")] },
  ],
};

type Result = { product: string; version: string; cycle: string | null; status: string; days_until_eol: number | null; is_supported: boolean | null; recommended: string | null };
const check = async (items: { product: string; version: string }[]) => {
  const res = await runTool(eolTool, { items }, testEnv, () => {});
  expect(res.status).toBe(200);
  return res.body as { results: Result[]; has_eol_dependencies: boolean; data_as_of: string };
};

describe("#7 versiones EOL", () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T12:00:00Z"));
    resetEolMemo();
    await testEnv.AGENT_KV.put(EOL_KV_KEY, JSON.stringify(buildEolIndex(fixture, new Date("2026-12-19T09:17:00Z"))));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("coincide con el ejemplo del registro", async () => {
    await testEnv.AGENT_KV.put(EOL_KV_KEY, JSON.stringify(buildEolIndex(fixture, new Date("2026-12-20T09:17:00Z"))));
    const res = await runTool(eolTool, eolTool.example.input, testEnv, () => {});
    expect(res.body).toEqual(eolTool.example.output);
  });

  it("encuentra el ciclo correcto y el estado de soporte", async () => {
    const out = await check([
      { product: "node", version: "v24.3.0" },
      { product: "Python", version: "3.12.4" },
      { product: "ubuntu", version: "22.04.3" },
      { product: "edge-case", version: "1.0" },
    ]);
    expect(out.results.map((r) => [r.cycle, r.status])).toEqual([
      ["24", "active"],
      ["3.12", "security_only"],
      ["22.04", "active"],
      ["1", "eol"], // las fechas mandan sobre la bandera isEol del día de la sincronización
    ]);
    expect(out.results[2]!.recommended).toBe("26.04"); // la LTS más nueva
    expect(out.results[1]!.recommended).toBe("3.14"); // sin LTS: la más nueva con soporte
    expect(out.has_eol_dependencies).toBe(true);
  });

  it("no adivina: producto desconocido o versión ambigua → unknown", async () => {
    const out = await check([
      { product: "nope", version: "1" },
      { product: "php", version: "8" },
      { product: "nodejs", version: "17.0.0" },
    ]);
    expect(out.results.every((r) => r.status === "unknown" && r.is_supported === null)).toBe(true);
    expect(out.has_eol_dependencies).toBe(false);
  });

  it("si KV está vacío descarga endoflife.date y lo guarda", async () => {
    await testEnv.AGENT_KV.delete(EOL_KV_KEY);
    resetEolMemo();
    const { calls } = mockFetch({ "https://endoflife.date/api/v1/products/full": json(fixture) });
    const out = await check([{ product: "nodejs", version: "26.1.0" }]);
    expect(out.results[0]!.status).toBe("active");
    expect(calls).toHaveLength(1);
    expect(await testEnv.AGENT_KV.get(EOL_KV_KEY)).not.toBeNull();
  });
});
