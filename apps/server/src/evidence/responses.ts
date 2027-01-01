import { bundleSchema, publicJwkSchema } from '@bothsigned/evidence';
import { z } from 'zod';

const time = z.iso.datetime();
const hash = z.string();
const check = z.strictObject({ ok: z.boolean(), problems: z.array(z.string()) });
const kind = z.enum(['agreement', 'event', 'delivery', 'verdict', 'outcome', 'observation']);

export const party = z.strictObject({
  organization: z.string(),
  member: z.string(),
  keyId: hash,
});
export const witness = party.extend({
  publicKey: publicJwkSchema,
  earlierKeys: z
    .array(z.strictObject({ keyId: hash, publicKey: publicJwkSchema }))
    .describe('Keys that older records name'),
});
export const reviewerKey = z.strictObject({
  party: party.describe('How agreements name this person'),
  created_at: time,
  revoked_at: time.nullable(),
});

export const summary = z.strictObject({
  id: z.uuid(),
  requester: z.string(),
  provider: z.string(),
  status: z.enum(['proposed', 'expired', 'agreed', 'delivered', 'accepted', 'rejected']),
  head: hash.describe('The hash of the latest statement. The next one has to name it'),
  statements: z.int(),
  deadline_at: time,
  created_at: time,
  updated_at: time,
});
const method = z.enum(['deterministic', 'external', 'human', 'model']);
/** The answers of the verifier. They are separate on purpose: none of them implies another. */
const report = z.strictObject({
  taskId: z.uuid().nullable(),
  head: hash.nullable(),
  integrity: check.describe('Is every statement present, in order and unchanged?'),
  completeness: z.enum(['matches-expected-head', 'not-checked', 'mismatch']),
  authenticity: check.describe('Did a permitted party sign each statement?'),
  keyTrust: z
    .strictObject({
      status: z.enum(['trusted', 'vouched', 'untrusted']),
      untrustedParties: z.array(z.string()),
    })
    .describe('As seen by someone who trusts only this server'),
  authority: z.literal('not-evaluated'),
  agreement: z.enum(['mutual', 'unilateral', 'none']),
  log: z.strictObject({
    status: z.enum(['included', 'incomplete', 'none', 'invalid']),
    size: z.int().nullable(),
    checkpointAt: time.nullable(),
  }),
  contents: z.strictObject({ referenced: z.int(), described: z.int(), withData: z.int() }),
  statements: z.array(
    z.strictObject({
      sequence: z.int(),
      kind,
      signedBy: z.array(z.string()),
      issuedAt: time,
      assurance: z.enum(['CLAIMED', 'SIGNED', 'VERIFIED', 'EXTERNALLY_ATTESTED']),
    }),
  ),
  deadline: z.enum(['missed', 'not-reported-missed']),
  correctness: z
    .union([
      z.strictObject({ status: z.literal('unavailable') }),
      z.strictObject({
        status: z.enum(['not-checked', 'incomplete', 'passed', 'failed', 'inconclusive']),
        criteria: z.array(
          z.strictObject({
            id: z.string(),
            result: z.enum(['pass', 'fail', 'inconclusive']).nullable(),
            method,
            verifier: z.string(),
            independent: z.boolean(),
          }),
        ),
        independent: z.boolean(),
        usesModel: z.boolean(),
      }),
    ])
    .describe('What the agreed verifiers concluded'),
  outcome: z.enum(['accepted', 'rejected', 'none']),
});
export const record = summary.extend({ report });
export const bundle = bundleSchema;
export const history = z.strictObject({
  items: z.array(
    z.strictObject({
      sequence: z.int(),
      kind,
      digest: hash,
      statement: z.record(z.string(), z.unknown()).describe('The in-toto statement'),
      received_at: time,
      signatures: z.array(
        z.strictObject({
          key_id: hash,
          received_at: time,
          log_index: z.int().nullable().describe('Null until the signature is in the log'),
        }),
      ),
    }),
  ),
});
