import {
  compareCheckpoints,
  openCheckpoint,
  verifyBundle,
  type Consistency,
  type Envelope,
} from '@bothsigned/evidence';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { EvidenceWorker } from '../src/evidence/evidence.worker.js';
import { WitnessKeys, witnessParty } from '../src/evidence/witness-keys.js';
import { migrate } from '../src/platform/migrate.js';
import { MIGRATIONS } from './containers.js';
import { emptyDatabase } from './empty-database.js';
import { EVIDENCE_KEY, evidenceWorld, json, now, signerOf, view } from './evidence-world.js';
import { PUBLIC_URL } from './identity-client.js';
import { silent } from './task-world.js';

// These actions affect a whole deployment, so they have a database of their own.
let world: Awaited<ReturnType<typeof evidenceWorld>>;
let p: Awaited<ReturnType<typeof world.parties>>;
beforeAll(async () => {
  const url = await emptyDatabase();
  await migrate(url, MIGRATIONS);
  world = await evidenceWorld(3, new URL(url).pathname.slice(1));
  p = await world.parties();
});
afterAll(() => world.stop());

const get = async <T>(path: string) => (await p.buyers.client.get(path).expect(200)).body as T;
const checkpoint = () => get<Envelope>('/v1/log/checkpoint');
async function compare(earlier: Envelope, later: Envelope) {
  const { publicJwk, keyId } = world.witness;
  const size = (e: Envelope) => openCheckpoint(e, publicJwk, keyId)!.size;
  const proof = await get<Consistency>(
    `/v1/log/consistency?first=${size(earlier)}&second=${size(later)}`,
  );
  return compareCheckpoints(earlier, later, proof, publicJwk, keyId);
}

it('has no checkpoint before the first record', async () => {
  await p.buyers.client.get('/v1/log/checkpoint').expect(404);
  await p.buyers.client.get('/v1/log/consistency?first=0&second=1').expect(400);
});

it('proves to anyone that the log only grew', async () => {
  const seen: Envelope[] = [];
  for (let i = 0; i < 4; i++) {
    await p.complete();
    await world.log();
    seen.push(await checkpoint());
  }
  for (const [i, earlier] of seen.entries()) {
    for (const later of seen.slice(i)) {
      expect(await compare(earlier, later)).toMatchObject({
        result: earlier === later ? 'same' : 'extended',
      });
    }
  }
  await p.buyers.client.get('/v1/log/consistency?first=3&second=2').expect(400);
});

it('exposes an operator who changes the log later', async () => {
  const kept = await checkpoint();
  // Replaces an entry and calculates the log again, as an operator with the key could.
  const { rows } = await world.admin.query<{ record_id: string }>(
    'select record_id from evidence.log_entry order by index limit 1',
  );
  const copy = await world.bundle(p.buyer, rows[0]!.record_id);
  await world.tamper(
    `update evidence.log_node set hash = decode(repeat('ab', 32), 'hex') where level = 0 and index = 1`,
    [],
  );
  await world.tamper('delete from evidence.log_node where level > 0', []);
  const nodes = await world.admin.query<{ index: string; hash: Buffer }>(
    'select index, hash from evidence.log_node where level = 0 order by index',
  );
  const { nodeHash } = await import('../../../packages/evidence/src/log.js');
  let level = nodes.rows.map((r) => r.hash);
  for (let l = 1; level.length > 1; l++) {
    const next: Buffer[] = [];
    for (let i = 0; i + 1 < level.length; i += 2) next.push(nodeHash(level[i]!, level[i + 1]!));
    for (const [i, hash] of next.entries()) {
      await world.tamper('insert into evidence.log_node (level, index, hash) values ($1, $2, $3)', [
        l,
        i,
        hash,
      ]);
    }
    level = next;
  }
  await p.complete();
  await world.log();
  expect(await compare(kept, await checkpoint())).toMatchObject({ result: 'rewritten' });
  // The proof in a bundle that someone kept is still valid by itself.
  expect(verifyBundle(copy, { trustedKeys: [] }).log.status).toBe('included');
});

