import {
  canonicalBytes,
  CHECKPOINT_TYPE,
  consistencyRanges,
  foldRange,
  inclusionRanges,
  leafHash,
  nodeHash,
  rangeNodes,
  countersignEnvelope,
  signEnvelope,
  type Bundle,
  type Consistency,
  type Envelope,
  type LogProof,
  type NodeId,
  type Signer,
} from '@bothsigned/evidence';
import { sql } from 'kysely';
import type { Db, Tx } from '../platform/database.js';

/** Any fixed number. Only one process at a time may extend the log. */
const LOCK = 7_012_027;
export const LOG_BATCH = 500;

const nameOf = ({ level, index }: NodeId) => `${level}/${index}`;

/** Reads the hashes of some ranges of entries, all in one query. */
async function hashesOf(tx: Tx | Db, ranges: readonly NodeId[][]): Promise<string[]> {
  const nodes = [...new Map(ranges.flat().map((n) => [nameOf(n), n])).values()];
  const found = new Map<string, Buffer>();
  if (nodes.length > 0) {
    const { rows } = await sql<{ level: number; index: string; hash: Buffer }>`
      select n.level, n.index, n.hash from evidence.log_node n
      join unnest(${nodes.map((n) => n.level)}::int[], ${nodes.map((n) => n.index)}::bigint[])
        as w (level, index) using (level, index)`.execute(tx);
    for (const r of rows) found.set(nameOf({ level: r.level, index: Number(r.index) }), r.hash);
  }
  return ranges.map((range) =>
    foldRange(
      range.map((node) => {
        const hash = found.get(nameOf(node));
        if (!hash) throw new Error(`The log has no node ${nameOf(node)}`);
        return hash;
      }),
    ).toString('hex'),
  );
}

export const latestCheckpoint = (tx: Tx | Db) =>
  tx
    .selectFrom('evidence.checkpoint')
    .select(['size', 'envelope'])
    .orderBy('size', 'desc')
    .limit(1)
    .executeTakeFirst();

/** Proves that the log of `second` entries only adds to the one of `first`. */
export async function consistencyProof(
  db: Db,
  first: number,
  second: number,
): Promise<Consistency> {
  return { first, second, path: await hashesOf(db, consistencyRanges(first, second)) };
}

