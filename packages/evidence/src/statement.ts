import { z } from 'zod';

export const PAYLOAD_TYPE = 'application/vnd.in-toto+json';
export const STATEMENT_TYPE = 'https://in-toto.io/Statement/v1';

/**
 * Placeholder namespace (ADR-0011). `.invalid` can never resolve, so these v0 types cannot be
 * mistaken for a published format. Replace once the project owns a domain, before any release: signed type names are permanent.
 */
const PREDICATE_BASE = 'https://task-record.invalid/v0';
export const PREDICATE = {
  agreement: `${PREDICATE_BASE}/agreement`,
  delivery: `${PREDICATE_BASE}/delivery`,
  verdict: `${PREDICATE_BASE}/verdict`,
  outcome: `${PREDICATE_BASE}/outcome`,
} as const;

const digest = z.string().regex(/^[0-9a-f]{64}$/, 'must be a lowercase SHA-256 hex digest');
const text = z.string().min(1).max(2000);
const identifier = z.string().min(1).max(200);
const timestamp = z.iso.datetime();

const subject = z.strictObject({ name: identifier, digest: z.strictObject({ sha256: digest }) });
export type Subject = z.infer<typeof subject>;

const party = z.strictObject({ organization: identifier, agent: identifier, keyId: digest });
export type Party = z.infer<typeof party>;

const link = {
  taskId: z.uuid(),
  sequence: z.number().int().nonnegative(),
  /** SHA-256 of the previous statement's payload bytes. */
  previous: digest.nullable(),
  /** Set by the signer's own clock. It is a claim, not proof of time. */
  issuedAt: timestamp,
};

const criterion = z.strictObject({
  id: identifier,
  description: text,
  method: z.enum(['deterministic', 'external', 'human', 'model']),
  /** Hash of the exact rule, such as a JSON Schema file. */
  definition: digest,
});

const uniqueBy = <T>(items: T[], key: (item: T) => string) =>
  new Set(items.map(key)).size === items.length;

export const termsSchema = z.strictObject({
  title: identifier,
  requester: party,
  provider: party,
  inputs: z.array(subject).max(100),
  criteria: z
    .array(criterion)
    .min(1)
    .max(100)
    .refine((c) => uniqueBy(c, (x) => x.id), 'criterion ids must be unique'),
  verifiers: z.array(party).min(1).max(20),
  deadline: timestamp,
});
export type Terms = z.infer<typeof termsSchema>;

const criterionResult = z.strictObject({
  criterionId: identifier,
  result: z.enum(['pass', 'fail', 'inconclusive']),
  method: criterion.shape.method,
  tool: identifier,
  detail: text.optional(),
});
export type CriterionResult = z.infer<typeof criterionResult>;

const statement = <T extends string, P extends z.ZodType>(type: T, predicate: P) =>
  z.strictObject({
    _type: z.literal(STATEMENT_TYPE),
    subject: z.array(subject).min(1).max(100),
    predicateType: z.literal(type),
    predicate,
  });

export const statementSchema = z.discriminatedUnion('predicateType', [
  statement(PREDICATE.agreement, z.strictObject({ ...link, terms: termsSchema })),
  statement(PREDICATE.delivery, z.strictObject({ ...link, note: text.optional() })),
  statement(
    PREDICATE.verdict,
    z.strictObject({
      ...link,
      /** Hash of the delivery statement that was checked. */
      delivery: digest,
      results: z.array(criterionResult).min(1).max(100),
    }),
  ),
  statement(
    PREDICATE.outcome,
    z.strictObject({
      ...link,
      delivery: digest,
      decision: z.enum(['accepted', 'rejected']),
      reason: text.optional(),
    }),
  ),
]);
export type Statement = z.infer<typeof statementSchema>;
export type StatementOf<K extends keyof typeof PREDICATE> = Extract<
  Statement,
  { predicateType: (typeof PREDICATE)[K] }
>;
