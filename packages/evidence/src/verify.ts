import { canonicalBytes, decodeBase64, sha256Hex } from './canonical.js';
import { readContent } from './content.js';
import { preAuthEncoding } from './dsse.js';
import { keyIdOf, verifySignature, type PublicJwk } from './keys.js';
import { includes, leafHash, openCheckpoint, type LogProof } from './log.js';
import { bundleSchema, parseEnvelope, type Bundle, type ParsedEnvelope } from './record.js';
import {
  commitmentsIn,
  kindOf,
  PREDICATE,
  type Artifacts,
  type Method,
  type Party,
  type StatementKind,
  type StatementOf,
  type Terms,
} from './statement.js';

/** A key the person verifying has confirmed, outside the bundle, to belong to an organization. */
export interface TrustedKey {
  organization: string;
  keyId: string;
}

export interface VerifyOptions {
  trustedKeys?: readonly TrustedKey[];
  /** The last statement hash you were given earlier. Detects removed records. */
  expectedHead?: string;
}

export interface Check {
  ok: boolean;
  problems: string[];
}

/**
 * How much stands behind one statement. This describes the statement, not the agent.
 * `EXTERNALLY_ATTESTED` is for outside authorities such as payment providers. Nothing in version 0
 * of the format reaches it.
 */
export type Assurance = 'CLAIMED' | 'SIGNED' | 'VERIFIED' | 'EXTERNALLY_ATTESTED';

export interface StatementReport {
  sequence: number;
  kind: StatementKind;
  /** The organizations whose signatures are valid. */
  signedBy: string[];
  issuedAt: string;
  assurance: Assurance;
}

export interface CriterionReport {
  id: string;
  /** The verifier's latest result for the latest delivery. Null if there is none. */
  result: 'pass' | 'fail' | 'inconclusive' | null;
  method: Method;
  verifier: string;
  /** False when the verifier belongs to the requester or provider. */
  independent: boolean;
}

export type Correctness =
  | { status: 'unavailable' }
  | {
      /** `incomplete`: nothing failed, but some criteria have no result yet. */
      status: 'not-checked' | 'incomplete' | 'passed' | 'failed' | 'inconclusive';
      criteria: CriterionReport[];
      /** True when every verifier that gave a result is independent of both parties. */
      independent: boolean;
      /** True when any result relied on a model's judgment. */
      usesModel: boolean;
    };

/** Each property is reported separately. There is deliberately no combined "valid" field. */
export interface VerificationReport {
  taskId: string | null;
  head: string | null;
  integrity: Check;
  completeness: 'matches-expected-head' | 'not-checked' | 'mismatch';
  authenticity: Check;
  /**
   * `trusted`: you confirmed every key. `vouched`: you confirmed the key of the witness, and its
   * log says that it checked the others.
   */
  keyTrust: { status: 'trusted' | 'vouched' | 'untrusted'; untrustedParties: string[] };
  /** Whether each action was permitted cannot be found out from the record alone. */
  authority: 'not-evaluated';
  agreement: 'mutual' | 'unilateral' | 'none';
  /** Whether the witness confirmed that it logged every signature. */
  log: {
    status: 'included' | 'incomplete' | 'none' | 'invalid';
    size: number | null;
    /** Every logged signature existed at this time, if you trust the witness. */
    checkpointAt: string | null;
  };
  /** How many contents the statements refer to, and how many of them the bundle explains. */
  contents: { referenced: number; described: number; withData: number };
  statements: StatementReport[];
  deadline: 'missed' | 'not-reported-missed';
  correctness: Correctness;
  outcome: 'accepted' | 'rejected' | 'none';
}

const same = (a: unknown, b: unknown) => canonicalBytes(a).equals(canonicalBytes(b));

const describe = (error: unknown) =>
  error instanceof Error ? (error.message.split('\n')[0] ?? 'invalid') : 'invalid';