/** Adds the latest checkpoint to a bundle, with proofs for the signatures it covers. */
export async function addLogProof(tx: Tx, recordId: string, bundle: Bundle): Promise<Bundle> {
  const witness = await tx
    .selectFrom('evidence.record as r')
    .innerJoin('evidence.witness_key as w', 'w.key_id', 'r.witness_key_id')
    .select(['w.key_id', 'w.public_jwk'])
    .where('r.id', '=', recordId)
    .executeTakeFirstOrThrow();
  // The latest one of all, unless the operator has removed the key that this record names.
  const checkpoint = await tx
    .selectFrom('evidence.checkpoint')
    .select(['size', 'envelope'])
    .where(
      sql<boolean>`envelope->'signatures' @> ${JSON.stringify([{ keyid: witness.key_id }])}::jsonb`,
    )
    .orderBy('size', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (!checkpoint) return bundle;
  const size = Number(checkpoint.size);
  const entries = await tx
    .selectFrom('evidence.log_entry as e')
    .innerJoin('evidence.statement as s', (j) =>
      j.onRef('s.record_id', '=', 'e.record_id').onRef('s.sequence', '=', 'e.sequence'),
    )
    .select(['e.index', 'e.key_id', 's.digest'])
    .where('e.record_id', '=', recordId)
    .where('e.index', '<', checkpoint.size)
    .orderBy('e.index')
    .execute();
  if (entries.length === 0) return bundle;
  const ranges = entries.map((e) => inclusionRanges(Number(e.index), size));
  const hashes = await hashesOf(tx, ranges.flat());
  let at = 0;
  const log: LogProof = {
    checkpoint: checkpoint.envelope,
    entries: entries.map((e, i) => {
      const length = ranges[i]?.length ?? 0;
      const path = hashes.slice(at, at + length);
      at += length;
      return { statement: e.digest, keyId: e.key_id, index: Number(e.index), path };
    }),
  };
  const known = bundle.keys.some((k) =>
    canonicalBytes(k).equals(canonicalBytes(witness.public_jwk)),
  );
  return { ...bundle, keys: known ? bundle.keys : [...bundle.keys, witness.public_jwk], log };
}

/**
 * Moves accepted signatures into the log and signs a checkpoint. Returns how many were added.
 * Every key signs, so that records that name an older key can be verified too.
 */
export function extendLog(
  db: Db,
  signers: readonly Signer[],
  origin: string,
  now = new Date(),
): Promise<number> {
  return db.transaction().execute(async (tx) => {
    const { rows } = await sql<{ free: boolean }>`
      select pg_try_advisory_xact_lock(${LOCK}) as free`.execute(tx);
    if (!rows[0]?.free) return 0;
    const waiting = await tx
      .deleteFrom('evidence.unlogged as u')
      .using('evidence.statement as s')
      .whereRef('s.record_id', '=', 'u.record_id')
      .whereRef('s.sequence', '=', 'u.sequence')
      .where('u.position', 'in', (e) =>
        e.selectFrom('evidence.unlogged').select('position').orderBy('position').limit(LOG_BATCH),
      )
      .returning(['u.position', 'u.record_id', 'u.sequence', 'u.key_id', 's.digest'])
      .execute();
    if (waiting.length === 0) return 0;
    waiting.sort((a, b) => Number(a.position) - Number(b.position));

    const last = await tx
      .selectFrom('evidence.log_entry')
      .select((e) => e.fn.max('index').as('index'))
      .executeTakeFirst();
    const start = last?.index == null ? 0 : Number(last.index) + 1;
    const size = start + waiting.length;

    // The complete subtrees at the right edge are all that is needed to go on.
    const edge = rangeNodes(0, start);
    const known = new Map<string, Buffer>();
    const edgeHashes = await hashesOf(
      tx,
      edge.map((n) => [n]),
    );
    edge.forEach((n, i) => known.set(nameOf(n), Buffer.from(edgeHashes[i] ?? '', 'hex')));
    const added: (NodeId & { hash: Buffer })[] = [];
    const add = (node: NodeId, hash: Buffer) => {
      known.set(nameOf(node), hash);
      added.push({ ...node, hash });
      if (node.index % 2 === 0) return;
      const left = known.get(nameOf({ level: node.level, index: node.index - 1 }));
      if (!left) throw new Error('The log is incomplete');
      add({ level: node.level + 1, index: (node.index - 1) / 2 }, nodeHash(left, hash));
    };
    waiting.forEach((w, i) => {
      add({ level: 0, index: start + i }, leafHash({ statement: w.digest, keyId: w.key_id }));
    });

    await tx
      .insertInto('evidence.log_entry')
      .values(
        waiting.map((w, i) => ({
          index: String(start + i),
          record_id: w.record_id,
          sequence: w.sequence,
          key_id: w.key_id,
        })),
      )
      .execute();
    await tx
      .insertInto('evidence.log_node')
      .values(added.map((n) => ({ level: n.level, index: String(n.index), hash: n.hash })))
      .execute();
    const root = foldRange(rangeNodes(0, size).map((n) => known.get(nameOf(n)) ?? Buffer.of()));
    const envelope = await signCheckpoint(
      { origin, size, root: root.toString('hex'), issuedAt: now.toISOString() },
      signers,
    );
    await tx
      .insertInto('evidence.checkpoint')
      .values({ size: String(size), envelope: JSON.stringify(envelope) })
      .execute();
    return waiting.length;
  });
}

async function signCheckpoint(content: object, signers: readonly Signer[]): Promise<Envelope> {
  const [first, ...others] = signers;
  if (!first) throw new Error('The witness has no key');
  let envelope = await signEnvelope(CHECKPOINT_TYPE, canonicalBytes(content), first);
  for (const signer of others) envelope = await countersignEnvelope(envelope, signer);
  return envelope;
}
