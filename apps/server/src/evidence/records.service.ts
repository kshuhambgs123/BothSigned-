import {
  CHECK_MEDIA_TYPE,
  commitmentsIn,
  kindOf,
  parseEnvelope,
  PREDICATE,
  readCheck,
  readContent,
  verifyBundle,
  type Bundle,
  type Content,
  type Envelope,
  type Party,
  type PublicJwk,
  type StatementOf,
  type Terms,
} from '@bothsigned/evidence';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type RawBuilder, type SqlBool } from 'kysely';
import { DecisionsService } from '../access/decisions.service.js';
import { GrantsService } from '../access/grants.service.js';
import { agentUri, developerUri, organizationUri, parseAgentUri } from '../identity/agent-uri.js';
import { AgentsService } from '../identity/agents.service.js';
import { PUBLIC_URL } from '../identity/tokens.js';
import {
  hasPermission,
  type AgentPrincipal,
  type DeveloperPrincipal,
  type Principal,
} from '../platform/access.js';
import { isUniqueViolation, withOrganization, type Db, type Tx } from '../platform/database.js';
import { DATABASE } from '../platform/tokens.js';
import { addLogProof } from './merkle-log.js';
import {
  addCountersignature,
  addStatement,
  loadBundle,
  lockRecord,
  readRecord,
  RecordError,
  saveAgreement,
  verified,
  type EvidenceRecord,
  type NewContent,
} from './record-log.js';
import { witnessParty } from './witness-keys.js';

const MAX_DAYS = 366;
const MAX_PROPOSED = 1_000;
const MAX_PROPOSED_PER_REQUESTER = 100;

export interface Submission {
  envelope: Envelope;
  contents: Content[];
}
export interface RecordFilter {
  limit: number;
  before?: string | undefined;
  role?: Role | undefined;
  /** Only records on which the caller should do something next. */
  waiting: boolean;
}
interface Verifier {
  key_id: string;
  organization_id: string | null;
  agent_id: string | null;
  developer_id: string | null;
}

