import { describe, expect, it } from "vitest";
import { cronTool } from "../src/tools/cron";
import { runTool } from "../src/core/http";
import type { Env } from "../src/env";

const env = {} as Env;
const noop = () => {};

describe("#1 cron", () => {
  it("coincide con el ejemplo del registro (el mismo que ve el agente en la demo y en OpenAPI)", async () => {
    const res = await runTool(cronTool, cronTool.example.input, env, noop);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(cronTool.example.output);
  });

  it("respeta el cambio de horario de verano (Nueva York, 8 de marzo de 2026)", async () => {
    const res = await runTool(
      cronTool,
      { expression: "0 9 * * *", timezone: "America/New_York", count: 2, from: "2026-03-07T00:00:00Z" },
      env,
      noop,
    );
    const runs = (res.body as { next_runs: { utc: string; local: string }[] }).next_runs;
    expect(runs[0]).toEqual({ utc: "2026-03-07T14:00:00.000Z", local: "2026-03-07T09:00:00-05:00" });
    expect(runs[1]).toEqual({ utc: "2026-03-08T13:00:00.000Z", local: "2026-03-08T09:00:00-04:00" });
  });

  it("rechaza expresiones inválidas con 400, no con 500", async () => {
    const res = await runTool(cronTool, { expression: "99 * * * *" }, env, noop);
    expect(res.status).toBe(400);
  });

  it("rechaza zonas horarias desconocidas y el token aleatorio H", async () => {
    expect((await runTool(cronTool, { expression: "0 9 * * *", timezone: "Mars/Olympus" }, env, noop)).status).toBe(400);
    expect((await runTool(cronTool, { expression: "H 9 * * *" }, env, noop)).status).toBe(400);
  });
});
