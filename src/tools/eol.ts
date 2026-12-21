import { z } from "zod";
import { defineTool, type ToolContext } from "../core/registry";
import type { Env } from "../env";

/*
 * #7 Versiones EOL. Datos de endoflife.date (MIT): el cron diario baja todos los productos en una
 * sola llamada (/api/v1/products/full, ~3 MB) y guarda en KV un índice compacto.
 *
 * El estado se calcula con las fechas contra el día de hoy, no con las banderas del día de la
 * sincronización, para que un ciclo que vence hoy salga vencido aunque el cron sea de ayer.
 */

export const EOL_SOURCE_URL = "https://endoflife.date/api/v1/products/full";
export const EOL_KV_KEY = "data:eol";

/** [ciclo, fin de vida, ¿vencido?, fin de soporte activo, ¿terminó el soporte activo?, ¿LTS?, último parche] */
type Release = [name: string, eolFrom: string | null, isEol: boolean, eoasFrom: string | null, isEoas: boolean, isLts: boolean, latest: string | null];

export interface EolIndex {
  as_of: string;
  source: string;
  products: Record<string, Release[]>; // ciclos del más nuevo al más viejo, como los publica endoflife.date
  aliases: Record<string, string>;
}

interface RawRelease {
  name: string;
  isLts?: boolean;
  isEol?: boolean;
  eolFrom?: string | null;
  isEoas?: boolean;
  eoasFrom?: string | null;
  latest?: { name?: string } | null;
}
interface RawEol {
  result: { name: string; aliases?: string[]; releases?: RawRelease[] }[];
}

export function buildEolIndex(raw: RawEol, asOf: Date = new Date()): EolIndex {
  const products: Record<string, Release[]> = {};
  const aliases: Record<string, string> = {};
  for (const p of raw.result) {
    products[p.name] = (p.releases ?? []).map((r) => [
      r.name,
      r.eolFrom ?? null,
      r.isEol === true,
      r.eoasFrom ?? null,
      r.isEoas === true,
      r.isLts === true,
      r.latest?.name ?? null,
    ]);
    for (const a of p.aliases ?? []) aliases[a.toLowerCase()] ??= p.name;
  }
  return { as_of: asOf.toISOString().slice(0, 10), source: "endoflife.date", products, aliases };
}

/** Descarga endoflife.date y guarda el índice en KV. La llama el cron diario. */
export async function syncEol(env: Env): Promise<EolIndex> {
  const res = await fetch(EOL_SOURCE_URL, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`endoflife.date responded ${res.status}`);
  const index = buildEolIndex((await res.json()) as RawEol);
  await env.AGENT_KV.put(EOL_KV_KEY, JSON.stringify(index));
  memo = { at: Date.now(), index };
  return index;
}

let memo: { at: number; index: EolIndex } | undefined;
const MEMO_MS = 10 * 60_000;

async function loadIndex(ctx: ToolContext): Promise<EolIndex> {
  if (memo && Date.now() - memo.at < MEMO_MS) return memo.index;
  const stored = await ctx.env.AGENT_KV.get<EolIndex>(EOL_KV_KEY, "json");
  if (stored) {
    memo = { at: Date.now(), index: stored };
    return stored;
  }
  return syncEol(ctx.env); // primer uso, antes de que corra el cron
}

/** Solo para pruebas. */
export function resetEolMemo() {
  memo = undefined;
}

function findProduct(index: EolIndex, product: string): string | undefined {
  const p = product.trim().toLowerCase();
  for (const candidate of [p, p.replace(/[\s_.]+/g, "-"), p.replace(/[\s_.-]+/g, "")]) {
    if (index.products[candidate]) return candidate;
    if (index.aliases[candidate]) return index.aliases[candidate];
  }
  return undefined;
}