/** Signed records of tasks, for the agents and people that take part in them. */
@Injectable()
export class RecordsService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(AgentsService) private readonly agents: AgentsService,
    @Inject(DecisionsService) private readonly decisions: DecisionsService,
    @Inject(GrantsService) private readonly grants: GrantsService,
    @Inject(PUBLIC_URL) private readonly publicUrl: string,
  ) {}

  /** The party that new agreements must name as their witness. */
  async witness() {
    const keys = await this.db
      .selectFrom('evidence.witness_key')
      .select(['key_id', 'public_jwk', 'current'])
      .orderBy('created_at', 'desc')
      .execute();
    const current = keys.find((k) => k.current);
    if (!current) throw new RecordError('unavailable');
    return {
      ...witnessParty(this.publicUrl, current.key_id),
      publicKey: current.public_jwk,
      earlierKeys: keys
        .filter((k) => !k.current)
        .map((k) => ({ keyId: k.key_id, publicKey: k.public_jwk })),
    };
  }

  /** Starts a record with an agreement that only the requester has signed so far. */
  async propose(caller: AgentPrincipal, submission: Submission) {
    const { statement, digest } = read(submission.envelope);
    const contents = readAll(submission.contents);
    if (statement.predicateType !== PREDICATE.agreement) {
      throw new RecordError('invalid', 'A record starts with an agreement');
    }
    const { taskId, terms } = statement.predicate;
    const jwk = await this.ownKey(caller, submission.envelope);
    const report = verifyBundle(bundleOf(submission.envelope, jwk));
    if (!verified(report) || submission.envelope.signatures.length !== 1) {
      const problems = [...report.integrity.problems, ...report.authenticity.problems].join('. ');
      throw new RecordError('invalid', `The evidence is not valid: ${problems || 'one signature'}`);
    }
    const repeat = () =>
      withOrganization(this.db, caller.organizationId, async (tx) => {
        const earlier = await readRecord(tx, taskId);
        const same = await tx
          .selectFrom('evidence.statement')
          .select('digest')
          .where('digest', '=', digest)
          .executeTakeFirst();
        return earlier && same && isParty(earlier, caller, 'requester') ? earlier : undefined;
      });
    if (await repeat()) return this.get(caller, taskId);

    const provider = await this.checkTerms(caller, terms, contents);
    await this.checkRoom(caller, provider);
    const verifiers = await this.findVerifiers(caller, provider.organizationId, terms, contents);
    try {
      await withOrganization(this.db, caller.organizationId, async (tx) => {
        await tx
          .insertInto('evidence.record')
          .values({
            id: taskId,
            requester_organization_id: caller.organizationId,
            requester_agent_id: caller.agentId,
            provider_organization_id: provider.organizationId,
            provider_agent_id: provider.agentId,
            verifier_organization_ids: [
              ...new Set(verifiers.flatMap((v) => v.organization_id ?? [])),
            ],
            witness_key_id: terms.witness?.keyId ?? '',
            deadline_at: new Date(terms.deadline),
            head: digest,
            bytes: contents.reduce((sum, c) => sum + (c.data?.byteLength ?? 0), 0),
          })
          .execute();
        await tx
          .insertInto('evidence.verifier')
          .values(verifiers.map((v) => ({ record_id: taskId, ...v })))
          .execute();
        await saveAgreement(tx, taskId, {
          envelope: submission.envelope,
          jwk,
          contents,
          organizationId: caller.organizationId,
        });
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      if (!(await repeat())) throw new RecordError('conflict', 'This task ID was already used');
    }
    return this.get(caller, taskId);
  }

  /** The provider signs the same bytes as the requester. */
  async countersign(
    caller: AgentPrincipal,
    id: string,
    input: { statement: string; signature: Envelope['signatures'][number] },
  ) {
    await this.ownRecord(caller, id, 'provider');
    const jwk = await this.keyOf(caller, input.signature.keyid);
    await withOrganization(this.db, caller.organizationId, async (tx) => {
      const record = await find(tx, caller, id, { lock: true });
      const agreement = await tx
        .selectFrom('evidence.statement')
        .select('digest')
        .where('record_id', '=', id)
        .where('sequence', '=', 0)
        .executeTakeFirstOrThrow();
      if (agreement.digest !== input.statement) {
        throw new RecordError('invalid', 'This is not the hash of the agreement');
      }
      const earlier = await tx
        .selectFrom('evidence.signature')
        .select('key_id')
        .where('record_id', '=', id)
        .where('sequence', '=', 0)
        .where('key_id', '=', input.signature.keyid)
        .executeTakeFirst();
      if (earlier) return;
      const deleted = await tx
        .selectFrom('evidence.content')
        .select('commitment')
        .where('record_id', '=', id)
        .where('deleted_at', 'is not', null)
        .executeTakeFirst();
      if (deleted) throw new RecordError('conflict', 'A part of this agreement was deleted');
      if (await hasPassed(tx, record)) {
        throw new RecordError('conflict', 'The deadline has passed. Ask for a new agreement');
      }
      await addCountersignature(tx, record, input.signature, jwk);
    });
    return this.get(caller, id);
  }

  /** Adds a signed statement. Sending the same one again has no effect. */
  async submit(caller: Principal, id: string, submission: Submission) {
    const { statement, digest } = read(submission.envelope);
    const contents = readAll(submission.contents);
    const kind = kindOf(statement);
    if (kind === 'agreement' || kind === 'observation') {
      throw new RecordError('invalid', `You cannot add a statement of the type ${kind}`);
    }
    if (caller.kind === 'developer' && kind !== 'verdict') {
      throw new RecordError('forbidden', 'People can only add verdicts. Agents add the rest');
    }
    if (submission.envelope.signatures.length !== 1) {
      throw new RecordError('invalid', 'The statement needs exactly one signature');
    }
    // First of all, so that nobody can find out which records exist.
    const record = await withOrganization(this.db, caller.organizationId, (tx) =>
      find(tx, caller, id),
    );
    const jwk = await this.ownKey(caller, submission.envelope);
    if (statement.predicateType === PREDICATE.event) {
      await this.checkGrant(caller, record, statement);
    }
    await withOrganization(this.db, caller.organizationId, async (tx) => {
      const locked = await find(tx, caller, id, { lock: true });
      const earlier = await tx
        .selectFrom('evidence.statement')
        .select('sequence')
        .where('record_id', '=', id)
        .where('digest', '=', digest)
        .executeTakeFirst();
      if (earlier) return;
      await addStatement(tx, locked, {
        envelope: submission.envelope,
        jwk,
        contents,
        organizationId: caller.organizationId,
      });
    });
    return this.get(caller, id);
  }

  list(caller: Principal, filter: RecordFilter) {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const before =
        filter.before === undefined ? undefined : await find(tx, caller, filter.before);
      const rows = await tx
        .selectFrom('evidence.record as r')
        .selectAll('r')
        .where((e) =>
          e.or(rolesOf(caller, filter.role).map((role) => takesPartAs(role, caller, filter))),
        )
        .$if(before !== undefined, (q) => q.where('r.position', '<', before?.position ?? ''))
        .orderBy('r.position', 'desc')
        .limit(filter.limit)
        .execute();
      return rows.map((r) => this.summary(r));
    });
  }

  /** A record with the result of verifying it, done now and from the stored bytes. */
  get(caller: Principal, id: string) {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const record = await find(tx, caller, id);
      const bundle = await addLogProof(tx, id, await loadBundle(tx, id, 'openings'));
      const { organization } = witnessParty(this.publicUrl, record.witness_key_id);
      const report = verifyBundle(bundle, {
        expectedHead: record.head,
        // What someone would see who trusts this server and nobody else.
        trustedKeys: [{ organization, keyId: record.witness_key_id }],
      });
      return { ...this.summary(record), report };
    });
  }

  /** Everything in the record, in a file that can be verified offline. */
  bundle(caller: Principal, id: string, withData: boolean): Promise<Bundle> {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      await find(tx, caller, id);
      return addLogProof(tx, id, await loadBundle(tx, id, withData ? 'data' : 'openings'));
    });
  }

  /** Every statement in readable form, with the times at which this server received it. */
  history(caller: Principal, id: string) {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      await find(tx, caller, id);
      const statements = await tx
        .selectFrom('evidence.statement')
        .select(['sequence', 'kind', 'digest', 'payload', 'received_at'])
        .where('record_id', '=', id)
        .orderBy('sequence')
        .execute();
      const signatures = await tx
        .selectFrom('evidence.signature as s')
        .leftJoin('evidence.log_entry as l', (j) =>
          j
            .onRef('l.record_id', '=', 's.record_id')
            .onRef('l.sequence', '=', 's.sequence')
            .onRef('l.key_id', '=', 's.key_id'),
        )
        .select(['s.sequence', 's.key_id', 's.received_at', 'l.index'])
        .where('s.record_id', '=', id)
        .orderBy('s.position')
        .execute();
      return statements.map(({ payload, ...s }) => ({
        ...s,
        statement: JSON.parse(payload.toString('utf8')) as Record<string, unknown>,
        signatures: signatures
          .filter((x) => x.sequence === s.sequence)
          .map((x) => ({
            key_id: x.key_id,
            received_at: x.received_at,
            log_index: x.index === null ? null : Number(x.index),
          })),
      }));
    });
  }

  /** For tasks: whether work between these two agents can start under this record. */
  isReady(caller: AgentPrincipal, providerId: string, id: string): Promise<boolean> {
    return withOrganization(this.db, caller.organizationId, async (tx) => {
      const record = await readRecord(tx, id);
      return (
        record?.requester_agent_id === caller.agentId &&
        record.provider_agent_id === providerId &&
        record.agreed_at !== null &&
        record.decision !== 'accepted' &&
        !(await hasPassed(tx, record))
      );
    });
  }

  private async ownRecord(caller: AgentPrincipal, id: string, role: 'requester' | 'provider') {
    const record = await withOrganization(this.db, caller.organizationId, (tx) =>
      find(tx, caller, id),
    );
    if (!isParty(record, caller, role)) {
      throw new RecordError('forbidden', `Only the ${role} can do this`);
    }
  }

  /** The public key of a statement's only signature, if it is registered to the caller. */
  private ownKey(caller: Principal, envelope: Envelope): Promise<PublicJwk> {
    return this.keyOf(caller, envelope.signatures[0]?.keyid ?? '');
  }

  private async keyOf(caller: Principal, keyId: string): Promise<PublicJwk> {
    const jwk =
      caller.kind === 'agent'
        ? (await this.agents.findUsableKey(caller.organizationId, caller.agentId, keyId))?.jwk
        : (await this.reviewer(keyId, caller.developerId))?.public_jwk;
    if (!jwk) throw new RecordError('forbidden', 'The signature is not by an active key of yours');
    return jwk;
  }

  private reviewer(keyId: string, developerId: string) {
    return this.db
      .selectFrom('evidence.public_reviewer')
      .selectAll()
      .where('key_id', '=', keyId)
      .where('developer_id', '=', developerId)
      .executeTakeFirst();
  }

  /** An agent can name the grant it used. Then it must have been valid for that action. */
  private async checkGrant(
    caller: Principal,
    record: EvidenceRecord,
    { predicate }: StatementOf<'event'>,
  ): Promise<void> {
    if (predicate.grant === undefined || caller.kind !== 'agent') return;
    // Each side may report what the other one did, but only its own grants.
    const acted = isParty(record, caller, predicate.actor);
    if (!acted || !(await this.grants.allows(caller, predicate.grant, predicate.action))) {
      throw new RecordError('invalid', 'You hold no valid grant with this ID for this action');
    }
  }

  private async checkTerms(
    caller: AgentPrincipal,
    terms: Terms,
    contents: readonly NewContent[],
  ): Promise<{ organizationId: string; agentId: string }> {
    const refuse = (message: string) => new RecordError('invalid', message);
    const witness = await this.witness();
    if (!isSame(terms.witness, witnessParty(this.publicUrl, witness.keyId))) {
      throw refuse('The witness must be as in GET /v1/witness');
    }
    if (!isSame(terms.requester, this.agentParty(caller, terms.requester.keyId))) {
      throw refuse('You are not the requester in this agreement');
    }
    const left = new Date(terms.deadline).getTime() - Date.now();
    if (left <= 0 || left > MAX_DAYS * 86_400_000) {
      throw refuse('The deadline must be in the future and within a year');
    }
    if (terms.criteria.every((c) => c.method === 'model') && !terms.allowModelOnly) {
      throw refuse('All criteria rely on a model. Both sides have to allow that: allowModelOnly');
    }

    const provider = parseAgentUri(this.publicUrl, terms.provider.member);
    // The same answer for an unknown agent and for a missing grant.
    const unreachable = () => new RecordError('forbidden', 'You may not send tasks to this agent');
    if (!provider || !isSame(terms.provider, this.agentParty(provider, terms.provider.keyId))) {
      throw refuse('The provider must be named by its ID and the ID of its organization');
    }
    if (!(await this.isActive(provider))) throw unreachable();
    const allowed = await this.allowedBy(provider.organizationId, provider.agentId, caller, {
      action: 'task.send',
      resource: `agent:${provider.agentId}`,
    });
    if (!allowed) throw unreachable();
    const { organizationId, agentId } = provider;
    if (!(await this.agents.findUsableKey(organizationId, agentId, terms.provider.keyId))) {
      throw refuse('The provider has no active key with this ID');
    }
    const described = new Set(contents.map((c) => c.commitment));
    const undescribed = [
      terms.about,
      ...terms.inputs,
      ...terms.criteria.map((c) => c.definition),
    ].filter((c) => !described.has(c));
    if (undescribed.length > 0)
      throw refuse(`Describe the content ${undescribed[0] ?? ''} as well`);
    return provider;
  }

  /** Finds out who the verifiers are, and that they can and may decide their criteria. */
  private async findVerifiers(
    caller: AgentPrincipal,
    providerOrganizationId: string,
    terms: Terms,
    contents: readonly NewContent[],
  ): Promise<Verifier[]> {
    const parties = [caller.organizationId, providerOrganizationId];
    const found: Verifier[] = [];
    for (const party of terms.verifiers) {
      const refuse = (message: string) => new RecordError('invalid', `${party.member}: ${message}`);
      const criteria = terms.criteria.filter((c) => c.verifier === party.keyId);
      if (criteria.length === 0) throw refuse('this verifier has no criterion to decide');
      if (terms.witness && isSame(party, terms.witness)) {
        for (const { id, method, definition } of criteria) {
          const content = contents.find((c) => c.commitment === definition);
          if (method !== 'deterministic' || !isCheck(content)) {
            throw refuse(`criterion ${id} is not a built-in check, see docs/EVIDENCE.md`);
          }
        }
        const none = { organization_id: null, agent_id: null, developer_id: null };
        found.push({ key_id: party.keyId, ...none });
        continue;
      }
      const agent = parseAgentUri(this.publicUrl, party.member);
      const person = agent ? undefined : await this.findPerson(party);
      if (agent) {
        const active = await this.agents.findUsableKey(
          agent.organizationId,
          agent.agentId,
          party.keyId,
        );
        if (!active || !isSame(party, this.agentParty(agent, party.keyId))) {
          throw refuse('this verifier is not active, or the key is not its own');
        }
      }
      const organizationId = agent?.organizationId ?? person?.organization_id;
      if (organizationId === undefined) {
        throw refuse('this verifier is not active, or the key is not its own');
      }
      if (criteria.some((c) => (c.method === 'human') !== (person !== undefined))) {
        throw refuse('people decide criteria with the method "human", and only those');
      }
      const name = agent?.agentId ?? person?.developer_id ?? '';
      // Each side can name its own people and agents. Others have to agree to this work.
      const allowed =
        parties.includes(organizationId) ||
        (await this.allowedBy(organizationId, name, caller, {
          action: 'task.verify',
          resource: `${agent ? 'agent' : 'reviewer'}:${name}`,
        }));
      if (!allowed) throw new RecordError('forbidden', `You may not ask ${party.member} to verify`);
      found.push({
        key_id: party.keyId,
        organization_id: organizationId,
        agent_id: agent?.agentId ?? null,
        developer_id: person?.developer_id ?? null,
      });
    }
    return found;
  }

  private async findPerson(party: Party) {
    const person = await this.db
      .selectFrom('evidence.public_reviewer')
      .selectAll()
      .where('key_id', '=', party.keyId)
      .executeTakeFirst();
    if (!person) return undefined;
    const expected = {
      organization: organizationUri(this.publicUrl, person.organization_id),
      member: developerUri(this.publicUrl, person.organization_id, person.developer_id),
      keyId: party.keyId,
    };
    return isSame(party, expected) ? person : undefined;
  }

  private async isActive({ organizationId, agentId }: { organizationId: string; agentId: string }) {
    const row = await this.db
      .selectFrom('identity.public_agent')
      .select('agent_id')
      .where('agent_id', '=', agentId)
      .where('organization_id', '=', organizationId)
      .executeTakeFirst();
    return row !== undefined;
  }

  /** The decision appears in the log of the organization that is asked. */
  private async allowedBy(
    organizationId: string,
    askedBy: string,
    caller: AgentPrincipal,
    question: { action: string; resource: string },
  ): Promise<boolean> {
    const { decision } = await this.decisions.decide(
      { organizationId, askedBy },
      {
        subjectType: 'agent',
        subjectId: agentUri(this.publicUrl, caller.organizationId, caller.agentId),
        ...question,
        input: {},
      },
    );
    return decision;
  }

  /** Simultaneous requests may exceed these limits a little. */
  private async checkRoom(
    caller: AgentPrincipal,
    provider: { organizationId: string; agentId: string },
  ): Promise<void> {
    const waiting = await withOrganization(this.db, provider.organizationId, (tx) =>
      tx
        .selectFrom('evidence.record')
        .select([
          sql<number>`count(*)::int`.as('all'),
          sql<number>`(count(*) filter (where requester_agent_id = ${caller.agentId}))::int`.as(
            'own',
          ),
        ])
        .where('provider_agent_id', '=', provider.agentId)
        .where('agreed_at', 'is', null)
        .where('deadline_at', '>', sql<Date>`now()`)
        .executeTakeFirstOrThrow(),
    );
    if (waiting.all >= MAX_PROPOSED || waiting.own >= MAX_PROPOSED_PER_REQUESTER) {
      throw new RecordError('full');
    }
  }

  private agentParty(agent: { organizationId: string; agentId: string }, keyId: string): Party {
    return {
      organization: organizationUri(this.publicUrl, agent.organizationId),
      member: agentUri(this.publicUrl, agent.organizationId, agent.agentId),
      keyId,
    };
  }

  private summary(r: EvidenceRecord) {
    return {
      id: r.id,
      requester: agentUri(this.publicUrl, r.requester_organization_id, r.requester_agent_id),
      provider: agentUri(this.publicUrl, r.provider_organization_id, r.provider_agent_id),
      status: statusOf(r),
      head: r.head,
      statements: r.statements,
      deadline_at: r.deadline_at,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  }
}

