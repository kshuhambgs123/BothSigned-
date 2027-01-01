import {
  commitmentsIn,
  kindOf,
  parseEnvelope,
  PREDICATE,
  TaskRecord,
  verifyBundle,
  type Bundle,
  type Envelope,
  type Opening,
  type PublicJwk,
  type VerificationReport,
} from '@bothsigned/evidence';
import { HttpException, HttpStatus } from '@nestjs/common';
import { sql, type Selectable } from 'kysely';
import type { Database, Tx } from '../platform/database.js';

export type EvidenceRecord = Selectable<Database['evidence.record']>;

/** Statements by the parties and verifiers. Those of the witness are always accepted. */
export const MAX_STATEMENTS = 200;
/** Data that can be uploaded to one record. */
export const MAX_RECORD_BYTES = 5 * 1024 * 1024;
export const MAX_CONTENT_BYTES = 1024 * 1024;
/** How long built-in checks wait for the data of a delivery. */
const UPLOAD_SECONDS = 600;

const PROBLEMS = {
  not_found: [HttpStatus.NOT_FOUND, 'Record not found'],
  forbidden: [HttpStatus.FORBIDDEN, 'You may not do this'],
  invalid: [HttpStatus.BAD_REQUEST, 'The evidence is not valid'],
  conflict: [HttpStatus.CONFLICT, 'This is not possible now'],
  full: [HttpStatus.TOO_MANY_REQUESTS, 'Too many agreements are waiting. Try again later'],
  too_large: [HttpStatus.PAYLOAD_TOO_LARGE, 'The record is full'],
  unavailable: [HttpStatus.SERVICE_UNAVAILABLE, 'The witness is not ready. Is the worker running?'],
} as const;
export type RecordProblem = keyof typeof PROBLEMS;

export class RecordError extends HttpException {
  constructor(
    readonly problem: RecordProblem,
    message: string = PROBLEMS[problem][1],
  ) {
    super(message, PROBLEMS[problem][0]);
  }
}

/** A content as it arrives with a statement. */
export interface NewContent {
  commitment: string;
  opening: Opening;
  data: Buffer | undefined;
}

export const readRecord = (tx: Tx, id: string): Promise<EvidenceRecord | undefined> =>
  tx.selectFrom('evidence.record').selectAll().where('id', '=', id).executeTakeFirst();

/** Locks a record, so that statements are added one after another. */
export const lockRecord = (tx: Tx, id: string): Promise<EvidenceRecord | undefined> =>
  tx.selectFrom('evidence.record').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();

/** The record as a bundle, from the exact bytes that were stored. */
export async function loadBundle(
  tx: Tx,
  id: string,
  include: 'statements' | 'openings' | 'data' = 'statements',
): Promise<Bundle> {
  const statements = await tx
    .selectFrom('evidence.statement')
    .select(['sequence', 'payload'])
    .where('record_id', '=', id)
    .orderBy('sequence')
    .execute();
  const signatures = await tx
    .selectFrom('evidence.signature')
    .select(['sequence', 'key_id', 'public_jwk', 'value'])
    .where('record_id', '=', id)
    .orderBy('position')
    .execute();
  const contents =
    include === 'statements'
      ? []
      : await tx
          .selectFrom('evidence.content')
          .select('opening')
          .$if(include === 'data', (q) => q.select('data'))
          .where('record_id', '=', id)
          .where('deleted_at', 'is', null)
          .orderBy('created_at')
          .orderBy('commitment')
          .execute();
  return {
    format: 'task-record-bundle',
    version: 0,
    keys: [...new Map(signatures.map((s) => [s.key_id, s.public_jwk])).values()],
    envelopes: statements.map(({ sequence, payload }) => ({
      payloadType: 'application/vnd.in-toto+json',
      payload: payload.toString('base64'),
      signatures: signatures
        .filter((s) => s.sequence === sequence)
        .map((s) => ({ keyid: s.key_id, sig: s.value.toString('base64') })),
    })),
    contents: contents.flatMap(({ opening, data }) =>
      opening ? [{ ...opening, ...(data ? { data: data.toString('base64') } : {}) }] : [],
    ),
  };
}

export const verified = (report: VerificationReport): boolean =>
  report.integrity.ok && report.authenticity.ok;
const problemsOf = ({ integrity, authenticity }: VerificationReport) =>
  [...integrity.problems, ...authenticity.problems].join('. ');

