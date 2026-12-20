import { describe, expect, it } from "vitest";
import * as chrono from "chrono-node";
import { CronExpressionParser } from "cron-parser";
import { load } from "js-yaml";
import robotsParser from "robots-parser";

// Comprueba que cada librería que usarán las herramientas carga y funciona dentro de workerd.
describe("librerías en el runtime de Workers", () => {
  it("cron-parser", () => {
    const next = CronExpressionParser.parse("*/15 * * * *", { tz: "UTC", currentDate: "2026-01-01T00:00:00Z" }).next();
    expect(next.toISOString()).toBe("2026-01-01T00:15:00.000Z");
  });

  it("chrono-node en inglés y español", () => {
    const ref = new Date("2026-12-20T16:00:00Z");
    expect(chrono.parseDate("tomorrow at 3pm", ref)).toBeInstanceOf(Date);
    expect(chrono.es.parseDate("mañana a las 3 pm", ref)).toBeInstanceOf(Date);
  });

  it("robots-parser", () => {
    const robots = robotsParser("https://example.com/robots.txt", "User-agent: *\nDisallow: /private\n");
    expect(robots.isAllowed("https://example.com/private/x", "MyBot")).toBe(false);
    expect(robots.isAllowed("https://example.com/public", "MyBot")).toBe(true);
  });

  it("js-yaml", () => {
    expect(load("on: push\njobs: {}\n")).toEqual({ on: "push", jobs: {} });
  });
});
