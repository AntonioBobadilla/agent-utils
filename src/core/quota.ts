import { DurableObject } from "cloudflare:workers";
import type { Context, Next } from "hono";
import type { Env } from "../env";
import { findTool } from "../tools";
import { runTool } from "./http";

/*
 * Cuota gratuita: N llamadas al día por IP a las herramientas de pago, sin wallet.
 *
 * El contador vive en un Durable Object por IP (exacto y sin las 1,000 escrituras diarias de KV).
 * Una petición que ya trae un pago x402, o que pide `x-free-quota: skip`, no gasta cuota (va directo
 * al cobro; útil para clientes que prefieren pagar siempre o para probar el pago). Cuando la cuota se acaba, la petición
 * sigue al middleware x402 y recibe el 402 normal.
 * Se cuenta cada intento que pasó la validación, aunque la herramienta falle después.
 */

const TWO_DAYS_MS = 2 * 86_400_000;

export class FreeQuota extends DurableObject<Env> {
  /** Gasta una llamada del día indicado si quedan. */
  async take(day: string, limit: number): Promise<{ allowed: boolean; remaining: number }> {
    const storedDay = await this.ctx.storage.get<string>("day");
    let count = storedDay === day ? ((await this.ctx.storage.get<number>("count")) ?? 0) : 0;
    if (storedDay !== day) {
      await this.ctx.storage.put("day", day);
      // Sin uso en dos días, el objeto se borra solo.
      await this.ctx.storage.setAlarm(Date.now() + TWO_DAYS_MS);
    }
    if (count >= limit) return { allowed: false, remaining: 0 };
    count++;
    await this.ctx.storage.put("count", count);
    return { allowed: true, remaining: limit - count };
  }

  override async alarm() {
    await this.ctx.storage.deleteAll();
  }
}

export function clientIp(c: Context): string {
  return c.req.header("cf-connecting-ip") ?? "unknown";
}

function skipsQuota(c: Context): boolean {
  return (
    Boolean(c.req.header("payment-signature") ?? c.req.header("x-payment")) ||
    c.req.header("x-free-quota")?.trim().toLowerCase() === "skip"
  );
}

export function freeCallsPerDay(env: Env): number {
  const n = Number(env.FREE_CALLS_PER_DAY ?? "0");
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Middleware entre la validación y x402: si hay cuota, ejecuta gratis; si no, sigue al cobro. */
export async function freeQuota(c: Context<{ Bindings: Env; Variables: { input: unknown } }>, next: Next) {
  const limit = freeCallsPerDay(c.env);
  if (limit === 0 || !c.env.QUOTA || skipsQuota(c)) return next();

  const day = new Date().toISOString().slice(0, 10);
  const stub = c.env.QUOTA.get(c.env.QUOTA.idFromName(`ip:${clientIp(c)}`));
  const { allowed, remaining } = await stub.take(day, limit);
  if (!allowed) {
    await next();
    try {
      c.res.headers.set("x-free-quota-limit", String(limit));
      c.res.headers.set("x-free-quota-remaining", "0");
    } catch {
      // Respuesta inmutable: los encabezados de cuota son informativos.
    }
    return;
  }
  const tool = findTool(c.req.param("tool") ?? "")!;
  const { status, body } = await runTool(tool, c.get("input"), c.env, (p) => c.executionCtx.waitUntil(p));
  return c.json(body, status, {
    "x-free-quota-limit": String(limit),
    "x-free-quota-remaining": String(remaining),
  });
}
