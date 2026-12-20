import { z } from "zod";
import { defineTool, type ToolContext } from "../core/registry";
import type { Env } from "../env";

/*
 * #5 Modelos LLM. Datos de models.dev (MIT), copiados a KV por el cron diario.
 *
 * models.dev lista el mismo modelo en cientos de proveedores (OpenRouter, Azure, gateways…) y
 * los une con `canonical_model_id` ("anthropic/claude-opus-5-5"). Reglas:
 *   - Si el laboratorio publica ese nombre exacto, mandan sus datos y su estado. El estado es del
 *     NOMBRE: DeepSeek depreca "deepseek-v4-flash" pero el mismo modelo sigue activo como "deepseek-flash".
 *   - Si se pregunta por el modelo canónico o por el nombre de un proxy, el modelo está activo
 *     mientras el laboratorio lo sirva con algún nombre activo.
 *   - Cualquier forma de escribir el ID se resuelve con una tabla de alias, también sin mayúsculas.
 *
 * models.dev no publica fechas de retiro: retirement_date queda en null y un modelo que ya no
 * aparece se reporta como desconocido, no como retirado.
 */

export const MODELS_SOURCE_URL = "https://models.dev/api.json";
export const MODELS_KV_KEY = "data:models";

/** [estado, ventana de contexto, USD por millón de tokens de entrada, de salida, ID canónico] */
type ModelRecord = [
  status: "active" | "deprecated",
  context: number | null,
  input: number | null,
  output: number | null,
  canonical: string,
];

export interface ModelIndex {
  as_of: string;
  source: string;
  records: Record<string, ModelRecord>;
  aliases: Record<string, string>;
}

interface RawModel {
  canonical_model_id?: string;
  status?: string;
  limit?: { context?: number };
  cost?: { input?: number; output?: number };
}
type RawData = Record<string, { models?: Record<string, RawModel> }>;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Convierte el JSON de models.dev en un índice compacto (menos de 1 MB en vez de 7 MB). */
export function buildModelIndex(raw: RawData, asOf: Date = new Date()): ModelIndex {
  const records: Record<string, ModelRecord> = {}; // "laboratorio/nombre" y canónicos
  const aliases: Record<string, string> = {}; // cualquier otra forma → llave de `records`
  const bareFromLab = new Set<string>();
  const labByCanonical = new Map<string, ModelRecord[]>();
  const otherByCanonical = new Map<string, ModelRecord>();

  for (const [provider, data] of Object.entries(raw)) {
    for (const [key, m] of Object.entries(data.models ?? {})) {
      const canonical = m.canonical_model_id ?? `${provider}/${key}`;
      const isLab = provider === canonical.split("/")[0];
      const rec: ModelRecord = [
        m.status === "deprecated" ? "deprecated" : "active",
        num(m.limit?.context),
        num(m.cost?.input),
        num(m.cost?.output),
        canonical,
      ];
      const own = `${provider}/${key}`;
      if (isLab) {
        records[own] = rec;
        labByCanonical.set(canonical, [...(labByCanonical.get(canonical) ?? []), rec]);
        if (!bareFromLab.has(key)) {
          aliases[key] = own;
          bareFromLab.add(key);
        }
      } else {
        if (!otherByCanonical.has(canonical)) otherByCanonical.set(canonical, rec);
        aliases[own] ??= canonical;
        aliases[key] ??= canonical;
      }
    }
  }

  // Registro por modelo canónico, salvo que el laboratorio publique ese nombre exacto (ya está arriba).
  for (const canonical of new Set([...labByCanonical.keys(), ...otherByCanonical.keys()])) {
    if (records[canonical]) continue;
    const labs = labByCanonical.get(canonical);
    if (labs) {
      const base = labs.find((r) => r[0] === "active") ?? labs[0]!;
      records[canonical] = [base[0], base[1], base[2], base[3], canonical];
    } else {
      records[canonical] = otherByCanonical.get(canonical)!;
    }
  }
  for (const [alias, target] of Object.entries(aliases)) if (alias === target || records[alias]) delete aliases[alias];
  return { as_of: asOf.toISOString().slice(0, 10), source: "models.dev", records, aliases };
}

/** Descarga models.dev y guarda el índice en KV. La llama el cron diario. */
export async function syncModels(env: Env): Promise<ModelIndex> {
  const res = await fetch(MODELS_SOURCE_URL, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`models.dev responded ${res.status}`);
  const index = buildModelIndex((await res.json()) as RawData);
  await env.AGENT_KV.put(MODELS_KV_KEY, JSON.stringify(index));
  memo = { at: Date.now(), index };
  return index;
}

