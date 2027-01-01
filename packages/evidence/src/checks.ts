import { Validator } from '@cfworker/json-schema';
import { z } from 'zod';
import { sha256Hex } from './canonical.js';

/**
 * Checks that need no judgment. They are data, never code, so the agreement fixes them completely
 * and anyone who has the contents can repeat them.
 */
export const CHECK_MEDIA_TYPE = 'application/vnd.bothsigned.check+json';

const artifact = z.int().min(0).max(49).describe('Position in the delivery, starting with 0');
const limits = { min: z.number().optional(), max: z.number().optional() };
const limited = (v: { min?: number | undefined; max?: number | undefined }) =>
  (v.min !== undefined || v.max !== undefined) && (v.min ?? -Infinity) <= (v.max ?? Infinity);
const needsLimit = { error: 'needs min, max or both, with min not above max' };
const pointer = z
  .string()
  .max(500)
  .regex(/^(\/([^~/]|~[01])*)*$/, 'must be a JSON Pointer, such as /items');

/** The library ignores these, which could turn a failure into a pass. */
const UNSUPPORTED = new Set([
  '$dynamicRef',
  '$dynamicAnchor',
  '$recursiveRef',
  '$recursiveAnchor',
  '$vocabulary',
  '$id',
]);
/** Where a schema contains values instead of schemas. */
const PLAIN = new Set(['const', 'enum', 'default', 'examples']);
/** Where the keys are names chosen by the author instead of keywords. */
const NAMED = new Set([
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
  'dependentSchemas',
]);

const isPattern = (text: unknown) => {
  try {
    return typeof text === 'string' && new RegExp(text, 'u') instanceof RegExp;
  } catch {
    return false;
  }
};

/**
 * Only looks at the schema. Using it here would not be safe: a small schema can contain an endless
 * amount of work, and the API reads definitions from strangers.
 */
function schemaProblem(root: unknown, value = root, depth = 0, named = false): string | null {
  if (depth > 50) return 'is nested too deeply';
  if (typeof value !== 'object' || value === null) return null;
  for (const [key, child] of Object.entries(value) as [string, unknown][]) {
    if (!named && !Array.isArray(value)) {
      if (UNSUPPORTED.has(key)) return `uses ${key}, which is not supported`;
      if (key === '$ref') {
        const local = typeof child === 'string' && /^#(\/[A-Za-z0-9$._~-]+)*$/.test(child);
        const target = local ? follow(root, child.slice(1)) : undefined;
        if (typeof target !== 'boolean' && (typeof target !== 'object' || target === null)) {
          return 'may refer only to a part of itself, with a $ref such as #/$defs/name';
        }
      }
      const patterns =
        key === 'pattern' ? [child] : key === 'patternProperties' ? Object.keys(child ?? {}) : [];
      if (!patterns.every(isPattern)) return 'contains an invalid regular expression';
      if (key === '$schema' && child !== 'https://json-schema.org/draft/2020-12/schema') {
        return 'must use JSON Schema 2020-12';
      }
      if (PLAIN.has(key)) continue;
    }
    const problem = schemaProblem(root, child, depth + 1, !named && NAMED.has(key));
    if (problem) return problem;
  }
  return null;
}

