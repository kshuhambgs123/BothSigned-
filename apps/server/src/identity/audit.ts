import type { DeveloperPrincipal } from '../platform/access.js';
import type { Tx } from '../platform/database.js';

/** Who made a change. `operator` is someone using the command line on the server. */
export type Actor = DeveloperPrincipal | { kind: 'operator'; organizationId: string };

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
      actor_id: actor.kind === 'developer' ? actor.developerId : null,
      action,
      target_id: targetId,
      details: JSON.stringify(details),
    })
    .execute();
}
