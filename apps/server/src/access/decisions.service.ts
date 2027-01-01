import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { parseAgentUri } from '../identity/agent-uri.js';
import { audit } from '../identity/audit.js';
import { PUBLIC_URL } from '../identity/tokens.js';
import type { DeveloperPrincipal } from '../platform/access.js';
import { isUniqueViolation, withOrganization, type Db, type Tx } from '../platform/database.js';
import { DATABASE } from '../platform/tokens.js';
import { termsOf, type GrantRow } from './grants.service.js';
import { PolicyEngine } from './policy-engine.js';
import {
  chainRefusal,
  patternsFor,
  type AccessRequest,
  type ChainLink,
  type ChainRefusal,
} from './terms.js';

export interface Question extends AccessRequest {
  subjectType: string;
  subjectId: string;
}
/** Whose resources the question is about, and the developer or agent that asked. */
export interface Asker {
  organizationId: string;
  askedBy: string;
}
export type Reason =
  'granted' | 'unknown_agent' | 'no_grant' | 'policy' | 'policy_error' | ChainRefusal;
interface Outcome {
  allowed: boolean;
  reason: Reason;
  path: string[] | null;
}

/** Decides whether an agent may do something to a resource of the caller's organization. */
@Injectable()
export class DecisionsService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(PolicyEngine) private readonly engine: PolicyEngine,
    @Inject(PUBLIC_URL) private readonly publicUrl: string,
  ) {}

  /**
   * A decision and its record are saved together. If the record cannot be written, there is no
   * answer, so nothing is ever allowed without a trace.
   */
  decide({ organizationId, askedBy }: Asker, question: Question) {
    return withOrganization(this.db, organizationId, async (tx) => {
      const policy = await currentPolicy(tx);
      const outcome = await this.evaluate(tx, organizationId, question, policy?.policy ?? '');
      const { id } = await tx
        .insertInto('access.decision')
        .values({
          organization_id: organizationId,
          asked_by: askedBy,
          subject: question.subjectId,
          action: question.action,
          resource: question.resource,
          input: JSON.stringify(question.input),
          allowed: outcome.allowed,
          reason: outcome.reason,
          grant_path: outcome.path,
          policy_number: policy?.number ?? null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return {
        decision: outcome.allowed,
        context: {
          reason: outcome.reason,
          decision_id: id,
          grant_id: outcome.path?.at(-1) ?? null,
        },
      };
    });
  }

  private async evaluate(
    tx: Tx,
    organizationId: string,
    question: Question,
    policy: string,
  ): Promise<Outcome> {
    const refuse = (reason: Reason, path: string[] | null = null) => ({
      allowed: false,
      reason,
      path,
    });
    const agent =
      question.subjectType === 'agent' ? parseAgentUri(this.publicUrl, question.subjectId) : null;
    if (!agent) return refuse('unknown_agent');
    const now = new Date();
    const candidates = await tx
      .selectFrom('access.permission_grant')
      .select('path')
      .where('organization_id', '=', organizationId)
      .where('holder_agent_id', '=', agent.agentId)
      .where('holder_organization_id', '=', agent.organizationId)
      .where('revoked_at', 'is', null)
      .where('expires_at', '>', now)
      .where(sql<boolean>`${question.action} = any (actions)`)
      .where(sql<boolean>`resources && ${patternsFor(question.resource)}::text[]`)
      .orderBy(sql`cardinality(path)`)
      .orderBy('id')
      .execute();
    if (candidates.length === 0) return refuse('no_grant');

    const links = await loadLinks(tx, organizationId, [
      ...new Set(candidates.flatMap((c) => c.path)),
    ]);
    let first: Outcome | undefined;
    for (const { path } of candidates) {
      const chain = path.flatMap((id) => links.get(id) ?? []);
      const reason =
        chain.length === path.length ? chainRefusal(chain, question, now) : 'broken_chain';
      if (reason) {
        first ??= refuse(reason, path);
        continue;
      }
      if (policy === '') return { allowed: true, reason: 'granted', path };
      const answer = await this.engine.decide({
        policy,
        request: {
          agent: question.subjectId,
          agentOrganization: agent.organizationId,
          ownAgent: agent.organizationId === organizationId,
          action: question.action,
          resource: question.resource,
          input: question.input,
          delegations: path.length - 1,
          now: Math.floor(now.getTime() / 1000),
        },
      });
      if (answer.result === 'allow') return { allowed: true, reason: 'granted', path };
      // The shortest chain comes first, and its answer stands.
      return refuse(answer.result === 'forbid' ? 'policy' : 'policy_error', path);
    }
    return first ?? refuse('no_grant');
  }

  async getPolicy(caller: DeveloperPrincipal) {
    const row = await withOrganization(this.db, caller.organizationId, currentPolicy);
    return row ?? { number: 0, policy: '', created_by: null, created_at: null };
  }

  listPolicies(caller: DeveloperPrincipal, page: { limit: number; before?: number | undefined }) {
    return withOrganization(this.db, caller.organizationId, (tx) =>
      tx
        .selectFrom('access.policy_version')
        .select(['number', 'policy', 'created_by', 'created_at'])
        .$if(page.before !== undefined, (q) => q.where('number', '<', page.before ?? 0))
        .orderBy('number', 'desc')
        .limit(page.limit)
        .execute(),
    );
  }

  /** `basedOn` is the version the author edited, so two people cannot overwrite each other. */
  async setPolicy(caller: DeveloperPrincipal, policy: string, basedOn: number) {
    const problem = policy === '' ? null : await this.engine.findProblem(policy);
    if (problem !== null) throw new BadRequestException(`The policy was not saved: ${problem}`);
    const conflict = () => new ConflictException('Someone else changed the policy. Read it again');
    try {
      return await withOrganization(this.db, caller.organizationId, async (tx) => {
        const current = await currentPolicy(tx);
        if ((current?.number ?? 0) !== basedOn) throw conflict();
        const row = await tx
          .insertInto('access.policy_version')
          .values({
            organization_id: caller.organizationId,
            number: basedOn + 1,
            policy,
            created_by: caller.developerId,
          })
          .returning(['number', 'policy', 'created_by', 'created_at'])
          .executeTakeFirstOrThrow();
        await audit(tx, caller, 'policy.changed', String(row.number));
        return row;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict();
      throw error;
    }
  }

  listDecisions(
    caller: DeveloperPrincipal,
    page: {
      limit: number;
      before?: string | undefined;
      subject?: string | undefined;
      allowed?: boolean | undefined;
    },
  ) {
    return withOrganization(this.db, caller.organizationId, (tx) =>
      tx
        .selectFrom('access.decision')
        .select([
          'id',
          'asked_by',
          'subject',
          'action',
          'resource',
          'input',
          'allowed',
          'reason',
          'grant_path',
          'policy_number',
          'created_at',
        ])
        .$if(page.before !== undefined, (q) => q.where('id', '<', page.before ?? ''))
        .$if(page.subject !== undefined, (q) => q.where('subject', '=', page.subject ?? ''))
        .$if(page.allowed !== undefined, (q) => q.where('allowed', '=', page.allowed ?? true))
        .orderBy('id', 'desc')
        .limit(page.limit)
        .execute(),
    );
  }
}

const currentPolicy = (tx: Tx) =>
  tx
    .selectFrom('access.policy_version')
    .select(['number', 'policy', 'created_by', 'created_at'])
    .orderBy('number', 'desc')
    .limit(1)
    .executeTakeFirst();

/** Loads grants with the current state of the agents holding them. */
async function loadLinks(
  tx: Tx,
  organizationId: string,
  ids: string[],
): Promise<Map<string, ChainLink>> {
  const rows = await tx
    .selectFrom('access.permission_grant as g')
    .leftJoin('identity.public_agent as a', (j) =>
      j
        .onRef('a.agent_id', '=', 'g.holder_agent_id')
        .onRef('a.organization_id', '=', 'g.holder_organization_id'),
    )
    .selectAll('g')
    .select('a.agent_id as active_agent_id')
    .where('g.organization_id', '=', organizationId)
    .where(sql<boolean>`g.id = any (${ids}::uuid[])`)
    .execute();
  return new Map(
    rows.map((row) => [
      row.id,
      {
        id: row.id,
        parentId: row.parent_id,
        organizationId: row.organization_id,
        revoked: row.revoked_at !== null,
        holderActive: row.active_agent_id !== null,
        terms: termsOf(row satisfies GrantRow),
      },
    ]),
  );
}
