import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  decodePaymentResponse,
  mcpOutcome,
  mcpToolCall,
  parseMcpMessages,
  restOutcome,
} from "../src/core/metrics";

const db = (env as unknown as { METRICS: D1Database }).METRICS;
const migrations = (env as unknown as { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] }).TEST_MIGRATIONS;

type Row = { tool: string; channel: string; method: string; outcome: string; status: number; payer: string | null; amount: number };

/** Las filas se escriben en segundo plano: espera a que aparezcan las esperadas. */
async function rows(expected: number): Promise<Row[]> {
  for (let i = 0; i < 50; i++) {
    const { results } = await db.prepare("SELECT tool, channel, method, outcome, status, payer, amount FROM calls ORDER BY id").all<Row>();
    if (results.length >= expected) return results;
    await new Promise((r) => setTimeout(r, 20));
  }
  const { results } = await db.prepare("SELECT tool, channel, method, outcome, status, payer, amount FROM calls ORDER BY id").all<Row>();
  return results;
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  SELF.fetch(`https://test.local${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.7", ...headers },
    body: JSON.stringify(body),
  });

beforeAll(async () => {
  await applyD1Migrations(db, migrations);
});
beforeEach(async () => {
  await db.prepare("DELETE FROM calls").run();
});

describe("clasificación de llamadas", () => {
  it("lee el pagador y la transacción del encabezado PAYMENT-RESPONSE", () => {
    const header = btoa(JSON.stringify({ success: true, payer: "0xABC", transaction: "0x123", network: "eip155:8453" }));
    expect(decodePaymentResponse(header)).toEqual({ payer: "0xABC", transaction: "0x123", network: "eip155:8453" });
    expect(decodePaymentResponse("no-es-base64-json")).toBeUndefined();
    expect(decodePaymentResponse(null)).toBeUndefined();
  });

  it("clasifica respuestas REST por estado y encabezados", () => {
    const paid = new Headers({ "payment-response": btoa(JSON.stringify({ success: true, payer: "0x1" })) });
    expect(restOutcome(200, paid)).toBe("paid");
    expect(restOutcome(200, new Headers({ "x-free-quota-limit": "15" }))).toBe("free");
    expect(restOutcome(402, new Headers())).toBe("unpaid_402");
    expect(restOutcome(400, new Headers())).toBe("invalid");
    expect(restOutcome(503, new Headers())).toBe("error");
    expect(restOutcome(404, new Headers())).toBeUndefined();
  });

  it("reconoce tools/call de MCP y su resultado", () => {
    const call = mcpToolCall({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "cron_next_runs" } });
    expect(call?.tool.slug).toBe("cron");
    expect(mcpToolCall({ jsonrpc: "2.0", id: 1, method: "tools/list" })).toBeUndefined();

    const sse = (result: unknown) => `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 7, result })}\n\n`;
    const paid = parseMcpMessages(sse({ _meta: { "x402/payment-response": { payer: "0xP", transaction: "0xT" } } }), "text/event-stream");
    expect(mcpOutcome(paid, 7)).toMatchObject({ outcome: "paid", settlement: { payer: "0xP", transaction: "0xT" } });
    const unpaid = parseMcpMessages(sse({ isError: true, _meta: { "x402/error": {} } }), "text/event-stream");
    expect(mcpOutcome(unpaid, 7)).toMatchObject({ outcome: "unpaid_402", status: 402 });
  });

  it("cuenta como inválidos los argumentos que el SDK de MCP rechaza, y como error los demás isError", () => {
    const sse = (result: unknown) => `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 7, result })}\n\n`;
    const text = (t: string) => ({ isError: true, content: [{ type: "text", text: t }] });
    const invalid = parseMcpMessages(
      sse(text("Input validation error: Invalid arguments for tool check_crawl_permission: urls: Invalid input: expected array, received string")),
      "text/event-stream",
    );
    expect(mcpOutcome(invalid, 7)).toEqual({ outcome: "invalid", status: 400 });
    const failed = parseMcpMessages(sse(text("Failed to initialize: no supported payment kinds loaded from any facilitator.")), "text/event-stream");
    expect(mcpOutcome(failed, 7)).toEqual({ outcome: "error", status: 500 });
  });
});

describe("registro en D1", () => {
  it("guarda una llamada gratis, una inválida y una de demo; ignora herramientas desconocidas", async () => {
    expect((await post("/v1/cron", { expression: "0 9 * * *", count: 1 })).status).toBe(200);
    expect((await post("/v1/cron", { expression: "" })).status).toBe(400);
    expect((await post("/v1/demo/email", {})).status).toBe(200);
    expect((await post("/v1/no-existe", {})).status).toBe(404);

    const saved = await rows(3);
    expect(saved).toEqual([
      { tool: "cron", channel: "rest", method: "POST", outcome: "free", status: 200, payer: null, amount: 0 },
      { tool: "cron", channel: "rest", method: "POST", outcome: "invalid", status: 400, payer: null, amount: 0 },
      { tool: "email", channel: "demo", method: "POST", outcome: "free", status: 200, payer: null, amount: 0 },
    ]);
  });

  it("guarda un tools/call de MCP sin pago como 402", async () => {
    const res = await post(
      "/mcp/dev",
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "cron_next_runs", arguments: { expression: "0 9 * * *" } } },
      { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    );
    expect(res.status).toBe(200);
    await res.text();
    const saved = await rows(1);
    expect(saved).toEqual([{ tool: "cron", channel: "mcp", method: "POST", outcome: "unpaid_402", status: 402, payer: null, amount: 0 }]);
  });

  it("guarda un tools/call de MCP con argumentos inválidos como inválido, no como error", async () => {
    const res = await post(
      "/mcp/web",
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "check_crawl_permission", arguments: { urls: "https://example.com" } } },
      { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Input validation error");
    const saved = await rows(1);
    expect(saved).toEqual([{ tool: "crawl-permission", channel: "mcp", method: "POST", outcome: "invalid", status: 400, payer: null, amount: 0 }]);
  });
});
