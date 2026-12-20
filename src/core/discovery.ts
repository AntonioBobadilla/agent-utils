import { z } from "zod";
import type { Env } from "../env";
import { TOOLS } from "../tools";
import { freeCallsPerDay } from "./quota";
import type { ToolDef } from "./registry";

const errorSchema = {
  type: "object",
  properties: {
    error: {
      type: "object",
      properties: { code: { type: "string" }, message: { type: "string" }, details: {} },
      required: ["code", "message"],
    },
  },
  required: ["error"],
};

function networkLabel(network: string): string {
  if (network === "eip155:8453") return "Base mainnet";
  if (network === "eip155:84532") return "Base Sepolia (testnet)";
  return network;
}

export function mcpUrls(env: Env) {
  return { dev: `${env.PUBLIC_BASE_URL}/mcp/dev`, web: `${env.PUBLIC_BASE_URL}/mcp/web` };
}

/** Especificación OpenAPI 3.1, incluidas las respuestas 402. Generada del registro. */
export function openApi(env: Env) {
  const paths: Record<string, unknown> = {};
  for (const tool of TOOLS) {
    paths[`/v1/${tool.slug}`] = {
      post: {
        operationId: tool.mcpName,
        summary: tool.title,
        description: `${tool.description}\n\nPrice: $${tool.priceUsd} USDC per call via x402 on ${networkLabel(env.X402_NETWORK)}.`,
        tags: tool.tags,
        "x-price-usd": tool.priceUsd,
        "x-payment": { protocol: "x402", scheme: "exact", network: env.X402_NETWORK, asset: "USDC" },
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: z.toJSONSchema(tool.input, { io: "input" }), example: tool.example.input },
          },
        },
        responses: {
          "200": {
            description: "Result.",
            content: { "application/json": { schema: z.toJSONSchema(tool.output), example: tool.example.output } },
          },
          "400": { description: "Invalid input.", content: { "application/json": { schema: errorSchema } } },
          "402": {
            description:
              "Payment required. The PAYMENT-REQUIRED header carries the x402 payment requirements; retry with a PAYMENT-SIGNATURE header.",
          },
          "413": { description: "Body too large.", content: { "application/json": { schema: errorSchema } } },
          "415": { description: "Content-Type must be application/json.", content: { "application/json": { schema: errorSchema } } },
          "501": { description: "Tool not implemented yet.", content: { "application/json": { schema: errorSchema } } },
        },
      },
    };
    paths[`/v1/demo/${tool.slug}`] = {
      post: {
        operationId: `${tool.mcpName}_demo`,
        summary: `${tool.title} (free demo)`,
        description: "Free. Returns the sample input and output so you can inspect the contract without paying.",
        responses: {
          "200": { description: "Sample input and output." },
          "429": { description: "Too many demo requests from this IP; retry in a minute.", content: { "application/json": { schema: errorSchema } } },
        },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: env.SERVICE_NAME,
      version: "0.1.0",
      description: "Deterministic utilities for AI agents, paid per call with x402 (USDC).",
    },
    servers: [{ url: env.PUBLIC_BASE_URL }],
    paths,
  };
}

function line(tool: ToolDef, env: Env): string {
  return `- \`POST ${env.PUBLIC_BASE_URL}/v1/${tool.slug}\` — $${tool.priceUsd} — ${tool.description} (MCP tool: \`${tool.mcpName}\`, server: \`${tool.mcpGroup}\`)`;
}

/** Guía concisa para agentes, en Markdown. */
export function llmsTxt(env: Env): string {
  const mcp = mcpUrls(env);
  return [
    `# ${env.SERVICE_NAME}`,
    "",
    "> Deterministic utilities for AI agents. Pay per call with x402 (USDC); no API key or account needed.",
    "",
    `Payment: x402, scheme "exact", USDC on ${networkLabel(env.X402_NETWORK)}. Call an endpoint, receive HTTP 402 with payment requirements, retry with a signed payment.`,
    "",
    "## Tools",
    "",
    ...TOOLS.map((t) => line(t, env)),
    "",
    "## MCP (Streamable HTTP)",
    "",
    `- Developer tools: ${mcp.dev}`,
    `- Web and data tools: ${mcp.web}`,
    "",
    "## Free",
    "",
    ...(freeCallsPerDay(env) > 0
      ? [`- ${freeCallsPerDay(env)} free calls per day per IP to any paid tool: just call it without a payment. Headers x-free-quota-limit and x-free-quota-remaining show your balance; after that you get the normal 402. Send x-free-quota: skip to always pay instead.`]
      : []),
    `- OpenAPI: ${env.PUBLIC_BASE_URL}/openapi.json`,
    `- Sample input and output for any tool: POST ${env.PUBLIC_BASE_URL}/v1/demo/<tool>`,
    `- Health: ${env.PUBLIC_BASE_URL}/health`,
    "",
  ].join("\n");
}

export function landing(env: Env) {
  return {
    service: env.SERVICE_NAME,
    status: "ok",
    payment: { protocol: "x402", network: env.X402_NETWORK, asset: "USDC" },
    free_calls_per_day: freeCallsPerDay(env),
    tools: TOOLS.map((t) => ({ slug: t.slug, title: t.title, price_usd: t.priceUsd, endpoint: `/v1/${t.slug}`, mcp_tool: t.mcpName })),
    discovery: { openapi: "/openapi.json", llms_txt: "/llms.txt", mcp: mcpUrls(env) },
  };
}
