import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { TOOLS } from "../src/tools";

const json = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe("endpoints gratuitos", () => {
  it("GET / lista las 10 herramientas con su precio", async () => {
    const res = await SELF.fetch("https://test.local/");
    const data = (await res.json()) as { tools: { slug: string; price_usd: number }[] };
    expect(data.tools).toHaveLength(10);
  });

  it("los precios de OpenAPI coinciden con el registro", async () => {
    const spec = (await (await SELF.fetch("https://test.local/openapi.json")).json()) as {
      paths: Record<string, { post: { "x-price-usd"?: number } }>;
    };
    for (const tool of TOOLS) {
      expect(spec.paths[`/v1/${tool.slug}`]?.post["x-price-usd"]).toBe(tool.priceUsd);
    }
  });

  it("GET /llms.txt menciona cada herramienta", async () => {
    const text = await (await SELF.fetch("https://test.local/llms.txt")).text();
    for (const tool of TOOLS) expect(text).toContain(`/v1/${tool.slug}`);
  });

  it("POST /v1/demo/:tool devuelve el ejemplo sin cobrar", async () => {
    const res = await SELF.fetch("https://test.local/v1/demo/cron", json({}));
    expect(res.status).toBe(200);
  });

  it("GET /.well-known/glama.json sirve el token de Glama", async () => {
    const res = await SELF.fetch("https://test.local/.well-known/glama.json");
    expect(res.status).toBe(200);
    const data = (await res.json()) as { $schema: string; claim: string };
    expect(data.$schema).toBe("https://glama.ai/mcp/schemas/connector.json");
    expect(data.claim).toMatch(/^glama_claim_/);
  });
});

describe("validación antes del pago", () => {
  it("entrada inválida → 400 sin pedir pago", async () => {
    const res = await SELF.fetch("https://test.local/v1/cron", json({ expression: "" }));
    expect(res.status).toBe(400);
  });

  it("body demasiado grande → 413", async () => {
    const res = await SELF.fetch("https://test.local/v1/cron", json({ expression: "x".repeat(70000) }));
    expect(res.status).toBe(413);
  });

  it("sin Content-Type JSON → 415", async () => {
    const res = await SELF.fetch("https://test.local/v1/cron", { method: "POST", body: "hola" });
    expect(res.status).toBe(415);
  });

  it("GET a una herramienta pide pago (402) sin ejecutarla", async () => {
    const res = await SELF.fetch("https://test.local/v1/cron");
    // 402 si el facilitador responde; 503 si no hay red en el entorno de pruebas.
    expect([402, 503]).toContain(res.status);
  });

  it("GET a una herramienta desconocida → 404", async () => {
    const res = await SELF.fetch("https://test.local/v1/no-existe");
    expect(res.status).toBe(404);
  });

  it("herramienta desconocida → 404", async () => {
    const res = await SELF.fetch("https://test.local/v1/no-existe", json({}));
    expect(res.status).toBe(404);
  });
});
