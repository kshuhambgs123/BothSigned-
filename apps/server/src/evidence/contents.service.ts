import { matches, type Opening } from '@bothsigned/evidence';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { audit } from '../identity/audit.js';
import type { AgentPrincipal, DeveloperPrincipal, Principal } from '../platform/access.js';
import { withOrganization, type Db, type Tx } from '../platform/database.js';
import { DATABASE } from '../platform/tokens.js';
import { MAX_RECORD_BYTES, RecordError, scheduleChecks } from './record-log.js';
import { find } from './records.service.js';

/** The files and texts that statements refer to. Unlike statements, they can be deleted. */
@Injectable()
export class ContentsService {
  constructor(@Inject(DATABASE) private readonly db: Db) {}

  /** Stores the data of a content that was described in a statement. */
  upload(caller: AgentPrincipal, id: string, commitment: string, data: Buffer): Promise<void> {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const record = await find(tx, caller, id, { lock: true });
      const content = await findContent(tx, id, commitment);
      if (content.organization_id !== caller.organizationId) {
        throw new RecordError('forbidden', 'Only the organization that described it can upload it');
      }
      if (!matches(content.opening, data)) {
        throw new RecordError('invalid', 'The data does not match its size and hash');
      }
      if (content.has_data) return;
      const bytes = record.bytes + data.byteLength;
      if (bytes > MAX_RECORD_BYTES) throw new RecordError('too_large');
      await tx
        .updateTable('evidence.content')
        .set({ data })
        .where('record_id', '=', id)
        .where('commitment', '=', commitment)
        .execute();
      await tx
        .updateTable('evidence.record')
        .set({ bytes, updated_at: sql<Date>`now()` })
        .where('id', '=', id)
        .execute();
      // The checks may have been waiting for this.
      if (record.delivery && record.decision === null) await scheduleChecks(tx, record, true);
    });
  }

  read(caller: Principal, id: string, commitment: string): Promise<Buffer> {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      await find(tx, caller, id);
      await findContent(tx, id, commitment);
      const { data } = await tx
        .selectFrom('evidence.content')
        .select('data')
        .where('record_id', '=', id)
        .where('commitment', '=', commitment)
        .executeTakeFirstOrThrow();
      if (!data) throw new RecordError('not_found', 'The data of this content is not stored here');
      return data;
    });
  }

  /** Deletes what the commitment stands for, forever. The signatures stay valid. */
  delete(caller: DeveloperPrincipal, id: string, commitment: string): Promise<void> {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const record = await find(tx, caller, id, { lock: true });
      const content = await findContent(tx, id, commitment);
      if (content.organization_id !== caller.organizationId) {
        throw new RecordError('forbidden', 'Only the organization that added it can delete it');
      }
      const held = await tx
        .selectFrom('evidence.hold')
        .select('organization_id')
        .where('record_id', '=', id)
        .where('until', '>', sql<Date>`now()`)
        .executeTakeFirst();
      if (held) throw new RecordError('conflict', 'The record is on hold');
      // Otherwise one side could remove the criteria before the work is checked.
      const open = record.agreed_at && record.decision !== 'accepted';
      if (open && record.deadline_at > new Date()) {
        throw new RecordError(
          'conflict',
          'Possible once the work is accepted or the deadline over',
        );
      }
      await tx
        .updateTable('evidence.content')
        .set({ opening: null, data: null, deleted_at: sql<Date>`now()` })
        .where('record_id', '=', id)
        .where('commitment', '=', commitment)
        .execute();
      await audit(tx, caller, 'record.content_deleted', id, { commitment });
    });
  }

  /** Keeps everyone, including the retention period, from deleting contents for a while. */
  hold(caller: DeveloperPrincipal, id: string, until: Date) {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      // Takes turns with a deletion.
      await find(tx, caller, id, { lock: true });
      await tx
        .insertInto('evidence.hold')
        .values({ record_id: id, organization_id: caller.organizationId, until })
        .onConflict((c) => c.columns(['record_id', 'organization_id']).doUpdateSet({ until }))
        .execute();
      await audit(tx, caller, 'record.held', id, { until });
      return { until };
    });
  }

  release(caller: DeveloperPrincipal, id: string): Promise<void> {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      await find(tx, caller, id, { lock: true });
      const { numDeletedRows } = await tx
        .deleteFrom('evidence.hold')
        .where('record_id', '=', id)
        .where('organization_id', '=', caller.organizationId)
        .executeTakeFirst();
      if (numDeletedRows > 0n) await audit(tx, caller, 'record.released', id);
    });
  }
}

async function findContent(tx: Tx, recordId: string, commitment: string) {
  const row = await tx
    .selectFrom('evidence.content')
    .select([
      'organization_id',
      'opening',
      'deleted_at',
      sql<boolean>`data is not null`.as('has_data'),
    ])
    .where('record_id', '=', recordId)
    .where('commitment', '=', commitment)
    .executeTakeFirst();
  if (!row) throw new RecordError('not_found', 'This record has no such content');
  const opening: Opening | null = row.opening;
  if (!opening) throw new RecordError('not_found', 'This content was deleted');
  return { ...row, opening };
}
