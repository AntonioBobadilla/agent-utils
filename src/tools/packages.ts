import { z } from "zod";
import { defineTool } from "../core/registry";
import { fetchWithTimeout, kvCached, mapLimit } from "./shared";

/*
 * #4 Paquetes por lote. Consulta los registros públicos de npm y PyPI, con caché en KV.
 *
 * npm: se pide solo el manifiesto de la última versión (/<paquete>/latest, unos KB), no el
 * documento completo (puede pesar decenas de MB). Ese manifiesto no trae fecha de publicación,
 * así que `last_published` es null para npm.
 * PyPI: /pypi/<paquete>/json. Se considera deprecado si el proyecto se declara inactivo
 * (clasificador "Development Status :: 7 - Inactive") o si su última versión fue retirada (yanked).
 */

const TTL_FOUND = 3600;
const TTL_MISSING = 600; // un paquete recién publicado no debe quedar "inexistente" mucho tiempo

type Lookup = (
  | { exists: true; latest_version: string | null; deprecated: boolean; deprecation_message: string | null; last_published: string | null }
  | { exists: false }
  | { exists: null } // el registro no respondió
) & { checked_at?: string };

/** URL pública del paquete en su registro: la fuente que se cita en la respuesta. */
function sourceUrl(eco: "npm" | "pypi", name: string): string {
  return eco === "npm" ? `https://www.npmjs.com/package/${name}` : `https://pypi.org/project/${name}/`;
}

const ecosystem = z.enum(["npm", "pypi"]);

async function lookupNpm(name: string): Promise<Lookup> {
  // Paquetes con scope: "@scope/nombre" → "@scope%2fnombre".
  const path = name.startsWith("@") ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name);
  try {
    const res = await fetchWithTimeout(`https://registry.npmjs.org/${path}/latest`, { headers: { accept: "application/json" } });
    if (res.status === 404) return { exists: false };
    if (!res.ok) return { exists: null };
    const m = (await res.json()) as { version?: string; deprecated?: unknown };
    const message = typeof m.deprecated === "string" && m.deprecated.length > 0 ? m.deprecated : null;
    return { exists: true, latest_version: m.version ?? null, deprecated: message !== null, deprecation_message: message, last_published: null };
  } catch {
    return { exists: null };
  }
}

async function lookupPypi(name: string): Promise<Lookup> {
  try {
    const res = await fetchWithTimeout(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`, { headers: { accept: "application/json" } });
    if (res.status === 404) return { exists: false };
    if (!res.ok) return { exists: null };
    const d = (await res.json()) as {
      info?: { version?: string; classifiers?: string[]; yanked?: boolean; yanked_reason?: string | null };
      urls?: { upload_time_iso_8601?: string }[];
    };
    const inactive = d.info?.classifiers?.includes("Development Status :: 7 - Inactive") ?? false;
    const yanked = d.info?.yanked === true;
    const message = inactive
      ? "Project is marked as inactive (Development Status :: 7 - Inactive)."
      : yanked
        ? `Latest release was yanked${d.info?.yanked_reason ? `: ${d.info.yanked_reason}` : "."}`
        : null;
    const uploads = (d.urls ?? []).map((u) => u.upload_time_iso_8601).filter((t): t is string => typeof t === "string").sort();
    return {
      exists: true,
      latest_version: d.info?.version ?? null,
      deprecated: message !== null,
      deprecation_message: message,
      last_published: uploads.length ? new Date(uploads[uploads.length - 1]!).toISOString() : null,
    };
  } catch {
    return { exists: null };
  }
}

/** Nombre normalizado para la caché: PyPI no distingue "-", "_", "." ni mayúsculas (PEP 503). */
function cacheName(eco: "npm" | "pypi", name: string): string {
  return eco === "pypi" ? name.toLowerCase().replace(/[-_.]+/g, "-") : name;
}

export const packagesTool = defineTool({
  slug: "packages",
  mcpName: "check_packages",
  title: "Package existence check",
  description:
    "Checks in batch whether npm or PyPI packages exist, whether they are deprecated, and their latest version. Call it before installing or recommending dependencies to catch hallucinated or abandoned packages.",
  priceUsd: 0.001,
  mcpGroup: "dev",
  tags: ["npm", "pypi", "dependencies", "supply-chain"],
  input: z.object({
    packages: z
      .array(z.object({ ecosystem, name: z.string().trim().min(1).max(214) }))
      .min(1)
      .max(100),
  }),
  output: z.object({
    results: z.array(
      z.object({
        ecosystem,
        name: z.string(),
        exists: z.boolean().nullable().describe("Null when the registry could not be reached; retry later."),
        latest_version: z.string().nullable(),
        deprecated: z.boolean(),
        deprecation_message: z.string().nullable(),
        last_published: z.string().nullable().describe("Upload time of the latest release (PyPI only; null for npm)."),
        source: z.string().describe("Registry page the data comes from."),
        checked_at: z.string().nullable().describe("When the registry was queried (results are cached up to 1 hour)."),
      }),
    ),
    has_missing: z.boolean().describe("True when at least one package does not exist."),
  }),
  example: {
    input: { packages: [{ ecosystem: "npm", name: "request" }, { ecosystem: "pypi", name: "reqeusts-toolbelt-pro" }] },
    output: {
      results: [
        {
          ecosystem: "npm",
          name: "request",
          exists: true,
          latest_version: "2.88.2",
          deprecated: true,
          deprecation_message: "request has been deprecated, see https://github.com/request/request/issues/3142",
          last_published: null,
          source: "https://www.npmjs.com/package/request",
          checked_at: "2026-12-20T16:00:00.000Z",
        },
        {
          ecosystem: "pypi",
          name: "reqeusts-toolbelt-pro",
          exists: false,
          latest_version: null,
          deprecated: false,
          deprecation_message: null,
          last_published: null,
          source: "https://pypi.org/project/reqeusts-toolbelt-pro/",
          checked_at: "2026-12-20T16:00:00.000Z",
        },
      ],
      has_missing: true,
    },
  },
  async run({ packages }, ctx) {
    const results = await mapLimit(packages, 8, async ({ ecosystem: eco, name }) => {
      const { value } = await kvCached<Lookup>(
        ctx,
        `pkg:${eco}:${cacheName(eco, name)}`,
        (v) => (v.exists ? TTL_FOUND : TTL_MISSING),
        async () => {
          const r = eco === "npm" ? await lookupNpm(name) : await lookupPypi(name);
          return r.exists === null ? undefined : { ...r, checked_at: new Date().toISOString() }; // los fallos no se guardan
        },
      );
      const r: Lookup = value ?? { exists: null };
      const meta = { source: sourceUrl(eco, name), checked_at: r.checked_at ?? null };
      if (r.exists === true) {
        const { checked_at: _, ...data } = r;
        return { ecosystem: eco, name, ...data, ...meta };
      }
      return { ecosystem: eco, name, exists: r.exists, latest_version: null, deprecated: false, deprecation_message: null, last_published: null, ...meta };
    });
    return { results, has_missing: results.some((r) => r.exists === false) };
  },
});