type Role = 'requester' | 'provider' | 'verifier';
/** People without the right to manage records see only those that name them as a reviewer. */
const rolesOf = (caller: Principal, wanted: Role | undefined): Role[] => {
  if (caller.kind === 'developer' && !hasPermission(caller.role, 'records:manage')) {
    return ['verifier'];
  }
  return wanted ? [wanted] : ['requester', 'provider', 'verifier'];
};

/** SQL for: the caller has this role in record `r`, and, if wanted, should do something next. */
function takesPartAs(role: Role, caller: Principal, { waiting }: RecordFilter) {
  const undecided = sql`r.delivery is not null and r.decision is null`;
  const turn = (condition: RawBuilder<unknown>) => (waiting ? condition : sql`true`);
  switch (role) {
    case 'requester':
      return sql<SqlBool>`(${
        caller.kind === 'agent'
          ? sql`r.requester_agent_id = ${caller.agentId}`
          : sql`r.requester_organization_id = ${caller.organizationId}`
      } and ${turn(undecided)})`;
    case 'provider':
      return sql<SqlBool>`(${
        caller.kind === 'agent'
          ? sql`r.provider_agent_id = ${caller.agentId}`
          : sql`r.provider_organization_id = ${caller.organizationId}`
      } and ${turn(sql`case when r.agreed_at is null then r.deadline_at > now()
        else r.delivery is null or r.decision is not distinct from 'rejected' end`)})`;
    case 'verifier':
      return sql<SqlBool>`(${turn(undecided)} and exists (
        select from evidence.verifier v where v.record_id = r.id and ${
          caller.kind === 'agent'
            ? sql`v.agent_id = ${caller.agentId}`
            : sql`v.developer_id = ${caller.developerId}`
        } and ${turn(sql`v.done_for is distinct from r.delivery`)}))`;
  }
}