/** Checks a record offline. Never throws on hostile input. */
export function verifyBundle(input: unknown, options: VerifyOptions = {}): VerificationReport {
  const integrity: string[] = [];
  const authenticity: string[] = [];
  const report: VerificationReport = {
    taskId: null,
    head: null,
    integrity: { ok: false, problems: integrity },
    completeness: 'not-checked',
    authenticity: { ok: false, problems: authenticity },
    keyTrust: { status: 'untrusted', untrustedParties: [] },
    authority: 'not-evaluated',
    agreement: 'none',
    log: { status: 'none', size: null, checkpointAt: null },
    contents: { referenced: 0, described: 0, withData: 0 },
    statements: [],
    deadline: 'not-reported-missed',
    correctness: { status: 'unavailable' },
    outcome: 'none',
  };

  const bundle = bundleSchema.safeParse(input);
  if (!bundle.success) {
    integrity.push('The file is not a supported task record bundle');
    authenticity.push('Signatures could not be checked');
    return report;
  }

  const keys = new Map(bundle.data.keys.map((jwk) => [keyIdOf(jwk), jwk]));
  const entries: ParsedEnvelope[] = [];
  bundle.data.envelopes.forEach((envelope, i) => {
    try {
      entries.push(parseEnvelope(envelope));
    } catch (error) {
      integrity.push(`Record ${i}: unreadable (${describe(error)})`);
    }
  });
  const first = entries[0];
  if (integrity.length > 0 || first?.statement.predicateType !== PREDICATE.agreement) {
    if (integrity.length === 0) integrity.push('The record does not start with an agreement');
    authenticity.push('Signatures could not be checked');
    return report;
  }

  const { taskId, terms } = first.statement.predicate;
  report.taskId = taskId;
  checkChain(entries, first.digest, taskId, terms, integrity);
  report.contents = checkContents(bundle.data, entries, integrity);

  report.head = entries.at(-1)?.digest ?? null;
  if (options.expectedHead !== undefined) {
    const matches = options.expectedHead === report.head;
    report.completeness = matches ? 'matches-expected-head' : 'mismatch';
    if (!matches) integrity.push('The last record is not the expected one');
  }

  const used: Party[] = [];
  const signed = entries.map((entry, i) => {
    const valid = checkSignatures(entry, i, keys, authenticity);
    const allowed = allowedSigners(entry, terms);
    const signers = allowed.filter((p) => valid.has(p.keyId));
    used.push(...signers);
    if (signers.length === 0) authenticity.push(`Record ${i}: not signed by a permitted party`);
    for (const id of valid) {
      if (!allowed.some((p) => p.keyId === id)) {
        authenticity.push(`Record ${i}: signed by a key with no role in this record`);
      }
    }
    if (i === 0) {
      const both = valid.has(terms.requester.keyId) && valid.has(terms.provider.keyId);
      report.agreement = both ? 'mutual' : signers.length > 0 ? 'unilateral' : 'none';
    } else if (entry.envelope.signatures.length !== 1) {
      authenticity.push(`Record ${i}: must have exactly one signature`);
    }
    return { entry, signers };
  });

  report.log = checkLog(bundle.data.log, entries, keys, terms);
  report.keyTrust = trustIn(used, terms, options.trustedKeys ?? [], report.log.status);

  report.integrity.ok = integrity.length === 0;
  report.authenticity.ok = authenticity.length === 0;
  // A verdict in a record that fails its own checks must not be shown as a result.
  if (report.integrity.ok && report.authenticity.ok) {
    const missed = entries.some(
      (e) => is(e, 'observation') && e.statement.predicate.observed === 'deadline-missed',
    );
    if (missed) report.deadline = 'missed';
    report.correctness = readCorrectness(entries, terms, report.agreement === 'mutual');
    const outcome = entries.findLast((e) => is(e, 'outcome'));
    if (outcome?.statement.predicate.delivery === latestDelivery(entries)?.digest) {
      report.outcome = outcome?.statement.predicate.decision ?? 'none';
    }
    report.statements = signed.map(({ entry, signers }, sequence) => ({
      sequence,
      kind: kindOf(entry.statement),
      signedBy: signers.map((p) => p.organization),
      issuedAt: entry.statement.predicate.issuedAt,
      assurance: assuranceOf(entry, signers, entries, terms, report),
    }));
  }
  return report;
}

type Entry<K extends StatementKind> = ParsedEnvelope & { statement: StatementOf<K> };
const is = <K extends StatementKind>(e: ParsedEnvelope, kind: K): e is Entry<K> =>
  e.statement.predicateType === PREDICATE[kind];
const latestDelivery = (entries: ParsedEnvelope[]) => entries.findLast((e) => is(e, 'delivery'));

