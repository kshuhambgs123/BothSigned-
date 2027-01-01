import {
  CHECK_MEDIA_TYPE,
  generateSigner,
  prepareContent,
  readContent,
  sha256Hex,
  signerFromPrivateKey,
  TaskRecord,
  type Bundle,
  type CheckDefinition,
  type Content,
  type Envelope,
  type PreparedContent,
  type Signer,
  type Terms,
  type VerificationReport,
} from '@bothsigned/evidence';
import { KeyObject, randomUUID } from 'node:crypto';
import request from 'supertest';
import { expect } from 'vitest';
import { EvidenceWorker } from '../src/evidence/evidence.worker.js';
import { WitnessKeys, witnessParty } from '../src/evidence/witness-keys.js';
import { VerificationWorker } from '../src/verification/verification.worker.js';
import { Client, PUBLIC_URL, type TestAgent } from './identity-client.js';
import { silent, taskWorld, type Answer } from './task-world.js';

/** The same in all tests, because they share one database. */
export const EVIDENCE_KEY = 'ef'.repeat(32);

export interface RecordView {
  id: string;
  status: string;
  head: string;
  statements: number;
  report: VerificationReport;
}
export const view = (res: Answer) => res.body as RecordView;
export const detail = (res: Answer) => (res.body as { detail?: string }).detail ?? '';
export const now = () => new Date().toISOString();

export const text = (value: string, name = 'Text') =>
  prepareContent(Buffer.from(value), { name, mediaType: 'text/plain' });
export const json = (value: unknown, name = 'result.json') =>
  prepareContent(Buffer.from(JSON.stringify(value)), { name, mediaType: 'application/json' });
export const rule = (definition: CheckDefinition) =>
  prepareContent(Buffer.from(JSON.stringify(definition)), {
    name: 'Check',
    mediaType: CHECK_MEDIA_TYPE,
  });
export const atLeast = (min: number): CheckDefinition => ({
  check: 'count',
  artifact: 0,
  of: 'items',
  pointer: '',
  min,
});

export const signerOf = (agent: TestAgent): Signer =>
  signerFromPrivateKey(KeyObject.from(agent.keys.privateKey));

/** The SHA-256 of the agreement's exact bytes. */
export const agreementHash = (record: TaskRecord) =>
  sha256Hex(Buffer.from(record.agreement.payload, 'base64'));

const organizationOf = (agent: TestAgent) => agent.uri.split('/agents/')[0]!;
export const partyOf = (agent: TestAgent) => ({
  organization: organizationOf(agent),
  member: agent.uri,
  keyId: agent.keyId,
});