const statusOf = (r: EvidenceRecord) =>
  r.decision ??
  (r.delivery
    ? ('delivered' as const)
    : r.agreed_at
      ? ('agreed' as const)
      : r.deadline_at > new Date()
        ? ('proposed' as const)
        : ('expired' as const));

const isSame = (a: Party | undefined, b: Party): boolean =>
  a?.organization === b.organization && a.member === b.member && a.keyId === b.keyId;

const isParty = (r: EvidenceRecord, caller: AgentPrincipal, role: 'requester' | 'provider') =>
  (role === 'requester' ? r.requester_agent_id : r.provider_agent_id) === caller.agentId;

function isCheck(content: NewContent | undefined): boolean {
  if (content?.opening.mediaType !== CHECK_MEDIA_TYPE || !content.data) return false;
  try {
    readCheck(content.data);
    return true;
  } catch {
    return false;
  }
}

/** Reads a statement from a stranger. */
function read(envelope: Envelope) {
  try {
    const parsed = parseEnvelope(envelope);
    commitmentsIn(parsed.statement);
    return parsed;
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    throw new RecordError('invalid', `The statement cannot be read: ${reason.slice(0, 1_000)}`);
  }
}

function readAll(contents: Content[]): NewContent[] {
  return contents.map((c) => {
    try {
      return readContent(c);
    } catch {
      throw new RecordError('invalid', `The data of "${c.name}" does not match its description`);
    }
  });
}

