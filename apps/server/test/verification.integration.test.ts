import { CHECK_MEDIA_TYPE, prepareContent, type Terms } from '@bothsigned/evidence';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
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

let world: Awaited<ReturnType<typeof evidenceWorld>>;
type Parties = Awaited<ReturnType<typeof world.parties>>;
let p: Parties;
beforeAll(async () => {
  world = await evidenceWorld(2);
  p = await world.parties();
});
afterAll(() => world.stop());

/** An agreement with one criterion and its verifier. */
async function agreeOn(
  q: Parties,
  method: Terms['criteria'][number]['method'],
  verifier: Terms['verifiers'][number],
) {
  const definition = text('The translation reads well', 'Criterion');
  const criterion = {
    id: 'quality',
    method,
    definition: definition.commitment,
    verifier: verifier.keyId,
  };
  return q.agree({ criteria: [criterion], verifiers: [verifier] }, [definition.content]);
}
const correctness = async (id: string) => view(await world.read(p.buyer, id)).report.correctness;

describe('built-in checks', () => {
  async function outcomeOf(rules: Parameters<typeof rule>[0][], artifact = json([1, 2])) {
    const definitions = rules.map(rule);
    const id = await p.agree(
      {
        criteria: definitions.map((d, i) => ({
          id: `c${i}`,
          method: 'deterministic' as const,
          definition: d.commitment,
          verifier: world.witness.keyId,
        })),
      },
      definitions.map((d) => d.content),
    );
    expect((await p.deliver(id, artifact)).status).toBe(200);
    await world.runChecks(id);
    const answer = await correctness(id);
    if (answer.status === 'unavailable') throw new Error('The record is damaged');
    return { id, status: answer.status, results: answer.criteria.map((c) => c.result) };
  }

  it('decide schemas, hashes, counts and numbers', async () => {
    const artifact = json({ rows: [1, 2, 3], total: 6 });
    const sha256 = artifact.opening.sha256;
    const schema = { type: 'object', required: ['rows'], properties: { total: { maximum: 5 } } };
    const { status, results } = await outcomeOf(
      [
        { check: 'content-hash', artifact: 0, sha256 },
        { check: 'count', artifact: 0, of: 'items', pointer: '/rows', max: 3 },
        { check: 'number', artifact: 0, pointer: '/total', min: 6, max: 6 },
        { check: 'json-schema', artifact: 0, schema },
        { check: 'json-schema', artifact: 0, schema: { type: 'object' } },
      ],
      artifact,
    );
    expect(results).toEqual(['pass', 'pass', 'pass', 'fail', 'pass']);
    expect(status).toBe('failed');
  });

  it('explain the result in a content that both sides can read', async () => {
    const { id } = await outcomeOf([atLeast(3)]);
    const bundle = await world.bundle(p.buyer, id, true);
    const result = bundle.contents.find((c) => c.name === 'Result of c0')!;
    expect(Buffer.from(result.data!, 'base64').toString()).toBe('2 items');
  });

  it('call a check that takes too long inconclusive, and keep the other results', async () => {
    // Backtracks for longer than anyone would wait.
    const schema = { type: 'string', pattern: '^(a+)+$' };
    const { results, status } = await outcomeOf(
      [
        { check: 'count', artifact: 0, of: 'bytes', pointer: '', min: 1 },
        { check: 'json-schema', artifact: 0, schema },
      ],
      json(`${'a'.repeat(60)}!`),
    );
    expect(results).toEqual(['pass', 'inconclusive']);
    expect(status).toBe('inconclusive');
  }, 30_000);

  it('wait for the data, and run as soon as it was uploaded', async () => {
    const id = await p.agree();
    const artifact = json([1, 2, 3]);
    await p.deliver(id, artifact, false);
    await world.runChecks(id);
    expect(await correctness(id)).toMatchObject({ status: 'not-checked' });

    const data = Buffer.from('[1,2,3]');
    const wrong = await world.upload(p.seller, id, artifact.commitment, Buffer.from('[1,2,4]'));
    expect([wrong.status, detail(wrong)]).toEqual([400, expect.stringContaining('hash')]);
    expect((await world.upload(p.buyer, id, artifact.commitment, data)).status).toBe(403);
    expect((await world.upload(p.seller, id, 'ab'.repeat(32), data)).status).toBe(404);
    expect((await world.upload(p.seller, id, artifact.commitment, data)).status).toBe(204);
    expect((await world.upload(p.seller, id, artifact.commitment, data)).status).toBe(204);
    await world.runChecks(id);
    expect(await correctness(id)).toMatchObject({ status: 'passed' });
  });

  it('do not attach the results for one delivery to the next', async () => {
    for (let i = 0; i < 3; i++) {
      const id = await p.agree();
      await p.deliver(id, json([1, 2]));
      await world.checking.startChecks();
      // While the checks of the first delivery are running.
      await p.deliver(id, json([]));
      await world.checking.checksDone();
      await world.runChecks(id);
      expect(await correctness(id)).toMatchObject({ status: 'failed' });
    }
  });

  it('do not wait longer because a part of the data arrived', async () => {
    const id = await p.agree();
    const [a, b] = [json([1, 2]), json([3])];
    const envelope = await p.next(p.seller, id, (r) =>
      r.deliver([a.commitment, b.commitment], signerOf(p.seller), now()),
    );
    await world.submit(p.seller, id, envelope, [a.opening, b.opening]);
    const planned = async () =>
      (
        await world.admin.query<{ check_at: Date }>(
          'select check_at from evidence.record where id = $1',
          [id],
        )
      ).rows[0]!.check_at;
    const before = await planned();
    expect((await world.upload(p.seller, id, b.commitment, Buffer.from('[3]'))).status).toBe(204);
    expect(await planned()).toEqual(before);
  });

  it('are inconclusive if the data never arrives', async () => {
    const id = await p.agree();
    await p.deliver(id, json([1, 2]), false);
    await world.admin.query('update evidence.record set check_at = now() where id = $1', [id]);
    await world.runChecks(id);
    expect(await correctness(id)).toMatchObject({ status: 'inconclusive' });
  });

  it('are given up after several crashes of the worker', async () => {
    const id = await p.agree();
    await p.deliver(id, json([1, 2]));
    await world.admin.query('update evidence.record set check_attempts = 3 where id = $1', [id]);
    await world.runChecks(id);
    expect(await correctness(id)).toMatchObject({ status: 'inconclusive' });
  });

  it('judge the latest delivery, not an earlier one', async () => {
    const id = await p.agree();
    await p.deliver(id, json([1, 2]));
    await world.runChecks(id);
    expect(await correctness(id)).toMatchObject({ status: 'passed' });
    await p.deliver(id, json([]));
    expect(await correctness(id)).toMatchObject({ status: 'not-checked' });
    await world.runChecks(id);
    expect(await correctness(id)).toMatchObject({ status: 'failed' });
  });

  it('sign one verdict, also if two workers run them', async () => {
    const id = await p.agree();
    await p.deliver(id, json([1, 2]));
    await Promise.all([world.runChecks(id), world.runChecks(id)]);
    expect(view(await world.read(p.buyer, id)).statements).toBe(3);
  });

  it('must be valid before anyone signs the agreement', async () => {
    const answer = async (definition: object) => {
      const bad = prepareContent(Buffer.from(JSON.stringify(definition)), {
        name: 'Check',
        mediaType: CHECK_MEDIA_TYPE,
      });
      const criteria = [{ ...p.termsWith().criteria[0]!, definition: bad.commitment }];
      const proposal = await p.draft({ criteria });
      return (await world.propose(p.buyer, proposal.latest, [p.about.content, bad.content])).status;
    };
    const schema = (value: object) => ({ check: 'json-schema', artifact: 0, schema: value });
    expect(await answer({ check: 'shell', command: 'true' })).toBe(400);
    expect(await answer(schema({ $ref: 'https://example.com/schema' }))).toBe(400);
    expect(await answer(schema({ pattern: '(' }))).toBe(400);
    expect(await answer({ check: 'count', artifact: 0, of: 'items' })).toBe(400);
  });
});

