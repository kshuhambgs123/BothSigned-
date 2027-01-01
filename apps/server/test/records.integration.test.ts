import {
  generateSigner,
  signEnvelope,
  TaskRecord,
  verifyBundle,
  type Bundle,
  type Terms,
} from '@bothsigned/evidence';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { witnessParty } from '../src/evidence/witness-keys.js';
import {
  agreementHash,
  atLeast,
  detail,
  evidenceWorld,
  json,
  now,
  partyOf,
  rule,
  signerOf,
  text,
  view,
} from './evidence-world.js';
import { newKeys, PUBLIC_URL } from './identity-client.js';
import { message } from './task-world.js';

let world: Awaited<ReturnType<typeof evidenceWorld>>;
type Parties = Awaited<ReturnType<typeof world.parties>>;
let p: Parties;
beforeAll(async () => {
  world = await evidenceWorld(1);
  p = await world.parties();
});
afterAll(() => world.stop());

describe('a record from proposal to acceptance', () => {
  it('keeps what each side signed, and reports every property separately', async () => {
    const proposal = await p.draft();
    const proposed = await world.propose(p.buyer, proposal.latest, p.contents);
    expect(proposed.status, proposed.text).toBe(201);
    const { id } = view(proposed);
    expect(view(proposed)).toMatchObject({
      status: 'proposed',
      report: { agreement: 'unilateral', statements: [{ assurance: 'CLAIMED' }] },
    });

    expect(view(await p.countersign(id))).toMatchObject({
      status: 'agreed',
      report: { agreement: 'mutual', statements: [{ assurance: 'SIGNED' }] },
    });
    const event = await p.next(p.seller, id, (r) =>
      r.event({ actor: 'provider', action: 'files.read', contents: [] }, signerOf(p.seller), now()),
    );
    expect((await world.submit(p.seller, id, event)).status).toBe(200);
    expect(view(await p.deliver(id, json([1, 2])))).toMatchObject({
      status: 'delivered',
      report: { correctness: { status: 'not-checked' }, outcome: 'none' },
    });

    await world.runChecks(id);
    expect(view(await world.read(p.buyer, id))).toMatchObject({
      status: 'delivered',
      report: { correctness: { status: 'passed', independent: true } },
    });
    expect((await p.decide(id, 'accepted')).status).toBe(200);
    await world.log();

    const done = view(await world.read(p.seller, id));
    expect(done).toMatchObject({
      status: 'accepted',
      statements: 5,
      report: {
        integrity: { ok: true, problems: [] },
        authenticity: { ok: true, problems: [] },
        completeness: 'matches-expected-head',
        keyTrust: { status: 'vouched' },
        log: { status: 'included' },
        outcome: 'accepted',
      },
    });
    expect(done.report.statements.map((s) => `${s.kind} ${s.assurance}`)).toEqual([
      'agreement SIGNED',
      'event SIGNED',
      'delivery VERIFIED',
      'verdict SIGNED',
      'outcome SIGNED',
    ]);
  });

  it('exports the same proof for both sides, which needs no server to verify', async () => {
    const id = await p.complete();
    await world.log();
    const [ours, theirs] = await Promise.all([
      world.bundle(p.buyer, id, true),
      world.bundle(p.seller, id, true),
    ]);
    expect(ours).toEqual(theirs);
    const trustedKeys = [p.buyer, p.seller].map(partyOf);
    trustedKeys.push(witnessParty(PUBLIC_URL, world.witness.keyId));
    expect(verifyBundle(ours, { trustedKeys })).toMatchObject({
      keyTrust: { status: 'trusted' },
      contents: { referenced: 4, described: 4, withData: 4 },
      correctness: { status: 'passed' },
      outcome: 'accepted',
    });
  });

  it('lets the provider deliver again after a rejection', async () => {
    const id = await p.agree();
    await p.deliver(id, json([1]));
    expect(view(await p.decide(id, 'rejected'))).toMatchObject({ status: 'rejected' });
    const again = await p.deliver(id, json([1, 2, 3]));
    expect(view(again)).toMatchObject({ status: 'delivered', report: { outcome: 'none' } });
  });

  it('shows the history with the time at which everything was received', async () => {
    const id = await p.complete();
    await world.log();
    const res = await world.as(p.buyer, 'get', `/v1/agent/records/${id}/history`);
    const { items } = res.body as {
      items: {
        kind: string;
        statement: { predicate: object };
        received_at: string;
        signatures: { key_id: string; log_index: number }[];
      }[];
    };
    expect(items.map((i) => i.kind)).toEqual(['agreement', 'delivery', 'verdict', 'outcome']);
    expect(items[0]!.signatures.map((s) => s.key_id)).toEqual([p.buyer.keyId, p.seller.keyId]);
    expect(items[2]!.statement.predicate).toMatchObject({
      results: [{ criterionId: 'rows', result: 'pass', tool: 'bothsigned/count@1' }],
    });
    const positions = items.flatMap((i) => i.signatures.map((s) => s.log_index));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });
});

