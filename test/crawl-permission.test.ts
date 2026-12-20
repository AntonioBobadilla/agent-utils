import { afterEach, describe, expect, it, vi } from "vitest";
import { runTool } from "../src/core/http";
import { crawlPermissionTool } from "../src/tools/crawl-permission";
import { backgroundTasks, mockFetch, testEnv, text } from "./helpers";

const ROBOTS = [
  "User-agent: *",
  "Disallow: /private",
  "",
  "User-agent: GPTBot",
  "Disallow: /",
  "",
  "User-agent: SlowBot",
  "Crawl-delay: 10",
  "Disallow: /tmp",
  "",
  "Content-Signal: ai-train=no",
].join("\n");

type Result = { url: string; allowed: boolean | null; robots_status: string; crawl_delay_seconds: number | null; ai_opt_out_signals: string[]; cached: boolean };
const check = async (input: Record<string, unknown>, tasks = backgroundTasks()) => {
  const res = await runTool(crawlPermissionTool, input, testEnv, tasks.waitUntil);
  await tasks.flush();
  return res;
};

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const k of (await testEnv.AGENT_KV.list({ prefix: "robots:" })).keys) await testEnv.AGENT_KV.delete(k.name);
});

describe("#3 permiso de rastreo", () => {
  it("coincide con el ejemplo del registro", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T16:00:00Z"));
    mockFetch({ "https://example.com/robots.txt": text(ROBOTS) });
    const res = await check(crawlPermissionTool.example.input);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(crawlPermissionTool.example.output);
  });

  it("baja robots.txt una vez por origen y luego lo sirve de KV", async () => {
    const { calls } = mockFetch({ "https://site.test/robots.txt": text(ROBOTS) });
    const first = await check({ urls: ["https://site.test/a", "https://site.test/private/b", "https://site.test/tmp/c"], user_agent: "SlowBot" });
    const results = (first.body as { results: Result[] }).results;
    expect(results.map((r) => r.allowed)).toEqual([true, true, false]); // SlowBot tiene su propio grupo
    expect(results[0]!.crawl_delay_seconds).toBe(10);
    expect(results[0]!.cached).toBe(false);
    expect(calls).toHaveLength(1);

    const second = await check({ urls: ["https://site.test/a"], user_agent: "SlowBot" });
    expect((second.body as { results: Result[] }).results[0]!.cached).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("sin robots.txt (404) todo está permitido", async () => {
    mockFetch({ "https://norobots.test/robots.txt": text("Not found", 404) });
    const [r] = ((await check({ urls: ["https://norobots.test/x"] })).body as { results: Result[] }).results;
    expect(r).toMatchObject({ allowed: true, robots_status: "missing", ai_opt_out_signals: [] });
  });

  it("servidor caído (503) o sin respuesta → allowed null, no se inventa un permiso", async () => {
    mockFetch({ "https://down.test/robots.txt": text("oops", 503) });
    const [r] = ((await check({ urls: ["https://down.test/x"] })).body as { results: Result[] }).results;
    expect(r).toMatchObject({ allowed: null, robots_status: "unreachable" });

    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("timeout"));
    const [t] = ((await check({ urls: ["https://timeout.test/x"] })).body as { results: Result[] }).results;
    expect(t).toMatchObject({ allowed: null, robots_status: "unreachable" });
  });

  it("rechaza hosts locales o privados", async () => {
    mockFetch({});
    expect((await check({ urls: ["http://localhost/x"] })).status).toBe(400);
    expect((await check({ urls: ["http://192.168.1.1/x"] })).status).toBe(400);
  });
});
