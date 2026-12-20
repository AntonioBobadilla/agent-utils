import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runTool } from "../src/core/http";
import type { Env } from "../src/env";
import { buildModelIndex, llmModelsTool, MODELS_KV_KEY, resetModelMemo } from "../src/tools/llm-models";

const noop = () => {};
const testEnv = env as unknown as Env;

// Recorte con la misma forma que https://models.dev/api.json.
const fixture = {
  someproxy: {
    models: {
      "claude-opus-5-5": { canonical_model_id: "anthropic/claude-opus-5-5", limit: { context: 200000 }, cost: { input: 9, output: 99 } },
    },
  },
  anthropic: {
    models: {
      "claude-opus-5-5": { limit: { context: 1000000 }, cost: { input: 4, output: 20 } },
    },
  },
  openai: {
    models: {
      "gpt-4o": { status: "deprecated", limit: { context: 128000 }, cost: { input: 2.5, output: 10 } },
    },
  },
  openrouter: {
    models: {
      "openai/gpt-4o": { canonical_model_id: "openai/gpt-4o", limit: { context: 128000 }, cost: { input: 3, output: 12 } },
    },
  },
  deepseek: {
    models: {
      "deepseek-v4-flash": { canonical_model_id: "deepseek/deepseek-v4.1-flash-1214", status: "deprecated", limit: { context: 1048576 } },
      "deepseek-flash": { canonical_model_id: "deepseek/deepseek-v4.1-flash-1214", limit: { context: 1048576 } },
    },
  },
  minimax: {
    models: { "MiniMax-M3": { status: "beta", limit: { context: 1000000 } } },
  },
};

type Result = { model: string; known: boolean; canonical_id: string | null; provider: string | null; status: string; context_window: number | null; input_usd_per_mtok: number | null };
const check = async (models: string[]) => {
  const res = await runTool(llmModelsTool, { models }, testEnv, noop);
  expect(res.status).toBe(200);
  return res.body as { data_as_of: string; source: string; results: Result[]; has_unknown: boolean };
};

describe("#5 modelos LLM", () => {
  beforeEach(async () => {
    resetModelMemo();
    await testEnv.AGENT_KV.put(MODELS_KV_KEY, JSON.stringify(buildModelIndex(fixture, new Date("2026-12-20T09:17:00Z"))));
  });
  afterEach(() => vi.restoreAllMocks());

  it("coincide con el ejemplo del registro", async () => {
    const res = await runTool(llmModelsTool, llmModelsTool.example.input, testEnv, noop);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(llmModelsTool.example.output);
  });

  it("prefiere los datos del laboratorio sobre los de un proxy", async () => {
    const [r] = (await check(["someproxy/claude-opus-5-5"])).results;
    expect(r).toMatchObject({ canonical_id: "anthropic/claude-opus-5-5", provider: "anthropic", input_usd_per_mtok: 4 });
  });

  it("resuelve IDs con prefijo, sin prefijo y con otras mayúsculas", async () => {
    const out = await check(["anthropic/claude-opus-5-5", "openai/gpt-4o", "gpt-4o", "minimax-m3", "someproxy/openai/gpt-4o"]);
    expect(out.results.map((r) => r.canonical_id)).toEqual([
      "anthropic/claude-opus-5-5",
      "openai/gpt-4o",
      "openai/gpt-4o",
      "minimax/MiniMax-M3",
      "openai/gpt-4o",
    ]);
    expect(out.results[1]!.status).toBe("deprecated");
    expect(out.results[3]!.status).toBe("active"); // beta cuenta como activo
    expect(out.has_unknown).toBe(false);
  });

  it("el estado es del nombre: un alias deprecado no deprecia al modelo", async () => {
    const out = await check(["deepseek-v4-flash", "deepseek-flash", "deepseek/deepseek-v4.1-flash-1214"]);
    expect(out.results.map((r) => r.status)).toEqual(["deprecated", "active", "active"]);
    expect(new Set(out.results.map((r) => r.canonical_id))).toEqual(new Set(["deepseek/deepseek-v4.1-flash-1214"]));
  });

  it("un ID inventado sale como desconocido, sin inventar datos", async () => {
    const out = await check(["gpt-9-ultra"]);
    expect(out.results[0]).toMatchObject({ known: false, status: "unknown", provider: null, context_window: null });
    expect(out.has_unknown).toBe(true);
  });

  it("si KV está vacío descarga models.dev una vez y lo guarda", async () => {
    await testEnv.AGENT_KV.delete(MODELS_KV_KEY);
    resetModelMemo();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(fixture));
    const out = await check(["gpt-4o"]);
    expect(out.results[0]!.known).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(await testEnv.AGENT_KV.get(MODELS_KV_KEY)).not.toBeNull();
  });
});
