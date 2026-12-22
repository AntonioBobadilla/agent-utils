import type { Context, Next } from "hono";
import type { Env } from "../env";
import { findTool, TOOLS } from "../tools";
import type { ToolDef as Tool } from "./registry";

/**
 * Métricas: una fila en D1 por cada llamada a una herramienta (REST, demo y MCP).
 * No guarda IPs; el pagador es una dirección pública que ya está en la cadena.
 * La escritura va en segundo plano (waitUntil) y un fallo nunca afecta la respuesta.
 * El reporte que las lee es scripts/metrics.ts.
 */

export type Channel = "rest" | "mcp" | "demo";
export type Outcome = "paid" | "free" | "unpaid_402" | "invalid" | "error";

export interface CallRecord {
  tool: string;
  channel: Channel;
  method: string;
  outcome: Outcome;
  status: number;
  payer?: string;
  amount: number;
  tx?: string;
  network?: string;
  durationMs: number;
}

interface Settlement {
  payer?: string;
  transaction?: string;
  network?: string;
}

/** Precio en unidades de USDC (6 decimales): 0.002 → 2000. */
export const priceUnits = (tool: Tool) => Math.round(tool.priceUsd * 1_000_000);

export function recordCall(env: Env, waitUntil: (p: Promise<unknown>) => void, rec: CallRecord): void {
  if (!env.METRICS) return;
  const write = env.METRICS.prepare(
    "INSERT INTO calls (ts, tool, channel, method, outcome, status, payer, amount, tx, network, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      new Date().toISOString(),
      rec.tool,
      rec.channel,
      rec.method,
      rec.outcome,
      rec.status,
      rec.payer?.toLowerCase() ?? null,
      rec.amount,
      rec.tx ?? null,
      rec.network ?? null,
      rec.durationMs,
    )
    .run()
    .catch((err) => console.error("metrics: no se pudo guardar la llamada", err));
  waitUntil(write);
}

/** Lee el encabezado PAYMENT-RESPONSE (base64 de JSON) que agrega x402 al liquidar. */
export function decodePaymentResponse(header: string | null): Settlement | undefined {
  if (!header) return undefined;
  try {
    const data = JSON.parse(atob(header)) as { success?: boolean; payer?: string; transaction?: string; network?: string };
    return data.success === false ? undefined : { payer: data.payer, transaction: data.transaction, network: data.network };
  } catch {
    return undefined;
  }
}

/** Clasifica una respuesta REST. undefined = no se registra (herramienta desconocida). */
export function restOutcome(status: number, headers: Headers): Outcome | undefined {
  if (status === 404) return undefined;
  if (status >= 200 && status < 300) {
    if (decodePaymentResponse(headers.get("payment-response"))) return "paid";
    return "free";
  }
  if (status === 402) return "unpaid_402";
  if (status >= 500) return "error";
  return "invalid";
}

/** Middleware de /v1/:tool y /v1/demo/:tool: registra la llamada cuando ya hay respuesta. */
export function metricsMiddleware(channel: "rest" | "demo") {
  return async (c: Context<{ Bindings: Env }>, next: Next) => {
    const start = Date.now();
    await next();
    const tool = findTool(c.req.param("tool") ?? "");
    if (!tool) return;
    const outcome = restOutcome(c.res.status, c.res.headers);
    if (!outcome) return;
    const settlement = outcome === "paid" ? decodePaymentResponse(c.res.headers.get("payment-response")) : undefined;
    recordCall(c.env, (p) => c.executionCtx.waitUntil(p), {
      tool: tool.slug,
      channel,
      method: c.req.method,
      outcome,
      status: c.res.status,
      payer: settlement?.payer,
      amount: settlement ? priceUnits(tool) : 0,
      tx: settlement?.transaction,
      network: settlement?.network,
      durationMs: Date.now() - start,
    });
  };
}

// --- MCP ---------------------------------------------------------------------

interface JsonRpcCall {
  id?: string | number;
  method?: string;
  params?: { name?: string };
}

/** Si la petición MCP es una llamada a herramienta (tools/call), devuelve su id y la herramienta. */
export function mcpToolCall(body: unknown): { id?: string | number; tool: Tool } | undefined {
  const msg = (Array.isArray(body) ? body.find((m: JsonRpcCall) => m?.method === "tools/call") : body) as JsonRpcCall | undefined;
  if (msg?.method !== "tools/call" || typeof msg.params?.name !== "string") return undefined;
  const tool = TOOLS.find((t) => t.mcpName === msg.params!.name);
  return tool ? { id: msg.id, tool } : undefined;
}

/** Extrae los mensajes JSON-RPC de una respuesta MCP (JSON o text/event-stream). */
export function parseMcpMessages(text: string, contentType: string): unknown[] {
  try {
    if (contentType.includes("text/event-stream")) {
      return text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => JSON.parse(line.slice(5).trim()));
    }
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

type McpResult = { isError?: boolean; _meta?: Record<string, unknown>; content?: { type?: string; text?: string }[] };

/**
 * El SDK de MCP no responde a argumentos inválidos con un error JSON-RPC: devuelve un resultado con
 * isError y un texto "Input validation error: ...", antes de pedir el pago. Es culpa del cliente.
 */
const isValidationError = (result: McpResult | undefined) =>
  result?.isError === true && (result.content ?? []).some((c) => c?.text?.startsWith("Input validation error"));

/** Clasifica la respuesta a un tools/call según lo que deja withX402 en result._meta. */
export function mcpOutcome(messages: unknown[], id: string | number | undefined): { outcome: Outcome; status: number; settlement?: Settlement } {
  const msg = messages.find((m) => (m as { id?: unknown })?.id === id) as { result?: McpResult; error?: unknown } | undefined;
  if (!msg) return { outcome: "error", status: 500 };
  if (msg.error) return { outcome: "invalid", status: 400 };
  const meta = msg.result?._meta ?? {};
  const settled = meta["x402/payment-response"] as Settlement | undefined;
  if (settled) return { outcome: "paid", status: 200, settlement: settled };
  if (meta["x402/error"]) return { outcome: "unpaid_402", status: 402 };
  if (isValidationError(msg.result)) return { outcome: "invalid", status: 400 };
  return msg.result?.isError ? { outcome: "error", status: 500 } : { outcome: "free", status: 200 };
}

/** Envuelve el handler MCP: registra cada tools/call sin cambiar la respuesta. */
export async function withMcpMetrics(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
  handle: (req: Request) => Promise<Response>,
): Promise<Response> {
  if (req.method !== "POST" || !env.METRICS) return handle(req);
  const start = Date.now();
  let call: ReturnType<typeof mcpToolCall>;
  try {
    call = mcpToolCall(await req.clone().json());
  } catch {
    call = undefined;
  }
  const res = await handle(req);
  if (!call) return res;
  const { tool, id } = call;
  const copy = res.clone();
  ctx.waitUntil(
    copy
      .text()
      .then((text) => {
        const { outcome, status, settlement } = mcpOutcome(parseMcpMessages(text, copy.headers.get("content-type") ?? ""), id);
        recordCall(env, (p) => ctx.waitUntil(p), {
          tool: tool.slug,
          channel: "mcp",
          method: "POST",
          outcome,
          status,
          payer: settlement?.payer,
          amount: settlement ? priceUnits(tool) : 0,
          tx: settlement?.transaction,
          network: settlement?.network,
          durationMs: Date.now() - start,
        });
      })
      .catch((err) => console.error("metrics: no se pudo leer la respuesta MCP", err)),
  );
  return res;
}
