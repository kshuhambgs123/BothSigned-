import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'kysely';
import { agentUri, parseAgentUri } from '../identity/agent-uri.js';
import { audit } from '../identity/audit.js';
import { PUBLIC_URL } from '../identity/tokens.js';
import type { AgentPrincipal, DeveloperPrincipal, Principal } from '../platform/access.js';
import { withOrganization, type Db, type Tx } from '../platform/database.js';
import { DATABASE } from '../platform/tokens.js';
import type { PageQuery } from '../platform/validation.js';
import { broaderThan, type Terms } from './terms.js';

/** Stops an agent from filling another organization's database with delegated grants. */
const MAX_LIVE_PER_ROOT = 1_000;

const GRANT = [
  'id',
  'organization_id',
  'parent_id',
  'path',
  'holder_organization_id',
  'holder_agent_id',
  'actions',
  'resources',
  'limits',
  'delegations_left',
  'expires_at',
  'issued_by_type',
  'issued_by_id',
  'created_at',
  'revoked_at',
  'revocation_reason',
] as const;

@Injectable()
export class GrantsService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(PUBLIC_URL) private readonly publicUrl: string,
  ) {}

  /** Gives an agent, of any organization, rights over the caller's own resources. */
  issue(caller: DeveloperPrincipal, holder: string, terms: Terms) {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const agent = await this.findHolder(tx, holder);
      const row = await insert(tx, caller, caller.organizationId, null, agent, terms);
      await audit(tx, caller, 'grant.issued', row.id, { holder });
      return this.present(row);
    });
  }

  /** Passes on part of a grant. `authority` is the organization whose resources they are. */
  delegate(caller: AgentPrincipal, authority: string, id: string, holder: string, terms: Terms) {
    return withOrganization(this.db, authority, async (tx) => {
      const seen = await find(tx, authority, id);
      if (seen.holder_agent_id !== caller.agentId) throw notFound();
      await lockRoot(tx, seen);
      // Read again, because it may have been revoked while waiting for the lock.
      const parent = await find(tx, authority, id);
      if (parent.revoked_at || parent.expires_at <= new Date()) {
        throw new ConflictException('This grant is no longer valid');
      }
      const excess = broaderThan(terms, termsOf(parent));
      if (excess !== null) {
        throw new ForbiddenException(`You cannot pass on more than you have: ${excess}`);
      }
      const { status } = await tx
        .selectFrom('identity.organization')
        .select('status')
        .executeTakeFirstOrThrow();
      if (status !== 'active') throw new ConflictException('The organization is suspended');
      const { live } = await tx
        .selectFrom('access.permission_grant')
        .select(sql<number>`count(*)::int`.as('live'))
        .where('organization_id', '=', authority)
        .where(sql<boolean>`path @> ${[rootOf(parent)]}::uuid[]`)
        .where('revoked_at', 'is', null)
        .where('expires_at', '>', new Date())
        .executeTakeFirstOrThrow();
      if (live >= MAX_LIVE_PER_ROOT) {
        throw new ConflictException('Too many grants were already made from the first one');
      }
      const agent = await this.findHolder(tx, holder);
      const row = await insert(tx, caller, authority, parent, agent, terms);
      // Recorded for the organization whose resources these are.
      await audit(tx, { ...caller, organizationId: authority }, 'grant.delegated', row.id, {
        holder,
        parent: parent.id,
      });
      return this.present(row);
    });
  }

  /** Ends a grant and everything made from it, permanently and at once. */
  revoke(caller: Principal, authority: string, id: string, reason: string): Promise<void> {
    return withOrganization(this.db, authority, async (tx) => {
      const grant = await find(tx, authority, id);
      if (caller.kind === 'agent') await requirePartOf(tx, grant, caller);
      // Taking turns with delegation, so no new grant can slip in below this one.
      await lockRoot(tx, grant);
      const now = new Date();
      const live = tx
        .updateTable('access.permission_grant')
        .where('organization_id', '=', authority)
        .where('revoked_at', 'is', null);
      const own = await live
        .set({ revoked_at: now, revocation_reason: reason })
        .where('id', '=', id)
        .executeTakeFirst();
      if (own.numUpdatedRows === 0n) throw new ConflictException('This grant is already revoked');
      const below = await live
        .set({ revoked_at: now, revocation_reason: 'A grant it was made from was revoked' })
        .where(sql<boolean>`path @> ${[id]}::uuid[]`)
        .executeTakeFirst();
      await audit(tx, { ...caller, organizationId: authority }, 'grant.revoked', id, {
        alsoRevoked: Number(below.numUpdatedRows),
      });
    });
  }

  get(caller: Principal, authority: string, id: string) {
    return withOrganization(this.db, authority, async (tx) => {
      const grant = await find(tx, authority, id);
      if (caller.kind === 'agent') await requirePartOf(tx, grant, caller);
      return this.present(grant);
    });
  }

  /** Grants over the caller's own resources, newest first. */
  async list(
    caller: DeveloperPrincipal,
    page: PageQuery & { holder?: string | undefined; live?: boolean | undefined },
  ) {
    const holder = page.holder === undefined ? null : parseAgentUri(this.publicUrl, page.holder);
    if (page.holder !== undefined && !holder) throw new BadRequestException('Unknown holder');
    const rows = await withOrganization(this.db, caller.organizationId, (tx) =>
      tx
        .selectFrom('access.permission_grant')
        .select(GRANT)
        .where('organization_id', '=', caller.organizationId)
        .$if(holder !== null, (q) => q.where('holder_agent_id', '=', holder?.agentId ?? ''))
        .$if(page.live === true, (q) =>
          q.where('revoked_at', 'is', null).where('expires_at', '>', new Date()),
        )
        .$if(page.after !== undefined, (q) => q.where('id', '<', page.after ?? ''))
        .orderBy('id', 'desc')
        .limit(page.limit)
        .execute(),
    );
    return rows.map((r) => this.present(r));
  }

  /** What an agent holds, from any organization, newest first. */
  async listHeld(caller: AgentPrincipal, page: PageQuery) {
    const rows = await withOrganization(this.db, caller.organizationId, (tx) =>
      tx
        .selectFrom('access.permission_grant')
        .select(GRANT)
        .where('holder_agent_id', '=', caller.agentId)
        .where('revoked_at', 'is', null)
        .where('expires_at', '>', new Date())
        .$if(page.after !== undefined, (q) => q.where('id', '<', page.after ?? ''))
        .orderBy('id', 'desc')
        .limit(page.limit)
        .execute(),
    );
    return rows.map((r) => this.present(r));
  }

  /** Whether the agent holds this grant now, and it allows the action. */
  async allows(caller: AgentPrincipal, id: string, action: string): Promise<boolean> {
    const grant = await withOrganization(this.db, caller.organizationId, (tx) =>
      tx
        .selectFrom('access.permission_grant')
        .select('actions')
        .where('id', '=', id)
        .where('holder_agent_id', '=', caller.agentId)
        // Revoking a grant also revokes everything made from it.
        .where('revoked_at', 'is', null)
        .where('expires_at', '>', new Date())
        .executeTakeFirst(),
    );
    return grant?.actions.includes(action) ?? false;
  }

  private async findHolder(tx: Tx, uri: string) {
    const parsed = parseAgentUri(this.publicUrl, uri);
    const agent =
      parsed &&
      (await tx
        .selectFrom('identity.public_agent')
        .select(['agent_id', 'organization_id'])
        .where('agent_id', '=', parsed.agentId)
        .where('organization_id', '=', parsed.organizationId)
        .executeTakeFirst());
    if (!agent) throw new BadRequestException('holder is not the ID of an active agent here');
    return agent;
  }

  private present(row: GrantRow) {
    return {
      id: row.id,
      organization_id: row.organization_id,
      parent_id: row.parent_id,
      holder: agentUri(this.publicUrl, row.holder_organization_id, row.holder_agent_id),
      actions: row.actions,
      resources: row.resources,
      limits: row.limits,
      max_delegations: row.delegations_left,
      expires_at: row.expires_at,
      issued_by: { type: row.issued_by_type, id: row.issued_by_id },
      status: statusOf(row),
      created_at: row.created_at,
      revoked_at: row.revoked_at,
      revocation_reason: row.revocation_reason,
    };
  }
}

