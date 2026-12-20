import { load } from "js-yaml";
import { z } from "zod";
import { defineTool, ToolInputError } from "../core/registry";
import { type Finding, lintOutput, lintResult, snippet } from "./shared";

/*
 * #9 Linter de seguridad para workflows de GitHub Actions (y acciones compuestas).
 *
 * La estructura (disparadores, permisos, pasos) sale del YAML parseado; las líneas salen del
 * texto, porque js-yaml no conserva posiciones. Reglas:
 *   GHA_SCRIPT_INJECTION       critical  ${{ github.event.issue.title }} y similares dentro de run: o script:
 *   GHA_PR_TARGET_CHECKOUT     critical  pull_request_target / workflow_run que hace checkout del código del PR
 *   GHA_UNPINNED_ACTION        high      uses: sin SHA de 40 caracteres (o imagen docker sin digest)
 *   GHA_WRITE_ALL_PERMISSIONS  high      permissions: write-all
 *   GHA_MISSING_PERMISSIONS    medium    sin permissions arriba ni en todos los jobs
 *   GHA_CHECKOUT_PERSISTS_CREDENTIALS low checkout sin persist-credentials: false
 */

type Step = { uses?: unknown; run?: unknown; with?: Record<string, unknown> };
type Job = { uses?: unknown; steps?: unknown; permissions?: unknown };
type Workflow = { on?: unknown; permissions?: unknown; jobs?: Record<string, Job>; runs?: { steps?: unknown } };

const UNTRUSTED =
  /github\.head_ref|github\.event\.(?:issue\.(?:title|body)|pull_request\.(?:title|body|head\.(?:ref|label|repo\.default_branch))|comment\.body|review\.body|review_comment\.body|discussion\.(?:title|body)|pages\.[\w*-]+\.page_name|commits\.[\w*-]+\.(?:message|author\.(?:email|name))|head_commit\.(?:message|author\.(?:email|name))|workflow_run\.(?:head_branch|head_commit\.(?:message|author\.(?:email|name))))/;
