import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runTool } from "../src/core/http";
import { DISPOSABLE_META_KEY, shardDomains } from "../src/data/disposable-shards";
import { emailTool } from "../src/tools/email";
import { backgroundTasks, json, mockFetch, testEnv } from "./helpers";

const DOH = "https://cloudflare-dns.com/dns-query?name=";
const mx = (...records: string[]) => json({ Status: 0, Answer: records.map((data) => ({ type: 15, data })) });
const dnsRoutes = {
  [`${DOH}gmail.com&`]: mx("5 gmail-smtp-in.l.google.com."),
  [`${DOH}mailinator.com&`]: mx("10 mail.mailinator.com."),
  [`${DOH}x.mailinator.com&`]: mx("10 mail.mailinator.com."),
  [`${DOH}example.com&`]: mx("0 ."),
  [`${DOH}no-such-domain-zz9.com&`]: json({ Status: 3 }),
  [`${DOH}a-record-only.com&`]: json({ Status: 0 }),
  [`${DOH}servfail.com&`]: json({ Status: 2 }),
};

type Result = { email: string; valid_syntax: boolean; domain: string | null; has_mx: boolean | null; disposable: boolean | null; verdict: string; reason: string | null };
const validate = async (emails: string[]) => {
  const tasks = backgroundTasks();
  const res = await runTool(emailTool, { emails }, testEnv, tasks.waitUntil);
  await tasks.flush();
  expect(res.status).toBe(200);
  return (res.body as { results: Result[] }).results;
};

async function clearKv() {
  for (const prefix of ["mx:", "disposable:"]) {
    for (const k of (await testEnv.AGENT_KV.list({ prefix })).keys) await testEnv.AGENT_KV.delete(k.name);
  }
}

describe("#6 validación de email", () => {
  beforeEach(async () => {
    await clearKv();
    for (const [key, list] of shardDomains(["mailinator.com", "guerrillamail.com"])) await testEnv.AGENT_KV.put(key, JSON.stringify(list));
    await testEnv.AGENT_KV.put(DISPOSABLE_META_KEY, JSON.stringify({ count: 2, source: "disposable-email-domains@1.0.62" }));
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await clearKv();
  });

  it("coincide con el ejemplo del registro", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T16:00:00Z"));
    mockFetch(dnsRoutes);
    const res = await runTool(emailTool, emailTool.example.input, testEnv, () => {});
    expect(res.body).toEqual(emailTool.example.output);
  });

  it("clasifica dominios inexistentes, MX nulo, sin MX, DNS caído y subdominios desechables", async () => {
    mockFetch(dnsRoutes);
    const out = await validate([
      "a@no-such-domain-zz9.com",
      "a@example.com",
      "a@a-record-only.com",
      "a@servfail.com",
      "a@x.mailinator.com",
    ]);
    expect(out.map((r) => [r.verdict, r.reason])).toEqual([
      ["invalid", "domain_not_found"],
      ["invalid", "domain_accepts_no_mail"],
      ["risky", "no_mx_records"],
      ["risky", "dns_unavailable"],
      ["risky", "disposable_domain"],
    ]);
    expect(out[3]!.has_mx).toBeNull();
  });

  it("rechaza sintaxis inválida sin consultar DNS", async () => {
    const { calls } = mockFetch({});
    const bad = ["plainaddress", "@gmail.com", "a@", "a..b@gmail.com", "a@gmail", "a@-bad-.com", "a@localhost", "a@gmail.com:25", "a b@gmail.com"];
    const out = await validate(bad);
    expect(out.every((r) => r.verdict === "invalid" && !r.valid_syntax)).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("acepta dominios internacionales y devuelve el dominio en punycode", async () => {
    mockFetch({ [`${DOH}xn--correo-espaol-skb.mx&`]: mx("10 mx.example.") });
    const [r] = await validate(["josé@correo-español.mx"]);
    expect(r).toMatchObject({ valid_syntax: true, domain: "xn--correo-espaol-skb.mx", verdict: "ok" });
  });

  it("un dominio repetido en el lote se consulta una sola vez", async () => {
    const { calls } = mockFetch(dnsRoutes);
    await validate(["a@gmail.com", "b@gmail.com", "C@Gmail.com"]);
    expect(calls).toHaveLength(1);
  });

  it("sin la lista de desechables cargada, disposable es null (no false)", async () => {
    await testEnv.AGENT_KV.delete(DISPOSABLE_META_KEY);
    mockFetch(dnsRoutes);
    const [r] = await validate(["a@gmail.com"]);
    expect(r!.disposable).toBeNull();
  });
});
