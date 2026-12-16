import { readdirSync, readFileSync } from 'node:fs';
import type { Limits } from '@mm/contracts';

/**
 * The skill document renderer (tasks T084; research R11). The document is the concatenation of the
 * hand-written section templates in `./templates/` (one Markdown file per section, `NN-name.md`, in
 * order), with `{{BASE_URL}}`, `{{SKILL_VERSION}}` and `{{limits.*}}` filled, behind a first line
 * `Skill-Version: <semver>`, followed by a "Full endpoint reference" generated from the app's OpenAPI
 * document. The templates reproduce `docs/contracts/skill.md`.
 *
 * The document only ever describes what this build serves (MVP review 2026-11-09, D1): a template
 * may start with `<!-- requires: METHOD /path -->` to be dropped whole, or wrap text in
 * `<!-- if: METHOD /path -->...<!-- else -->...<!-- endif -->`, and the renderer keeps or drops the
 * text according to whether that operation exists in the OpenAPI document it is given. With every
 * route built the output equals the contract; until then the fallbacks tell agents what is missing.
 */

const REQUIRES = /^<!--\s*requires:\s*([A-Z]+)\s+(\S+)\s*-->\n?/;
const IF_BLOCK =
  /<!--\s*if:\s*([A-Z]+)\s+(\S+)\s*-->([\s\S]*?)(?:<!--\s*else\s*-->([\s\S]*?))?<!--\s*endif\s*-->/g;

/** True when `doc` has the operation `METHOD /path` (method case-insensitive). */
export function hasOperation(doc: OpenApiDocument, method: string, path: string): boolean {
  return doc.paths?.[path]?.[method.toLowerCase()] !== undefined;
}

/** Every `METHOD /path` a set of templates makes conditional (for tests that render the full contract). */
export function referencedOperations(templates: readonly string[]): Array<[string, string]> {
  const seen = new Map<string, [string, string]>();
  for (const t of templates) {
    const head = REQUIRES.exec(t);
    if (head) seen.set(`${head[1]} ${head[2]}`, [head[1] as string, head[2] as string]);
    for (const m of t.matchAll(IF_BLOCK)) {
      seen.set(`${m[1]} ${m[2]}`, [m[1] as string, m[2] as string]);
    }
  }
  return [...seen.values()];
}

/**
 * Applies the conditional markers of one template against the OpenAPI document. Returns null when a
 * `requires:` header names an operation the document lacks (the section is left out).
 */
export function applyConditions(text: string, doc: OpenApiDocument): string | null {
  const head = REQUIRES.exec(text);
  let body = text;
  if (head) {
    if (!hasOperation(doc, head[1] as string, head[2] as string)) return null;
    body = text.slice(head[0].length);
  }
  body = body.replace(IF_BLOCK, (_m, method: string, path: string, yes: string, no?: string) =>
    hasOperation(doc, method, path) ? yes : (no ?? ''),
  );
  // Dropped blocks may leave runs of blank lines behind.
  return body.replace(/\n{3,}/g, '\n\n').trimEnd();
}

const TEMPLATE_DIR = new URL('./templates/', import.meta.url);

export interface OpenApiOperation {
  summary?: string;
  security?: Array<Record<string, string[]>>;
  [key: string]: unknown;
}

export interface OpenApiDocument {
  paths?: Record<string, Record<string, OpenApiOperation | undefined>>;
}

export interface SkillRenderInput {
  /** `PUBLIC_ORIGIN` plus `BASE_PATH`, no trailing slash. */
  baseUrl: string;
  skillVersion: string;
  limits: Limits;
  openapi: OpenApiDocument;
}

let cachedTemplates: string[] | null = null;

/** The section templates in file-name order (read once per process). */
export function loadTemplates(): string[] {
  cachedTemplates ??= readdirSync(TEMPLATE_DIR)
    .filter((name) => /^\d+-.*\.md$/.test(name))
    .sort()
    .map((name) => readFileSync(new URL(name, TEMPLATE_DIR), 'utf8').trimEnd());
  return cachedTemplates;
}

/** Replaces `{{BASE_URL}}`, `{{SKILL_VERSION}}` and `{{limits.<key>}}`; an unknown placeholder throws. */
export function fillTemplate(
  text: string,
  values: { baseUrl: string; skillVersion: string; limits: Limits },
): string {
  return text.replace(/\{\{\s*([A-Za-z_.]+)\s*\}\}/g, (_match, name: string) => {
    if (name === 'BASE_URL') return values.baseUrl;
    if (name === 'SKILL_VERSION') return values.skillVersion;
    if (name.startsWith('limits.')) {
      const value = (values.limits as Record<string, number | undefined>)[name.slice(7)];
      if (value === undefined) throw new Error(`skill template: no configured value for ${name}`);
      return String(value);
    }
    throw new Error(`skill template: unknown placeholder {{${name}}}`);
  });
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

/** What the reference says about the credential an operation needs. */
function scopeText(op: OpenApiOperation): string {
  if (Array.isArray(op.security) && op.security.length === 0) return 'no credential';
  const scopes = (op.security ?? []).flatMap((requirement) => requirement.bearerAuth ?? []);
  return scopes.length === 0 ? 'any valid credential' : `scope \`${scopes.join('`, `')}\``;
}

/**
 * The "Full endpoint reference": one line per operation of the generated OpenAPI document, in
 * document order: method, path, summary, required scope.
 */
export function renderEndpointReference(doc: OpenApiDocument, baseUrl: string): string {
  const lines: string[] = [];
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      lines.push(
        `- \`${method.toUpperCase()} ${path}\`: ${(op.summary ?? 'No summary').trim()} Needs: ${scopeText(op)}.`,
      );
    }
  }
  return [
    '## Full endpoint reference',
    '',
    `One line per operation, generated from \`GET ${baseUrl}/v1/openapi.json\`; see that document for every field. Every \`POST\`, \`PUT\` and \`PATCH\` also needs an \`Idempotency-Key\` header.`,
    '',
    ...lines,
  ].join('\n');
}

/** The whole document, ending with a single newline. */
export function renderSkill(input: SkillRenderInput): string {
  const values = {
    baseUrl: input.baseUrl,
    skillVersion: input.skillVersion,
    limits: input.limits,
  };
  const sections = loadTemplates()
    .map((t) => applyConditions(t, input.openapi))
    .filter((t): t is string => t !== null && t !== '')
    .map((t) => fillTemplate(t, values));
  return `${[
    `Skill-Version: ${input.skillVersion}`,
    ...sections,
    renderEndpointReference(input.openapi, input.baseUrl),
  ].join('\n\n')}\n`;
}