describe('verdicts of agents and people', () => {
  const verdict = (method: 'external' | 'human' | 'model', result: 'pass' | 'inconclusive') => [
    { criterionId: 'quality', result, method, tool: 'reader@2' },
  ];

  it('come from an independent agent that agreed to do this work', async () => {
    const third = await world.newOrganization();
    const agent = await third.client.createAgent();
    await third.client
      .post('/v1/grants', {
        holder: p.buyer.uri,
        actions: ['task.verify'],
        resources: [`agent:${agent.id}`],
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      })
      .expect(201);
    const id = await agreeOn(p, 'external', partyOf(agent));
    // There is nothing to judge yet.
    await expect(
      p.next(agent, id, (r) => r.verdict(verdict('external', 'pass'), signerOf(agent), now())),
    ).rejects.toThrow();

    await p.deliver(id, text('Bonjour'));
    const waiting = await world.as(agent, 'get', '/v1/agent/records?waiting=true&role=verifier');
    expect(waiting.body).toMatchObject({ items: [{ id }] });
    const signed = await p.next(agent, id, (r) =>
      r.verdict(verdict('external', 'pass'), signerOf(agent), now()),
    );
    // Nobody can send it in the verifier's name.
    expect((await world.submit(p.seller, id, signed)).status).toBe(403);
    expect(view(await world.submit(agent, id, signed))).toMatchObject({
      report: { correctness: { status: 'passed', independent: true, usesModel: false } },
    });
    const after = await world.as(agent, 'get', '/v1/agent/records?waiting=true');
    expect(after.body).toEqual({ items: [] });
  });

  it('say so when a party judges its own work or a model was used', async () => {
    const id = await agreeOn(p, 'external', partyOf(p.seller));
    await p.deliver(id, text('Bonjour'));
    const signed = await p.next(p.seller, id, (r) =>
      r.verdict(verdict('model', 'pass'), signerOf(p.seller), now()),
    );
    const res = await world.submit(p.seller, id, signed);
    // The agreement allows no model for this criterion.
    expect(res.status, res.text).toBe(400);
    const honest = await p.next(p.seller, id, (r) =>
      r.verdict(verdict('external', 'pass'), signerOf(p.seller), now()),
    );
    expect(view(await world.submit(p.seller, id, honest))).toMatchObject({
      report: { correctness: { status: 'passed', independent: false } },
    });
  });

  it('can come from a person, who sees only the records that name them', async () => {
    const person = await world.newReviewer(p.buyers);
    const other = await world.newReviewer(p.buyers);
    const id = await agreeOn(p, 'human', person.party);
    await p.deliver(id, text('Bonjour'));
    const unrelated = await p.agree();

    const list = await person.client.get('/v1/records?waiting=true').expect(200);
    expect((list.body as { items: object[] }).items).toMatchObject([{ id }]);
    await person.client.get(`/v1/records/${unrelated}`).expect(404);
    const event = await p.next(p.buyer, id, (r) =>
      r.event({ actor: 'requester', action: 'a.b', contents: [] }, person.signer, now()),
    );
    const notAVerdict = { envelope: event, contents: [] };
    await person.client.post(`/v1/records/${id}/statements`, notAVerdict).expect(403);
    await other.client.get(`/v1/records/${id}`).expect(404);

    const signed = await p.next(p.buyer, id, (r) =>
      r.verdict(verdict('human', 'inconclusive'), person.signer, now()),
    );
    const path = `/v1/records/${id}/statements`;
    await other.client.post(path, { envelope: signed, contents: [] }).expect(404);
    // Not even the owner of the organization can send it for them.
    await p.buyers.client.post(path, { envelope: signed, contents: [] }).expect(403);
    const res = await person.client.post(path, { envelope: signed, contents: [] }).expect(200);
    expect(res.body).toMatchObject({ report: { correctness: { status: 'inconclusive' } } });
  });

  it('are refused after the person revoked the key', async () => {
    const person = await world.newReviewer(p.buyers);
    const id = await agreeOn(p, 'human', person.party);
    await p.deliver(id, text('Bonjour'));
    const signed = await p.next(p.buyer, id, (r) =>
      r.verdict(verdict('human', 'pass'), person.signer, now()),
    );
    await person.client.delete(`/v1/reviewer-keys/${person.party.keyId}`).expect(204);
    await person.client
      .post(`/v1/records/${id}/statements`, { envelope: signed, contents: [] })
      .expect(403);
  });

  it('need a key that is proven, unused and not one too many', async () => {
    const person = await world.newReviewer(p.buyers);
    const register = (publicKey: object, proof: string) =>
      person.client.post('/v1/reviewer-keys', { publicKey, proof });
    const { publicJwk } = person.signer;
    const sign = (data: Buffer) => person.signer.sign(data);
    const wrong = Buffer.from(await sign(Buffer.from('something else'))).toString('base64');
    const refused = await register(publicJwk, wrong);
    expect([refused.status, detail(refused)]).toEqual([
      400,
      expect.stringContaining('must be a signature of'),
    ]);
    const mine = `BothSigned reviewer key\n${person.party.member}\n${person.party.keyId}`;
    const proof = Buffer.from(await sign(Buffer.from(mine))).toString('base64');
    await register(publicJwk, proof).expect(409);
    const { organizationId } = p.buyers;
    const more = () => world.reviewer(person.client, organizationId, person.developerId);
    await Promise.all([more(), more(), more(), more()]);
    await expect(more()).rejects.toThrow('409');
    const list = await person.client.get('/v1/reviewer-keys').expect(200);
    expect((list.body as { items: object[] }).items).toHaveLength(5);
  });
});