function checkChain(
  entries: ParsedEnvelope[],
  agreement: string,
  taskId: string,
  terms: Terms,
  problems: string[],
): void {
  let delivered: { digest: string; subject: Artifacts } | undefined;
  let closed = false;
  entries.forEach((entry, i) => {
    const { predicate, subject } = entry.statement;
    const problem = (text: string) => problems.push(`Record ${i}: ${text}`);
    if (predicate.taskId !== taskId) problem('belongs to another task');
    if (predicate.sequence !== i) problem('out of order or missing a record');
    if (predicate.previous !== (entries[i - 1]?.digest ?? null)) {
      problem('does not follow the record before it');
    }
    // The witness may still have something to add, such as a deletion.
    if (closed && !is(entry, 'observation')) problem('added after the work was accepted');

    if (is(entry, 'agreement')) {
      if (i > 0) problem('a second agreement is not allowed');
      const expected = [
        { name: `task:${taskId}`, digest: { sha256: sha256Hex(canonicalBytes(terms)) } },
      ];
      if (!same(subject, expected)) problem('agreement hash does not match its terms');
    } else if (is(entry, 'event') || is(entry, 'observation')) {
      if (!same(subject, [{ name: `task:${taskId}`, digest: { sha256: agreement } }])) {
        problem('is not about this task');
      }
    } else if (is(entry, 'delivery')) {
      if (entry.statement.subject.some((s, n) => s.name !== `artifact-${n}`)) {
        problem('artifacts must be named artifact-0, artifact-1 and so on');
      }
      delivered = { digest: entry.digest, subject: entry.statement.subject };
    } else if (is(entry, 'verdict') || is(entry, 'outcome')) {
      const { delivery } = entry.statement.predicate;
      if (delivered?.digest !== delivery || !same(delivered.subject, subject)) {
        problem('is not about the latest delivery');
      }
      if (is(entry, 'verdict')) checkVerdict(entry, terms, problem);
      else if (is(entry, 'outcome')) closed = entry.statement.predicate.decision === 'accepted';
    }
  });
}

/** A verifier can only decide the criteria that were given to it, by the agreed method. */
function checkVerdict(
  entry: Entry<'verdict'>,
  terms: Terms,
  problem: (text: string) => unknown,
): void {
  const signer = entry.envelope.signatures[0]?.keyid;
  for (const result of entry.statement.predicate.results) {
    const criterion = terms.criteria.find((c) => c.id === result.criterionId);
    if (criterion?.verifier !== signer || criterion?.method !== result.method) {
      problem('verdict does not match the agreed criteria');
      return;
    }
  }
}

function checkContents(
  bundle: Bundle,
  entries: ParsedEnvelope[],
  problems: string[],
): VerificationReport['contents'] {
  const referenced = new Set(entries.flatMap((e) => commitmentsIn(e.statement)));
  const described = new Set<string>();
  let withData = 0;
  bundle.contents.forEach((content, i) => {
    try {
      const { commitment, data } = readContent(content);
      if (!referenced.has(commitment) || described.has(commitment)) {
        throw new TypeError('no statement refers to it, or it is there twice');
      }
      described.add(commitment);
      if (data) withData++;
    } catch (error) {
      problems.push(`Content ${i}: does not belong to this record (${describe(error)})`);
    }
  });
  return { referenced: referenced.size, described: described.size, withData };
}

/** Returns the key IDs with valid signatures, and reports every bad one. */
function checkSignatures(
  entry: ParsedEnvelope,
  i: number,
  keys: ReadonlyMap<string, PublicJwk>,
  problems: string[],
): Set<string> {
  const { payloadType, payload, signatures } = entry.envelope;
  const message = preAuthEncoding(payloadType, decodeBase64(payload));
  const valid = new Set<string>();
  for (const { keyid, sig } of signatures) {
    const jwk = keys.get(keyid);
    let ok: boolean;
    try {
      ok =
        jwk !== undefined && !valid.has(keyid) && verifySignature(jwk, message, decodeBase64(sig));
    } catch {
      ok = false;
    }
    if (ok) valid.add(keyid);
    else problems.push(`Record ${i}: invalid signature from key ${keyid.slice(0, 12)}`);
  }
  return valid;
}

function allowedSigners(entry: ParsedEnvelope, terms: Terms): Party[] {
  switch (entry.statement.predicateType) {
    case PREDICATE.agreement:
    case PREDICATE.event:
      return [terms.requester, terms.provider];
    case PREDICATE.delivery:
      return [terms.provider];
    case PREDICATE.verdict:
      return terms.verifiers;
    case PREDICATE.outcome:
      return [terms.requester];
    case PREDICATE.observation:
      return terms.witness ? [terms.witness] : [];
  }
}