it('signs once that a deadline passed without a delivery', async () => {
  const late = await p.agree();
  const inTime = await p.agree();
  await p.deliver(inTime, json([1, 2]));
  await world.admin.query(
    `update evidence.record set deadline_at = now() - interval '1 second' where id = any($1)`,
    [[late, inTime]],
  );
  await Promise.all([world.witnessing.observeDeadlines(), world.witnessing.observeDeadlines()]);
  await world.witnessing.observeDeadlines();
  expect(view(await world.read(p.buyer, late))).toMatchObject({
    statements: 2,
    report: { integrity: { ok: true }, authenticity: { ok: true }, deadline: 'missed' },
  });
  expect(view(await world.read(p.buyer, inTime))).toMatchObject({
    statements: 2,
    report: { deadline: 'not-reported-missed' },
  });
  // A late delivery is still possible, and stays recognizable.
  expect(view(await p.deliver(late, json([1, 2])))).toMatchObject({
    status: 'delivered',
    report: { deadline: 'missed' },
  });
});

it('does not let a damaged record hold up the others', async () => {
  const [damaged, good] = [await p.agree(), await p.agree()];
  await world.tamper(
    `update evidence.signature set value = decode(repeat('00', 64), 'hex') where record_id = $1`,
    [damaged],
  );
  await world.admin.query(
    `update evidence.record set deadline_at = now() - interval '1 second' where id = any($1)`,
    [[damaged, good]],
  );
  expect(await world.witnessing.observeDeadlines()).toBe(2);
  expect(view(await world.read(p.buyer, good)).report.deadline).toBe('missed');
  expect(view(await world.read(p.buyer, damaged)).report.authenticity.ok).toBe(false);
  expect(await world.witnessing.observeDeadlines()).toBe(0);
});

it('deletes contents after the configured time, except on hold', async () => {
  const [old, held, recent] = [await p.complete(), await p.complete(), await p.complete()];
  const until = new Date(Date.now() + 60_000).toISOString();
  await p.sellers.client.put(`/v1/records/${held}/hold`, { until }).expect(200);
  await world.admin.query(
    `update evidence.record set updated_at = now() - interval '31 days' where id = any($1)`,
    [[old, held]],
  );
  await world.witnessing.expire();
  await world.witnessing.recordDeletions();
  const contentsOf = async (id: string) =>
    view(await world.read(p.buyer, id)).report.contents.described;
  expect(await contentsOf(old)).toBe(0);
  expect(await contentsOf(held)).toBeGreaterThan(0);
  expect(await contentsOf(recent)).toBeGreaterThan(0);
  expect(view(await world.read(p.buyer, old))).toMatchObject({
    status: 'accepted',
    report: { integrity: { ok: true }, authenticity: { ok: true }, outcome: 'accepted' },
  });
});

it('can change its key, while records that name the old one go on', async () => {
  const before = await p.agree();
  await world.log();
  const keys = new WitnessKeys(['12'.repeat(32), EVIDENCE_KEY]);
  const rotated = new EvidenceWorker(world.workerDb, keys, 0, silent);
  await rotated.registerKeys();
  const newKey = keys.signers[0]!.keyId;
  expect(await get('/v1/witness')).toMatchObject({
    keyId: newKey,
    earlierKeys: [{ keyId: world.witness.keyId }],
  });

  // Proposals with the old key are refused now, those with the new one are fine.
  const old = await p.draft();
  expect((await world.propose(p.buyer, old.latest, p.contents)).status).toBe(400);
  const party = witnessParty(PUBLIC_URL, newKey);
  const criteria = [{ ...p.termsWith().criteria[0]!, verifier: newKey }];
  const after = await p.agree({ witness: party, verifiers: [party], criteria });

  await p.deliver(before, json([1, 2]));
  await world.runChecks(before);
  await rotated.extendLog();
  for (const id of [before, after]) {
    expect(view(await world.read(p.buyer, id)).report).toMatchObject({
      log: { status: 'included' },
      keyTrust: { status: 'vouched' },
    });
  }

  // The operator removes the old key. What it signed before stays provable.
  const onlyNew = new WitnessKeys(['12'.repeat(32)]);
  const event = await p.next(p.seller, before, (r) =>
    r.event({ actor: 'provider', action: 'a.b', contents: [] }, signerOf(p.seller), now()),
  );
  const { report } = view(await world.read(p.buyer, before));
  expect((await world.submit(p.seller, before, event)).status).toBe(200);
  await new EvidenceWorker(world.workerDb, onlyNew, 0, silent).extendLog();
  const later = view(await world.read(p.buyer, before)).report;
  expect(later.log).toEqual({ ...report.log, status: 'incomplete' });
});
