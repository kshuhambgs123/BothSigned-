import { TaskRecord, type Signer } from '@bothsigned/evidence';
import {
  Inject,
  Injectable,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { sql, type ExpressionBuilder } from 'kysely';
import type { Logger } from 'pino';
import { Repeater } from '../platform/repeater.js';
import type { Database, Db, Tx } from '../platform/database.js';
import { DATABASE, LOGGER } from '../platform/tokens.js';
import { extendLog, LOG_BATCH } from './merkle-log.js';
import {
  addStatement,
  loadBundle,
  lockRecord,
  type EvidenceRecord,
  type NewContent,
} from './record-log.js';
import { RETENTION_DAYS } from './tokens.js';
import { WitnessKeys } from './witness-keys.js';

const POLL_MS = 500;
const RETENTION_MS = 60_000;
const BATCH = 100;
const SKIP_MS = 300_000;

/** What BothSigned does as a witness: it keeps the log and signs what it observes. */
@Injectable()
export class EvidenceWorker implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly main: Repeater;
  private readonly cleaning: Repeater;

  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(WitnessKeys) private readonly keys: WitnessKeys,
    @Inject(RETENTION_DAYS) private readonly retentionDays: number,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {
    this.main = new Repeater(POLL_MS, () => this.tick(), logger, 'Witnessing');
    this.cleaning = new Repeater(RETENTION_MS, () => this.expire(), logger, 'Deleting contents');
  }

  onApplicationBootstrap(): void {
    this.main.start();
    if (this.retentionDays > 0) this.cleaning.start();
  }

  async beforeApplicationShutdown(): Promise<void> {
    await Promise.all([this.main.stop(), this.cleaning.stop()]);
  }

  private registered = false;
  /** Records that caused an error, and when to try them again. They must not block the others. */
  private readonly skipped = new Map<string, number>();
  private async tick(): Promise<boolean> {
    if (!this.registered) {
      await this.registerKeys();
      this.registered = true;
    }
    const observed = (await this.observeDeadlines()) + (await this.recordDeletions());
    const logged = await this.extendLog();
    return observed >= BATCH || logged === LOG_BATCH;
  }

  /** Publishes the keys. New agreements have to name the first one. */
  async registerKeys(): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      // Workers that start together take turns.
      await sql`select pg_advisory_xact_lock(7012028)`.execute(tx);
      const [current, ...others] = this.keys.signers;
      if (!current) throw new Error('EVIDENCE_KEYS is empty');
      await tx
        .updateTable('evidence.witness_key')
        .set({ current: false })
        .where('key_id', '!=', current.keyId)
        .where('current', '=', true)
        .execute();
      for (const signer of [current, ...others]) {
        await tx
          .insertInto('evidence.witness_key')
          .values({
            key_id: signer.keyId,
            public_jwk: JSON.stringify(signer.publicJwk),
            current: signer === current,
          })
          .onConflict((c) => c.column('key_id').doUpdateSet({ current: signer === current }))
          .execute();
      }
    });
  }

  async extendLog(): Promise<number> {
    const deployment = await this.db
      .selectFrom('identity.deployment')
      .select('public_url')
      .executeTakeFirst();
    // The address is saved with the first agent, and there are no records before that.
    return deployment ? extendLog(this.db, this.keys.signers, deployment.public_url) : 0;
  }

  /** Signs that nothing was delivered in time. This is not a judgment about who is to blame. */
  async observeDeadlines(): Promise<number> {
    const late = await this.db
      .selectFrom('evidence.record')
      .select('id')
      .where('agreed_at', 'is not', null)
      .where('delivery', 'is', null)
      .where('deadline_missed', '=', false)
      .where('deadline_at', '<=', sql<Date>`now()`)
      .where('witness_key_id', 'in', this.ownKeyIds)
      .where(sql<boolean>`id <> all (${this.toSkip()}::uuid[])`)
      .limit(BATCH)
      .execute();
    for (const { id } of late) {
      await this.observe(id, 'deadline-missed', async (tx, record) => {
        if (record.delivery || record.deadline_missed) return null;
        await tx
          .updateTable('evidence.record')
          .set({ deadline_missed: true })
          .where('id', '=', id)
          .execute();
        return [];
      });
    }
    return late.length;
  }

  /** Signs which contents were deleted. Until then, the deletion has already taken effect. */
  async recordDeletions(): Promise<number> {
    const open = await this.db
      .selectFrom('evidence.content as c')
      .innerJoin('evidence.record as r', 'r.id', 'c.record_id')
      .select('c.record_id')
      .distinct()
      .where('c.deleted_at', 'is not', null)
      .where('c.recorded_at', 'is', null)
      .where('r.witness_key_id', 'in', this.ownKeyIds)
      .where(sql<boolean>`r.id <> all (${this.toSkip()}::uuid[])`)
      .limit(BATCH)
      .execute();
    for (const { record_id: id } of open) {
      await this.observe(id, 'content-deleted', async (tx) => {
        const rows = await tx
          .updateTable('evidence.content')
          .set({ recorded_at: sql<Date>`now()` })
          .where('record_id', '=', id)
          .where('commitment', 'in', (e) =>
            e
              .selectFrom('evidence.content')
              .select('commitment')
              .where('record_id', '=', id)
              .where('deleted_at', 'is not', null)
              .where('recorded_at', 'is', null)
              .limit(50),
          )
          .returning('commitment')
          .execute();
        return rows.length > 0 ? rows.map((r) => r.commitment).sort() : null;
      });
    }
    return open.length;
  }

  /** Deletes the contents of records that nobody changed for the configured time. */
  async expire(): Promise<boolean> {
    const old = await this.db
      .selectFrom('evidence.record as r')
      .select('r.id')
      .where('r.updated_at', '<', this.retentionLimit)
      .where((e) =>
        e.exists(
          e
            .selectFrom('evidence.content as c')
            .select('c.commitment')
            .whereRef('c.record_id', '=', 'r.id')
            .where('c.deleted_at', 'is', null),
        ),
      )
      .where((e) => e.not(e.exists(activeHold(e))))
      .limit(BATCH)
      .execute();
    for (const { id } of old) {
      await this.db.transaction().execute(async (tx) => {
        await lockRecord(tx, id);
        // Looked up again under the lock: someone may have placed a hold or added something.
        const still = await tx
          .selectFrom('evidence.record as r')
          .select('r.id')
          .where('r.id', '=', id)
          .where('r.updated_at', '<', this.retentionLimit)
          .where((e) => e.not(e.exists(activeHold(e))))
          .executeTakeFirst();
        if (!still) return;
        await tx
          .updateTable('evidence.content')
          .set({ opening: null, data: null, deleted_at: sql<Date>`now()` })
          .where('record_id', '=', id)
          .where('deleted_at', 'is', null)
          .execute();
      });
    }
    return old.length === BATCH;
  }

  private toSkip(): string[] {
    for (const [id, until] of this.skipped) if (until <= Date.now()) this.skipped.delete(id);
    return [...this.skipped.keys()];
  }

  private get retentionLimit() {
    return sql<Date>`now() - ${this.retentionDays} * interval '1 day'`;
  }

  private get ownKeyIds(): string[] {
    return this.keys.signers.map((s) => s.keyId);
  }

  /** Adds an observation, unless `prepare` finds that there is nothing to record any more. */
  private async observe(
    id: string,
    observed: 'deadline-missed' | 'content-deleted',
    prepare: (tx: Tx, record: EvidenceRecord) => Promise<string[] | null>,
  ): Promise<void> {
    try {
      await this.db.transaction().execute(async (tx) => {
        const record = await lockRecord(tx, id);
        const signer = record && this.keys.find(record.witness_key_id);
        if (!signer) return;
        const contents = await prepare(tx, record);
        if (!contents) return;
        await signAndAdd(tx, record, signer, (next, now) =>
          next.observe(observed, contents, signer, now),
        );
      });
    } catch (err) {
      // For example a record that was damaged in the database.
      this.skipped.set(id, Date.now() + SKIP_MS);
      this.logger.error({ err, recordId: id, observed }, 'An observation could not be recorded');
    }
  }
}

const activeHold = (e: ExpressionBuilder<Database & { r: Database['evidence.record'] }, 'r'>) =>
  e
    .selectFrom('evidence.hold as h')
    .select('h.record_id')
    .whereRef('h.record_id', '=', 'r.id')
    .where('h.until', '>', sql<Date>`now()`);

/** Adds a statement that the witness signs itself. The caller must hold the lock. */
export async function signAndAdd(
  tx: Tx,
  record: EvidenceRecord,
  signer: Signer,
  sign: (record: TaskRecord, now: string) => Promise<unknown>,
  contents: readonly NewContent[] = [],
): Promise<void> {
  const next = TaskRecord.load(await loadBundle(tx, record.id));
  await sign(next, new Date().toISOString());
  await addStatement(tx, record, {
    envelope: next.latest,
    jwk: signer.publicJwk,
    contents,
    // Results can quote what was delivered, so they belong to the provider.
    organizationId: record.provider_organization_id,
  });
}
