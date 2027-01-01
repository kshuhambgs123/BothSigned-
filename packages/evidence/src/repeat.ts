import { CHECK_MEDIA_TYPE, readCheck, runCheck, type CheckResult } from './checks.js';
import { readContent } from './content.js';
import { parseEnvelope, type Bundle } from './record.js';
import { PREDICATE } from './statement.js';

export interface RepeatedCheck {
  criterionId: string;
  /** What the record says. Null if there is no result yet. */
  recorded: CheckResult['result'] | null;
  /** What we found. Null if the contents needed for it are not in the bundle. */
  repeated: CheckResult['result'] | null;
  detail: string;
}

/**
 * Runs the built-in checks of a record again, on the latest delivery. Needs a bundle that passed
 * `verifyBundle`. A hostile schema can keep this busy for a very long time.
 */
export function repeatChecks(bundle: Bundle): RepeatedCheck[] {
  const contents = new Map(
    bundle.contents.map((c) => {
      const { commitment, opening, data } = readContent(c);
      return [commitment, { opening, data }] as const;
    }),
  );
  const statements = bundle.envelopes.map(parseEnvelope);
  const [first] = statements;
  if (first?.statement.predicateType !== PREDICATE.agreement) return [];
  let artifacts: (Uint8Array | null)[] | undefined;
  let recorded = new Map<string, CheckResult['result']>();
  for (const { statement } of statements) {
    if (statement.predicateType === PREDICATE.delivery) {
      artifacts = statement.subject.map((s) => contents.get(s.digest.saltedSha256)?.data ?? null);
      recorded = new Map();
    } else if (statement.predicateType === PREDICATE.verdict) {
      for (const r of statement.predicate.results) recorded.set(r.criterionId, r.result);
    }
  }
  const delivered = artifacts;
  if (!delivered) return [];
  return first.statement.predicate.terms.criteria.flatMap(({ id, method, definition }) => {
    const found = contents.get(definition);
    const isCheck = found === undefined || found.opening.mediaType === CHECK_MEDIA_TYPE;
    if (method !== 'deterministic' || !isCheck) return [];
    const known = { criterionId: id, recorded: recorded.get(id) ?? null };
    if (!found?.data) {
      return [{ ...known, repeated: null, detail: 'The definition is not in the bundle' }];
    }
    try {
      const { result, detail } = runCheck(readCheck(found.data), delivered);
      return [{ ...known, repeated: result === 'inconclusive' ? null : result, detail }];
    } catch {
      return [{ ...known, repeated: null, detail: 'The check cannot be run' }];
    }
  });
}