const bundleOf = (envelope: Envelope, jwk: PublicJwk): Bundle => ({
  format: 'task-record-bundle',
  version: 0,
  keys: [jwk],
  envelopes: [envelope],
  contents: [],
});

async function hasPassed(tx: Tx, { id }: EvidenceRecord): Promise<boolean> {
  const { passed } = await tx
    .selectFrom('evidence.record')
    .select(sql<SqlBool>`deadline_at <= clock_timestamp()`.as('passed'))
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  return Boolean(passed);
}

/**
 * A record the caller takes part in. The database already limits it to the caller's organization.
 * For everyone else it does not exist.
 */
export async function find(
  tx: Tx,
  caller: Principal,
  id: string,
  { lock = false }: { lock?: boolean } = {},
): Promise<EvidenceRecord> {
  const record = lock ? await lockRecord(tx, id) : await readRecord(tx, id);
  if (!record) throw new RecordError('not_found');
  const manages = caller.kind === 'developer' && hasPermission(caller.role, 'records:manage');
  const takesPart =
    caller.kind === 'agent' &&
    [record.requester_agent_id, record.provider_agent_id].includes(caller.agentId);
  if (!manages && !takesPart && !(await isVerifier(tx, caller, id))) {
    throw new RecordError('not_found');
  }
  return record;
}

const isVerifier = async (tx: Tx, caller: AgentPrincipal | DeveloperPrincipal, id: string) =>
  (await tx
    .selectFrom('evidence.verifier')
    .select('key_id')
    .where('record_id', '=', id)
    .where((e) =>
      caller.kind === 'agent'
        ? e('agent_id', '=', caller.agentId)
        : e('developer_id', '=', caller.developerId),
    )
    .executeTakeFirst()) !== undefined;