describe('contents', () => {
  it('can be deleted after the end, and the proof stays valid', async () => {
    const id = await p.complete();
    const bundle = await world.bundle(p.buyer, id);
    const described = bundle.contents.find((c) => c.name === 'result.json')!;
    expect(described).not.toHaveProperty('data');
    const delivery = (
      (await world.as(p.buyer, 'get', `/v1/agent/records/${id}/history`)).body as {
        items: { kind: string; statement: { subject: { digest: { saltedSha256: string } }[] } }[];
      }
    ).items.find((i) => i.kind === 'delivery')!;
    const commitment = delivery.statement.subject[0]!.digest.saltedSha256;
    const path = `/contents/${commitment}`;
    const file = await world.as(p.buyer, 'get', `/v1/agent/records/${id}${path}`);
    expect(file.headers).toMatchObject({
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment',
      'x-content-type-options': 'nosniff',
    });

    const remove = (client: typeof p.buyers.client) =>
      client.delete(`/v1/records/${id}${path}`).then((r) => r.status);
    const person = await world.newReviewer(p.sellers);
    expect(await remove(person.client)).toBe(403);
    expect(await remove(p.buyers.client)).toBe(403);

    // A hold of one side also binds the other one.
    const until = new Date(Date.now() + 60_000).toISOString();
    await p.buyers.client.put(`/v1/records/${id}/hold`, { until }).expect(200);
    expect(await remove(p.sellers.client)).toBe(409);
    await p.sellers.client.delete(`/v1/records/${id}/hold`).expect(204);
    expect(await remove(p.sellers.client)).toBe(409);
    await p.buyers.client.delete(`/v1/records/${id}/hold`).expect(204);
    expect(await remove(p.sellers.client)).toBe(204);

    expect((await world.as(p.buyer, 'get', `/v1/agent/records/${id}${path}`)).status).toBe(404);
    const left = await world.admin.query(
      'select opening, data from evidence.content where record_id = $1 and commitment = $2',
      [id, commitment],
    );
    expect(left.rows).toEqual([{ opening: null, data: null }]);

    await expect
      .poll(async () => {
        await world.witnessing.recordDeletions();
        return view(await world.read(p.buyer, id)).report.statements.at(-1)?.kind;
      })
      .toBe('observation');
    expect(view(await world.read(p.buyer, id))).toMatchObject({
      status: 'accepted',
      report: {
        integrity: { ok: true },
        authenticity: { ok: true },
        outcome: 'accepted',
        correctness: { status: 'passed' },
      },
    });
  });

  it('cannot be deleted while the work is going on', async () => {
    const id = await p.agree();
    const path = `/v1/records/${id}/contents/${p.check.commitment}`;
    const res = await p.buyers.client.delete(path);
    expect([res.status, detail(res)]).toEqual([409, expect.stringContaining('accepted')]);
  });

  it('are limited in size', async () => {
    const id = await p.agree();
    const big = (n: number) =>
      prepareContent(Buffer.alloc(n, 1), { name: 'x', mediaType: 'application/octet-stream' });
    const files = Array.from({ length: 6 }, () => big(1024 * 1024));
    const envelope = await p.next(p.seller, id, (r) =>
      r.deliver(
        files.map((f) => f.commitment),
        signerOf(p.seller),
        now(),
      ),
    );
    const sent = await world.submit(
      p.seller,
      id,
      envelope,
      files.map((f) => f.opening),
    );
    expect(sent.status, sent.text).toBe(200);
    const statuses: number[] = [];
    for (const file of files) {
      const data = Buffer.alloc(1024 * 1024, 1);
      statuses.push((await world.upload(p.seller, id, file.commitment, data)).status);
    }
    // The agreement has contributed some bytes as well.
    expect(statuses).toEqual([204, 204, 204, 204, 413, 413]);
    const tooBig = await world.upload(p.seller, id, 'ab'.repeat(32), Buffer.alloc(1024 * 1024 + 1));
    expect(tooBig.status).toBe(413);
  });
});
