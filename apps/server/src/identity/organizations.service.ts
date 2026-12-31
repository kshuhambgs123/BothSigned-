import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { DeveloperPrincipal } from '../platform/access.js';
import {
  isUniqueViolation,
  withOrganization,
  type Db,
  type Role,
  type Tx,
} from '../platform/database.js';
import type { PageQuery } from '../platform/validation.js';
import { DATABASE } from '../platform/tokens.js';
import { formatApiKey, hashSecret, newSecret, parseApiKey, sameHash } from './api-key.js';
import { audit, type Actor } from './audit.js';

const DEVELOPER = ['id', 'email', 'name', 'role', 'disabled_at', 'created_at'] as const;
const API_KEY = [
  'id',
  'developer_id',
  'name',
  'expires_at',
  'revoked_at',
  'last_used_at',
  'created_at',
] as const;

@Injectable()
export class OrganizationsService {
  constructor(@Inject(DATABASE) private readonly db: Db) {}

  /** Used by the operator's command line. There is no public sign-up. */
  async createOrganization(input: { name: string; ownerEmail: string; ownerName: string }) {
    const organizationId = randomUUID();
    const actor: Actor = { kind: 'operator', organizationId };
    return withOrganization(this.db, organizationId, async (tx) => {
      await tx
        .insertInto('identity.organization')
        .values({ id: organizationId, name: input.name })
        .execute();
      const { id: developerId } = await tx
        .insertInto('identity.developer')
        .values({
          organization_id: organizationId,
          email: input.ownerEmail.toLowerCase(),
          name: input.ownerName,
          role: 'owner',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await audit(tx, actor, 'organization.created', organizationId);
      const { apiKey } = await this.insertApiKey(tx, actor, developerId, 'First key', null);
      return { organizationId, developerId, apiKey };
    });
  }

  /** Used by the operator when a developer has lost every API key. */
  async issueRecoveryKey(organizationId: string, email: string, revokeOld: boolean) {
    const actor: Actor = { kind: 'operator', organizationId };
    return withOrganization(this.db, organizationId, async (tx) => {
      const developer = await tx
        .selectFrom('identity.developer')
        .select('id')
        .where('email', '=', email.toLowerCase())
        .where('disabled_at', 'is', null)
        .executeTakeFirst();
      if (!developer) throw new NotFoundException('No active developer has this email there');
      const revoked = revokeOld
        ? await tx
            .updateTable('identity.api_key')
            .set({ revoked_at: new Date() })
            .where('developer_id', '=', developer.id)
            .where('revoked_at', 'is', null)
            .returning('id')
            .execute()
        : [];
      for (const key of revoked) await audit(tx, actor, 'api_key.revoked', key.id);
      const created = await this.insertApiKey(tx, actor, developer.id, 'Recovery key', null);
      return { ...created, revoked: revoked.length };
    });
  }

  async setOrganizationStatus(organizationId: string, status: 'active' | 'suspended') {
    await withOrganization(this.db, organizationId, async (tx) => {
      const updated = await tx
        .updateTable('identity.organization')
        .set({ status })
        .returning('id')
        .executeTakeFirst();
      if (!updated) throw new NotFoundException('Organization not found');
      const actor: Actor = { kind: 'operator', organizationId };
      await audit(tx, actor, `organization.${status}`, organizationId);
    });
  }

  getOrganization(caller: { organizationId: string }) {
    return withOrganization(this.db, caller.organizationId, (tx) =>
      tx
        .selectFrom('identity.organization')
        .select(['id', 'name', 'status', 'created_at'])
        .executeTakeFirstOrThrow(),
    );
  }

  listDevelopers(caller: DeveloperPrincipal, page: PageQuery) {
    return withOrganization(this.db, caller.organizationId, (tx) =>
      tx
        .selectFrom('identity.developer')
        .select(DEVELOPER)
        .$if(page.after !== undefined, (q) => q.where('id', '>', page.after ?? ''))
        .orderBy('id')
        .limit(page.limit)
        .execute(),
    );
  }

  async createDeveloper(
    caller: DeveloperPrincipal,
    input: { email: string; name: string; role: Role },
  ) {
    try {
      return await withOrganization(this.db, caller.organizationId, async (tx) => {
        const developer = await tx
          .insertInto('identity.developer')
          .values({
            organization_id: caller.organizationId,
            email: input.email.toLowerCase(),
            name: input.name,
            role: input.role,
          })
          .returning(DEVELOPER)
          .executeTakeFirstOrThrow();
        await audit(tx, caller, 'developer.created', developer.id, { role: input.role });
        return developer;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('This email is already in use');
      throw error;
    }
  }

  /** Takes effect at once: every request checks the developer again. */
  async disableDeveloper(caller: DeveloperPrincipal, developerId: string): Promise<void> {
    await withOrganization(this.db, caller.organizationId, async (tx) => {
      // Locking the organization stops two owners from disabling each other at the same moment.
      await tx.selectFrom('identity.organization').select('id').forUpdate().execute();
      const active = await tx
        .selectFrom('identity.developer')
        .select(['id', 'role'])
        .where('disabled_at', 'is', null)
        .where((w) => w.or([w('id', '=', developerId), w('role', '=', 'owner')]))
        .execute();
      if (!active.some((d) => d.id === caller.developerId)) throw new ForbiddenException();
      if (!active.some((d) => d.id === developerId)) {
        throw new NotFoundException('Developer not found or already disabled');
      }
      if (!active.some((d) => d.role === 'owner' && d.id !== developerId)) {
        throw new ConflictException('The last owner cannot be disabled');
      }
      await tx
        .updateTable('identity.developer')
        .set({ disabled_at: new Date() })
        .where('id', '=', developerId)
        .execute();
      await audit(tx, caller, 'developer.disabled', developerId);
    });
  }

  /** Everyone sees their own keys. Those who manage developers see all of them. */
  listApiKeys(caller: DeveloperPrincipal, page: PageQuery, all: boolean) {
    return withOrganization(this.db, caller.organizationId, (tx) =>
      tx
        .selectFrom('identity.api_key')
        .select(API_KEY)
        .$if(!all, (q) => q.where('developer_id', '=', caller.developerId))
        .$if(page.after !== undefined, (q) => q.where('id', '>', page.after ?? ''))
        .orderBy('id')
        .limit(page.limit)
        .execute(),
    );
  }

  createApiKey(
    caller: DeveloperPrincipal,
    input: { developerId: string; name: string; expiresAt: Date | null },
  ) {
    if (input.expiresAt && input.expiresAt <= new Date()) {
      throw new BadRequestException('expiresAt must be in the future');
    }
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const developer = await tx
        .selectFrom('identity.developer')
        .select('id')
        .where('id', '=', input.developerId)
        .where('disabled_at', 'is', null)
        .executeTakeFirst();
      if (!developer) throw new NotFoundException('Developer not found');
      return this.insertApiKey(tx, caller, developer.id, input.name, input.expiresAt);
    });
  }

  async revokeApiKey(caller: DeveloperPrincipal, id: string, all: boolean): Promise<void> {
    await withOrganization(this.db, caller.organizationId, async (tx) => {
      const revoked = await tx
        .updateTable('identity.api_key')
        .set({ revoked_at: new Date() })
        .where('id', '=', id)
        .where('revoked_at', 'is', null)
        .$if(!all, (q) => q.where('developer_id', '=', caller.developerId))
        .returning('id')
        .executeTakeFirst();
      if (!revoked) throw new NotFoundException('API key not found or already revoked');
      await audit(tx, caller, 'api_key.revoked', id);
    });
  }

  listAuditEvents(
    caller: DeveloperPrincipal,
    page: { limit: number; before?: string | undefined },
  ) {
    return withOrganization(this.db, caller.organizationId, (tx) =>
      tx
        .selectFrom('identity.audit_event')
        .select(['id', 'actor_type', 'actor_id', 'action', 'target_id', 'details', 'created_at'])
        .$if(page.before !== undefined, (q) => q.where('id', '<', page.before ?? ''))
        .orderBy('id', 'desc')
        .limit(page.limit)
        .execute(),
    );
  }

  /** Returns who an API key belongs to, or null for any reason it must not be accepted. */
  async authenticate(text: string): Promise<DeveloperPrincipal | null> {
    const parts = parseApiKey(text);
    if (!parts) return null;
    return withOrganization(this.db, parts.organizationId, async (tx) => {
      const row = await tx
        .selectFrom('identity.api_key as k')
        .innerJoin('identity.developer as d', 'd.id', 'k.developer_id')
        .innerJoin('identity.organization as o', 'o.id', 'k.organization_id')
        .select(['k.secret_hash', 'k.expires_at', 'k.last_used_at', 'd.id', 'd.role'])
        .where('k.id', '=', parts.id)
        .where('k.revoked_at', 'is', null)
        .where('d.disabled_at', 'is', null)
        .where('o.status', '=', 'active')
        .executeTakeFirst();
      if (!row || !sameHash(row.secret_hash, hashSecret(parts.secret))) return null;
      const now = Date.now();
      if (row.expires_at && row.expires_at.getTime() <= now) return null;
      // Written at most every five minutes, to avoid a write on each request.
      if (!row.last_used_at || now - row.last_used_at.getTime() > 300_000) {
        await tx
          .updateTable('identity.api_key')
          .set({ last_used_at: new Date(now) })
          .where('id', '=', parts.id)
          .execute();
      }
      return {
        kind: 'developer',
        organizationId: parts.organizationId,
        developerId: row.id,
        role: row.role,
      };
    });
  }

  private async insertApiKey(
    tx: Tx,
    actor: Actor,
    developerId: string,
    name: string,
    expiresAt: Date | null,
  ) {
    const secret = newSecret();
    const { id } = await tx
      .insertInto('identity.api_key')
      .values({
        organization_id: actor.organizationId,
        developer_id: developerId,
        name,
        secret_hash: hashSecret(secret),
        expires_at: expiresAt,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await audit(tx, actor, 'api_key.created', id, { developerId });
    // The only moment the full key exists. Only its hash is stored.
    return { id, apiKey: formatApiKey(actor.organizationId, id, secret) };
  }
}