// Caché en memoria del isolate: evita leer y parsear el índice de KV en cada llamada.
let memo: { at: number; index: ModelIndex } | undefined;
const MEMO_MS = 10 * 60_000;

async function loadIndex(ctx: ToolContext): Promise<ModelIndex> {
  if (memo && Date.now() - memo.at < MEMO_MS) return memo.index;
  const stored = await ctx.env.AGENT_KV.get<ModelIndex>(MODELS_KV_KEY, "json");
  if (stored) {
    memo = { at: Date.now(), index: stored };
    return stored;
  }
  // Primer uso, antes de que corra el cron: descarga ahora.
  return syncModels(ctx.env);
}

/** Solo para pruebas: olvida el índice en memoria. */
export function resetModelMemo() {
  memo = undefined;
}

const lowerMaps = new WeakMap<ModelIndex, Map<string, string>>();

/** Busca el ID tal cual, luego sin distinguir mayúsculas ("minimax-m3" → "MiniMax-M3") y luego sin el prefijo del proxy. */
function resolve(index: ModelIndex, id: string): string | undefined {
  if (index.records[id]) return id;
  if (index.aliases[id]) return index.aliases[id];
  let lower = lowerMaps.get(index);
  if (!lower) {
    lower = new Map();
    for (const key of Object.keys(index.aliases)) if (!lower.has(key.toLowerCase())) lower.set(key.toLowerCase(), index.aliases[key]!);
    for (const key of Object.keys(index.records)) lower.set(key.toLowerCase(), key);
    lowerMaps.set(index, lower);
  }
  const found = lower.get(id.toLowerCase());
  if (found) return found;
  // "openrouter/anthropic/claude-opus-5-5": quita el prefijo del proxy y reintenta.
  const slash = id.indexOf("/");
  return slash > 0 ? resolve(index, id.slice(slash + 1)) : undefined;
}

export const llmModelsTool = defineTool({
  slug: "llm-models",
  mcpName: "check_llm_models",
  title: "LLM model ID check",
  description:
    "Validates LLM model IDs across providers and returns their lifecycle status, context window and token prices. Use it before writing a model ID into code or config.",
  priceUsd: 0.0005,
  mcpGroup: "dev",
  tags: ["llm", "models", "deprecation", "pricing"],
  input: z.object({
    models: z
      .array(z.string().trim().min(1).max(120))
      .min(1)
      .max(50)
      .describe("Model IDs, bare ('gpt-4o') or provider-prefixed ('anthropic/claude-opus-5-5')."),
  }),
  output: z.object({
    source: z.string(),
    data_as_of: z.string(),
    results: z.array(
      z.object({
        model: z.string(),
        known: z.boolean(),
        canonical_id: z.string().nullable().describe("lab/model form of the ID."),
        provider: z.string().nullable(),
        status: z.enum(["active", "deprecated", "retired", "unknown"]),
        retirement_date: z.string().nullable(),
        context_window: z.number().int().nullable(),
        input_usd_per_mtok: z.number().nullable(),
        output_usd_per_mtok: z.number().nullable(),
      }),
    ),
    has_unknown: z.boolean(),
  }),
  example: {
    input: { models: ["claude-opus-5-5"] },
    output: {
      source: "models.dev",
      data_as_of: "2026-12-20",
      results: [
        {
          model: "claude-opus-5-5",
          known: true,
          canonical_id: "anthropic/claude-opus-5-5",
          provider: "anthropic",
          status: "active",
          retirement_date: null,
          context_window: 1000000,
          input_usd_per_mtok: 4,
          output_usd_per_mtok: 20,
        },
      ],
      has_unknown: false,
    },
  },
  async run({ models }, ctx) {
    const index = await loadIndex(ctx);
    const results = models.map((model) => {
      const key = resolve(index, model);
      const rec = key ? index.records[key] : undefined;
      if (!rec) {
        return {
          model,
          known: false,
          canonical_id: null,
          provider: null,
          status: "unknown" as const,
          retirement_date: null,
          context_window: null,
          input_usd_per_mtok: null,
          output_usd_per_mtok: null,
        };
      }
      return {
        model,
        known: true,
        canonical_id: rec[4],
        provider: rec[4].split("/")[0]!,
        status: rec[0],
        retirement_date: null,
        context_window: rec[1] === null ? null : Math.trunc(rec[1]),
        input_usd_per_mtok: rec[2],
        output_usd_per_mtok: rec[3],
      };
    });
    return { source: index.source, data_as_of: index.as_of, results, has_unknown: results.some((r) => !r.known) };
  },
});