/** El ciclo más específico que contiene la versión: "18.19.0" → "18"; "22.04.3" → "22.04". */
function findCycle(releases: Release[], version: string): Release | undefined {
  const v = version.trim().replace(/^v(?=\d)/i, "");
  const containing = releases.filter((r) => v === r[0] || v.startsWith(`${r[0]}.`) || v.startsWith(`${r[0]}-`));
  if (containing.length > 0) return containing.sort((a, b) => b[0].length - a[0].length)[0];
  // "8" cuando los ciclos son "8.0", "8.1"…: solo si hay uno, para no adivinar.
  const inside = releases.filter((r) => r[0].startsWith(`${v}.`));
  return inside.length === 1 ? inside[0] : undefined;
}

const DAY = 86_400_000;
const isPast = (date: string | null, today: number, flag: boolean) => (date ? Date.parse(date) <= today : flag);

export const eolTool = defineTool({
  slug: "eol",
  mcpName: "check_eol_versions",
  title: "End-of-life version check",
  description:
    "Checks in batch whether versions of runtimes, frameworks, databases and OS images are end-of-life or near it, with the latest patch and supported release. Use it before scaffolding or auditing a project.",
  priceUsd: 0.005,
  mcpGroup: "dev",
  tags: ["eol", "versions", "security", "devtools"],
  input: z.object({
    items: z
      .array(
        z.object({
          product: z.string().min(1).max(64).describe("endoflife.date product name or alias, e.g. 'nodejs', 'python', 'postgresql', 'ubuntu'."),
          version: z.string().min(1).max(32),
        }),
      )
      .min(1)
      .max(50),
  }),
  output: z.object({
    source: z.string(),
    data_as_of: z.string(),
    has_eol_dependencies: z.boolean(),
    results: z.array(
      z.object({
        product: z.string(),
        version: z.string(),
        cycle: z.string().nullable(),
        status: z.enum(["eol", "security_only", "active", "unknown"]),
        eol_date: z.string().nullable(),
        days_until_eol: z.number().int().nullable().describe("Negative when already end-of-life."),
        is_supported: z.boolean().nullable(),
        latest_patch: z.string().nullable(),
        recommended: z.string().nullable().describe("Newest supported cycle (LTS when the product has LTS releases)."),
      }),
    ),
  }),
  example: {
    input: { items: [{ product: "nodejs", version: "18.19.0" }] },
    output: {
      source: "endoflife.date",
      data_as_of: "2026-12-20",
      has_eol_dependencies: true,
      results: [
        {
          product: "nodejs",
          version: "18.19.0",
          cycle: "18",
          status: "eol",
          eol_date: "2025-04-30",
          days_until_eol: -599,
          is_supported: false,
          latest_patch: "18.20.8",
          recommended: "26",
        },
      ],
    },
  },
  async run({ items }, ctx) {
    const index = await loadIndex(ctx);
    const now = new Date();
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

    const results = items.map(({ product, version }) => {
      const name = findProduct(index, product);
      const releases = name ? index.products[name]! : [];
      const cycle = findCycle(releases, version);
      if (!cycle) {
        return { product, version, cycle: null, status: "unknown" as const, eol_date: null, days_until_eol: null, is_supported: null, latest_patch: null, recommended: null };
      }
      const [cycleName, eolFrom, isEol, eoasFrom, isEoas, , latest] = cycle;
      const eol = isPast(eolFrom, today, isEol);
      const securityOnly = !eol && isPast(eoasFrom, today, isEoas);
      const supported = releases.filter((r) => !isPast(r[1], today, r[2]));
      const hasLts = releases.some((r) => r[5]);
      const recommended = (hasLts ? supported.find((r) => r[5]) : undefined) ?? supported[0];
      return {
        product,
        version,
        cycle: cycleName,
        status: eol ? ("eol" as const) : securityOnly ? ("security_only" as const) : ("active" as const),
        eol_date: eolFrom,
        days_until_eol: eolFrom ? Math.round((Date.parse(eolFrom) - today) / DAY) : null,
        is_supported: !eol,
        latest_patch: latest,
        recommended: recommended?.[0] ?? null,
      };
    });
    return {
      source: index.source,
      data_as_of: index.as_of,
      has_eol_dependencies: results.some((r) => r.status === "eol"),
      results,
    };
  },
});