const notFound = () => new NotFoundException('Grant not found');

/** The organization is always named, because rows that others granted are visible here too. */
async function find(tx: Tx, organizationId: string, id: string) {
  const row = await tx
    .selectFrom('access.permission_grant')
    .select(GRANT)
    .where('organization_id', '=', organizationId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row) throw notFound();
  return row;
}
export type GrantRow = Awaited<ReturnType<typeof find>>;

const rootOf = (grant: GrantRow): string => grant.path[0] ?? grant.id;
const statusOf = (row: GrantRow) => {
  if (row.revoked_at) return 'revoked' as const;
  return row.expires_at <= new Date() ? ('expired' as const) : ('active' as const);
};
export const termsOf = (row: GrantRow): Terms => ({
  actions: row.actions,
  resources: row.resources,
  limits: row.limits,
  maxDelegations: row.delegations_left,
  expiresAt: row.expires_at,
});

async function lockRoot(tx: Tx, grant: GrantRow): Promise<void> {
  await tx
    .selectFrom('access.permission_grant')
    .select('id')
    .where('organization_id', '=', grant.organization_id)
    .where('id', '=', rootOf(grant))
    .forUpdate()
    .execute();
}

/** An agent may see or end a grant it holds, or one made from a grant it holds. */
async function requirePartOf(tx: Tx, grant: GrantRow, caller: AgentPrincipal): Promise<void> {
  const held = await tx
    .selectFrom('access.permission_grant')
    .select('id')
    .where('organization_id', '=', grant.organization_id)
    .where('id', 'in', grant.path)
    .where('holder_agent_id', '=', caller.agentId)
    .executeTakeFirst();
  if (!held) throw notFound();
}

async function insert(
  tx: Tx,
  issuer: Principal,
  organizationId: string,
  parent: GrantRow | null,
  holder: { agent_id: string; organization_id: string },
  terms: Terms,
) {
  const { rows } = await sql<{ id: string }>`select uuidv7() as id`.execute(tx);
  const id = rows[0]?.id ?? '';
  return tx
    .insertInto('access.permission_grant')
    .values({
      id,
      organization_id: organizationId,
      parent_id: parent?.id ?? null,
      path: [...(parent?.path ?? []), id],
      holder_organization_id: holder.organization_id,
      holder_agent_id: holder.agent_id,
      actions: [...terms.actions],
      resources: [...terms.resources],
      limits: JSON.stringify(terms.limits),
      delegations_left: terms.maxDelegations,
      expires_at: terms.expiresAt,
      issued_by_type: issuer.kind,
      issued_by_id: issuer.kind === 'agent' ? issuer.agentId : issuer.developerId,
    })
    .returning(GRANT)
    .executeTakeFirstOrThrow();
}
