import { z } from 'zod';
import { canonicalBytes, decodeBase64, sha256Hex } from './canonical.js';
import { contentSchema, type Content } from './content.js';
import { countersignEnvelope, envelopeSchema, signEnvelope, type Envelope } from './dsse.js';
import { keyIdOf, publicJwkSchema, type PublicJwk, type Signer } from './keys.js';
import { logProofSchema } from './log.js';
import {
  artifactsOf,
  PAYLOAD_TYPE,
  PREDICATE,
  STATEMENT_TYPE,
  statementSchema,
  type Artifacts,
  type CriterionResult,
  type ReportedEvent,
  type Statement,
  type StatementOf,
  type Terms,
} from './statement.js';

export const bundleSchema = z.strictObject({
  format: z.literal('task-record-bundle'),
  version: z.literal(0),
  keys: z.array(publicJwkSchema).max(50),
  envelopes: z.array(envelopeSchema).min(1).max(1000),
  /** What the commitments in the statements stand for, as far as it is known. */
  contents: z.array(contentSchema).max(5_000),
  log: logProofSchema.optional(),
});
export type Bundle = z.infer<typeof bundleSchema>;

export interface ParsedEnvelope {
  envelope: Envelope;
  statement: Statement;
  digest: string;
}

/** Reads a statement, requiring the one canonical encoding so every parser sees the same content. */
export function parseEnvelope(envelope: Envelope): ParsedEnvelope {
  if (envelope.payloadType !== PAYLOAD_TYPE) throw new TypeError('Unexpected payload type');
  const bytes = decodeBase64(envelope.payload);
  const json: unknown = JSON.parse(bytes.toString('utf8'));
  if (!canonicalBytes(json).equals(bytes)) throw new TypeError('Payload is not canonical JSON');
  return { envelope, statement: statementSchema.parse(json), digest: sha256Hex(bytes) };
}

/** Builds a record locally. Signing keys stay with each party. */
export class TaskRecord {
  private readonly keys = new Map<string, PublicJwk>();
  private contents: Content[] = [];
  private constructor(private readonly entries: ParsedEnvelope[]) {}

  static async propose(
    taskId: string,
    terms: Terms,
    signer: Signer,
    issuedAt: string,
  ): Promise<TaskRecord> {
    const record = new TaskRecord([]);
    const statement: StatementOf<'agreement'> = {
      _type: STATEMENT_TYPE,
      subject: [{ name: `task:${taskId}`, digest: { sha256: sha256Hex(canonicalBytes(terms)) } }],
      predicateType: PREDICATE.agreement,
      predicate: { taskId, sequence: 0, previous: null, issuedAt, terms },
    };
    await record.append(statement, signer);
    return record;
  }

  /**
   * Continues a record received from someone else. This only reads it: check it with
   * `verifyBundle` before signing anything that builds on it.
   */
  static load(input: unknown): TaskRecord {
    const bundle = bundleSchema.parse(input);
    const record = new TaskRecord(bundle.envelopes.map(parseEnvelope));
    for (const jwk of bundle.keys) record.keys.set(keyIdOf(jwk), jwk);
    record.contents = bundle.contents;
    return record;
  }

  /** The other party signs identical bytes. Only possible before anything was delivered. */
  async countersign(signer: Signer): Promise<void> {
    const first = this.entries[0];
    const started = this.entries
      .slice(1)
      .some((e) => e.statement.predicateType !== PREDICATE.event);
    if (!first || started) throw new Error('Only a new agreement can be countersigned');
    this.entries[0] = {
      ...first,
      envelope: await countersignEnvelope(first.envelope, signer),
    };
    this.keys.set(signer.keyId, signer.publicJwk);
  }

  /** Something that happened during the work. */
  async event(reported: ReportedEvent, signer: Signer, issuedAt: string): Promise<string> {
    return this.append(
      {
        _type: STATEMENT_TYPE,
        subject: this.aboutTask(),
        predicateType: PREDICATE.event,
        predicate: { ...this.link(issuedAt), ...reported, contents: [...reported.contents] },
      },
      signer,
    );
  }

