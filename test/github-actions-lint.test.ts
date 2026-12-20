import { describe, expect, it } from "vitest";
import { runTool } from "../src/core/http";
import type { Env } from "../src/env";
import { githubActionsTool } from "../src/tools/github-actions-lint";

const env = {} as Env;
const noop = () => {};
const SHA = "11bd71901bbe5b1630ceea73d27597364c9af683";

type Out = { passed: boolean; risk_score: number; summary: Record<string, number>; findings: { rule_id: string; severity: string; line: number | null }[] };
const lint = async (yaml: string) => {
  const res = await runTool(githubActionsTool, { yaml }, env, noop);
  expect(res.status).toBe(200);
  return res.body as Out;
};
const rules = (o: Out) => o.findings.map((f) => `${f.rule_id}@${f.line}`);

describe("#9 linter de GitHub Actions", () => {
  it("coincide con el ejemplo del registro", async () => {
    const res = await runTool(githubActionsTool, githubActionsTool.example.input, env, noop);
    expect(res.body).toEqual(githubActionsTool.example.output);
  });

  it("un workflow bien hecho pasa sin hallazgos", async () => {
    const out = await lint(`on: pull_request
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@${SHA} # v4
        with:
          persist-credentials: false
      - uses: ./.github/actions/setup
      - run: npm test
`);
    expect(out).toMatchObject({ passed: true, risk_score: 0, findings: [] });
  });

  it("detecta inyección en run: de una línea y en bloques, y en github-script", async () => {
    const out = await lint(`on: issues
permissions: {}
jobs:
  triage:
    runs-on: ubuntu-latest
    steps:
      - run: echo "\${{ github.event.issue.title }}"
      - name: Bloque
        run: |
          echo "ok \${{ github.sha }}"
          echo "\${{ github.event.comment.body }}"
      - uses: actions/github-script@${SHA}
        with:
          script: |
            console.log("\${{ github.event.pull_request.head.ref }}")
      - run: echo "\${{ github.event.issue.number }}"
`);
    expect(rules(out).filter((r) => r.startsWith("GHA_SCRIPT_INJECTION"))).toEqual([
      "GHA_SCRIPT_INJECTION@7",
      "GHA_SCRIPT_INJECTION@11",
      "GHA_SCRIPT_INJECTION@15",
    ]);
    expect(out.passed).toBe(false);
  });

  it("detecta checkout del código del PR en pull_request_target, con la línea del paso", async () => {
    const out = await lint(`on:
  pull_request_target:
    types: [opened]
permissions: write-all
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@${SHA}
        with:
          ref: \${{ github.event.pull_request.head.sha }}
          persist-credentials: false
      - run: npm ci && npm test
`);
    expect(rules(out)).toEqual(["GHA_PR_TARGET_CHECKOUT@9", "GHA_WRITE_ALL_PERMISSIONS@4"]);
    expect(out.summary).toEqual({ critical: 1, high: 1, medium: 0, low: 0 });
    expect(out.risk_score).toBe(65);
  });

  it("revisa workflows reutilizables, imágenes docker y acciones compuestas", async () => {
    const wf = await lint(`on: push
permissions:
  contents: read
jobs:
  call:
    uses: org/repo/.github/workflows/ci.yml@main
  img:
    runs-on: ubuntu-latest
    steps:
      - uses: docker://alpine:3.20
      - uses: docker://alpine@sha256:${"a".repeat(64)}
`);
    expect(rules(wf)).toEqual(["GHA_UNPINNED_ACTION@6", "GHA_UNPINNED_ACTION@10"]);

    const composite = await lint(`name: setup
runs:
  using: composite
  steps:
    - uses: actions/setup-node@v4
    - run: echo \${{ github.head_ref }}
      shell: bash
`);
    expect(rules(composite)).toEqual(["GHA_SCRIPT_INJECTION@6", "GHA_UNPINNED_ACTION@5"]);
  });

  it("YAML inválido o que no es un workflow → 400", async () => {
    expect((await runTool(githubActionsTool, { yaml: "on: [push\njobs:" }, env, noop)).status).toBe(400);
    expect((await runTool(githubActionsTool, { yaml: "name: hola\n" }, env, noop)).status).toBe(400);
  });
});
