import { Hono } from "hono";
import { landing, llmsTxt, openApi } from "./core/discovery";
import { errorBody, readJsonBody, runTool } from "./core/http";
import { mcpHandler } from "./core/mcp";
import { metricsMiddleware, withMcpMetrics } from "./core/metrics";
import { clientIp, freeQuota } from "./core/quota";
import { x402 } from "./core/x402";
import type { Env } from "./env";
import { findTool } from "./tools";
import { runDailySync } from "./sync";

type Vars = { input: unknown };
const app = new Hono<{ Bindings: Env; Variables: Vars }>();

// --- Gratis: descubrimiento y salud -----------------------------------------
app.get("/", (c) => c.json(landing(c.env)));
app.get("/openapi.json", (c) => c.json(openApi(c.env)));
app.get("/llms.txt", (c) => c.text(llmsTxt(c.env), 200, { "content-type": "text/markdown; charset=utf-8" }));
app.get("/health", async (c) => {
  const lastSync = await c.env.AGENT_KV.get("meta:last_sync");
  return c.json({ status: "ok", last_sync: lastSync, network: c.env.X402_NETWORK });
});

// Prueba de dominio para el registro oficial de MCP (registry.modelcontextprotocol.io). Es la llave
// pública; la privada vive en .env.local y solo la usa scripts/mcp-registry.ts.
app.get("/.well-known/mcp-registry-auth", (c) =>
  c.env.MCP_REGISTRY_AUTH ? c.text(c.env.MCP_REGISTRY_AUTH) : c.json(errorBody("not_found", "Not configured."), 404),
);

// Verificación de dominio de Glama: con este archivo se reclaman las fichas importadas del registro
// oficial. El token es público (no da acceso a nada; solo liga el dominio a la cuenta de Glama).
app.get("/.well-known/glama.json", (c) =>
  c.env.GLAMA_CLAIM
    ? c.json({ $schema: "https://glama.ai/mcp/schemas/connector.json", claim: c.env.GLAMA_CLAIM })
    : c.json(errorBody("not_found", "Not configured."), 404),
);

// Métricas: registran cada llamada en D1 cuando ya hay respuesta (van antes que todo lo demás).
app.use("/v1/demo/:tool", metricsMiddleware("demo"));
app.use("/v1/:tool", metricsMiddleware("rest"));

// Demo gratuita: devuelve el ejemplo del contrato, sin ejecutar lógica ni cobrar.
app.post("/v1/demo/:tool", async (c) => {
  if (c.env.DEMO_LIMITER) {
    const { success } = await c.env.DEMO_LIMITER.limit({ key: clientIp(c) });
    if (!success) return c.json(errorBody("rate_limited", "Too many demo requests. Wait a minute and retry."), 429);
  }
  const tool = findTool(c.req.param("tool"));
  if (!tool) return c.json(errorBody("not_found", "Unknown tool."), 404);
  return c.json({ tool: tool.slug, price_usd: tool.priceUsd, sample_input: tool.example.input, sample_output: tool.example.output });
});

// --- De pago: /v1/:tool -------------------------------------------------------
// 1) Tamaño del body y validación ANTES del pago: nadie paga por una petición inválida.
app.post("/v1/:tool", async (c, next) => {
  const tool = findTool(c.req.param("tool"));
  if (!tool) return c.json(errorBody("not_found", "Unknown tool."), 404);
  const body = await readJsonBody(c.req, c.env.MAX_BODY_BYTES);
  if (!body.ok) return c.json(body.body, body.status);
  const parsed = tool.input.safeParse(body.value);
  if (!parsed.success) return c.json(errorBody("invalid_input", "Input does not match the schema."), 400);
  c.set("input", body.value);
  await next();
});

// 2) Cuota gratuita diaria por IP: si queda, se ejecuta sin cobrar y la cadena termina aquí.
app.post("/v1/:tool", freeQuota);

// 3) Cobro x402 (solo liquida si la respuesta es exitosa).
app.use("/v1/:tool", x402);

// GET solo sirve para descubrir las condiciones de pago (el 402 lo devuelve el middleware de arriba).
app.get("/v1/:tool", (c) =>
  findTool(c.req.param("tool"))
    ? c.json(errorBody("method_not_allowed", "Call this tool with POST and a JSON body."), 405, { allow: "POST" })
    : c.json(errorBody("not_found", "Unknown tool."), 404),
);

// 4) Ejecución.
app.post("/v1/:tool", async (c) => {
  const tool = findTool(c.req.param("tool"))!;
  const { status, body } = await runTool(tool, c.get("input"), c.env, (p) => c.executionCtx.waitUntil(p));
  return c.json(body, status);
});

// --- MCP (Streamable HTTP) ----------------------------------------------------
app.all("/mcp/dev", (c) => {
  const ctx = c.executionCtx as unknown as ExecutionContext;
  return withMcpMetrics(c.req.raw, c.env, ctx, (req) => mcpHandler("dev", c.env, ctx)(req, c.env, ctx));
});
app.all("/mcp/web", (c) => {
  const ctx = c.executionCtx as unknown as ExecutionContext;
  return withMcpMetrics(c.req.raw, c.env, ctx, (req) => mcpHandler("web", c.env, ctx)(req, c.env, ctx));
});

app.notFound((c) => c.json(errorBody("not_found", "Not found. See /llms.txt."), 404));
app.onError((err, c) => {
  console.error(err);
  return c.json(errorBody("internal_error", "Unexpected error."), 500);
});

export default {
  fetch: app.fetch,
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runDailySync(env));
  },
} satisfies ExportedHandler<Env>;

// Durable Object de la cuota gratuita (lo registra wrangler.toml).
export { FreeQuota } from "./core/quota";