function checkLog(
  log: LogProof | undefined,
  entries: ParsedEnvelope[],
  keys: ReadonlyMap<string, PublicJwk>,
  { witness }: Terms,
): VerificationReport['log'] {
  if (!log) return { status: 'none', size: null, checkpointAt: null };
  const key = witness && keys.get(witness.keyId);
  const checkpoint = key && openCheckpoint(log.checkpoint, key, witness.keyId);
  if (!checkpoint) return { status: 'invalid', size: null, checkpointAt: null };
  const { size, root, issuedAt } = checkpoint;
  const needed = new Set(
    entries.flatMap((e) => e.envelope.signatures.map((s) => `${e.digest} ${s.keyid}`)),
  );
  const correct = log.entries.every(
    (e) =>
      needed.delete(`${e.statement} ${e.keyId}`) &&
      includes(leafHash(e), e.index, size, e.path, root),
  );
  return {
    status: !correct ? 'invalid' : needed.size === 0 ? 'included' : 'incomplete',
    size,
    checkpointAt: issuedAt,
  };
}

function trustIn(
  used: Party[],
  { witness }: Terms,
  trusted: readonly TrustedKey[],
  log: VerificationReport['log']['status'],
): VerificationReport['keyTrust'] {
  const confirmed = (p: Party) =>
    trusted.some((t) => t.keyId === p.keyId && t.organization === p.organization);
  const untrusted = used.filter((p) => !confirmed(p));
  const vouched = log === 'included' && witness !== undefined && confirmed(witness);
  const status = used.length === 0 ? 'untrusted' : untrusted.length === 0 ? 'trusted' : null;
  return {
    status: status ?? (vouched ? 'vouched' : 'untrusted'),
    untrustedParties:
      status === null && vouched ? [] : [...new Set(untrusted.map((p) => p.organization))],
  };
}

function readCorrectness(entries: ParsedEnvelope[], terms: Terms, mutual: boolean): Correctness {
  // A verdict on an earlier delivery says nothing about the current one.
  const delivery = latestDelivery(entries)?.digest;
  const results = new Map(
    entries
      .filter((e) => is(e, 'verdict'))
      .filter((e) => e.statement.predicate.delivery === delivery)
      .flatMap((e) => e.statement.predicate.results.map((r) => [r.criterionId, r] as const)),
  );
  const parties = [terms.requester, terms.provider];
  const criteria = terms.criteria.map(({ id, method, verifier }): CriterionReport => {
    const party = terms.verifiers.find((v) => v.keyId === verifier);
    return {
      id,
      result: results.get(id)?.result ?? null,
      method,
      verifier: party?.organization ?? '',
      independent: !parties.some(
        (p) => p.organization === party?.organization || p.keyId === verifier,
      ),
    };
  });
  const decided = criteria.filter((c) => c.result !== null);
  const has = (r: string) => decided.some((c) => c.result === r);
  const onlyModel = criteria.every((c) => c.method === 'model');
  const accepted = mutual && terms.allowModelOnly === true;
  return {
    status:
      decided.length === 0
        ? 'not-checked'
        : has('fail')
          ? 'failed'
          : has('inconclusive')
            ? 'inconclusive'
            : decided.length < criteria.length
              ? 'incomplete'
              : // Both sides must have agreed to rely on a model alone.
                onlyModel && !accepted
                ? 'inconclusive'
                : 'passed',
    criteria,
    independent: decided.length > 0 && decided.every((c) => c.independent),
    usesModel: decided.some((c) => c.method === 'model'),
  };
}

function assuranceOf(
  entry: ParsedEnvelope,
  signers: Party[],
  entries: ParsedEnvelope[],
  terms: Terms,
  { agreement, correctness }: VerificationReport,
): Assurance {
  // One side says that both agreed.
  if (is(entry, 'agreement')) return agreement === 'mutual' ? 'SIGNED' : 'CLAIMED';
  if (is(entry, 'event')) {
    const actor = terms[entry.statement.predicate.actor];
    return signers.some((p) => p.keyId === actor.keyId) ? 'SIGNED' : 'CLAIMED';
  }
  if (is(entry, 'delivery')) {
    // "Verified" needs someone other than the provider, for every criterion.
    const verified =
      entry === latestDelivery(entries) &&
      correctness.status === 'passed' &&
      correctness.criteria.every((c) => c.verifier !== terms.provider.organization);
    return verified ? 'VERIFIED' : 'SIGNED';
  }
  return 'SIGNED';
}
