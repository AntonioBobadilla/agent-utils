import * as chrono from "chrono-node";
import { z } from "zod";
import { defineTool } from "../core/registry";
import { offsetMinutes, timezone, toLocalIso, wallTimeToUtc } from "./shared";

/*
 * #2 Fechas en lenguaje natural (chrono-node). Sin datos externos.
 *
 * chrono interpreta el texto con el desfase de la zona en el instante de referencia. Eso falla
 * si la fecha resultante cae del otro lado de un cambio de horario, así que tomamos los
 * componentes de reloj (año, mes, día, hora…) y los convertimos nosotros con el desfase
 * vigente en esa fecha. Solo usamos el instante de chrono cuando el texto trae su propia zona
 * ("3pm EST") o es relativo ("in 2 hours").
 */

const resultSchema = z.object({
  text: z.string().describe("The part of the input that was recognized as a date."),
  start_utc: z.string(),
  start_local: z.string(),
  end_utc: z.string().nullable(),
  end_local: z.string().nullable(),
  certain: z.boolean().describe("False when parts of the date were implied, not stated."),
});

function toInstant(c: chrono.ParsedComponents, tz: string): Date {
  if (c.isCertain("timezoneOffset")) return c.date();
  return wallTimeToUtc(
    {
      year: c.get("year")!,
      month: c.get("month")!,
      day: c.get("day")!,
      hour: c.get("hour") ?? 0,
      minute: c.get("minute") ?? 0,
      second: c.get("second") ?? 0,
      millisecond: c.get("millisecond") ?? 0,
    },
    tz,
  );
}

/** La fecha es exacta solo si el texto dio año, mes, día y hora (o es relativa a ahora). */
function isCertain(c: chrono.ParsedComponents): boolean {
  if (c.isCertain("timezoneOffset") && c.isCertain("hour")) return true;
  return (["year", "month", "day", "hour"] as const).every((k) => c.isCertain(k));
}

export const naturalDateTool = defineTool({
  slug: "natural-date",
  mcpName: "parse_natural_date",
  title: "Natural language date parser",
  description:
    "Converts natural language date expressions in English or Spanish (e.g. 'next Tuesday at 3pm') into exact ISO 8601 timestamps in a given IANA time zone. Use it instead of computing dates yourself when scheduling or setting reminders.",
  priceUsd: 0.0005,
  mcpGroup: "web",
  tags: ["dates", "scheduling", "timezone", "nlp"],
  input: z.object({
    text: z.string().min(1).max(300),
    timezone: timezone.default("UTC").describe("IANA time zone the text refers to."),
    reference: z.iso.datetime({ offset: true }).optional().describe("Reference 'now'. Defaults to current time."),
    locale: z.enum(["en", "es"]).default("en"),
    forward_date: z.boolean().default(true).describe("Resolve ambiguous dates like 'Friday' to the future rather than the past."),
  }),
  output: z.object({
    reference_utc: z.string(),
    timezone: z.string(),
    results: z.array(resultSchema),
  }),
  example: {
    input: { text: "el próximo martes a las 3 pm", timezone: "America/Mexico_City", reference: "2026-12-20T10:00:00-06:00", locale: "es" },
    output: {
      reference_utc: "2026-12-20T16:00:00.000Z",
      timezone: "America/Mexico_City",
      results: [
        {
          text: "próximo martes a las 3 pm",
          start_utc: "2026-12-22T21:00:00.000Z",
          start_local: "2026-12-22T15:00:00-06:00",
          end_utc: null,
          end_local: null,
          certain: false,
        },
      ],
    },
  },
  async run({ text, timezone: tz, reference, locale, forward_date }) {
    const instant = reference ? new Date(reference) : new Date();
    const parser = locale === "es" ? chrono.es : chrono.en;
    const parsed = parser.parse(text, { instant, timezone: offsetMinutes(instant, tz) }, { forwardDate: forward_date });

    const results = parsed.map((r) => {
      const start = toInstant(r.start, tz);
      const end = r.end ? toInstant(r.end, tz) : null;
      return {
        text: r.text,
        start_utc: start.toISOString(),
        start_local: toLocalIso(start, tz),
        end_utc: end ? end.toISOString() : null,
        end_local: end ? toLocalIso(end, tz) : null,
        certain: isCertain(r.start) && (!r.end || isCertain(r.end)),
      };
    });
    return { reference_utc: instant.toISOString(), timezone: tz, results };
  },
});
