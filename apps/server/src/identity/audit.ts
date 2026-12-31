import type { Principal } from '../platform/access.js';
import type { Tx } from '../platform/database.js';

/** Who made a change. `operator` is someone using the command line on the server. */
export type Actor = Principal | { kind: 'operator'; organizationId: string };

/** Records a change in the same transaction. Never put secrets or personal data in `details`. */
export async function audit(
  tx: Tx,
  actor: Actor,
  action: string,
  targetId: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  await tx
    .insertInto('identity.audit_event')
    .values({
      organization_id: actor.organizationId,
      actor_type: actor.kind,
      actor_id: actorId(actor),
      action,
      target_id: targetId,
      details: JSON.stringify(details),
    })
    .execute();
}

function actorId(actor: Actor): string | null {
  if (actor.kind === 'developer') return actor.developerId;
  return actor.kind === 'agent' ? actor.agentId : null;
}
