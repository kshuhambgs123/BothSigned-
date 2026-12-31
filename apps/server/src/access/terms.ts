import { z } from 'zod';

/**
 * What a grant allows, and the comparison that stops delegated authority from growing.
 *
 * A resource is written `type:path`. In a grant, a path ending in `/` covers everything below it,
 * and `type:` covers everything of that type. There are no other wildcards, on purpose: each rule
 * here has to be simple enough to be checked by eye.
 */
const SEGMENT = '(?!\\.{1,2}(?:/|$))[A-Za-z0-9._~@:+=,-]+';
const PATH = `${SEGMENT}(?:/${SEGMENT})*`;
const TYPE = '[a-z][a-z0-9_-]{0,49}';
const RESOURCE = new RegExp(`^${TYPE}:${PATH}$`);
const PATTERN = new RegExp(`^${TYPE}:(?:${PATH}/?)?$`);
const HINT =
  'Use letters, digits and ._~@:+=,- in each part of the path, without "." or ".." parts';

export const MAX_DELEGATIONS = 5;
const MAX_DAYS = 366;

export const actionName = z
  .string()
  .regex(/^[a-z][a-z0-9_.:-]{0,99}$/, 'must be lower case, such as document.read');
export const resourceName = z.string().max(500).regex(RESOURCE, `must be like type:path. ${HINT}`);
const resourcePattern = z.string().max(500).regex(PATTERN, `must be like type:path. ${HINT}`);
export const inputName = z.string().regex(/^[a-z][a-z0-9_]{0,49}$/, 'must be like amount_cents');

const unique = <T>(values: T[]) => [...new Set(values)];
export const grantTerms = z.strictObject({
  actions: z.array(actionName).min(1).max(50).transform(unique),
  resources: z
    .array(resourcePattern)
    .min(1)
    .max(50)
    .transform(unique)
    .describe('type:path for one resource, type:path/ for all below it, type: for all of a type'),
  limits: z
    .record(inputName, z.int().min(0))
    .refine((v) => Object.keys(v).length <= 20, 'at most 20 limits')
    .default({})
    .describe('Highest value allowed in each single request. Not a running total'),
  maxDelegations: z
    .int()
    .min(0)
    .max(MAX_DELEGATIONS)
    .default(0)
    .describe('How many times in a row this may be passed on'),
  expiresAt: z.iso
    .datetime({ offset: true })
    .transform((v) => new Date(v))
    .refine((d) => d.getTime() > Date.now(), 'must be in the future')
    .refine((d) => d.getTime() < Date.now() + MAX_DAYS * 86_400_000, 'must be within a year'),
});

export interface Terms {
  actions: readonly string[];
  resources: readonly string[];
  limits: Readonly<Record<string, number>>;
  maxDelegations: number;
  expiresAt: Date;
}
export type Input = Readonly<Record<string, string | number | boolean>>;
export interface AccessRequest {
  action: string;
  resource: string;
  input: Input;
}

/** True if `pattern` covers `resource`, which may itself be a pattern. */
export function coversResource(pattern: string, resource: string): boolean {
  if (pattern === resource) return true;
  return (pattern.endsWith('/') || /^[^:]+:$/.test(pattern)) && resource.startsWith(pattern);
}

/** Every pattern that would cover this resource. Lets the database find grants by index. */
export function patternsFor(resource: string): string[] {
  const start = resource.indexOf(':') + 1;
  const result = [resource, resource.slice(0, start)];
  for (let i = resource.indexOf('/', start); i !== -1; i = resource.indexOf('/', i + 1)) {
    result.push(resource.slice(0, i + 1));
  }
  return result;
}

/** Why `child` may not be made from `parent`, or null if it is no broader in any respect. */
export function broaderThan(child: Terms, parent: Terms): string | null {
  const action = child.actions.find((a) => !parent.actions.includes(a));
  if (action !== undefined) return `action ${action}`;
  const resource = child.resources.find((r) => !parent.resources.some((p) => coversResource(p, r)));
  if (resource !== undefined) return `resource ${resource}`;
  for (const [name, most] of Object.entries(parent.limits)) {
    const own = Object.hasOwn(child.limits, name) ? child.limits[name] : undefined;
    if (own === undefined || own > most) return `limit ${name}`;
  }
  if (child.expiresAt > parent.expiresAt) return 'expiresAt';
  if (child.maxDelegations >= parent.maxDelegations) return 'maxDelegations';
  return null;
}

export type Refusal = 'not_covered' | 'limit' | 'expired';
/** Why these terms alone do not allow a request, or null if they do. */
export function refusal(terms: Terms, request: AccessRequest, now: Date): Refusal | null {
  if (terms.expiresAt <= now) return 'expired';
  if (!terms.actions.includes(request.action)) return 'not_covered';
  if (!terms.resources.some((p) => coversResource(p, request.resource))) return 'not_covered';
  for (const [name, most] of Object.entries(terms.limits)) {
    // A value that was not given cannot be shown to be within the limit.
    const value = Object.hasOwn(request.input, name) ? request.input[name] : undefined;
    if (typeof value !== 'number' || value < 0 || value > most) return 'limit';
  }
  return null;
}

export interface ChainLink {
  id: string;
  parentId: string | null;
  organizationId: string;
  revoked: boolean;
  /** Whether the agent holding it may act at all. */
  holderActive: boolean;
  terms: Terms;
}
export type ChainRefusal = Refusal | 'revoked' | 'holder_inactive' | 'broken_chain';

/**
 * Checks a whole chain, from the first grant to the one being used. Each link must be live, no
 * broader than the one before, and must itself allow the request. The last rule means that even a
 * mistake in the comparison could not give more than the first grant allows.
 */
export function chainRefusal(
  chain: readonly ChainLink[],
  request: AccessRequest,
  now: Date,
): ChainRefusal | null {
  if (chain.length === 0) return 'broken_chain';
  for (const [i, link] of chain.entries()) {
    const parent = chain[i - 1];
    if (link.parentId !== (parent?.id ?? null)) return 'broken_chain';
    if (parent && link.organizationId !== parent.organizationId) return 'broken_chain';
    if (link.revoked) return 'revoked';
    if (!link.holderActive) return 'holder_inactive';
    const reason = refusal(link.terms, request, now);
    if (reason) return reason;
    if (parent && broaderThan(link.terms, parent.terms)) return 'broken_chain';
  }
  return null;
}
