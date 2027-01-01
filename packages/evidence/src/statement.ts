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
  event: `${PREDICATE_BASE}/event`,
  delivery: `${PREDICATE_BASE}/delivery`,
  verdict: `${PREDICATE_BASE}/verdict`,
  outcome: `${PREDICATE_BASE}/outcome`,
  observation: `${PREDICATE_BASE}/observation`,
} as const;
export type StatementKind = keyof typeof PREDICATE;

const digest = z.string().regex(/^[0-9a-f]{64}$/, 'must be 64 lowercase hex characters');
/** Statements are permanent, so they have no room for free text. See `content.ts`. */
const commitment = digest.describe('The commitment to a content');
const identifier = z
  .string()
  .max(300)
  .regex(/^[\x21-\x7e]+$/, 'must be visible ASCII characters without spaces');
const slug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{0,59}$/, 'must be a short lowercase name, such as min-rows');
const timestamp = z.iso.datetime();

const party = z.strictObject({
  organization: identifier,
  /** The agent or the person that holds the key. */
  member: identifier,
  keyId: digest,
});
export type Party = z.infer<typeof party>;

const link = {
  taskId: z.uuid(),
  sequence: z.int().nonnegative(),
  /** SHA-256 of the previous statement's payload bytes. */
  previous: digest.nullable(),
  /** Set by the signer's own clock. It is a claim, not proof of time. */
  issuedAt: timestamp,
};

const method = z.enum(['deterministic', 'external', 'human', 'model']);
export type Method = z.infer<typeof method>;

const criterion = z.strictObject({
  id: slug,
  method,
  /** The exact rule. For built-in checks, a content as described in `checks.ts`. */
  definition: commitment,
  /** The key of the one verifier that decides this criterion. */
  verifier: digest,
});
export type Criterion = z.infer<typeof criterion>;

const uniqueBy = <T>(items: T[], key: (item: T) => string) =>
  new Set(items.map(key)).size === items.length;

export const termsSchema = z
  .strictObject({
    /** What is to be done, in words. */
    about: commitment,
    requester: party,
    provider: party,
    /** The BothSigned server that keeps the record, if one does. It can sign observations. */
    witness: party.optional(),
    inputs: z.array(commitment).max(100),
    criteria: z
      .array(criterion)
      .min(1)
      .max(50)
      .refine((c) => uniqueBy(c, (x) => x.id), 'criterion ids must be unique'),
    verifiers: z
      .array(party)
      .min(1)
      .max(20)
      .refine((v) => uniqueBy(v, (x) => x.keyId), 'each verifier needs its own key'),
    /** Without this, results by a model never count as passed on their own. */
    allowModelOnly: z.literal(true).optional(),
    deadline: timestamp,
  })
  .refine((t) => t.requester.keyId !== t.provider.keyId, {
    error: 'requester and provider must use different keys',
  })
  .refine((t) => t.criteria.every((c) => t.verifiers.some((v) => v.keyId === c.verifier)), {
    error: 'every criterion needs a verifier from the list',
  });
export type Terms = z.infer<typeof termsSchema>;

const criterionResult = z.strictObject({
  criterionId: slug,
  result: z.enum(['pass', 'fail', 'inconclusive']),
  method,
  /** The program or model that was used, and its version. */
  tool: identifier.max(100),
  detail: commitment.optional(),
});
export type CriterionResult = z.infer<typeof criterionResult>;

const contents = z.array(commitment).max(50);
const event = z.strictObject({
  ...link,
  /** Who did it. If the other side reports it, it counts only as claimed. */
  actor: z.enum(['requester', 'provider']),
  action: z
    .string()
    .max(100)
    .regex(/^[a-z0-9_]+(\.[a-z0-9_]+)*$/, 'must be a name such as files.read'),
  /** The permission the actor used. */
  grant: z.uuid().optional(),
  contents,
});
type EventPredicate = z.infer<typeof event>;
export type ReportedEvent = Pick<EventPredicate, 'actor' | 'action' | 'grant'> & {
  contents: readonly string[];
};

/** What the in-toto statement is about: the task itself, or the delivered artifacts. */
const aboutTask = z
  .array(z.strictObject({ name: identifier, digest: z.strictObject({ sha256: digest }) }))
  .length(1);
const aboutArtifacts = z
  .array(z.strictObject({ name: identifier, digest: z.strictObject({ saltedSha256: commitment }) }))
  .min(1)
  .max(50);
export type Artifacts = z.infer<typeof aboutArtifacts>;

const statement = <T extends string, S extends z.ZodType, P extends z.ZodType>(
  type: T,
  subject: S,
  predicate: P,
) =>
  z.strictObject({
    _type: z.literal(STATEMENT_TYPE),
    subject,
    predicateType: z.literal(type),
    predicate,
  });

export const statementSchema = z.discriminatedUnion('predicateType', [
  statement(PREDICATE.agreement, aboutTask, z.strictObject({ ...link, terms: termsSchema })),
  statement(PREDICATE.event, aboutTask, event),
  statement(
    PREDICATE.delivery,
    aboutArtifacts,
    z.strictObject({ ...link, note: commitment.optional() }),
  ),
  statement(
    PREDICATE.verdict,
    aboutArtifacts,
    z.strictObject({
      ...link,
      /** Hash of the delivery statement that was checked. */
      delivery: digest,
      results: z
        .array(criterionResult)
        .min(1)
        .max(50)
        .refine((r) => uniqueBy(r, (x) => x.criterionId), 'only one result for each criterion'),
    }),
  ),
  statement(
    PREDICATE.outcome,
    aboutArtifacts,
    z.strictObject({
      ...link,
      delivery: digest,
      decision: z.enum(['accepted', 'rejected']),
      reason: commitment.optional(),
    }),
  ),
  statement(
    PREDICATE.observation,
    aboutTask,
    z.strictObject({
      ...link,
      observed: z.enum(['deadline-missed', 'content-deleted']),
      contents,
    }),
  ),
]);
export type Statement = z.infer<typeof statementSchema>;
export type StatementOf<K extends StatementKind> = Extract<
  Statement,
  { predicateType: (typeof PREDICATE)[K] }
>;

const KINDS = new Map(
  Object.entries(PREDICATE).map(([kind, type]) => [type, kind as StatementKind]),
);
export const kindOf = (statement: Statement): StatementKind => {
  const kind = KINDS.get(statement.predicateType);
  if (!kind) throw new TypeError('Unknown statement type');
  return kind;
};

export const artifactsOf = (commitments: readonly string[]): Artifacts =>
  commitments.map((c, i) => ({ name: `artifact-${i}`, digest: { saltedSha256: c } }));

/** Every content a statement refers to. */
export function commitmentsIn(statement: Statement): string[] {
  switch (statement.predicateType) {
    case PREDICATE.agreement: {
      const { about, inputs, criteria } = statement.predicate.terms;
      return [about, ...inputs, ...criteria.map((c) => c.definition)];
    }
    case PREDICATE.event:
      return statement.predicate.contents;
    case PREDICATE.delivery: {
      const { note } = statement.predicate;
      return [...statement.subject.map((s) => s.digest.saltedSha256), ...(note ? [note] : [])];
    }
    case PREDICATE.verdict:
      return statement.predicate.results.flatMap((r) => r.detail ?? []);
    case PREDICATE.outcome:
      return statement.predicate.reason ? [statement.predicate.reason] : [];
    // Names contents of earlier statements that were deleted.
    case PREDICATE.observation:
      return [];
  }
}