const EXPRESSION = /\$\{\{([^}]*)\}\}/g;
const USES_LINE = /^\s*(?:-\s+)?uses:\s*["']?([^"'\s#]+)/;
const PR_HEAD_REF = /github\.event\.pull_request\.head\.(?:sha|ref)|github\.head_ref|github\.event\.workflow_run\.head_(?:sha|branch)|refs\/pull\//;

function triggers(on: unknown): string[] {
  if (typeof on === "string") return [on];
  if (Array.isArray(on)) return on.filter((t): t is string => typeof t === "string");
  if (on && typeof on === "object") return Object.keys(on);
  return [];
}

const asSteps = (v: unknown): Step[] => (Array.isArray(v) ? v.filter((s): s is Step => !!s && typeof s === "object") : []);

/** Expresiones peligrosas dentro de bloques run: / script:, con su línea. */
function scanInjections(lines: string[]): Finding[] {
  const out: Finding[] = [];
  let blockKeyCol = -1; // columna de la llave run:/script: cuyo bloque estamos leyendo
  const check = (text: string, lineNo: number) => {
    for (const m of text.matchAll(EXPRESSION)) {
      const expr = m[1]!.trim();
      if (!UNTRUSTED.test(expr)) continue;
      out.push({
        rule_id: "GHA_SCRIPT_INJECTION",
        severity: "critical",
        line: lineNo,
        message: `Untrusted input '${expr}' is interpolated into a script; an attacker can inject shell or JavaScript code through it.`,
        snippet: snippet(lines[lineNo - 1]!),
        fix_suggestion: `Pass it through an environment variable (env: VALUE: \${{ ${expr} }}) and use "$VALUE" in the script.`,
      });
    }
  };
  lines.forEach((line, i) => {
    const indent = line.search(/\S/);
    if (blockKeyCol >= 0) {
      if (indent === -1 || indent > blockKeyCol) {
        check(line, i + 1);
        return;
      }
      blockKeyCol = -1;
    }
    const key = /^(\s*(?:-\s+)?)(run|script):(.*)$/.exec(line);
    if (!key) return;
    const rest = key[3]!.trim();
    if (/^[|>][-+0-9]*\s*(#.*)?$/.test(rest)) blockKeyCol = key[1]!.length;
    else check(rest, i + 1);
  });
  return out;
}

export const githubActionsTool = defineTool({
  slug: "github-actions-lint",
  mcpName: "lint_github_actions",
  title: "GitHub Actions security lint",
  description:
    "Static security lint for GitHub Actions workflow YAML: flags actions not pinned to a commit SHA, write-all or missing permissions, risky pull_request_target checkouts and script injection in run steps.",
  priceUsd: 0.002,
  mcpGroup: "dev",
  tags: ["github-actions", "ci", "security", "lint"],
  input: z.object({ yaml: z.string().min(1).max(60000).describe("Workflow file (.github/workflows/*.yml) or composite action.yml.") }),
  output: lintOutput,
  example: {
    input: { yaml: "on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n" },
    output: {
      passed: false,
      risk_score: 45,
      summary: { critical: 0, high: 1, medium: 1, low: 1 },
      findings: [
        {
          rule_id: "GHA_UNPINNED_ACTION",
          severity: "high",
          line: 6,
          message: "Action 'actions/checkout@v4' is not pinned to a 40-character commit SHA.",
          snippet: "- uses: actions/checkout@v4",
          fix_suggestion: "Pin to a full commit SHA and keep the version in a comment, e.g. 'uses: owner/action@<sha> # v4'.",
        },
        {
          rule_id: "GHA_MISSING_PERMISSIONS",
          severity: "medium",
          line: null,
          message: "No top-level permissions block; the default token may have broad write access.",
          snippet: null,
          fix_suggestion: "Add 'permissions: contents: read' at the top level and grant more per job only where needed.",
        },
        {
          rule_id: "GHA_CHECKOUT_PERSISTS_CREDENTIALS",
          severity: "low",
          line: 6,
          message: "actions/checkout leaves the GITHUB_TOKEN in .git/config, where later steps and uploaded artifacts can read it.",
          snippet: "- uses: actions/checkout@v4",
          fix_suggestion: "Add 'with: persist-credentials: false' unless a later step needs to push.",
        },
      ],
    },
  },
  async run({ yaml }) {
    let doc: Workflow;
    try {
      doc = load(yaml) as Workflow;
    } catch (err) {
      throw new ToolInputError(`Invalid YAML: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
    }
    if (!doc || typeof doc !== "object" || (!doc.jobs && !doc.runs)) {
      throw new ToolInputError("Not a GitHub Actions workflow (no 'jobs') or composite action (no 'runs').");
    }
    const lines = yaml.split(/\r?\n/);
    const findings: Finding[] = [];

    // Líneas de cada uses:, en orden de aparición (coincide con el orden de jobs y pasos del YAML).
    const usesLines: { line: number; ref: string }[] = [];
    lines.forEach((l, i) => {
      const m = USES_LINE.exec(l);
      if (m) usesLines.push({ line: i + 1, ref: m[1]! });
    });

    // 1) Acciones sin fijar.
    for (const { line, ref } of usesLines) {
      if (ref.startsWith("./")) continue; // acción local del mismo repositorio
      if (ref.startsWith("docker://")) {
        if (!/@sha256:[0-9a-f]{64}$/.test(ref)) {
          findings.push({
            rule_id: "GHA_UNPINNED_ACTION",
            severity: "high",
            line,
            message: `Docker image '${ref}' is not pinned to a sha256 digest.`,
            snippet: snippet(lines[line - 1]!),
            fix_suggestion: "Pin the image by digest: docker://image@sha256:<digest>.",
          });
        }
        continue;
      }
      const at = ref.lastIndexOf("@");
      if (at < 0 || !/^[0-9a-f]{40}$/.test(ref.slice(at + 1))) {
        findings.push({
          rule_id: "GHA_UNPINNED_ACTION",
          severity: "high",
          line,
          message: `Action '${ref}' is not pinned to a 40-character commit SHA.`,
          snippet: snippet(lines[line - 1]!),
          fix_suggestion: "Pin to a full commit SHA and keep the version in a comment, e.g. 'uses: owner/action@<sha> # v4'.",
        });
      }
    }

    // 2) Pasos con uses:, en el mismo orden que usesLines.
    const jobs = Object.values(doc.jobs ?? {}).filter((j): j is Job => !!j && typeof j === "object");
    const usesSteps: Step[] = [];
    for (const job of jobs) {
      if (typeof job.uses === "string") usesSteps.push({ uses: job.uses });
      for (const s of asSteps(job.steps)) if (typeof s.uses === "string") usesSteps.push(s);
    }
    for (const s of asSteps(doc.runs?.steps)) if (typeof s.uses === "string") usesSteps.push(s);
    const lineOfStep = (s: Step) => usesLines[usesSteps.indexOf(s)]?.line ?? null;

    const on = triggers(doc.on);
    const untrustedTrigger = on.find((t) => t === "pull_request_target" || t === "workflow_run");
    for (const s of usesSteps) {
      if (!/^actions\/checkout@/i.test(String(s.uses))) continue;
      const line = lineOfStep(s);
      const ref = String(s.with?.ref ?? "");
      if (untrustedTrigger && PR_HEAD_REF.test(ref)) {
        findings.push({
          rule_id: "GHA_PR_TARGET_CHECKOUT",
          severity: "critical",
          line,
          message: `Workflow triggered by ${untrustedTrigger} checks out untrusted pull request code (ref: ${ref}) while it has access to secrets and a write token.`,
          snippet: line ? snippet(lines[line - 1]!) : null,
          fix_suggestion: "Use the pull_request trigger for building PR code, or split into an unprivileged build and a privileged workflow that only consumes artifacts.",
        });
      }
      if (s.with?.["persist-credentials"] !== false && s.with?.["persist-credentials"] !== "false") {
        findings.push({
          rule_id: "GHA_CHECKOUT_PERSISTS_CREDENTIALS",
          severity: "low",
          line,
          message: "actions/checkout leaves the GITHUB_TOKEN in .git/config, where later steps and uploaded artifacts can read it.",
          snippet: line ? snippet(lines[line - 1]!) : null,
          fix_suggestion: "Add 'with: persist-credentials: false' unless a later step needs to push.",
        });
      }
    }

    // 3) Inyección en scripts.
    findings.push(...scanInjections(lines));

    // 4) Permisos (solo workflows; una acción compuesta no los declara).
    if (doc.jobs) {
      lines.forEach((l, i) => {
        if (/^\s*permissions:\s*["']?write-all["']?\s*(#.*)?$/.test(l)) {
          findings.push({
            rule_id: "GHA_WRITE_ALL_PERMISSIONS",
            severity: "high",
            line: i + 1,
            message: "permissions: write-all gives the token write access to every scope (contents, packages, actions…).",
            snippet: snippet(l),
            fix_suggestion: "List only the scopes the job needs, e.g. 'permissions: contents: read, pull-requests: write'.",
          });
        }
      });
      if (doc.permissions === undefined && jobs.some((j) => j.permissions === undefined)) {
        findings.push({
          rule_id: "GHA_MISSING_PERMISSIONS",
          severity: "medium",
          line: null,
          message: "No top-level permissions block; the default token may have broad write access.",
          snippet: null,
          fix_suggestion: "Add 'permissions: contents: read' at the top level and grant more per job only where needed.",
        });
      }
    }

    return lintResult(findings);
  },
});
