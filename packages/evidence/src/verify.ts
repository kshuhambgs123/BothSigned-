import { canonicalBytes, decodeBase64, sha256Hex } from './canonical.js';
import { preAuthEncoding } from './dsse.js';
import { keyIdOf, verifySignature, type PublicJwk } from './keys.js';
import { bundleSchema, parseEnvelope, type ParsedEnvelope } from './record.js';
import { PREDICATE, type Party, type StatementOf, type Subject, type Terms } from './statement.js';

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

export type Correctness =
  | { status: 'unavailable' | 'not-checked' }
  | {
      status: 'passed' | 'failed' | 'inconclusive';
      verifier: string;
      /** False when the verifier belongs to the requester or provider. */
      independent: boolean;
      /** True when any criterion relied on a model's judgment. */
      usesModel: boolean;
    };

/** Each property is reported separately. There is deliberately no combined "valid" field. */
export interface VerificationReport {
  taskId: string | null;
  head: string | null;
  integrity: Check;
  completeness: 'matches-expected-head' | 'not-checked' | 'mismatch';
  authenticity: Check;
  keyTrust: { status: 'trusted' | 'untrusted'; untrustedParties: string[] };
  /** Grants arrive in Phase 4, so this library cannot evaluate them yet. */
  authority: 'not-evaluated';
  agreement: 'mutual' | 'unilateral' | 'none';
  correctness: Correctness;
  outcome: 'accepted' | 'rejected' | 'none';
}

const sameSubjects = (a: Subject[], b: Subject[]) => canonicalBytes(a).equals(canonicalBytes(b));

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
  checkChain(entries, taskId, terms, integrity);

  report.head = entries.at(-1)?.digest ?? null;
  if (options.expectedHead !== undefined) {
    const matches = options.expectedHead === report.head;
    report.completeness = matches ? 'matches-expected-head' : 'mismatch';
    if (!matches) integrity.push('The last record is not the expected one');
  }

  const used: Party[] = [];
  entries.forEach((entry, i) => {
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
    }
  });

  const untrusted = used.filter(
    (p) =>
      !options.trustedKeys?.some((t) => t.keyId === p.keyId && t.organization === p.organization),
  );
  report.keyTrust = {
    status: used.length > 0 && untrusted.length === 0 ? 'trusted' : 'untrusted',
    untrustedParties: [...new Set(untrusted.map((p) => p.organization))],
  };

  report.integrity.ok = integrity.length === 0;
  report.authenticity.ok = authenticity.length === 0;
  // A verdict in a record that fails its own checks must not be shown as a result.
  if (report.integrity.ok && report.authenticity.ok) {
    report.correctness = readCorrectness(entries, terms);
    const outcome = entries.findLast(isOutcome);
    if (outcome && appliesToLatestDelivery(entries, outcome.statement.predicate.delivery)) {
      report.outcome = outcome.statement.predicate.decision;
    }
  }
  return report;
}

type Entry<K extends keyof typeof PREDICATE> = ParsedEnvelope & { statement: StatementOf<K> };
const isVerdict = (e: ParsedEnvelope): e is Entry<'verdict'> =>
  e.statement.predicateType === PREDICATE.verdict;
const isOutcome = (e: ParsedEnvelope): e is Entry<'outcome'> =>
  e.statement.predicateType === PREDICATE.outcome;
const isDelivery = (e: ParsedEnvelope): e is Entry<'delivery'> =>
  e.statement.predicateType === PREDICATE.delivery;

const appliesToLatestDelivery = (entries: ParsedEnvelope[], delivery: string) =>
  entries.findLast(isDelivery)?.digest === delivery;

function checkChain(
  entries: ParsedEnvelope[],
  taskId: string,
  terms: Terms,
  problems: string[],
): void {
  const deliveries = new Map<string, Subject[]>();
  let closed = false;
  entries.forEach((entry, i) => {
    const { predicate, subject } = entry.statement;
    if (predicate.taskId !== taskId) problems.push(`Record ${i}: belongs to another task`);
    if (predicate.sequence !== i) problems.push(`Record ${i}: out of order or missing a record`);
    if (predicate.previous !== (entries[i - 1]?.digest ?? null)) {
      problems.push(`Record ${i}: does not follow the record before it`);
    }
    if (closed) problems.push(`Record ${i}: added after the work was accepted`);

    if (entry.statement.predicateType === PREDICATE.agreement) {
      if (i > 0) problems.push(`Record ${i}: a second agreement is not allowed`);
      if (subject[0]?.digest.sha256 !== sha256Hex(canonicalBytes(terms)) || subject.length !== 1) {
        problems.push(`Record ${i}: agreement hash does not match its terms`);
      }
    } else if (isDelivery(entry)) {
      deliveries.set(entry.digest, subject);
    } else if (isVerdict(entry) || isOutcome(entry)) {
      const delivered = deliveries.get(entry.statement.predicate.delivery);
      if (!delivered || !sameSubjects(delivered, subject)) {
        problems.push(`Record ${i}: refers to a delivery that is not in this record`);
      }
      if (isVerdict(entry)) checkVerdict(entry, i, terms, problems);
      if (isOutcome(entry)) closed = entry.statement.predicate.decision === 'accepted';
    }
  });
}

/** Every agreed criterion needs exactly one result, found by the agreed method. */
function checkVerdict(entry: Entry<'verdict'>, i: number, terms: Terms, problems: string[]): void {
  const { results } = entry.statement.predicate;
  const complete =
    results.length === terms.criteria.length &&
    terms.criteria.every(
      (c) => results.filter((r) => r.criterionId === c.id && r.method === c.method).length === 1,
    );
  if (!complete) problems.push(`Record ${i}: verdict does not match the agreed criteria`);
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
      return [terms.requester, terms.provider];
    case PREDICATE.delivery:
      return [terms.provider];
    case PREDICATE.verdict:
      return terms.verifiers;
    case PREDICATE.outcome:
      return [terms.requester];
  }
}

function readCorrectness(entries: ParsedEnvelope[], terms: Terms): Correctness {
  const latest = entries.findLast(isVerdict);
  // A verdict on an earlier delivery says nothing about the current one.
  if (!latest || !appliesToLatestDelivery(entries, latest.statement.predicate.delivery)) {
    return { status: 'not-checked' };
  }
  const { results } = latest.statement.predicate;
  const signedBy = new Set(latest.envelope.signatures.map((s) => s.keyid));
  const verifiers = terms.verifiers.filter((v) => signedBy.has(v.keyId));
  const parties = [terms.requester, terms.provider];
  const has = (r: string) => results.some((x) => x.result === r);
  return {
    status: has('fail') ? 'failed' : has('inconclusive') ? 'inconclusive' : 'passed',
    verifier: verifiers.map((v) => v.organization).join(', '),
    independent: verifiers.every(
      (v) => !parties.some((p) => p.organization === v.organization || p.keyId === v.keyId),
    ),
    usesModel: results.some((r) => r.method === 'model'),
  };
}