/** Saves what the commitments of a statement stand for. Each needs one, now or earlier. */
async function addContents(
  tx: Tx,
  recordId: string,
  organizationId: string,
  needed: string[],
  contents: readonly NewContent[],
): Promise<void> {
  const unique = [...new Set(needed)];
  const known = new Set(
    unique.length === 0
      ? []
      : (
          await tx
            .selectFrom('evidence.content')
            .select('commitment')
            .where('record_id', '=', recordId)
            .where('commitment', 'in', unique)
            .execute()
        ).map((c) => c.commitment),
  );
  for (const { commitment } of contents) {
    if (!unique.includes(commitment)) {
      throw new RecordError('invalid', `The statement does not refer to content ${commitment}`);
    }
    if (known.has(commitment)) {
      throw new RecordError('invalid', `Content ${commitment} is already known, or given twice`);
    }
    known.add(commitment);
  }
  const missing = unique.find((c) => !known.has(c));
  if (missing) throw new RecordError('invalid', `Describe the content ${missing} as well`);
  if (contents.length === 0) return;
  await tx
    .insertInto('evidence.content')
    .values(
      contents.map(({ commitment, opening, data }) => ({
        record_id: recordId,
        commitment,
        organization_id: organizationId,
        opening: JSON.stringify(opening),
        data: data ?? null,
      })),
    )
    .execute();
}

const bytesOf = (contents: readonly NewContent[]) =>
  contents.reduce((sum, c) => sum + (c.data?.byteLength ?? 0), 0);

const addSignature = (
  tx: Tx,
  recordId: string,
  sequence: number,
  { keyid, sig }: Envelope['signatures'][number],
  jwk: PublicJwk,
) =>
  tx
    .insertInto('evidence.signature')
    .values({
      record_id: recordId,
      sequence,
      key_id: keyid,
      public_jwk: JSON.stringify(jwk),
      value: Buffer.from(sig, 'base64'),
    })
    .execute();

export interface NewStatement {
  envelope: Envelope;
  /** The key of the one signature. The caller has checked whose it is. */
  jwk: PublicJwk;
  contents: readonly NewContent[];
  /** Who adds the contents, and may delete them. */
  organizationId: string;
}

/** Saves a new agreement. The row of the record must already exist. */
export async function saveAgreement(
  tx: Tx,
  recordId: string,
  { envelope, jwk, contents, organizationId }: NewStatement,
): Promise<void> {
  const { statement, digest } = parseEnvelope(envelope);
  const [signature] = envelope.signatures;
  if (!signature) throw new RecordError('invalid');
  await tx
    .insertInto('evidence.statement')
    .values({
      record_id: recordId,
      sequence: 0,
      digest,
      kind: 'agreement',
      payload: Buffer.from(envelope.payload, 'base64'),
    })
    .execute();
  await addSignature(tx, recordId, 0, signature, jwk);
  await addContents(tx, recordId, organizationId, commitmentsIn(statement), contents);
}

/** Adds the second signature to the agreement. The caller must hold the lock. */
export async function addCountersignature(
  tx: Tx,
  record: EvidenceRecord,
  signature: Envelope['signatures'][number],
  jwk: PublicJwk,
): Promise<void> {
  const bundle = await loadBundle(tx, record.id);
  bundle.envelopes[0]?.signatures.push(signature);
  const report = verifyBundle({ ...bundle, keys: withKey(bundle.keys, jwk) });
  if (!verified(report) || report.agreement !== 'mutual') {
    throw new RecordError('invalid', `The evidence is not valid: ${problemsOf(report)}`);
  }
  await addSignature(tx, record.id, 0, signature, jwk);
  await tx
    .updateTable('evidence.record')
    .set({ agreed_at: sql<Date>`now()`, updated_at: sql<Date>`now()` })
    .where('id', '=', record.id)
    .execute();
}

const withKey = (keys: PublicJwk[], jwk: PublicJwk) => [
  ...keys.filter((k) => JSON.stringify(k) !== JSON.stringify(jwk)),
  jwk,
];

/**
 * The only way to add a statement after the agreement. The whole record is verified together with
 * it, by the same function as in the offline verifier. So nothing can be built on a record that was
 * damaged in the database. The caller must hold the lock.
 */
