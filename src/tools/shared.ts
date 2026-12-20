import { z } from "zod";

/** Zona horaria IANA válida para el runtime (Intl). */
export const timezone = z
  .string()
  .min(1)
  .max(64)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, "Unknown IANA time zone (e.g. America/Mexico_City).");

/** Formatea una fecha como ISO 8601 con el desfase de la zona horaria indicada. */
export function toLocalIso(date: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "longOffset",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  const offsetRaw = get("timeZoneName"); // "GMT-06:00" o "GMT"
  const offset = offsetRaw === "GMT" ? "+00:00" : offsetRaw.replace("GMT", "");
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}${offset}`;
}

/** Desfase en minutos de una zona horaria en un instante dado (p. ej. -360 para UTC-06:00). */
export function offsetMinutes(date: Date, tz: string): number {
  const name =
    new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" })
      .formatToParts(date)
      .find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
  if (!m) return 0;
  const mins = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === "-" ? -mins : mins;
}

/**
 * Convierte una hora de reloj (año, mes 1-12, día, hora…) en una zona horaria a un instante UTC.
 * Usa el desfase vigente en esa fecha, no el de hoy, así que respeta el horario de verano.
 * Si la hora se repite (otoño), toma la primera. Si no existe (salto de primavera), la recorre hacia
 * adelante (2:30 en Nueva York el día del cambio → 3:30 EDT), igual que Temporal con disambiguation "compatible".
 */
export function wallTimeToUtc(
  parts: { year: number; month: number; day: number; hour: number; minute: number; second: number; millisecond?: number },
  tz: string,
): Date {
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, parts.millisecond ?? 0);
  const DAY = 86_400_000;
  // Los cambios de horario no ocurren dos veces en 48 horas: estos dos desfases cubren antes y después.
  const before = offsetMinutes(new Date(asUtc - DAY), tz);
  const after = offsetMinutes(new Date(asUtc + DAY), tz);
  const valid = [before, after]
    .map((o) => asUtc - o * 60_000)
    .filter((t) => asUtc - offsetMinutes(new Date(t), tz) * 60_000 === t);
  if (valid.length > 0) return new Date(Math.min(...valid));
  return new Date(asUtc - before * 60_000);
}

/** Hallazgo de un linter (GitHub Actions, RLS). */
export const finding = z.object({
  rule_id: z.string(),
  severity: z.enum(["critical", "high", "medium", "low"]),
  line: z.number().int().nullable(),
  message: z.string(),
  snippet: z.string().nullable(),
  fix_suggestion: z.string(),
});

export const lintOutput = z.object({
  passed: z.boolean(),
  risk_score: z.number().int().min(0).max(100),
  summary: z.object({
    critical: z.number().int(),
    high: z.number().int(),
    medium: z.number().int(),
    low: z.number().int(),
  }),
  findings: z.array(finding),
});

export type Finding = z.infer<typeof finding>;

const SEVERITY_WEIGHT = { critical: 40, high: 25, medium: 15, low: 5 } as const;
const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3 } as const;

/**
 * Resultado común de los linters. `passed` es falso si hay algo crítico o alto; el puntaje suma
 * 40/25/15/5 por hallazgo según severidad, con tope de 100.
 */
export function lintResult(findings: Finding[]): z.infer<typeof lintOutput> {
  const sorted = [...findings].sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (a.line ?? Infinity) - (b.line ?? Infinity),
  );
  const summary = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const f of sorted) summary[f.severity]++;
  const score = sorted.reduce((s, f) => s + SEVERITY_WEIGHT[f.severity], 0);
  return { passed: summary.critical + summary.high === 0, risk_score: Math.min(100, score), summary, findings: sorted };
}

/** Recorta un fragmento de código para mostrarlo en un hallazgo. */
export function snippet(text: string, max = 120): string {
  const one = text.trim().replace(/\s+/g, " ");
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/**
 * Lee de KV y, si no está, calcula el valor y lo guarda en segundo plano con un TTL.
 * `cached` indica si vino de KV. Un valor `undefined` del cargador no se guarda.
 */
export async function kvCached<T>(
  ctx: { env: { AGENT_KV: KVNamespace }; waitUntil: (p: Promise<unknown>) => void },
  key: string,
  ttlSeconds: number | ((value: T) => number),
  load: () => Promise<T | undefined>,
): Promise<{ value: T | undefined; cached: boolean }> {
  const hit = await ctx.env.AGENT_KV.get<T>(key, "json");
  if (hit !== null) return { value: hit, cached: true };
  const value = await load();
  if (value !== undefined) {
    const ttl = typeof ttlSeconds === "function" ? ttlSeconds(value) : ttlSeconds;
    // KV exige al menos 60 s de TTL.
    ctx.waitUntil(ctx.env.AGENT_KV.put(key, JSON.stringify(value), { expirationTtl: Math.max(60, ttl) }));
  }
  return { value, cached: false };
}

/** fetch con tiempo límite. Las herramientas nunca esperan más que esto a un tercero. */
export function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 5000): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
}

/** Corre tareas con un máximo de concurrencia (para no abrir 100 subpeticiones a la vez). */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Nombres de host que nunca se consultan: locales, internos o IPs privadas. */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".home.arpa")) return true;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (h.includes(":")) return h === "::1" || h === "::" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80") || h.startsWith("::ffff:");
  return false;
}
