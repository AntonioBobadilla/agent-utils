import type { ToolDef } from "../core/registry";
import { cronTool } from "./cron";
import { hiddenUnicodeTool } from "./hidden-unicode";
import { llmModelsTool } from "./llm-models";
import { naturalDateTool } from "./natural-date";
import { crawlPermissionTool } from "./crawl-permission";
import { emailTool } from "./email";
import { eolTool } from "./eol";
import { packagesTool } from "./packages";
import { githubActionsTool } from "./github-actions-lint";
import { rlsTool } from "./postgres-rls-lint";

/** Las 10 herramientas, en el orden del documento del portafolio. */
export const TOOLS: ToolDef[] = [
  cronTool,
  naturalDateTool,
  crawlPermissionTool,
  packagesTool,
  llmModelsTool,
  emailTool,
  eolTool,
  hiddenUnicodeTool,
  githubActionsTool,
  rlsTool,
] as unknown as ToolDef[];

export function findTool(slug: string): ToolDef | undefined {
  return TOOLS.find((t) => t.slug === slug);
}
