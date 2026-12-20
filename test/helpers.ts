import { env } from "cloudflare:test";
import { vi } from "vitest";
import type { Env } from "../src/env";

export const testEnv = env as unknown as Env;

/** waitUntil que se puede esperar: así las escrituras a KV en segundo plano terminan antes de revisar. */
export function backgroundTasks() {
  const pending: Promise<unknown>[] = [];
  return {
    waitUntil: (p: Promise<unknown>) => void pending.push(p),
    flush: async () => {
      await Promise.all(pending.splice(0));
    },
  };
}

/**
 * Sustituye fetch: cada llamada se resuelve con la primera ruta cuyo prefijo coincide con la URL.
 * Una URL sin ruta lanza error, para que ninguna prueba salga a internet por accidente.
 */
export function mockFetch(routes: Record<string, () => Response>) {
  const calls: string[] = [];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push(url);
    const match = Object.keys(routes).find((prefix) => url.startsWith(prefix));
    if (!match) throw new Error(`Unexpected fetch in test: ${url}`);
    return routes[match]!();
  });
  return { spy, calls };
}

export const text = (body: string, status = 200) => () => new Response(body, { status });
export const json = (body: unknown, status = 200) => () => Response.json(body, { status });