/** `taskWorld` with a witness whose clock the test controls. */
export async function evidenceWorld(valkeyNumber: number, database?: string) {
  const world = await taskWorld(valkeyNumber, database);
  const keys = new WitnessKeys([EVIDENCE_KEY]);
  const witness = keys.signers[0]!;
  const witnessing = new EvidenceWorker(world.workerDb, keys, 30, silent);
  const checking = new VerificationWorker(world.workerDb, keys, silent);
  await witnessing.registerKeys();

  const submit = (agent: TestAgent, id: string, envelope: Envelope, contents: Content[] = []) =>
    world.as(agent, 'post', `/v1/agent/records/${id}/statements`, { envelope, contents });
  const propose = (agent: TestAgent, envelope: Envelope, contents: Content[] = []) =>
    world.as(agent, 'post', '/v1/agent/records', { envelope, contents });
  const read = (agent: TestAgent, id: string) => world.as(agent, 'get', `/v1/agent/records/${id}`);
  const bundle = async (agent: TestAgent, id: string, data = false) => {
    const res = await world.as(agent, 'get', `/v1/agent/records/${id}/bundle?data=${data}`);
    expect(res.status, res.text).toBe(200);
    return res.body as Bundle;
  };
  const upload = async (
    agent: TestAgent,
    id: string,
    commitment: string,
    data: Buffer,
  ): Promise<Answer> => {
    const path = `/v1/agent/records/${id}/contents/${commitment}`;
    return request(world.app.getHttpServer())
      .put(path)
      .set(await world.headersFor(agent, 'put', path))
      .set('content-type', 'application/octet-stream')
      .send(data);
  };

  type Organization = Awaited<ReturnType<typeof world.newOrganization>>;
  /** Registers a key with which this person signs verdicts. */
  async function reviewer(client: Client, organizationId: string, developerId: string) {
    const signer = generateSigner();
    const organization = `${PUBLIC_URL}/v1/organizations/${organizationId}`;
    const member = `${organization}/developers/${developerId}`;
    const proof = await signer.sign(
      Buffer.from(`BothSigned reviewer key\n${member}\n${signer.keyId}`),
    );
    const res: Answer = await client.post('/v1/reviewer-keys', {
      publicKey: signer.publicJwk,
      proof: Buffer.from(proof).toString('base64'),
    });
    expect(res.status, res.text).toBe(201);
    const party = { organization, member, keyId: signer.keyId };
    expect(res.body).toMatchObject({ party });
    return { client, signer, party, developerId };
  }
  /** Another person of an organization, with a key for verdicts. */
  async function newReviewer(org: Organization, role = 'member') {
    const added = await org.client
      .post('/v1/developers', { email: `${randomUUID()}@example.com`, name: 'Rita', role })
      .expect(201);
    const { id } = added.body as { id: string };
    const key = await org.client.post('/v1/api-keys', { name: 'k', developerId: id }).expect(201);
    const client = new Client(world.app, (key.body as { apiKey: string }).apiKey);
    return reviewer(client, org.organizationId, id);
  }

  /** Two agents of different organizations, and the terms they could agree on. */
  async function parties() {
    const { buyers, sellers, buyer, seller, ...rest } = await world.pair();
    const about = text('Clean the customer list', 'Task');
    const check = rule(atLeast(2));
    const contents = [about.content, check.content];
    const termsWith = (change: Partial<Terms> = {}): Terms => ({
      about: about.commitment,
      requester: partyOf(buyer),
      provider: partyOf(seller),
      witness: witnessParty(PUBLIC_URL, witness.keyId),
      inputs: [],
      criteria: [
        {
          id: 'rows',
          method: 'deterministic',
          definition: check.commitment,
          verifier: witness.keyId,
        },
      ],
      verifiers: [witnessParty(PUBLIC_URL, witness.keyId)],
      deadline: new Date(Date.now() + 3_600_000).toISOString(),
      ...change,
    });
    const draft = (change: Partial<Terms> = {}, id: string = randomUUID()) =>
      TaskRecord.propose(id, termsWith(change), signerOf(buyer), now());

    /** An agreement that both have signed. */
    async function agree(change: Partial<Terms> = {}, more: Content[] = []) {
      const id = randomUUID();
      const proposal = await draft(change, id);
      const used = proposal.terms.criteria.map((c) => c.definition).concat(proposal.terms.about);
      const proposed = await propose(buyer, proposal.latest, [
        ...contents.filter((c) => used.includes(readContent(c).commitment)),
        ...more,
      ]);
      expect(proposed.status, proposed.text).toBe(201);
      const signed = await countersign(id);
      expect(signed.status, signed.text).toBe(200);
      return id;
    }
    async function countersign(id: string, agent = seller) {
      const record = TaskRecord.load(await bundle(seller, id));
      await record.countersign(signerOf(agent));
      const { signatures } = record.agreement;
      return world.as(agent, 'post', `/v1/agent/records/${id}/signatures`, {
        statement: agreementHash(record),
        signature: signatures.at(-1),
      });
    }
    /** Signs the next statement of a record, as read from the server. */
    async function next(
      reader: TestAgent,
      id: string,
      sign: (record: TaskRecord) => Promise<unknown>,
    ) {
      const record = TaskRecord.load(await bundle(reader, id));
      await sign(record);
      return record.latest;
    }
    async function deliver(id: string, artifact: PreparedContent, withData = true) {
      const envelope = await next(seller, id, (r) =>
        r.deliver([artifact.commitment], signerOf(seller), now()),
      );
      return submit(seller, id, envelope, [withData ? artifact.content : artifact.opening]);
    }
    async function decide(id: string, decision: 'accepted' | 'rejected') {
      const envelope = await next(buyer, id, (r) => r.outcome(decision, signerOf(buyer), now()));
      return submit(buyer, id, envelope);
    }
    /** Agreed, delivered with two rows, checked and accepted. */
    async function complete() {
      const id = await agree();
      expect((await deliver(id, json([1, 2]))).status).toBe(200);
      await runChecks(id);
      const accepted = await decide(id, 'accepted');
      expect(accepted.status, accepted.text).toBe(200);
      return id;
    }
    return {
      ...rest,
      buyers,
      sellers,
      buyer,
      seller,
      about,
      check,
      contents,
      termsWith,
      draft,
      agree,
      countersign,
      next,
      deliver,
      decide,
      complete,
    };
  }

  /** Runs due checks until this record has none left. Other tests may run them as well. */
  async function runChecks(id: string) {
    await expect
      .poll(
        async () => {
          await checking.startChecks();
          await checking.checksDone();
          const { rows } = await world.admin.query(
            `select 1 from evidence.record
             where id = $1 and check_at is not null and (check_at <= now() or check_attempts > 0)`,
            [id],
          );
          return rows.length;
        },
        { timeout: 20_000, interval: 50 },
      )
      .toBe(0);
  }
  /** Waits until everything accepted so far is in the log. Other tests may be adding to it. */
  async function log() {
    const last = await world.admin.query<{ n: string | null }>(
      'select max(position) as n from evidence.unlogged',
    );
    await expect
      .poll(
        async () => {
          await witnessing.extendLog();
          const { rows } = await world.admin.query(
            'select 1 from evidence.unlogged where position <= $1 limit 1',
            [last.rows[0]!.n],
          );
          return rows.length;
        },
        { timeout: 10_000, interval: 20 },
      )
      .toBe(0);
  }
  /** Changes stored evidence the way only the operator of the database could. */
  async function tamper(query: string, values: unknown[]) {
    const client = await world.admin.connect();
    try {
      await client.query('begin');
      await client.query('set local session_replication_role = replica');
      const { rowCount } = await client.query(query, values);
      await client.query('commit');
      return rowCount;
    } finally {
      client.release();
    }
  }

  return {
    ...world,
    keys,
    witness,
    witnessing,
    checking,
    submit,
    propose,
    read,
    bundle,
    reviewer,
    newReviewer,
    upload,
    parties,
    runChecks,
    log,
    tamper,
  };
}
