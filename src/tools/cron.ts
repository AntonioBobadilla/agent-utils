import { CronExpressionParser } from "cron-parser";
import { z } from "zod";
import { defineTool, ToolInputError } from "../core/registry";
import { timezone, toLocalIso } from "./shared";

const input = z.object({
  expression: z
    .string()
    .min(1)
    .max(120)
    .describe("Cron expression with 5 or 6 fields, or a macro like @daily.")
    .refine((e) => !/\bH\b/.test(e), "The randomized 'H' token is not supported (results must be deterministic)."),
  timezone: timezone.default("UTC").describe("IANA time zone the schedule runs in."),
  count: z.number().int().min(1).max(50).default(5).describe("How many upcoming runs to return."),
  from: z.iso.datetime({ offset: true }).optional().describe("Start point (ISO 8601). Defaults to now."),
});

const output = z.object({
  expression: z.string(),
  timezone: z.string(),
  from_utc: z.string(),
  next_runs: z.array(z.object({ utc: z.string(), local: z.string() })),
});

export const cronTool = defineTool({
  slug: "cron",
  mcpName: "cron_next_runs",
  title: "Cron next runs",
  description:
    "Returns the next run times of a cron expression in a given IANA time zone, handling daylight saving time correctly. Use it to verify a schedule before writing it to config.",
  priceUsd: 0.0005,
  mcpGroup: "dev",
  tags: ["cron", "scheduling", "timezone", "devtools"],
  input,
  output,
  example: {
    input: { expression: "0 9 * * 1-5", timezone: "America/Mexico_City", count: 3, from: "2026-12-20T00:00:00Z" },
    output: {
      expression: "0 9 * * 1-5",
      timezone: "America/Mexico_City",
      from_utc: "2026-12-20T00:00:00.000Z",
      next_runs: [
        { utc: "2026-12-21T15:00:00.000Z", local: "2026-12-21T09:00:00-06:00" },
        { utc: "2026-12-22T15:00:00.000Z", local: "2026-12-22T09:00:00-06:00" },
        { utc: "2026-12-23T15:00:00.000Z", local: "2026-12-23T09:00:00-06:00" },
      ],
    },
  },
  async run({ expression, timezone: tz, count, from }) {
    const start = from ? new Date(from) : new Date();
    let parsed;
    try {
      parsed = CronExpressionParser.parse(expression, { tz, currentDate: start });
    } catch (err) {
      throw new ToolInputError(`Invalid cron expression: ${err instanceof Error ? err.message : String(err)}`);
    }
    const runs = parsed.take(count).map((d) => {
      const date = new Date(d.getTime());
      return { utc: date.toISOString(), local: toLocalIso(date, tz) };
    });
    return { expression, timezone: tz, from_utc: start.toISOString(), next_runs: runs };
  },
});