export async function addStatement(
  tx: Tx,
  record: EvidenceRecord,
  { envelope, jwk, contents, organizationId }: NewStatement,
): Promise<void> {
  const { statement, digest } = parseEnvelope(envelope);
  const kind = kindOf(statement);
  const { predicate } = statement;
  if (predicate.previous !== record.head) {
    throw new RecordError(
      'conflict',
      `Another statement came first. Read the record again and sign on top of ${record.head}`,
    );
  }
  if (kind !== 'event' && kind !== 'observation' && !record.agreed_at) {
    throw new RecordError('conflict', 'The provider has not signed the agreement yet');
  }
  // The limits are for the parties. The witness must always be able to do its work.
  const byWitness = envelope.signatures[0]?.keyid === record.witness_key_id;
  const bytes = record.bytes + (byWitness ? 0 : bytesOf(contents));
  if (!byWitness && (record.statements >= MAX_STATEMENTS || bytes > MAX_RECORD_BYTES)) {
    throw new RecordError('too_large');
  }

  const bundle = await loadBundle(tx, record.id);
  const report = verifyBundle({
    ...bundle,
    keys: withKey(bundle.keys, jwk),
    envelopes: [...bundle.envelopes, envelope],
  });
  if (!verified(report)) {
    throw new RecordError('invalid', `The evidence is not valid: ${problemsOf(report)}`);
  }

  const [signature] = envelope.signatures;
  if (!signature) throw new RecordError('invalid');
  await tx
    .insertInto('evidence.statement')
    .values({
      record_id: record.id,
      sequence: record.statements,
      digest,
      kind,
      payload: Buffer.from(envelope.payload, 'base64'),
    })
    .execute();
  await addSignature(tx, record.id, record.statements, signature, jwk);
  await addContents(tx, record.id, organizationId, commitmentsIn(statement), contents);

  const now = sql<Date>`now()`;
  await tx
    .updateTable('evidence.record')
    .set({
      head: digest,
      statements: record.statements + 1,
      ...(bytes === record.bytes ? {} : { bytes }),
      ...(kind === 'observation' ? {} : { updated_at: now }),
      ...(statement.predicateType === PREDICATE.delivery
        ? { delivery: digest, decision: null }
        : {}),
      ...(statement.predicateType === PREDICATE.outcome
        ? {
            decision: statement.predicate.decision,
            ...(statement.predicate.decision === 'accepted' ? { check_at: null } : {}),
          }
        : {}),
    })
    .where('id', '=', record.id)
    .execute();

  if (kind === 'delivery') await scheduleChecks(tx, record);
  if (kind === 'verdict') await markDone(tx, record, signature.keyid, report);
}

/** Remembers which verifiers have given all their results, so that the others can find their work. */
async function markDone(
  tx: Tx,
  record: EvidenceRecord,
  keyId: string,
  { correctness }: VerificationReport,
): Promise<void> {
  const { terms } = TaskRecord.load(await loadBundle(tx, record.id));
  const own = new Set(terms.criteria.filter((c) => c.verifier === keyId).map((c) => c.id));
  const open =
    correctness.status === 'unavailable' ||
    correctness.criteria.some((c) => own.has(c.id) && c.result === null);
  if (open) return;
  await tx
    .updateTable('evidence.verifier')
    .set({ done_for: record.delivery })
    .where('record_id', '=', record.id)
    .where('key_id', '=', keyId)
    .execute();
}

/**
 * Plans the built-in checks of the latest delivery, if the agreement has any: at once if all data
 * is there, otherwise after giving the provider some time to upload it.
 */
export async function scheduleChecks(
  tx: Tx,
  record: Pick<EvidenceRecord, 'id' | 'witness_key_id'>,
  onlyIfComplete = false,
): Promise<void> {
  const own = await tx
    .selectFrom('evidence.verifier')
    .select('key_id')
    .where('record_id', '=', record.id)
    .where('key_id', '=', record.witness_key_id)
    .executeTakeFirst();
  if (!own) return;
  const bundle = await loadBundle(tx, record.id);
  const delivery = bundle.envelopes
    .map((e) => parseEnvelope(e).statement)
    .findLast((s) => s.predicateType === PREDICATE.delivery);
  if (delivery?.predicateType !== PREDICATE.delivery) return;
  const artifacts = [...new Set(delivery.subject.map((s) => s.digest.saltedSha256))];
  const { missing } = await tx
    .selectFrom('evidence.content')
    .select(sql<number>`count(*) filter (where data is null)::int`.as('missing'))
    .where('record_id', '=', record.id)
    .where('commitment', 'in', artifacts)
    .executeTakeFirstOrThrow();
  if (missing > 0 && onlyIfComplete) return;
  await tx
    .updateTable('evidence.record')
    .set({
      check_attempts: 0,
      check_at: sql<Date>`now() + ${missing > 0 ? UPLOAD_SECONDS : 0} * interval '1 second'`,
    })
    .where('id', '=', record.id)
    .execute();
}
