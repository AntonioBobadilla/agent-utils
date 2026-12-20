import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { bazaarResourceServerExtension, declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { paymentMiddleware, x402ResourceServer } from "@x402/hono";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import type { Env } from "../env";
import { TOOLS } from "../tools";
import { facilitatorConfig } from "./facilitator";
import { errorBody } from "./http";
import { priceString } from "./registry";

type Network = `${string}:${string}`;

/** Rutas protegidas, generadas del registro: un precio por herramienta, el mismo que en OpenAPI y MCP. */
export function buildRoutes(env: Env) {
  const routes: Record<string, Parameters<typeof paymentMiddleware>[0] extends infer R ? (R extends Record<string, infer V> ? V : never) : never> = {};
  for (const tool of TOOLS) {
    routes[`POST /v1/${tool.slug}`] = {
      accepts: {
        scheme: "exact",
        price: priceString(tool.priceUsd),
        network: env.X402_NETWORK as Network,
        payTo: env.WALLET_ADDRESS,
        maxTimeoutSeconds: 60,
      },
      description: tool.description,
      mimeType: "application/json",
      serviceName: env.SERVICE_NAME,
      tags: tool.tags,
      // Metadatos para que el catálogo Bazaar sepa cómo llamar la herramienta.
      extensions: declareDiscoveryExtension({
        // El método (POST) lo toma el middleware de la llave de la ruta.
        bodyType: "json",
        input: tool.example.input as Record<string, unknown>,
        inputSchema: z.toJSONSchema(tool.input, { io: "input" }) as Record<string, unknown>,
        output: { example: tool.example.output, schema: z.toJSONSchema(tool.output) as Record<string, unknown> },
      }),
    };
    // GET sin pago responde el mismo 402 (precio, red y wallet) para que los directorios que
    // sondean sin body (x402-list y similares) vean las condiciones de pago. La herramienta solo se
    // ejecuta con POST: un GET pagado recibe 405 y, como no es exitoso, no se liquida.
    // Sin la extensión Bazaar, para que el catálogo no anuncie GET como forma de llamarla.
    routes[`GET /v1/${tool.slug}`] = {
      accepts: {
        scheme: "exact",
        price: priceString(tool.priceUsd),
        network: env.X402_NETWORK as Network,
        payTo: env.WALLET_ADDRESS,
        maxTimeoutSeconds: 60,
      },
      description: `${tool.description} Call it with POST and a JSON body.`,
      mimeType: "application/json",
      serviceName: env.SERVICE_NAME,
      tags: tool.tags,
    };
  }
  return routes;
}

let cached: { key: string; mw: MiddlewareHandler } | undefined;

/**
 * Middleware x402 para /v1/*. Se construye en la primera petición (los Workers no permiten
 * llamadas de red fuera de una petición) y se reutiliza mientras la configuración no cambie.
 */
export const x402: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const env = c.env;
  const key = `${env.X402_NETWORK}|${env.FACILITATOR_URL}|${env.WALLET_ADDRESS}|${env.CDP_API_KEY_ID ?? ""}`;
  if (!cached || cached.key !== key) {
    const facilitator = new HTTPFacilitatorClient(facilitatorConfig(env));
    const server = new x402ResourceServer(facilitator)
      .register(env.X402_NETWORK as Network, new ExactEvmScheme())
      .registerExtension(bazaarResourceServerExtension);
    cached = { key, mw: paymentMiddleware(buildRoutes(env), server) };
  }
  // Si el facilitador no responde (caído o inalcanzable), el middleware devuelve su propio 500/502
  // sin llegar a la herramienta. En ese caso respondemos 503 con nuestro formato de error y
  // descartamos el middleware para reintentar la inicialización en la siguiente petición.
  let reachedTool = false;
  const res = await cached.mw(c, async () => {
    reachedTool = true;
    await next();
  });
  if (!reachedTool && res instanceof Response && (res.status === 500 || res.status === 502)) {
    cached = undefined;
    return c.json(errorBody("payment_unavailable", "Payment facilitator is unreachable. Retry later."), 503);
  }
  return res;
};
