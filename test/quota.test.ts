import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

const call = (ip: string, body: unknown, headers: Record<string, string> = {}) =>
  SELF.fetch("https://test.local/v1/cron", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip, ...headers },
    body: JSON.stringify(body),
  });
const valid = { expression: "0 9 * * *", from: "2026-12-20T00:00:00Z", count: 1 };

describe("cuota gratuita diaria (3 en pruebas, 100 en producción)", () => {
  it("las primeras llamadas sin pago se ejecutan gratis y descuentan la cuota", async () => {
    const remaining: (string | null)[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await call("203.0.113.1", valid);
      expect(res.status).toBe(200);
      remaining.push(res.headers.get("x-free-quota-remaining"));
    }
    expect(remaining).toEqual(["2", "1", "0"]);
  });

  it("agotada la cuota, la petición va al cobro x402 (no se ejecuta gratis)", async () => {
    for (let i = 0; i < 3; i++) await call("203.0.113.2", valid);
    const res = await call("203.0.113.2", valid);
    // 402 si el facilitador responde; 503 si no hay red en el entorno de pruebas.
    expect([402, 503]).toContain(res.status);
    expect(res.headers.get("x-free-quota-remaining")).toBe("0");
  });

  it("cada IP tiene su propia cuota", async () => {
    for (let i = 0; i < 3; i++) await call("203.0.113.3", valid);
    const other = await call("203.0.113.4", valid);
    expect(other.status).toBe(200);
    expect(other.headers.get("x-free-quota-remaining")).toBe("2");
  });

  it("con x-free-quota: skip la petición va directo al cobro y no gasta cuota", async () => {
    const skipped = await call("203.0.113.7", valid, { "x-free-quota": "skip" });
    expect([402, 503]).toContain(skipped.status);
    expect(skipped.headers.get("x-free-quota-remaining")).toBeNull();
    const free = await call("203.0.113.7", valid);
    expect(free.headers.get("x-free-quota-remaining")).toBe("2");
  });

  it("una petición que trae un pago no gasta cuota", async () => {
    const paid = await call("203.0.113.5", valid, { "payment-signature": "not-a-real-payment" });
    expect(paid.headers.get("x-free-quota-remaining")).toBeNull();
    const free = await call("203.0.113.5", valid);
    expect(free.headers.get("x-free-quota-remaining")).toBe("2");
  });

  it("una petición inválida no gasta cuota", async () => {
    expect((await call("203.0.113.6", { expression: "" })).status).toBe(400);
    expect((await call("203.0.113.6", valid)).headers.get("x-free-quota-remaining")).toBe("2");
  });
});

describe("límite de la demo", () => {
  it("responde 429 al pasar de 30 peticiones por minuto desde la misma IP", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) {
      const res = await SELF.fetch("https://test.local/v1/demo/cron", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.7" },
        body: "{}",
      });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(statuses[30]).toBe(429);
  });
});