export const checkSchema = z.discriminatedUnion('check', [
  z.strictObject({
    check: z.literal('json-schema'),
    artifact,
    schema: z.record(z.string(), z.unknown()).superRefine((value, context) => {
      const problem = schemaProblem(value);
      if (problem) context.addIssue({ code: 'custom', message: `The schema ${problem}` });
    }),
  }),
  z.strictObject({
    check: z.literal('content-hash'),
    artifact,
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  z
    .strictObject({
      check: z.literal('count'),
      artifact,
      of: z.enum(['bytes', 'lines', 'items']).describe('items: entries of a JSON array'),
      pointer: pointer.default('').describe('For items: where the array is'),
      ...limits,
    })
    .refine(limited, needsLimit),
  z
    .strictObject({
      check: z.literal('number'),
      artifact,
      pointer: pointer.describe('Where the number is in the JSON document'),
      ...limits,
    })
    .refine(limited, needsLimit),
]);
export type CheckDefinition = z.infer<typeof checkSchema>;

export const CHECK_VERSION = 1;
export const toolOf = (definition: CheckDefinition) =>
  `bothsigned/${definition.check}@${CHECK_VERSION}`;

export interface CheckResult {
  result: 'pass' | 'fail' | 'inconclusive';
  /** For people. May quote the artifact, so it belongs in a content and not in a statement. */
  detail: string;
}
const pass = (detail: string): CheckResult => ({ result: 'pass', detail });
const fail = (detail: string): CheckResult => ({ result: 'fail', detail });

/** Reads a definition from the exact bytes both sides agreed on. Throws if it is not valid. */
export const readCheck = (bytes: Uint8Array): CheckDefinition =>
  checkSchema.parse(JSON.parse(Buffer.from(bytes).toString('utf8')));

/**
 * Runs one check. `artifacts` are the delivered contents, `null` where the data is not available.
 * Time and memory are not limited here. For contents from strangers, run it where that is done.
 */
export function runCheck(
  definition: CheckDefinition,
  artifacts: readonly (Uint8Array | null)[],
): CheckResult {
  const bytes = artifacts[definition.artifact];
  if (bytes === undefined) return fail(`Artifact ${definition.artifact} was not delivered`);
  if (bytes === null) {
    return { result: 'inconclusive', detail: `Artifact ${definition.artifact} is not available` };
  }
  switch (definition.check) {
    case 'content-hash': {
      const actual = sha256Hex(bytes);
      return actual === definition.sha256 ? pass('Same hash') : fail(`The hash is ${actual}`);
    }
    case 'count': {
      if (definition.of === 'bytes') return within(bytes.byteLength, definition, 'bytes');
      if (definition.of === 'lines') return within(countLines(bytes), definition, 'lines');
      const list = find(bytes, definition.pointer);
      return Array.isArray(list)
        ? within(list.length, definition, 'items')
        : fail(`There is no array at "${definition.pointer}"`);
    }
    case 'number': {
      const value = find(bytes, definition.pointer);
      return typeof value === 'number' && Number.isFinite(value)
        ? within(value, definition, '')
        : fail(`There is no number at "${definition.pointer}"`);
    }
    case 'json-schema': {
      const json = parse(bytes);
      if (!json) return fail('The artifact is not valid JSON');
      const { valid, errors } = new Validator(definition.schema, '2020-12').validate(json.value);
      // The last error is the most specific one.
      const error = errors.at(-1);
      return valid
        ? pass('Matches the schema')
        : fail(`${error?.instanceLocation ?? '#'}: ${error?.error ?? 'does not match'}`);
    }
  }
}

function within(
  value: number,
  { min, max }: { min?: number | undefined; max?: number | undefined },
  unit: string,
): CheckResult {
  const ok = value >= (min ?? -Infinity) && value <= (max ?? Infinity);
  return (ok ? pass : fail)(`${value} ${unit}`.trim());
}

/** Lines of a text. A line break at the very end does not start another one. */
function countLines(bytes: Uint8Array): number {
  let count = 0;
  for (const byte of bytes) if (byte === 10) count++;
  return bytes.byteLength > 0 && bytes.at(-1) !== 10 ? count + 1 : count;
}

/** Objects get no prototype. Otherwise a schema that requires `toString` would always find one. */
function parse(bytes: Uint8Array): { value: unknown } | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const value: unknown = JSON.parse(text, (_key, item: unknown) =>
      typeof item === 'object' && item !== null && !Array.isArray(item)
        ? (Object.setPrototypeOf(item, null) as unknown)
        : item,
    );
    return { value };
  } catch {
    return null;
  }
}

const find = (bytes: Uint8Array, at: string) => follow(parse(bytes)?.value, at);

/** Follows a JSON Pointer (RFC 6901). */
function follow(root: unknown, at: string): unknown {
  let value = root;
  for (const part of at.split('/').slice(1)) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
    if (typeof value !== 'object' || value === null) return undefined;
    if (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key)) return undefined;
    value = Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
  }
  return value;
}