describe('repeated and simultaneous requests', () => {
  it('accepts the same request again without doing anything twice', async () => {
    const proposal = await p.draft();
    const all = await Promise.all(
      Array.from({ length: 5 }, () => world.propose(p.buyer, proposal.latest, p.contents)),
    );
    expect(all.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    const { id } = view(all[0]!);
    const signed = await Promise.all([p.countersign(id), p.countersign(id), p.countersign(id)]);
    expect(signed.map((r) => r.status)).toEqual([200, 200, 200]);

    const result = json([1, 2]);
    const delivery = await p.next(p.seller, id, (r) =>
      r.deliver([result.commitment], signerOf(p.seller), now()),
    );
    const sent = await Promise.all(
      Array.from({ length: 5 }, () => world.submit(p.seller, id, delivery, [result.content])),
    );
    expect(sent.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(view(await world.read(p.buyer, id)).statements).toBe(2);
  });

  it('accepts only one of two different statements on top of the same one', async () => {
    const id = await p.agree();
    const event = (action: string) =>
      p.next(p.seller, id, (r) =>
        r.event({ actor: 'provider', action, contents: [] }, signerOf(p.seller), now()),
      );
    const both = await Promise.all([event('a.one'), event('a.two')]);
    const answers = await Promise.all(both.map((e) => world.submit(p.seller, id, e)));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    const refused = answers.find((a) => a.status === 409)!;
    const { head, report } = view(await world.read(p.buyer, id));
    expect(detail(refused)).toContain(head);
    expect(report.integrity.ok).toBe(true);
  });

  it('does not let two records use one ID, also not across organizations', async () => {
    const id = await p.agree();
    const again = await p.draft({}, id);
    expect((await world.propose(p.buyer, again.latest, p.contents)).status).toBe(409);
    const others = await world.parties();
    const taken = await others.draft({}, id);
    expect((await world.propose(others.buyer, taken.latest, others.contents)).status).toBe(409);
  });
});

describe('invalid evidence is refused', () => {
  it('when a byte of the statement or of the signature was changed', async () => {
    const id = await p.agree();
    const result = json([1, 2]);
    const good = await p.next(p.seller, id, (r) =>
      r.deliver([result.commitment], signerOf(p.seller), now()),
    );
    const payload = Buffer.from(good.payload, 'base64').toString();
    const changed = {
      ...good,
      payload: Buffer.from(payload.replace('Z', '1Z')).toString('base64'),
    };
    const signature = Buffer.from(good.signatures[0]!.sig, 'base64');
    signature[5]! ^= 1;
    const damaged = {
      ...good,
      signatures: [{ ...good.signatures[0]!, sig: signature.toString('base64') }],
    };
    for (const envelope of [changed, damaged]) {
      const res = await world.submit(p.seller, id, envelope, [result.content]);
      expect(res.status, res.text).toBe(400);
    }
    expect(view(await world.read(p.seller, id)).statements).toBe(1);
  });

  it('when someone else signed it, or signs for someone else', async () => {
    const id = await p.agree();
    const by = (signer = signerOf(p.seller)) =>
      p.next(p.seller, id, (r) =>
        r.event({ actor: 'provider', action: 'a.b', contents: [] }, signer, now()),
      );
    // An unknown key, a key of the other side, and the right key sent by the other side.
    expect((await world.submit(p.seller, id, await by(generateSigner()))).status).toBe(403);
    expect((await world.submit(p.seller, id, await by(signerOf(p.buyer)))).status).toBe(403);
    expect((await world.submit(p.buyer, id, await by())).status).toBe(403);
  });

  it('when a party does what only another one may do', async () => {
    const id = await p.agree();
    const byBuyer = await p.next(p.buyer, id, (r) =>
      r.deliver([p.about.commitment], signerOf(p.buyer), now()),
    );
    expect(detail(await world.submit(p.buyer, id, byBuyer))).toContain('no role in this record');
    await p.deliver(id, json([1]));
    const ownWork = await p.next(p.seller, id, (r) =>
      r.outcome('accepted', signerOf(p.seller), now()),
    );
    expect((await world.submit(p.seller, id, ownWork)).status).toBe(400);
    const ownVerdict = await p.next(p.seller, id, (r) =>
      r.verdict(
        [{ criterionId: 'rows', result: 'pass', method: 'deterministic', tool: 'mine@1' }],
        signerOf(p.seller),
        now(),
      ),
    );
    expect((await world.submit(p.seller, id, ownVerdict)).status).toBe(400);
    const observation = await p.next(p.seller, id, (r) =>
      r.observe('deadline-missed', [], signerOf(p.seller), now()),
    );
    expect((await world.submit(p.seller, id, observation)).status).toBe(400);
  });

  it('when the record is not at that point', async () => {
    const proposal = await p.draft();
    const { id } = view(await world.propose(p.buyer, proposal.latest, p.contents));
    expect((await p.deliver(id, json([1]))).status).toBe(409);
    await p.countersign(id);
    await p.deliver(id, json([1, 2]));
    await p.decide(id, 'accepted');
    const late = await p.deliver(id, json([3]));
    expect(detail(late)).toContain('added after the work was accepted');
  });

  it('when contents are missing, unrelated or do not match', async () => {
    const id = await p.agree();
    const result = json([1, 2]);
    const delivery = await p.next(p.seller, id, (r) =>
      r.deliver([result.commitment], signerOf(p.seller), now()),
    );
    const send = async (...contents: Parameters<typeof world.submit>[3] & object) =>
      detail(await world.submit(p.seller, id, delivery, contents));
    expect(await send()).toContain('Describe the content');
    expect(await send(result.content, text('other').content)).toContain('does not refer to');
    expect(await send(result.content, result.content)).toContain('given twice');
    const wrong = { ...result.content, data: Buffer.from('[1,3]').toString('base64') };
    expect(await send(wrong)).toContain('does not match its description');
    expect(await send({ ...result.content, name: 'other.json' })).toContain('does not refer to');
  });

  it('when it is an agreement, or the record is full', async () => {
    const id = await p.agree();
    const { envelopes } = await world.bundle(p.seller, id);
    const agreement = { ...envelopes[0]!, signatures: [envelopes[0]!.signatures[1]!] };
    const again = await world.submit(p.seller, id, agreement);
    expect([again.status, detail(again)]).toEqual([400, expect.stringContaining('agreement')]);
    const event = await p.next(p.seller, id, (r) =>
      r.event({ actor: 'provider', action: 'a.b', contents: [] }, signerOf(p.seller), now()),
    );
    const set = (n: number) =>
      world.admin.query('update evidence.record set statements = $2 where id = $1', [id, n]);
    await set(200);
    expect((await world.submit(p.seller, id, event)).status).toBe(413);
    await set(1);
    expect((await world.submit(p.seller, id, event)).status).toBe(200);
  });

  it('when it was signed with a revoked key, while older statements stay valid', async () => {
    const q = await world.parties();
    const id = await q.agree();
    await world.log();
    const event = await q.next(q.seller, id, (r) =>
      r.event({ actor: 'provider', action: 'a.b', contents: [] }, signerOf(q.seller), now()),
    );
    await world.as(q.seller, 'get', `/v1/agent/records/${id}`);
    await q.sellers.client
      .post(`/v1/agents/${q.seller.id}/keys/${q.seller.keyId}/revoke`, { reason: 'Stolen' })
      .expect(204);
    expect((await world.submit(q.seller, id, event)).status).not.toBe(200);
    expect(view(await world.read(q.buyer, id)).report).toMatchObject({
      authenticity: { ok: true },
      keyTrust: { status: 'vouched' },
    });
  });

  it('when it names a grant that the actor does not hold', async () => {
    const id = await p.agree();
    const { body } = await p.sellers.client
      .post('/v1/grants', {
        holder: p.buyer.uri,
        actions: ['files.read'],
        resources: ['files:a/'],
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      })
      .expect(201);
    const grant = (body as { id: string }).id;
    const use = async (action: string, actor: 'requester' | 'provider' = 'requester') => {
      const signer = actor === 'requester' ? p.buyer : p.seller;
      const event = await p.next(signer, id, (r) =>
        r.event({ actor, action, grant, contents: [] }, signerOf(signer), now()),
      );
      return (await world.submit(signer, id, event)).status;
    };
    expect(await use('files.read', 'provider')).toBe(400);
    expect(await use('files.delete')).toBe(400);
    expect(await use('files.read')).toBe(200);
    // The requester may report what the provider did, but not that it used this grant.
    const report = async (change: object) => {
      const event = await p.next(p.buyer, id, (r) =>
        r.event(
          { actor: 'provider', action: 'files.read', contents: [], ...change },
          signerOf(p.buyer),
          now(),
        ),
      );
      return world.submit(p.buyer, id, event);
    };
    expect((await report({ grant })).status).toBe(400);
    const reported = view(await report({})).report.statements.at(-1);
    expect(reported).toMatchObject({ kind: 'event', assurance: 'CLAIMED' });
    await p.sellers.client.post(`/v1/grants/${grant}/revoke`, { reason: 'Done' }).expect(204);
    expect(await use('files.read')).toBe(400);
  });
});

describe('agreements that are refused', () => {
  const answer = async (change: Partial<Terms>, more: { from?: Parties } = {}) => {
    const q = more.from ?? p;
    const proposal = await q.draft(change);
    const res = await world.propose(q.buyer, proposal.latest, q.contents);
    return `${res.status} ${detail(res)}`;
  };
  const criterion = (change: Partial<Terms['criteria'][number]>) => ({
    criteria: [{ ...p.termsWith().criteria[0]!, ...change }],
  });

  it('name a requester, provider, witness or key that is not right', async () => {
    const terms = p.termsWith();
    const other = await world.parties();
    expect(await answer({ requester: { ...terms.requester, member: p.seller.uri } })).toMatch(
      /^400 You are not the requester/,
    );
    const sellerKey = { ...terms.provider, keyId: generateSigner().keyId };
    expect(await answer({ provider: sellerKey })).toMatch(/^400 The provider has no active key/);
    expect(
      await answer({
        provider: { ...terms.provider, organization: partyOf(p.buyer).organization },
      }),
    ).toMatch(/^400 The provider must be named/);
    expect(await answer({ provider: partyOf(other.seller) })).toMatch(/^403 You may not send/);
    expect(await answer({ witness: witnessParty(PUBLIC_URL, generateSigner().keyId) })).toMatch(
      /^400 The witness must be/,
    );
    const without = p.termsWith();
    delete without.witness;
    const proposal = await TaskRecord.propose(randomUUID(), without, signerOf(p.buyer), now());
    expect((await world.propose(p.buyer, proposal.latest, p.contents)).status).toBe(400);
  });

  it('have a deadline in the past or far in the future', async () => {
    const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
    expect(await answer({ deadline: days(-1) })).toMatch(/^400 The deadline/);
    expect(await answer({ deadline: days(400) })).toMatch(/^400 The deadline/);
  });

  it('give a verifier something it cannot or may not decide', async () => {
    const stranger = await world.parties();
    const verifiers = [partyOf(stranger.seller)];
    const external = { method: 'external', verifier: stranger.seller.keyId } as const;
    expect(await answer({ ...criterion(external), verifiers })).toMatch(/^403 You may not ask/);
    expect(await answer({ ...criterion({ ...external, method: 'human' }), verifiers })).toMatch(
      /people decide criteria/,
    );
    // A text is not a built-in check.
    expect(await answer(criterion({ definition: p.about.commitment }))).toMatch(
      /not a built-in check/,
    );
    expect(await answer(criterion({ method: 'external' }))).toMatch(/not a built-in check/);
    const both = [...p.termsWith().verifiers, partyOf(p.seller)];
    expect(await answer({ verifiers: both })).toMatch(/no criterion to decide/);
  });

  it('rely only on a model without saying so', async () => {
    const byModel = {
      ...criterion({ method: 'model', verifier: p.buyer.keyId }),
      verifiers: [partyOf(p.buyer)],
    };
    expect(await answer(byModel)).toMatch(/^400 All criteria rely on a model/);
    expect(await answer({ ...byModel, allowModelOnly: true })).toMatch(/^201/);
  });

  it('are signed by the provider first, or sent by someone else', async () => {
    const terms = p.termsWith();
    const bySeller = await TaskRecord.propose(randomUUID(), terms, signerOf(p.seller), now());
    expect((await world.propose(p.seller, bySeller.latest, p.contents)).status).toBe(400);
    const byBuyer = await p.draft();
    expect((await world.propose(p.seller, byBuyer.latest, p.contents)).status).toBe(403);
  });

  it('are signed with another key than the one they name', async () => {
    const q = await world.parties();
    const keys = await newKeys();
    const added = await q.buyers.client.addKey(q.buyer.id, keys);
    const { key_id: keyId } = added.body as { key_id: string };
    const other = { ...q.buyer, keys, keyId };
    const record = await q.draft();
    const payload = Buffer.from(record.latest.payload, 'base64');
    const envelope = await signEnvelope(record.latest.payloadType, payload, signerOf(other));
    const res = await world.propose(q.buyer, envelope, q.contents);
    expect([res.status, detail(res)]).toEqual([400, expect.stringContaining('no role')]);
  });

  it('name a verifier whose key belongs to someone else', async () => {
    const colleague = await p.buyers.client.createAgent();
    const person = await world.newReviewer(p.buyers);
    const swapped = { ...partyOf(colleague), keyId: p.buyer.keyId };
    const external = { method: 'external', verifier: swapped.keyId } as const;
    expect(await answer({ ...criterion(external), verifiers: [swapped] })).toMatch(
      /^400 .*the key is not its own/,
    );
    const elsewhere = { ...partyOf(colleague), organization: partyOf(p.seller).organization };
    const own = { method: 'external', verifier: colleague.keyId } as const;
    expect(await answer({ ...criterion(own), verifiers: [elsewhere] })).toMatch(
      /^400 .*the key is not its own/,
    );
    const renamed = { ...person.party, member: `${person.party.member}0` };
    const human = { method: 'human', verifier: renamed.keyId } as const;
    expect(await answer({ ...criterion(human), verifiers: [renamed] })).toMatch(
      /^400 .*the key is not its own/,
    );
    expect(await answer({ ...criterion(human), verifiers: [person.party] })).toMatch(/^201/);
    // Somebody who left the organization cannot decide anything any more.
    await p.buyers.client.post(`/v1/developers/${person.developerId}/disable`).expect(204);
    expect(await answer({ ...criterion(human), verifiers: [person.party] })).toMatch(
      /^400 .*not active/,
    );
  });

  it('call something a check without its media type', async () => {
    const plain = text(JSON.stringify(atLeast(1)));
    const proposal = await p.draft(criterion({ definition: plain.commitment }));
    const res = await world.propose(p.buyer, proposal.latest, [p.about.content, plain.content]);
    expect([res.status, detail(res)]).toEqual([400, expect.stringContaining('built-in check')]);
  });

  it('are too many for one provider to answer', async () => {
    const q = await world.parties();
    const propose = async () => {
      const { latest } = await q.draft();
      return (await world.propose(q.buyer, latest, q.contents)).status;
    };
    for (let i = 0; i < 5; i++) {
      const sent = await Promise.all(Array.from({ length: 20 }, propose));
      expect(new Set(sent)).toEqual(new Set([201]));
    }
    expect(await propose()).toBe(429);
  }, 30_000);

  it('lost a part before the provider signed', async () => {
    const record = await p.draft();
    const { id } = view(await world.propose(p.buyer, record.latest, p.contents));
    const path = `/v1/records/${id}/contents/${p.check.commitment}`;
    await p.buyers.client.delete(path).expect(204);
    const res = await p.countersign(id);
    expect([res.status, detail(res)]).toEqual([409, expect.stringContaining('deleted')]);
  });

  it('were already signed by both, or are not agreements', async () => {
    const record = await p.draft();
    await record.countersign(signerOf(p.seller));
    expect((await world.propose(p.buyer, record.latest, p.contents)).status).toBe(400);
    const junk = { ...record.latest, payload: Buffer.from('{}').toString('base64') };
    expect((await world.propose(p.buyer, junk, p.contents)).status).toBe(400);
  });

  it('cannot be signed for the provider, with other bytes or after the deadline', async () => {
    const record = await p.draft();
    const { id } = view(await world.propose(p.buyer, record.latest, p.contents));
    const sign = (statement: string, signature: object, agent = p.seller) =>
      world.as(agent, 'post', `/v1/agent/records/${id}/signatures`, { statement, signature });
    const signed = TaskRecord.load(record.toBundle());
    await signed.countersign(signerOf(p.seller));
    const signature = signed.agreement.signatures[1]!;
    expect((await sign(agreementHash(record), signature, p.buyer)).status).toBe(403);
    expect((await sign('ab'.repeat(32), signature)).status).toBe(400);
    const other = await p.draft();
    await other.countersign(signerOf(p.seller));
    const wrong = other.agreement.signatures[1]!;
    expect((await sign(agreementHash(record), wrong)).status).toBe(400);

    await world.admin.query(
      `update evidence.record set deadline_at = now() - interval '1 second' where id = $1`,
      [id],
    );
    const late = await sign(agreementHash(record), signature);
    expect([late.status, detail(late)]).toEqual([409, expect.stringContaining('deadline')]);
    expect(view(await world.read(p.buyer, id)).status).toBe('expired');
  });
});

describe('who can see and change a record', () => {
  it('hides records from agents and organizations that take no part', async () => {
    const id = await p.agree();
    const others = await world.parties();
    const colleague = await p.buyers.client.createAgent();
    const event = await p.next(p.buyer, id, (r) =>
      r.event({ actor: 'requester', action: 'a.b', contents: [] }, signerOf(p.buyer), now()),
    );
    for (const agent of [others.buyer, colleague]) {
      for (const path of ['', '/history', '/bundle', `/contents/${p.about.commitment}`]) {
        expect((await world.as(agent, 'get', `/v1/agent/records/${id}${path}`)).status).toBe(404);
      }
      expect((await world.submit(agent, id, event)).status).toBe(404);
      expect((await world.as(agent, 'get', '/v1/agent/records')).body).not.toMatchObject({
        items: [{ id }],
      });
    }
    await others.buyers.client.get(`/v1/records/${id}`).expect(404);
    await others.buyers.client.put(`/v1/records/${id}/hold`, { until: now() }).expect(400);
    await p.buyers.client.get(`/v1/records/${id}`).expect(200);
    await p.sellers.client.get(`/v1/records/${id}`).expect(200);
  });

  it('is enforced by the database as well', async () => {
    const id = await p.agree();
    const others = await world.parties();
    const rows = async (organization: string, table: string) => {
      const client = await world.admin.connect();
      try {
        await client.query('begin');
        await client.query('set local role bothsigned_app');
        await client.query("select set_config('app.organization_id', $1, true)", [organization]);
        const key = table === 'record' ? 'id' : 'record_id';
        return (await client.query(`select 1 from evidence.${table} where ${key} = $1`, [id]))
          .rowCount;
      } finally {
        await client.query('rollback');
        client.release();
      }
    };
    for (const table of ['record', 'verifier', 'statement', 'signature', 'content']) {
      expect(await rows(p.buyers.organizationId, table), table).toBeGreaterThan(0);
      expect(await rows(others.buyers.organizationId, table), table).toBe(0);
    }
  });

  it('lists records by role and by whose turn it is', async () => {
    const q = await world.parties();
    const list = async (agent: typeof q.buyer, query = '') => {
      const res = await world.as(agent, 'get', `/v1/agent/records?${query}`);
      return (res.body as { items: { id: string }[] }).items.map((i) => i.id);
    };
    const proposal = await q.draft();
    const { id: first } = view(await world.propose(q.buyer, proposal.latest, q.contents));
    expect(await list(q.seller, 'waiting=true')).toEqual([first]);
    expect(await list(q.buyer, 'waiting=true')).toEqual([]);
    await q.countersign(first);
    expect(await list(q.seller, 'waiting=true&role=provider')).toEqual([first]);
    await q.deliver(first, json([1, 2]));
    expect(await list(q.seller, 'waiting=true')).toEqual([]);
    expect(await list(q.buyer, 'waiting=true')).toEqual([first]);
    await q.decide(first, 'rejected');
    expect(await list(q.seller, 'waiting=true')).toEqual([first]);
    expect(await list(q.buyer, 'waiting=true')).toEqual([]);

    const second = await q.agree();
    expect(await list(q.buyer)).toEqual([second, first]);
    expect(await list(q.buyer, `before=${second}`)).toEqual([first]);
    expect(await list(q.buyer, 'limit=1')).toEqual([second]);
    expect(await list(q.buyer, 'role=provider')).toEqual([]);
  });
});

describe('tampering with the database', () => {
  const problems = async (id: string) => {
    const { report } = view(await world.read(p.buyer, id));
    return { ...report, intact: report.integrity.ok && report.authenticity.ok };
  };

  it('is not possible for the server itself', async () => {
    for (const table of ['statement', 'signature', 'log_entry', 'log_node', 'checkpoint']) {
      for (const role of ['bothsigned_app', 'bothsigned_worker']) {
        const client = await world.admin.connect();
        await client.query('begin');
        await client.query(`set local role ${role}`);
        await expect(client.query(`delete from evidence.${table}`)).rejects.toThrow('permission');
        await client.query('rollback');
        client.release();
      }
      await expect(world.admin.query(`delete from evidence.${table}`)).rejects.toThrow(
        'never changed',
      );
    }
  });

  it('is detected when a statement is changed, and nothing can be added any more', async () => {
    const id = await p.agree();
    await p.deliver(id, json([1]));
    await world.runChecks(id);
    const before = view(await world.read(p.buyer, id));
    expect(before.report.correctness.status).toBe('failed');
    const outcome = await p.next(p.buyer, id, (r) =>
      r.outcome('accepted', signerOf(p.buyer), now()),
    );
    const changed = await world.tamper(
      `update evidence.statement set payload = convert_to(
         replace(convert_from(payload, 'utf8'), '"result":"fail"', '"result":"pass"'), 'utf8')
       where record_id = $1 and kind = 'verdict'`,
      [id],
    );
    expect(changed).toBe(1);
    const report = await problems(id);
    expect(report.intact).toBe(false);
    expect(report.correctness).toEqual({ status: 'unavailable' });
    // Signed on top of what the buyer had seen before.
    const refused = await world.submit(p.buyer, id, outcome);
    expect([refused.status, detail(refused)]).toEqual([400, expect.stringContaining('not valid')]);
  });

  it('is detected when a statement is removed', async () => {
    const id = await p.complete();
    await world.tamper('delete from evidence.signature where record_id = $1 and sequence = 2', [
      id,
    ]);
    await world.tamper('delete from evidence.statement where record_id = $1 and sequence = 2', [
      id,
    ]);
    expect((await problems(id)).intact).toBe(false);
  });

  it('is detected when the last statement is removed', async () => {
    const id = await p.complete();
    await world.tamper('delete from evidence.signature where record_id = $1 and sequence = 3', [
      id,
    ]);
    await world.tamper('delete from evidence.statement where record_id = $1 and sequence = 3', [
      id,
    ]);
    expect(await problems(id)).toMatchObject({ intact: false, completeness: 'mismatch' });
  });

  it('is detected when a content is exchanged', async () => {
    const id = await p.complete();
    await world.tamper(
      `update evidence.content set opening = jsonb_set(opening, '{name}', '"other"')
       where record_id = $1 and opening->>'name' = 'Task'`,
      [id],
    );
    expect((await problems(id)).intact).toBe(false);
  });
});

describe('tasks with a signed record', () => {
  it('carry the record, which has to be agreed and can be used once', async () => {
    const proposal = await p.draft();
    const { id } = view(await world.propose(p.buyer, proposal.latest, p.contents));
    const send = (change: object = {}) =>
      p.send({ metadata: { bothsigned: { record: id } }, ...change });
    expect((await send()).status).toBe(400);
    await p.countersign(id);
    const messageId = randomUUID();
    const first = await send({ messageId });
    expect(first.status, first.text).toBe(200);
    const { task } = first.body as { task: { id: string; metadata: object } };
    expect(task.metadata).toMatchObject({ bothsigned: { record: id } });
    // The same message again is the same task. Another message is not.
    expect((await send({ messageId })).body).toMatchObject({ task: { id: task.id } });
    expect((await send()).status).toBe(409);
    expect((await p.claimOne()).task.metadata).toMatchObject({ bothsigned: { record: id } });
    const seen = await p.buyers.client.get(`/v1/tasks/${task.id}`).expect(200);
    expect(seen.body).toMatchObject({ record_id: id });
  });

  it('refuse the record of a colleague, of another provider and after the deadline', async () => {
    const q = await world.parties();
    const [colleague, second] = [
      await q.buyers.client.createAgent(),
      await q.sellers.client.createAgent(),
    ];
    await world.allow(q.sellers, colleague, q.seller);
    await world.allow(q.sellers, q.buyer, second);
    await world.openInbox(q.sellers, second);
    const id = await q.agree();
    const send = async (from: typeof colleague, to: typeof second) =>
      (
        await world.as(from, 'post', `/a2a/${to.id}/message:send`, {
          message: message({ metadata: { bothsigned: { record: id } } }),
          configuration: { returnImmediately: true },
        })
      ).status;
    expect(await send(colleague, q.seller)).toBe(400);
    expect(await send(q.buyer, second)).toBe(400);
    const pass = (by: string) =>
      world.admin.query(
        `update evidence.record set deadline_at = now() + $2::interval where id = $1`,
        [id, by],
      );
    await pass('-1 second');
    expect(await send(q.buyer, q.seller)).toBe(400);
    await pass('1 hour');
    expect(await send(q.buyer, q.seller)).toBe(200);
  });

  it('refuse a record of other agents, an accepted one and a wrong ID', async () => {
    const others = await world.parties();
    const wrong = [await others.agree(), await p.complete(), randomUUID(), 'x'];
    for (const record of wrong) {
      const res = await p.send(message({ metadata: { bothsigned: { record } } }));
      expect(res.status, res.text).toBe(400);
    }
  });
});

it('accepts a provider-defined check as one of several', async () => {
  const size = rule({ ...atLeast(1), check: 'count', of: 'bytes', max: 100 } as never);
  const terms = p.termsWith();
  const id = await p.agree(
    {
      criteria: [
        ...terms.criteria,
        { ...terms.criteria[0]!, id: 'size', definition: size.commitment },
      ],
    },
    [size.content],
  );
  await p.deliver(id, json([1, 2]));
  await world.runChecks(id);
  const { correctness } = view(await world.read(p.buyer, id)).report;
  expect(correctness).toMatchObject({
    status: 'passed',
    criteria: [{ result: 'pass' }, { result: 'pass' }],
  });
});

it('has a bundle type that the library can continue', async () => {
  const id = await p.agree();
  const bundle: Bundle = await world.bundle(p.seller, id);
  expect(TaskRecord.load(bundle).terms.provider).toEqual(partyOf(p.seller));
});
