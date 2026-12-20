import { afterEach, describe, expect, it, vi } from "vitest";
import { runTool } from "../src/core/http";
import { packagesTool } from "../src/tools/packages";
import { backgroundTasks, json, mockFetch, testEnv, text } from "./helpers";

type Result = { ecosystem: string; name: string; exists: boolean | null; latest_version: string | null; deprecated: boolean; deprecation_message: string | null; last_published: string | null };
const check = async (packages: { ecosystem: string; name: string }[]) => {
  const tasks = backgroundTasks();
  const res = await runTool(packagesTool, { packages }, testEnv, tasks.waitUntil);
  await tasks.flush();
  expect(res.status).toBe(200);
  return res.body as { results: Result[]; has_missing: boolean };
};

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const k of (await testEnv.AGENT_KV.list({ prefix: "pkg:" })).keys) await testEnv.AGENT_KV.delete(k.name);
});

describe("#4 paquetes por lote", () => {
  it("coincide con el ejemplo del registro", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T16:00:00Z"));
    mockFetch({
      "https://registry.npmjs.org/request/latest": json({
        name: "request",
        version: "2.88.2",
        deprecated: "request has been deprecated, see https://github.com/request/request/issues/3142",
      }),
      "https://pypi.org/pypi/reqeusts-toolbelt-pro/json": text('{"message":"Not Found"}', 404),
    });
    const res = await runTool(packagesTool, packagesTool.example.input, testEnv, () => {});
    expect(res.body).toEqual(packagesTool.example.output);
  });

  it("paquetes con scope y datos de PyPI (última subida, proyecto inactivo)", async () => {
    const { calls } = mockFetch({
      "https://registry.npmjs.org/@cloudflare%2Fworkers-types/latest": json({ version: "5.20261217.1" }),
      "https://pypi.org/pypi/old-lib/json": json({
        info: { version: "1.2.0", classifiers: ["Development Status :: 7 - Inactive"], yanked: false },
        urls: [{ upload_time_iso_8601: "2019-03-01T10:00:00.000000Z" }, { upload_time_iso_8601: "2019-03-02T11:00:00.000000Z" }],
      }),
    });
    const out = await check([
      { ecosystem: "npm", name: "@cloudflare/workers-types" },
      { ecosystem: "pypi", name: "old-lib" },
    ]);
    expect(calls[0]).toBe("https://registry.npmjs.org/@cloudflare%2Fworkers-types/latest");
    expect(out.results[0]).toMatchObject({ exists: true, latest_version: "5.20261217.1", deprecated: false });
    expect(out.results[1]).toMatchObject({ exists: true, deprecated: true, last_published: "2019-03-02T11:00:00.000Z" });
    expect(out.has_missing).toBe(false);
  });

  it("si el registro falla, exists es null (no 'no existe') y no se guarda en caché", async () => {
    mockFetch({ "https://registry.npmjs.org/flaky/latest": text("bad gateway", 502) });
    const out = await check([{ ecosystem: "npm", name: "flaky" }]);
    expect(out.results[0]!.exists).toBeNull();
    expect(out.has_missing).toBe(false);
    expect(await testEnv.AGENT_KV.get("pkg:npm:flaky")).toBeNull();
  });

  it("usa la caché y normaliza nombres de PyPI (PEP 503)", async () => {
    const { calls } = mockFetch({ "https://pypi.org/pypi/": json({ info: { version: "2.0" }, urls: [] }) });
    await check([{ ecosystem: "pypi", name: "Typing_Extensions" }]);
    await check([{ ecosystem: "pypi", name: "typing-extensions" }]);
    expect(calls).toHaveLength(1);
  });
});
