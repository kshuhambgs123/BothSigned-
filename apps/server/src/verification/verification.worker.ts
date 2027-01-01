import {
  parseEnvelope,
  prepareContent,
  PREDICATE,
  readCheck,
  readContent,
  TaskRecord,
  toolOf,
  type Bundle,
  type Signer,
} from '@bothsigned/evidence';
import {
  Inject,
  Injectable,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { sql } from 'kysely';
import type { Logger } from 'pino';
import { signAndAdd } from '../evidence/evidence.worker.js';
import { loadBundle, lockRecord } from '../evidence/record-log.js';
import { WitnessKeys } from '../evidence/witness-keys.js';
import type { Db } from '../platform/database.js';
import { Repeater } from '../platform/repeater.js';
import { DATABASE, LOGGER } from '../platform/tokens.js';
import { runChecks, type CheckAnswer } from './check-runner.js';

const POLL_MS = 500;
const MAX_RUNNING = 4;
/** So that one organization with slow checks cannot hold up everyone else. */
const MAX_PER_ORGANIZATION = 2;
/** Longer than the checks can take. After a crash, another worker tries again after this time. */
const CLAIM_SECONDS = 60;
/** If even the process dies each time, the checks are given up as inconclusive. */
const MAX_ATTEMPTS = 3;

interface Claim {
  id: string;
  delivery: string | null;
  attempts: number;
  organizationId: string;
  signer: Signer;
}

/** Runs the built-in checks of agreements and signs the results as the witness. */
@Injectable()
export class VerificationWorker implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly repeater: Repeater;
  private readonly running = new Map<Promise<void>, string>();

  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(WitnessKeys) private readonly keys: WitnessKeys,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {
    this.repeater = new Repeater(
      POLL_MS,
      () => this.startChecks().then(() => false),
      logger,
      'Starting checks',
    );
  }

  onApplicationBootstrap(): void {
    this.repeater.start();
  }

  async beforeApplicationShutdown(): Promise<void> {
    await this.repeater.stop();
    await this.checksDone();
  }

  async checksDone(): Promise<void> {
    await Promise.all(this.running.keys());
  }

  /** Starts as many checks as allowed, without waiting for them. */
  async startChecks(): Promise<void> {
    while (this.running.size < MAX_RUNNING) {
      const claim = await this.claim();
      if (!claim) return;
      const run = this.check(claim)
        .catch((err: unknown) => {
          this.logger.error({ err, recordId: claim.id }, 'Checking a delivery failed');
        })
        .finally(() => this.running.delete(run));
      this.running.set(run, claim.organizationId);
    }
  }

  /** Reserves a delivery by moving the time of its checks into the future. */
  private async claim(): Promise<Claim | undefined> {
    const counts = new Map<string, number>();
    for (const id of this.running.values()) counts.set(id, (counts.get(id) ?? 0) + 1);
    const busy = [...counts].filter(([, n]) => n >= MAX_PER_ORGANIZATION).map(([id]) => id);
    const row = await this.db
      .updateTable('evidence.record')
      .set((e) => ({
        check_at: sql<Date>`now() + ${CLAIM_SECONDS} * interval '1 second'`,
        check_attempts: e('check_attempts', '+', 1),
      }))
      .where('id', '=', (e) =>
        e
          .selectFrom('evidence.record')
          .select('id')
          .where('check_at', '<=', sql<Date>`now()`)
          .where(
            'witness_key_id',
            'in',
            this.keys.signers.map((s) => s.keyId),
          )
          .$if(busy.length > 0, (q) => q.where('requester_organization_id', 'not in', busy))
          .orderBy('check_at')
          .limit(1)
          .forUpdate()
          .skipLocked(),
      )
      .returning([
        'id',
        'delivery',
        'check_attempts',
        'requester_organization_id',
        'witness_key_id',
      ])
      .executeTakeFirst();
    const signer = row && this.keys.find(row.witness_key_id);
    return signer
      ? {
          id: row.id,
          delivery: row.delivery,
          attempts: row.check_attempts,
          organizationId: row.requester_organization_id,
          signer,
        }
      : undefined;
  }

  private async check({ id, delivery, attempts, signer }: Claim): Promise<void> {
    const bundle = await this.db.transaction().execute((tx) => loadBundle(tx, id, 'data'));
    const { criteria, artifacts } = jobOf(bundle, signer.keyId);
    const answers =
      attempts > MAX_ATTEMPTS
        ? criteria.map(({ id: criterion }): CheckAnswer => {
            return { id: criterion, result: 'inconclusive', detail: 'The check failed repeatedly' };
          })
        : await runChecks({
            criteria: criteria.flatMap((c) =>
              c.definition ? [{ id: c.id, definition: c.definition }] : [],
            ),
            artifacts,
          });
    const results = criteria.map((c) => {
      const answer = answers.find((a) => a.id === c.id);
      const detail = prepareContent(
        Buffer.from(answer?.detail.toWellFormed().slice(0, 500) ?? 'The definition was deleted'),
        { name: `Result of ${c.id}`, mediaType: 'text/plain' },
      );
      return {
        id: c.id,
        tool: c.tool,
        result: answer?.result ?? ('inconclusive' as const),
        detail,
      };
    });
    await this.db.transaction().execute(async (tx) => {
      const record = await lockRecord(tx, id);
      // The record went on in the meantime. A new delivery is checked separately.
      if (!record?.check_at || record.delivery !== delivery || record.check_attempts !== attempts) {
        return;
      }
      await signAndAdd(
        tx,
        record,
        signer,
        (next, now) =>
          next.verdict(
            results.map((r) => ({
              criterionId: r.id,
              result: r.result,
              method: 'deterministic' as const,
              tool: r.tool,
              detail: r.detail.commitment,
            })),
            signer,
            now,
          ),
        results.map(({ detail }) => ({
          commitment: detail.commitment,
          opening: detail.opening,
          data: Buffer.from(detail.content.data ?? '', 'base64'),
        })),
      );
      await tx
        .updateTable('evidence.record')
        .set({ check_at: null, check_attempts: 0 })
        .where('id', '=', id)
        .execute();
    });
  }
}

/** The built-in checks that this key has to decide, and the latest delivery. */
function jobOf(bundle: Bundle, keyId: string) {
  const { contents } = bundle;
  const data = new Map(
    contents.map((content) => {
      const { commitment, data: bytes } = readContent(content);
      return [commitment, bytes ?? null] as const;
    }),
  );
  const delivery = bundle.envelopes
    .map((e) => parseEnvelope(e).statement)
    .findLast((s) => s.predicateType === PREDICATE.delivery);
  return {
    criteria: TaskRecord.load(bundle)
      .terms.criteria.filter((c) => c.verifier === keyId)
      .map(({ id, definition }) => {
        const bytes = data.get(definition) ?? null;
        return {
          id,
          definition: bytes,
          tool: bytes ? toolOf(readCheck(bytes)) : 'bothsigned/unknown',
        };
      }),
    artifacts:
      delivery?.predicateType === PREDICATE.delivery
        ? delivery.subject.map((s) => data.get(s.digest.saltedSha256) ?? null)
        : [],
  };
}
