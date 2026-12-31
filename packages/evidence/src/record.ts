import { z } from 'zod';
import { canonicalBytes, decodeBase64, sha256Hex } from './canonical.js';
import { countersignEnvelope, envelopeSchema, signEnvelope, type Envelope } from './dsse.js';
import { publicJwkSchema, type PublicJwk, type Signer } from './keys.js';
import {
  PAYLOAD_TYPE,
  PREDICATE,
  STATEMENT_TYPE,
  statementSchema,
  type CriterionResult,
  type Statement,
  type StatementOf,
  type Subject,
  type Terms,
} from './statement.js';

export const bundleSchema = z.strictObject({
  format: z.literal('task-record-bundle'),
  version: z.literal(0),
  keys: z.array(publicJwkSchema).max(50),
  envelopes: z.array(envelopeSchema).min(1).max(1000),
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
  private constructor(private readonly entries: ParsedEnvelope[]) {}

  static async propose(taskId: string, terms: Terms, signer: Signer, issuedAt: string) {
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

  /** The other party signs identical bytes. Only possible before work is recorded. */
  async countersign(signer: Signer): Promise<void> {
    const first = this.entries[0];
    if (!first || this.entries.length !== 1) {
      throw new Error('Only a new agreement can be countersigned');
    }
    this.entries[0] = {
      ...first,
      envelope: await countersignEnvelope(first.envelope, signer),
    };
    this.keys.set(signer.keyId, signer.publicJwk);
  }

  async deliver(artifacts: Subject[], signer: Signer, issuedAt: string): Promise<string> {
    return this.append(
      {
        _type: STATEMENT_TYPE,
        subject: artifacts,
        predicateType: PREDICATE.delivery,
        predicate: this.link(issuedAt),
      },
      signer,
    );
  }

  async verdict(results: CriterionResult[], signer: Signer, issuedAt: string): Promise<string> {
    const delivery = this.latestDelivery();
    return this.append(
      {
        _type: STATEMENT_TYPE,
        subject: delivery.statement.subject,
        predicateType: PREDICATE.verdict,
        predicate: { ...this.link(issuedAt), delivery: delivery.digest, results },
      },
      signer,
    );
  }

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
        subject: delivery.statement.subject,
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

  /** Keep this hash separately: it is the only way to notice records removed from the end. */
  get head(): string {
    return this.last().digest;
  }

  /** Returns a copy, so editing an export cannot change this record. */
  toBundle(): Bundle {
    return structuredClone({
      format: 'task-record-bundle' as const,
      version: 0 as const,
      keys: [...this.keys.values()],
      envelopes: this.entries.map((e) => e.envelope),
    });
  }

  private last(): ParsedEnvelope {
    const last = this.entries.at(-1);
    if (!last) throw new Error('The record is empty');
    return last;
  }

  private latestDelivery(): ParsedEnvelope {
    const found = this.entries.findLast((e) => e.statement.predicateType === PREDICATE.delivery);
    if (!found) throw new Error('Nothing has been delivered yet');
    return found;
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
