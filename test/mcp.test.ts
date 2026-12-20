import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { TOOLS } from "../src/tools";

/** Llamada JSON-RPC por Streamable HTTP; la respuesta llega como evento SSE. */
async function rpc(path: string, method: string, params: unknown = {}) {
  const res = await SELF.fetch(`https://test.local${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  expect(res.status).toBe(200);
  const raw = await res.text();
  const data = raw.split("\n").find((l) => l.startsWith("data: "));
  return JSON.parse(data ? data.slice(6) : raw) as { result?: any; error?: { code: number; message: string } };
}

const usdcUnits = (usd: number) => String(Math.round(usd * 1_000_000));

describe("servidores MCP (Streamable HTTP)", () => {
  for (const group of ["dev", "web"] as const) {
    it(`/mcp/${group} se inicializa y lista exactamente sus herramientas del registro`, async () => {
      const init = await rpc(`/mcp/${group}`, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      });
      expect(init.result.serverInfo.name).toBe(`Agent Utils (${group})`);

      const list = await rpc(`/mcp/${group}`, "tools/list");
      const names = list.result.tools.map((t: { name: string }) => t.name).sort();
      expect(names).toEqual(TOOLS.filter((t) => t.mcpGroup === group).map((t) => t.mcpName).sort());
      for (const t of list.result.tools) {
        const def = TOOLS.find((d) => d.mcpName === t.name)!;
        expect(t.description).toBe(def.description);
        expect(t.inputSchema.type).toBe("object");
      }
    });
  }

  it("las herramientas se reparten entre los dos servidores sin repetirse", () => {
    expect(TOOLS.filter((t) => t.mcpGroup === "dev")).toHaveLength(7);
    expect(TOOLS.filter((t) => t.mcpGroup === "web")).toHaveLength(3);
  });

  it("llamar sin pago devuelve PAYMENT_REQUIRED con el mismo precio, red y wallet que REST", async () => {
    const e = env as unknown as Env;
    for (const tool of TOOLS) {
      const res = await rpc(`/mcp/${tool.mcpGroup}`, "tools/call", { name: tool.mcpName, arguments: tool.example.input });
      const payment = res.result._meta["x402/error"];
      expect(payment.error).toBe("PAYMENT_REQUIRED");
      expect(payment.accepts[0]).toMatchObject({
        scheme: "exact",
        network: e.X402_NETWORK,
        amount: usdcUnits(tool.priceUsd),
        payTo: e.WALLET_ADDRESS,
      });
    }
  });

  it("una herramienta del otro servidor no existe en este", async () => {
    const res = await rpc("/mcp/web", "tools/call", { name: "cron_next_runs", arguments: {} });
    expect(res.error ?? res.result?.isError).toBeTruthy();
  });
});