  /** `artifacts` are commitments, made with `prepareContent`. */
  async deliver(
    artifacts: readonly string[],
    signer: Signer,
    issuedAt: string,
    note?: string,
  ): Promise<string> {
    return this.append(
      {
        _type: STATEMENT_TYPE,
        subject: artifactsOf(artifacts),
        predicateType: PREDICATE.delivery,
        predicate: { ...this.link(issuedAt), ...(note === undefined ? {} : { note }) },
      },
      signer,
    );
  }

  async verdict(results: CriterionResult[], signer: Signer, issuedAt: string): Promise<string> {
    const delivery = this.latestDelivery();
    return this.append(
      {
        _type: STATEMENT_TYPE,
        subject: delivery.subject,
        predicateType: PREDICATE.verdict,
        predicate: { ...this.link(issuedAt), delivery: delivery.digest, results },
      },
      signer,
    );
  }

  /** `reason` is a commitment. */
  async outcome(
    decision: 'accepted' | 'rejected',
    signer: Signer,
    issuedAt: string,
    reason?: string,
  ): Promise<string> {
    const delivery = this.latestDelivery();
    return this.append(
      {
        _type: STATEMENT_TYPE,
        subject: delivery.subject,
        predicateType: PREDICATE.outcome,
        predicate: {
          ...this.link(issuedAt),
          delivery: delivery.digest,
          decision,
          ...(reason === undefined ? {} : { reason }),
        },
      },
      signer,
    );
  }

  /** For the witness named in the agreement. */
  async observe(
    observed: StatementOf<'observation'>['predicate']['observed'],
    contents: readonly string[],
    signer: Signer,
    issuedAt: string,
  ): Promise<string> {
    return this.append(
      {
        _type: STATEMENT_TYPE,
        subject: this.aboutTask(),
        predicateType: PREDICATE.observation,
        predicate: { ...this.link(issuedAt), observed, contents: [...contents] },
      },
      signer,
    );
  }

  /** Includes contents in the bundle, so that others can read what the statements refer to. */
  attach(...contents: Content[]): void {
    this.contents.push(...contents.map((c) => contentSchema.parse(c)));
  }

  /** Keep this hash separately: without a log, it is the only way to notice a shortened record. */
  get head(): string {
    return this.last().digest;
  }

  /** The newest statement, as it is sent to a server. */
  get latest(): Envelope {
    return structuredClone(this.last().envelope);
  }

  /** The agreement with its signatures. */
  get agreement(): Envelope {
    return structuredClone(this.first().envelope);
  }

  get terms(): Terms {
    const { statement } = this.first();
    if (statement.predicateType !== PREDICATE.agreement) {
      throw new Error('The record does not start with an agreement');
    }
    return structuredClone(statement.predicate.terms);
  }

  /** Returns a copy, so editing an export cannot change this record. */
  toBundle(): Bundle {
    return structuredClone({
      format: 'task-record-bundle' as const,
      version: 0 as const,
      keys: [...this.keys.values()],
      envelopes: this.entries.map((e) => e.envelope),
      contents: this.contents,
    });
  }

  private first(): ParsedEnvelope {
    const first = this.entries[0];
    if (!first) throw new Error('The record is empty');
    return first;
  }

  private last(): ParsedEnvelope {
    return this.entries.at(-1) ?? this.first();
  }

  private latestDelivery(): { digest: string; subject: Artifacts } {
    for (const { statement, digest } of this.entries.toReversed()) {
      if (statement.predicateType === PREDICATE.delivery) {
        return { digest, subject: statement.subject };
      }
    }
    throw new Error('Nothing has been delivered yet');
  }

  private aboutTask() {
    const { statement, digest } = this.first();
    return [{ name: `task:${statement.predicate.taskId}`, digest: { sha256: digest } }];
  }

  private link(issuedAt: string) {
    const last = this.last();
    return {
      taskId: last.statement.predicate.taskId,
      sequence: this.entries.length,
      previous: last.digest,
      issuedAt,
    };
  }

  private async append(statement: Statement, signer: Signer): Promise<string> {
    const payload = canonicalBytes(statementSchema.parse(statement));
    const entry = parseEnvelope(await signEnvelope(PAYLOAD_TYPE, payload, signer));
    this.entries.push(entry);
    this.keys.set(signer.keyId, signer.publicJwk);
    return entry.digest;
  }
}
