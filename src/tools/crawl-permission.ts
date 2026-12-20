import robotsParser from "robots-parser";
import { z } from "zod";
import { defineTool, ToolInputError } from "../core/registry";
import { fetchWithTimeout, isPrivateHost, kvCached, mapLimit } from "./shared";

/*
 * #3 Permiso de rastreo. Descarga robots.txt una vez por origen y lo guarda 24 horas en KV.
 *
 * Sigue RFC 9309: un 4xx (no hay robots.txt) permite todo; un 5xx o un fallo de red no permite
 * decidir, así que `allowed` queda en null y el agente decide. Un fallo se guarda solo 10 minutos.
 */

const ROBOTS_MAX_BYTES = 512 * 1024; // límite de Google; lo que sigue se ignora
const TTL_OK = 24 * 3600;
const TTL_FAIL = 600;

/** Rastreadores de IA conocidos. Solo se reportan si robots.txt los nombra explícitamente. */
const AI_BOTS = [
  "GPTBot", "ChatGPT-User", "OAI-SearchBot", "ClaudeBot", "Claude-User", "Claude-SearchBot", "anthropic-ai",
  "CCBot", "Google-Extended", "Applebot-Extended", "PerplexityBot", "Perplexity-User", "Bytespider",
  "meta-externalagent", "Amazonbot", "cohere-ai", "Diffbot", "FacebookBot", "Timpibot", "YouBot",
];

type Robots = ({ status: "ok"; body: string } | { status: "missing" } | { status: "unreachable" }) & { fetched_at: string };

async function fetchRobots(robotsUrl: string, userAgent: string): Promise<Robots> {
  const fetched_at = new Date().toISOString();
  try {
    const res = await fetchWithTimeout(robotsUrl, { headers: { "user-agent": userAgent, accept: "text/plain,*/*" }, redirect: "follow" });
    if (res.status >= 400 && res.status < 500) return { status: "missing", fetched_at };
    if (!res.ok) return { status: "unreachable", fetched_at };
    const buf = await res.arrayBuffer();
    return { status: "ok", body: new TextDecoder().decode(buf.slice(0, ROBOTS_MAX_BYTES)), fetched_at };
  } catch {
    return { status: "unreachable", fetched_at };
  }
}

/** Rastreadores de IA bloqueados por nombre para esta URL, más los valores de Content-Signal. */
function aiSignals(body: string, url: URL): string[] {
  const named = new Set<string>();
  for (const m of body.matchAll(/^\s*user-agent\s*:\s*([^#\r\n]+)/gim)) named.add(m[1]!.trim().toLowerCase());
  const robots = robotsParser(`${url.origin}/robots.txt`, body);
  const signals = AI_BOTS.filter((bot) => named.has(bot.toLowerCase()) && robots.isDisallowed(url.href, bot)).map(
    (bot) => `robots:${bot}`,
  );
  // Content Signals (p. ej. "Content-Signal: ai-train=no, search=yes").
  for (const m of body.matchAll(/^\s*content-signal\s*:\s*([^#\r\n]+)/gim)) {
    for (const part of m[1]!.split(",")) {
      const v = `content-signal:${part.trim().toLowerCase()}`;
      if (v !== "content-signal:" && !signals.includes(v)) signals.push(v);
    }
  }
  return signals;
}

export const crawlPermissionTool = defineTool({
  slug: "crawl-permission",
  mcpName: "check_crawl_permission",
  title: "Crawl permission check",
  description:
    "Checks whether URLs may be fetched by a given user agent according to the site's robots.txt, and reports crawl-delay and AI opt-out signals. Call it before fetching or scraping a page.",
  priceUsd: 0.0005,
  mcpGroup: "web",
  tags: ["robots.txt", "crawling", "scraping", "compliance-signals"],
  input: z.object({
    urls: z.array(z.url({ protocol: /^https?$/ })).min(1).max(50),
    user_agent: z.string().min(1).max(100).default("*").describe("Product token of your crawler, e.g. 'MyAgentBot'."),
  }),
  output: z.object({
    results: z.array(
      z.object({
        url: z.string(),
        allowed: z.boolean().nullable().describe("Null when robots.txt could not be fetched (server error or timeout)."),
        robots_url: z.string(),
        robots_status: z.enum(["ok", "missing", "unreachable"]).describe("'missing' means no robots.txt, so everything is allowed."),
        crawl_delay_seconds: z.number().nullable(),
        ai_opt_out_signals: z.array(z.string()).describe("AI crawlers the site blocks by name for this URL, and Content-Signal values."),
        robots_fetched_at: z.string().describe("When robots.txt was fetched (it is cached up to 24 hours)."),
        cached: z.boolean(),
      }),
    ),
  }),
  example: {
    input: { urls: ["https://example.com/private/page"], user_agent: "MyAgentBot" },
    output: {
      results: [
        {
          url: "https://example.com/private/page",
          allowed: false,
          robots_url: "https://example.com/robots.txt",
          robots_status: "ok",
          crawl_delay_seconds: null,
          ai_opt_out_signals: ["robots:GPTBot", "content-signal:ai-train=no"],
          robots_fetched_at: "2026-12-20T16:00:00.000Z",
          cached: false,
        },
      ],
    },
  },
  async run({ urls, user_agent }, ctx) {
    const parsed = urls.map((u) => new URL(u));
    for (const u of parsed) {
      if (isPrivateHost(u.hostname)) throw new ToolInputError(`Private or local host is not allowed: ${u.hostname}`);
    }
    const fetchAgent = `${ctx.env.SERVICE_NAME ?? "Agent Utils"} robots checker (+${ctx.env.PUBLIC_BASE_URL ?? ""})`;

    // Un robots.txt por origen, aunque vengan 50 URLs del mismo sitio.
    const origins = [...new Set(parsed.map((u) => u.origin))];
    const robotsByOrigin = new Map<string, { robots: Robots; cached: boolean }>();
    await mapLimit(origins, 6, async (origin) => {
      const { value, cached } = await kvCached<Robots>(
        ctx,
        `robots:${origin}`,
        (r) => (r.status === "unreachable" ? TTL_FAIL : TTL_OK),
        () => fetchRobots(`${origin}/robots.txt`, fetchAgent),
      );
      robotsByOrigin.set(origin, { robots: value ?? { status: "unreachable", fetched_at: new Date().toISOString() }, cached });
    });

    const results = parsed.map((u, i) => {
      const robotsUrl = `${u.origin}/robots.txt`;
      const { robots, cached } = robotsByOrigin.get(u.origin)!;
      const base = { url: urls[i]!, robots_url: robotsUrl, robots_status: robots.status, robots_fetched_at: robots.fetched_at, cached };
      if (robots.status === "missing") return { ...base, allowed: true, crawl_delay_seconds: null, ai_opt_out_signals: [] };
      if (robots.status === "unreachable") return { ...base, allowed: null, crawl_delay_seconds: null, ai_opt_out_signals: [] };
      const parser = robotsParser(robotsUrl, robots.body);
      return {
        ...base,
        allowed: parser.isAllowed(u.href, user_agent) ?? true,
        crawl_delay_seconds: parser.getCrawlDelay(user_agent) ?? null,
        ai_opt_out_signals: aiSignals(robots.body, u),
      };
    });
    return { results };
  },
});
