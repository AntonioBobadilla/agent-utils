import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { withX402 } from "agents/x402";
import type { Env } from "../env";
import { facilitatorConfig } from "./facilitator";
import { TOOLS } from "../tools";
import { runTool } from "./http";
import type { McpGroup } from "./registry";

/**
 * Dos servidores MCP (Streamable HTTP, sin estado), uno por vertical, para no inflar el
 * contexto de los agentes que solo usan una parte. Cada herramienta se cobra con x402
 * mediante `paidTool`, con el mismo precio del registro.
 */
function buildServer(group: McpGroup, env: Env, waitUntil: (p: Promise<unknown>) => void) {
  const server = withX402(new McpServer({ name: `${env.SERVICE_NAME} (${group})`, version: "0.1.0" }), {
    network: env.X402_NETWORK,
    recipient: env.WALLET_ADDRESS as `0x${string}`,
    facilitator: facilitatorConfig(env),
  });
  for (const tool of TOOLS.filter((t) => t.mcpGroup === group)) {
    server.paidTool(
      tool.mcpName,
      tool.description,
      tool.priceUsd,
      tool.input.shape,
      { title: tool.title, readOnlyHint: true, idempotentHint: true },
      async (args: unknown) => {
        const { status, body } = await runTool(tool, args, env, waitUntil);
        return {
          isError: status !== 200,
          content: [{ type: "text" as const, text: JSON.stringify(body) }],
        };
      },
    );
  }
  return server;
}

const handlers = new Map<string, StatelessMcpHandler>();

export function mcpHandler(group: McpGroup, env: Env, ctx: ExecutionContext): StatelessMcpHandler {
  const key = `${group}|${env.X402_NETWORK}|${env.WALLET_ADDRESS}|${env.FACILITATOR_URL}|${env.CDP_API_KEY_ID ?? ""}`;
  let h = handlers.get(key);
  if (!h) {
    h = createMcpHandler(() => buildServer(group, env, (p) => ctx.waitUntil(p)), { route: `/mcp/${group}` });
    handlers.set(key, h);
  }
  return h;
}
