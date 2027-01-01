import {
  Kysely,
  PostgresDialect,
  sql,
  type ColumnType,
  type Generated,
  type GeneratedAlways,
  type Transaction,
} from 'kysely';
import pg from 'pg';
import type { Envelope, Opening, PublicJwk, StatementKind } from '@bothsigned/evidence';

type CreatedAt = ColumnType<Date, never, never>;
/** For views. */
type ReadOnly<T> = ColumnType<T, never, never>;
/** The parts of a stored Agent Card that the server reads. The registry validates all of it. */
export interface AgentCard {
  name: string;
  description: string;
  version: string;
  supportedInterfaces: Record<string, unknown>[];
  skills: { id: string; name: string; tags: string[] }[];
  [field: string]: unknown;
}
export type Role = 'owner' | 'admin' | 'member';
export type TaskState =
  | 'submitted'
  | 'working'
  | 'input_required'
  | 'auth_required'
  | 'completed'
  | 'failed'
  | 'canceled'
  | 'rejected';
export type AgentStatus = 'active' | 'suspended' | 'revoked';

/** Kept in step with the migrated database by schema.integration.test.ts. */
export interface Database {
  'core.outbox_event': {
    id: Generated<string>;
    organization_id: string;
    type: string;
    payload: ColumnType<Record<string, unknown>, string, never>;
    created_at: ColumnType<Date, never, never>;
    published_at: ColumnType<Date | null, never, Date>;
  };
  'identity.organization': {
    id: string;
    name: string;
    status: Generated<'active' | 'suspended'>;
    created_at: CreatedAt;
  };
  'identity.developer': {
    id: Generated<string>;
    organization_id: string;
    email: string;
    name: string;
    role: Role;
    disabled_at: Date | null;
    created_at: CreatedAt;
  };
  'identity.api_key': {
    id: Generated<string>;
    organization_id: string;
    developer_id: string;
    name: string;
    secret_hash: Buffer;
    expires_at: Date | null;
    revoked_at: Date | null;
    last_used_at: Date | null;
    created_at: CreatedAt;
  };
  'identity.agent': {
    id: Generated<string>;
    organization_id: string;
    name: string;
    status: Generated<AgentStatus>;
    created_at: CreatedAt;
  };
  'identity.agent_key': {
    id: Generated<string>;
    organization_id: string;
    agent_id: string;
    key_id: string;
    public_jwk: ColumnType<PublicJwk, string, never>;
    valid_from: CreatedAt;
    expires_at: Date | null;
    revoked_at: Date | null;
    revocation_reason: string | null;
  };
  'identity.key_challenge': {
    id: Generated<string>;
    organization_id: string;
    agent_id: string;
    nonce_hash: Buffer;
    expires_at: Date;
  };
  'identity.audit_event': {
    id: Generated<string>;
    organization_id: string;
    actor_type: 'developer' | 'operator' | 'agent';
    actor_id: string | null;
    action: string;
    target_id: string;
    details: ColumnType<Record<string, unknown>, string, never>;
    created_at: CreatedAt;
  };
  'identity.server_key': {
    kid: string;
    public_jwk: ColumnType<PublicJwk, string, never>;
    encrypted_private_key: Buffer;
    created_at: CreatedAt;
    retire_at: Date | null;
  };
  'identity.domain': {
    id: Generated<string>;
    organization_id: string;
    domain: string;
    token: string;
    verified_at: Date | null;
    created_at: CreatedAt;
  };
  'identity.verified_domain': {
    organization_id: ReadOnly<string>;
    domain: ReadOnly<string>;
  };
  'identity.public_agent': {
    agent_id: ReadOnly<string>;
    organization_id: ReadOnly<string>;
    organization_name: ReadOnly<string>;
    verified_domains: ReadOnly<string[]>;
  };
  'registry.card_version': {
    agent_id: string;
    number: number;
    organization_id: string;
    card: ColumnType<AgentCard, string, never>;
    card_sha256: string;
    signed_by_key_id: string | null;
    published_at: CreatedAt;
  };
  'registry.listing': {
    agent_id: string;
    organization_id: string;
    position: Generated<string>;
    status: 'listed' | 'withdrawn';
    current_number: number;
    search: string;
    tags: string[];
    bindings: string[];
    updated_at: Date;
  };
  'registry.public_listing': {
    agent_id: ReadOnly<string>;
    position: ReadOnly<string>;
    search: ReadOnly<string>;
    tags: ReadOnly<string[]>;
    bindings: ReadOnly<string[]>;
    current_number: ReadOnly<number>;
    organization_id: ReadOnly<string>;
    organization_name: ReadOnly<string>;
    verified_domains: ReadOnly<string[]>;
  };
  'registry.public_card_version': {
    agent_id: ReadOnly<string>;
    number: ReadOnly<number>;
    card: ReadOnly<AgentCard>;
    card_sha256: ReadOnly<string>;
    signed_by_key_id: ReadOnly<string | null>;
    published_at: ReadOnly<Date>;
  };
  'access.permission_grant': {
    id: string;
    organization_id: string;
    parent_id: string | null;
    path: string[];
    holder_organization_id: string;
    holder_agent_id: string;
    actions: string[];
    resources: string[];
    limits: ColumnType<Record<string, number>, string, never>;
    delegations_left: number;
    expires_at: Date;
    issued_by_type: 'developer' | 'agent';
    issued_by_id: string;
    created_at: CreatedAt;
    revoked_at: Date | null;
    revocation_reason: string | null;
  };
  'access.policy_version': {
    organization_id: string;
    number: number;
    policy: string;
    created_by: string;
    created_at: CreatedAt;
  };
  'access.decision': {
    id: Generated<string>;
    organization_id: string;
    asked_by: string;
    subject: string;
    action: string;
    resource: string;
    input: ColumnType<Record<string, string | number | boolean>, string, never>;
    allowed: boolean;
    reason: string;
    grant_path: string[] | null;
    policy_number: number | null;
    created_at: CreatedAt;
  };
  'execution.inbox': {
    agent_id: string;
    organization_id: string;
    accepting: boolean;
    max_attempts: number;
    attempt_seconds: number;
    task_seconds: number;
    updated_at: Generated<Date>;
  };
  'execution.task': {
    id: string;
    requester_organization_id: string;
    requester_agent_id: string;
    provider_organization_id: string;
    provider_agent_id: string;
    context_id: string;
    state: Generated<TaskState>;
    failure: 'attempts' | 'deadline' | null;
    attempt: Generated<number>;
    max_attempts: number;
    attempt_seconds: number;
    available_at: Generated<Date>;
    lease: string | null;
    lease_expires_at: Date | null;
    deadline_at: Date;
    record_id: string | null;
    last_sequence: Generated<number>;
    bytes: Generated<number>;
    created_at: CreatedAt;
    state_changed_at: Generated<Date>;
  };
  'execution.task_event': {
    task_id: string;
    sequence: number;
    type: 'message' | 'status' | 'artifact';
    data: ColumnType<Record<string, unknown>, string, never>;
    attempt: number;
    sender_agent_id: string | null;
    recipient_agent_id: string | null;
    key: string | null;
    digest: string | null;
    created_at: CreatedAt;
  };
  'execution.webhook': {
    id: Generated<string>;
    organization_id: string;
    task_id: string;
    config_id: string;
    url: string;
    secrets: Buffer;
    sent_sequence: number;
    attempts: Generated<number>;
    next_attempt_at: Date | null;
    stopped_at: Date | null;
    last_error: string | null;
    created_at: CreatedAt;
  };
  'evidence.witness_key': {
    key_id: string;
    public_jwk: ColumnType<PublicJwk, string, never>;
    current: boolean;
    created_at: CreatedAt;
  };
  'evidence.reviewer_key': {
    key_id: string;
    organization_id: string;
    developer_id: string;
    public_jwk: ColumnType<PublicJwk, string, never>;
    created_at: CreatedAt;
    revoked_at: Date | null;
  };
  'evidence.public_reviewer': {
    key_id: ReadOnly<string>;
    public_jwk: ReadOnly<PublicJwk>;
    organization_id: ReadOnly<string>;
    developer_id: ReadOnly<string>;
  };
  'evidence.record': {
    id: string;
    position: GeneratedAlways<string>;
    requester_organization_id: string;
    requester_agent_id: string;
    provider_organization_id: string;
    provider_agent_id: string;
    verifier_organization_ids: string[];
    witness_key_id: string;
    deadline_at: Date;
    head: string;
    statements: Generated<number>;
    bytes: Generated<number>;
    agreed_at: Date | null;
    delivery: string | null;
    decision: 'accepted' | 'rejected' | null;
    deadline_missed: Generated<boolean>;
    check_at: Date | null;
    check_attempts: Generated<number>;
    created_at: CreatedAt;
    updated_at: Generated<Date>;
  };
  'evidence.verifier': {
    record_id: string;
    key_id: string;
    organization_id: string | null;
    agent_id: string | null;
    developer_id: string | null;
    done_for: string | null;
  };
  'evidence.statement': {
    record_id: string;
    sequence: number;
    digest: string;
    kind: StatementKind;
    payload: Buffer;
    received_at: CreatedAt;
  };
  'evidence.signature': {
    position: GeneratedAlways<string>;
    record_id: string;
    sequence: number;
    key_id: string;
    public_jwk: ColumnType<PublicJwk, string, never>;
    value: Buffer;
    received_at: CreatedAt;
  };
  'evidence.content': {
    record_id: string;
    commitment: string;
    organization_id: string;
    opening: ColumnType<Opening | null, string, null>;
    data: Buffer | null;
    created_at: CreatedAt;
    deleted_at: Date | null;
    recorded_at: Date | null;
  };
  'evidence.hold': {
    record_id: string;
    organization_id: string;
    until: Date;
    created_at: CreatedAt;
  };
  'evidence.log_entry': {
    index: string;
    record_id: string;
    sequence: number;
    key_id: string;
  };
  'evidence.log_node': {
    level: number;
    index: string;
    hash: Buffer;
  };
  'evidence.unlogged': {
    position: string;
    record_id: string;
    sequence: number;
    key_id: string;
  };
  'evidence.checkpoint': {
    size: string;
    envelope: ColumnType<Envelope, string, never>;
    created_at: CreatedAt;
  };
  'identity.deployment': {
    only_row: Generated<boolean>;
    public_url: string;
  };
  'core.processed_event': {
    event_id: string;
    handler: string;
    processed_at: ColumnType<Date, never, never>;
  };
}
export type Db = Kysely<Database>;
export type Tx = Transaction<Database>;

export function createDatabase(url: string, onError: (error: Error) => void): Db {
  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 30_000,
  });
  // Without a listener, a dropped idle connection would crash the process.
  pool.on('error', onError);
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Runs work as one organization. The setting lasts only for this transaction, so a pooled
 * connection cannot carry it into another request.
 */
export async function withOrganization<T>(
  db: Db,
  organizationId: string,
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  if (!UUID.test(organizationId)) throw new TypeError('organizationId must be a UUID');
  return db.transaction().execute(async (tx) => {
    await sql`select set_config('app.organization_id', ${organizationId}, true)`.execute(tx);
    return work(tx);
  });
}

/** True when a row broke a uniqueness rule (PostgreSQL error 23505). */
export const isUniqueViolation = (error: unknown): boolean =>
  error instanceof pg.DatabaseError && error.code === '23505';
