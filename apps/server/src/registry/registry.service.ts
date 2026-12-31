import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { canonicalBytes, sha256Hex } from '@bothsigned/evidence';
import { sql } from 'kysely';
import { agentUri } from '../identity/agent-uri.js';
import { AgentsService } from '../identity/agents.service.js';
import { audit } from '../identity/audit.js';
import { PUBLIC_URL } from '../identity/tokens.js';
import type { Principal } from '../platform/access.js';
import { withOrganization, type Db } from '../platform/database.js';
import { DATABASE } from '../platform/tokens.js';
import type { PageQuery } from '../platform/validation.js';
import { type AgentCard } from './agent-card.js';
import { checkSignatures } from './card-signature.js';

export interface SearchQuery extends PageQuery {
  q?: string | undefined;
  tag: string[];
  organizationId?: string | undefined;
  binding?: string | undefined;
  domain?: string | undefined;
  verified?: boolean | undefined;
}
const normalTag = (tag: string) => tag.trim().toLowerCase();

@Injectable()
export class RegistryService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(AgentsService) private readonly agents: AgentsService,
    @Inject(PUBLIC_URL) private readonly publicUrl: string,
  ) {}

  /** Publishing the same card again changes nothing, so it is safe to repeat. */
  async publish(caller: Principal, agentId: string, card: AgentCard) {
    const { organizationId } = caller;
    // Checked first, so that callers learn nothing about agents of other organizations.
    await this.agents.get(caller, agentId);
    const signature = await checkSignatures(card, (keyId) =>
      this.agents.findUsableKey(organizationId, agentId, keyId),
    );
    if (signature.state === 'invalid') {
      throw new BadRequestException(
        'A signature on the card is not valid. Sign the card as described in A2A 1.0 section 8.4',
      );
    }
    const digest = sha256Hex(canonicalBytes(card));
    return withOrganization(this.db, organizationId, async (tx) => {
      // The lock makes simultaneous publications of one agent take turns.
      await this.agents.lockForChange(tx, agentId);
      const current = await tx
        .selectFrom('registry.listing as l')
        .innerJoin('registry.card_version as v', (j) =>
          j.onRef('v.agent_id', '=', 'l.agent_id').onRef('v.number', '=', 'l.current_number'),
        )
        .select(['l.status', 'v.number', 'v.card_sha256', 'v.signed_by_key_id', 'v.published_at'])
        .where('l.agent_id', '=', agentId)
        .executeTakeFirst();
      const same = current?.card_sha256 === digest;
      if (same && current.status === 'listed') return describe(current);

      // Another version, unless the same card is only being listed again.
      const version = same
        ? current
        : await tx
            .insertInto('registry.card_version')
            .values({
              organization_id: organizationId,
              agent_id: agentId,
              number: (current?.number ?? 0) + 1,
              card: JSON.stringify(card),
              card_sha256: digest,
              signed_by_key_id: signature.state === 'verified' ? signature.keyId : null,
            })
            .returning(['number', 'card_sha256', 'signed_by_key_id', 'published_at'])
            .executeTakeFirstOrThrow();
      const listing = {
        status: 'listed' as const,
        current_number: version.number,
        search: sql<string>`to_tsvector('simple', ${searchText(card)})`,
        tags: [...new Set(card.skills.flatMap((s) => s.tags.map(normalTag)))],
        bindings: [...new Set(card.supportedInterfaces.map((i) => i.protocolBinding))],
        updated_at: new Date(),
      };
      await tx
        .insertInto('registry.listing')
        .values({ organization_id: organizationId, agent_id: agentId, ...listing })
        .onConflict((c) => c.column('agent_id').doUpdateSet(listing))
        .execute();
      await audit(tx, caller, 'agent_card.published', agentId, {
        number: version.number,
        sha256: digest,
      });
      return describe({ ...version, status: 'listed' });
    });
  }

  async withdraw(caller: Principal, agentId: string): Promise<void> {
    await withOrganization(this.db, caller.organizationId, async (tx) => {
      const withdrawn = await tx
        .updateTable('registry.listing')
        .set({ status: 'withdrawn', updated_at: new Date() })
        .where('agent_id', '=', agentId)
        .where('status', '=', 'listed')
        .returning('agent_id')
        .executeTakeFirst();
      if (!withdrawn) throw new NotFoundException('This agent has no published card');
      await audit(tx, caller, 'agent_card.withdrawn', agentId);
    });
  }

  /** The caller's own listings, including those that are not public. */
  async listOwn(
    caller: Principal,
    page: PageQuery & { status?: 'listed' | 'withdrawn' | undefined },
  ) {
    const rows = await withOrganization(this.db, caller.organizationId, (tx) =>
      tx
        .selectFrom('registry.listing as l')
        .innerJoin('registry.card_version as v', (j) =>
          j.onRef('v.agent_id', '=', 'l.agent_id').onRef('v.number', '=', 'l.current_number'),
        )
        .select([
          'l.agent_id',
          'l.position',
          'l.status',
          'v.number',
          'v.card_sha256',
          'v.signed_by_key_id',
          'v.published_at',
        ])
        .select(sql<string>`v.card->>'name'`.as('name'))
        .$if(page.status !== undefined, (q) => q.where('l.status', '=', page.status ?? 'listed'))
        .$if(page.after !== undefined, (q) => q.where('l.position', '<', page.after ?? ''))
        .orderBy('l.position', 'desc')
        .limit(page.limit + 1)
        .execute(),
    );
    return paged(rows, page.limit, (r) => ({
      agent_id: r.agent_id,
      name: r.name,
      ...describe(r),
    }));
  }

  /** Newest listings first. The order never changes, so pages neither skip nor repeat agents. */
  async search(query: SearchQuery) {
    const rows = await this.db
      .selectFrom('registry.public_listing as l')
      .innerJoin('registry.public_card_version as v', (j) =>
        j.onRef('v.agent_id', '=', 'l.agent_id').onRef('v.number', '=', 'l.current_number'),
      )
      .select([
        'l.agent_id',
        'l.position',
        'l.organization_id',
        'l.organization_name',
        'l.verified_domains',
        'v.card',
        'v.number',
        'v.card_sha256',
        'v.signed_by_key_id',
        'v.published_at',
      ])
      .$if(query.q !== undefined, (b) =>
        b.where(sql<boolean>`l.search @@ websearch_to_tsquery('simple', ${query.q ?? ''})`),
      )
      .$if(query.tag.length > 0, (b) =>
        b.where(sql<boolean>`l.tags @> ${query.tag.map(normalTag)}::text[]`),
      )
      .$if(query.organizationId !== undefined, (b) =>
        b.where('l.organization_id', '=', query.organizationId ?? ''),
      )
      .$if(query.binding !== undefined, (b) =>
        b.where(sql<boolean>`${query.binding ?? ''} = any (l.bindings)`),
      )
      .$if(query.domain !== undefined, (b) =>
        b.where(sql<boolean>`${(query.domain ?? '').toLowerCase()} = any (l.verified_domains)`),
      )
      .$if(query.verified !== undefined, (b) =>
        b.where(sql<boolean>`(cardinality(l.verified_domains) > 0) = ${query.verified ?? true}`),
      )
      .$if(query.after !== undefined, (b) => b.where('l.position', '<', query.after ?? ''))
      .orderBy('l.position', 'desc')
      .limit(query.limit + 1)
      .execute();
    return paged(rows, query.limit, (r) => ({
      ...this.owner(r),
      name: r.card.name,
      description: r.card.description,
      version: r.card.version,
      interfaces: r.card.supportedInterfaces,
      skills: r.card.skills.map(({ id, name, tags }) => ({ id, name, tags })),
      ...publication(r),
    }));
  }

  /** One published card: the current one, or an older version. */
  async find(agentId: string, number?: number) {
    const row = await this.db
      .selectFrom('registry.public_listing as l')
      .innerJoin('registry.public_card_version as v', 'v.agent_id', 'l.agent_id')
      .select([
        'l.agent_id',
        'l.organization_id',
        'l.organization_name',
        'l.verified_domains',
        'v.card',
        'v.number',
        'v.card_sha256',
        'v.signed_by_key_id',
        'v.published_at',
      ])
      .where('l.agent_id', '=', agentId)
      .where((w) =>
        number === undefined
          ? w('v.number', '=', w.ref('l.current_number'))
          : w('v.number', '=', number),
      )
      .executeTakeFirst();
    if (!row) throw new NotFoundException('No published card found');
    return { ...this.owner(row), ...publication(row), card: row.card };
  }

  async history(agentId: string, page: { limit: number; before?: number | undefined }) {
    const rows = await this.db
      .selectFrom('registry.public_card_version')
      .select(['number', 'card_sha256', 'signed_by_key_id', 'published_at'])
      .where('agent_id', '=', agentId)
      .$if(page.before !== undefined, (q) => q.where('number', '<', page.before ?? 0))
      .orderBy('number', 'desc')
      .limit(page.limit)
      .execute();
    if (rows.length === 0 && page.before === undefined) {
      throw new NotFoundException('No published card found');
    }
    return { items: rows.map(publication) };
  }

  private owner(row: {
    agent_id: string;
    organization_id: string;
    organization_name: string;
    verified_domains: string[];
  }) {
    return {
      id: agentUri(this.publicUrl, row.organization_id, row.agent_id),
      agent_id: row.agent_id,
      // From BothSigned, unlike the `provider` that a card's author writes about itself.
      organization: {
        id: row.organization_id,
        name: row.organization_name,
        verified_domains: row.verified_domains,
      },
    };
  }
}

interface Publication {
  number: number;
  card_sha256: string;
  signed_by_key_id: string | null;
  published_at: Date;
}
const publication = (r: Publication) => ({
  card_number: r.number,
  card_sha256: r.card_sha256,
  signed_by_key_id: r.signed_by_key_id,
  published_at: r.published_at,
});
const describe = (r: Publication & { status: 'listed' | 'withdrawn' }) => ({
  status: r.status,
  ...publication(r),
});

function paged<R extends { position: string }, T>(rows: R[], limit: number, map: (row: R) => T) {
  const items = rows.slice(0, limit);
  return {
    items: items.map(map),
    next: rows.length > limit ? (items.at(-1)?.position ?? null) : null,
  };
}

const searchText = (card: AgentCard): string =>
  [
    card.name,
    card.description,
    ...card.skills.flatMap((s) => [s.id, s.name, s.description, ...s.tags]),
  ].join(' \n ');
