import { describe, expect, it } from 'vitest';
import {
  generateSigner,
  TaskRecord,
  termsSchema,
  verifyBundle,
  type Bundle,
  type Criterion,
} from '../src/index.js';
import {
  agreed,
  at,
  CLEAN,
  completed,
  content,
  delivered,
  randomCast,
  RAW,
  results,
  ROWS,
  SCHEMA,
  TASK_ID,
  termsFor,
  trustFor,
  withLog,
  type Cast,
} from './fixtures.js';

const clone = (bundle: Bundle): Bundle => structuredClone(bundle);
const independent = { independent: true, verifier: 'org-v', method: 'deterministic' } as const;

describe('a complete record', () => {
  it('cannot be changed by editing an exported copy', async () => {
    const record = await completed(randomCast());
    const before = JSON.stringify(record.toBundle());
    record.toBundle().envelopes[0]!.signatures.length = 0;
    record.latest.signatures.length = 0;
    expect(JSON.stringify(record.toBundle())).toBe(before);
  });

  it('reports every property separately, with Ed25519 and ES256 keys', async () => {
    const cast = randomCast();
    const record = await completed(cast);
    const report = verifyBundle(record.toBundle(), {
      trustedKeys: trustFor(cast),
      expectedHead: record.head,
    });
    const statement = (sequence: number, kind: string, by: string[], assurance = 'SIGNED') => ({
      sequence,
      kind,
      signedBy: by,
      issuedAt: at(sequence),
      assurance,
    });
    expect(report).toEqual({
      taskId: TASK_ID,
      head: record.head,
      integrity: { ok: true, problems: [] },
      completeness: 'matches-expected-head',
      authenticity: { ok: true, problems: [] },
      keyTrust: { status: 'trusted', untrustedParties: [] },
      authority: 'not-evaluated',
      agreement: 'mutual',
      log: { status: 'none', size: null, checkpointAt: null },
      contents: { referenced: 5, described: 5, withData: 5 },
      statements: [
        statement(0, 'agreement', ['org-a', 'org-b']),
        statement(1, 'event', ['org-b']),
        statement(2, 'delivery', ['org-b'], 'VERIFIED'),
        statement(3, 'verdict', ['org-v']),
        statement(4, 'outcome', ['org-a']),
      ],
      deadline: 'not-reported-missed',
      correctness: {
        status: 'passed',
        criteria: [
          { id: 'schema', result: 'pass', ...independent },
          { id: 'rows', result: 'pass', ...independent },
        ],
        independent: true,
        usesModel: false,
      },
      outcome: 'accepted',
    });
  });

  it('can be continued from a JSON copy', async () => {
    const cast = randomCast();
    const copy = JSON.parse(JSON.stringify((await delivered(cast)).toBundle())) as unknown;
    const record = TaskRecord.load(copy);
    await record.verdict(results(), cast.verifier, at(2));
    const report = verifyBundle(record.toBundle());
    expect(report.integrity.ok && report.authenticity.ok).toBe(true);
    expect(report.correctness.status).toBe('passed');
  });
});

describe('valid signatures do not mean correct work', () => {
  const judged = async (...given: Parameters<typeof results>) => {
    const cast = randomCast();
    const record = await delivered(cast);
    await record.verdict(results(...given), cast.verifier, at(2));
    return verifyBundle(record.toBundle(), { trustedKeys: trustFor(cast) });
  };

  it('keeps a failed verdict failed even though everything is signed', async () => {
    const report = await judged('pass', 'fail');
    expect(report.authenticity.ok).toBe(true);
    expect(report.correctness).toMatchObject({ status: 'failed' });
    expect(report.statements[1]).toMatchObject({ kind: 'delivery', assurance: 'SIGNED' });
  });

  it('does not turn an inconclusive check into a pass', async () => {
    expect((await judged('pass', 'inconclusive')).correctness.status).toBe('inconclusive');
  });

  it('is incomplete until every criterion has a result', async () => {
    const cast = randomCast();
    const record = await delivered(cast);
    await record.verdict(results().slice(0, 1), cast.verifier, at(2));
    expect(verifyBundle(record.toBundle()).correctness.status).toBe('incomplete');
    await record.verdict(results().slice(1), cast.verifier, at(3));
    expect(verifyBundle(record.toBundle()).correctness.status).toBe('passed');
  });

  it('uses the latest result of a verifier, and keeps the earlier one in the record', async () => {
    const cast = randomCast();
    const record = await delivered(cast);
    await record.verdict(results('inconclusive', 'pass'), cast.verifier, at(2));
    await record.verdict(results('fail').slice(0, 1), cast.verifier, at(3));
    const report = verifyBundle(record.toBundle());
    expect(report.correctness.status).toBe('failed');
    expect(report.statements.filter((s) => s.kind === 'verdict')).toHaveLength(2);
  });

  it('says not-checked when nobody verified the delivery, even if it was accepted', async () => {
    const cast = randomCast();
    const record = await delivered(cast);
    await record.outcome('accepted', cast.requester, at(2));
    const report = verifyBundle(record.toBundle());
    expect(report.correctness).toMatchObject({ status: 'not-checked', independent: false });
    expect(report.outcome).toBe('accepted');
  });

  it('does not carry an old verdict or rejection over to a new delivery', async () => {
    const cast = randomCast();
    const record = await delivered(cast);
    await record.verdict(results(), cast.verifier, at(2));
    await record.outcome('rejected', cast.requester, at(3), content('Wrong file').commitment);
    expect(verifyBundle(record.toBundle()).outcome).toBe('rejected');
    await record.deliver([content('second').commitment], cast.provider, at(4));
    const report = verifyBundle(record.toBundle());
    expect(report.integrity.ok).toBe(true);
    expect(report.correctness).toMatchObject({ status: 'not-checked' });
    expect(report.outcome).toBe('none');
  });

  it.each([
    ['the provider', 'org-b', 'SIGNED'],
    ['the requester', 'org-a', 'VERIFIED'],
  ])('flags a verifier that belongs to %s', async (_, organization, assurance) => {
    const cast = randomCast();
    const record = await delivered(cast, {
      verifiers: [{ organization, member: 'self', keyId: cast.verifier.keyId }],
    });
    await record.verdict(results(), cast.verifier, at(2));
    const report = verifyBundle(record.toBundle());
    expect(report.correctness).toMatchObject({ status: 'passed', independent: false });
    expect(report.statements[1]?.assurance).toBe(assurance);
  });
});

describe('verdicts that rely on a model', () => {
  const byModel = (cast: Cast): Criterion => ({
    id: 'tone',
    method: 'model',
    definition: content('The tone is friendly').commitment,
    verifier: cast.verifier.keyId,
  });
  const pass = { criterionId: 'tone', result: 'pass', method: 'model', tool: 'judge@3' } as const;

  it('are not enough on their own, unless both sides agreed to that', async () => {
    const cast = randomCast();
    const criteria = [byModel(cast)];
    const record = await delivered(cast, { criteria });
    await record.verdict([pass], cast.verifier, at(2));
    expect(verifyBundle(record.toBundle()).correctness).toMatchObject({
      status: 'inconclusive',
      usesModel: true,
    });

    const allowed = await delivered(cast, { criteria, allowModelOnly: true });
    await allowed.verdict([pass], cast.verifier, at(2));
    expect(verifyBundle(allowed.toBundle()).correctness).toMatchObject({
      status: 'passed',
      usesModel: true,
    });

    // The same terms, but the provider never signed them.
    const terms = termsFor(cast, { criteria, allowModelOnly: true });
    const alone = await TaskRecord.propose(TASK_ID, terms, cast.requester, at(0));
    await alone.deliver([CLEAN.commitment], cast.provider, at(1));
    await alone.verdict([pass], cast.verifier, at(2));
    expect(verifyBundle(alone.toBundle()).correctness.status).toBe('inconclusive');
  });

  it('are labelled when combined with other checks', async () => {
    const cast = randomCast();
    const criteria = [termsFor(cast).criteria[0]!, byModel(cast)];
    const record = await delivered(cast, { criteria });
    await record.verdict([results()[0]!, pass], cast.verifier, at(2));
    expect(verifyBundle(record.toBundle()).correctness).toMatchObject({
      status: 'passed',
      usesModel: true,
    });
  });
});

describe('key trust', () => {
  it('never treats keys inside the bundle as trusted', async () => {
    const report = verifyBundle((await completed(randomCast())).toBundle());
    expect(report.authenticity.ok).toBe(true);
    expect(report.keyTrust).toEqual({
      status: 'untrusted',
      untrustedParties: ['org-a', 'org-b', 'org-v'],
    });
  });

  it('exposes an impostor who builds a perfect record under another name', async () => {
    const real = randomCast();
    const forged = await completed({ ...randomCast(), requester: real.requester });
    const report = verifyBundle(forged.toBundle(), { trustedKeys: trustFor(real) });
    expect(report.keyTrust.untrustedParties).toEqual(['org-b', 'org-v']);
  });

  it('does not accept a trusted key used under a different organization', async () => {
    const cast = randomCast();
    const trusted = trustFor(cast).map((t) => ({ ...t, organization: 'org-x' }));
    const report = verifyBundle((await completed(cast)).toBundle(), { trustedKeys: trusted });
    expect(report.keyTrust.status).toBe('untrusted');
  });

  it('accepts the word of a trusted witness, but only for signatures in its log', async () => {
    const cast = randomCast();
    const bundle = await withLog((await completed(cast)).toBundle(), cast.witness);
    const trustedKeys = [{ organization: 'org-w', keyId: cast.witness.keyId }];
    expect(verifyBundle(bundle, { trustedKeys })).toMatchObject({
      keyTrust: { status: 'vouched', untrustedParties: [] },
      log: { status: 'included', size: 10, checkpointAt: at(9) },
    });
    expect(verifyBundle(bundle).keyTrust.status).toBe('untrusted');

    bundle.log!.entries.pop();
    expect(verifyBundle(bundle, { trustedKeys })).toMatchObject({
      keyTrust: { status: 'untrusted' },
      log: { status: 'incomplete' },
    });
  });
});

describe('the log in a bundle', () => {
  it.each<[string, (b: Bundle) => unknown]>([
    ['an entry at another position', (b) => b.log!.entries[0]!.index++],
    ['an entry of another record', (b) => (b.log!.entries[0]!.statement = 'ab'.repeat(32))],
    ['the same entry twice', (b) => b.log!.entries.push(b.log!.entries[0]!)],
    ['a path that is too short', (b) => b.log!.entries[0]!.path.pop()],
    ['a path that is too long', (b) => b.log!.entries[0]!.path.push('ab'.repeat(32))],
    ['no key for the checkpoint', (b) => b.keys.pop()],
  ])('is invalid with %s', async (_, edit) => {
    const cast = randomCast();
    const bundle = await withLog((await completed(cast)).toBundle(), cast.witness);
    edit(bundle);
    expect(verifyBundle(bundle).log.status).toBe('invalid');
  });

  it('is invalid if someone other than the witness signed the checkpoint', async () => {
    const cast = randomCast();
    const bundle = await withLog((await completed(cast)).toBundle(), generateSigner());
    expect(verifyBundle(bundle).log.status).toBe('invalid');
  });
});

describe('agreement', () => {
  it('marks a record with one signature as unilateral and only claimed', async () => {
    const cast = randomCast();
    const record = await TaskRecord.propose(TASK_ID, termsFor(cast), cast.requester, at(0));
    const report = verifyBundle(record.toBundle());
    expect(report.agreement).toBe('unilateral');
    expect(report.statements[0]?.assurance).toBe('CLAIMED');
    expect(report.authenticity.ok).toBe(true);
  });

  it('refuses to countersign twice or after work has started', async () => {
    const cast = randomCast();
    const record = await agreed(cast);
    await expect(record.countersign(cast.provider)).rejects.toThrow('already signed');
    await record.deliver([CLEAN.commitment], cast.provider, at(1));
    await expect(record.countersign(generateSigner())).rejects.toThrow('Only a new agreement');
  });

  it('needs different keys, a verifier for each criterion and no spare text', () => {
    const cast = randomCast();
    const terms = termsFor(cast);
    const ok = (change: object) => termsSchema.safeParse({ ...terms, ...change }).success;
    expect(ok({})).toBe(true);
    expect(ok({ provider: { ...terms.provider, keyId: terms.requester.keyId } })).toBe(false);
    expect(ok({ verifiers: [terms.requester] })).toBe(false);
    expect(ok({ verifiers: [...terms.verifiers, ...terms.verifiers] })).toBe(false);
    expect(ok({ criteria: [terms.criteria[0], terms.criteria[0]] })).toBe(false);
    expect(ok({ title: 'Secret project' })).toBe(false);
    expect(ok({ requester: { ...terms.requester, member: 'Jane Doe' } })).toBe(false);
  });
});

describe('events', () => {
  const read = { actor: 'provider', action: 'files.read', contents: [] } as const;

  it('are only claimed when the other side reports them', async () => {
    const cast = randomCast();
    const record = await agreed(cast);
    await record.event(read, cast.provider, at(1));
    await record.event(read, cast.requester, at(2));
    const { statements } = verifyBundle(record.toBundle());
    expect(statements.map((s) => s.assurance)).toEqual(['SIGNED', 'SIGNED', 'CLAIMED']);
  });

  it('cannot be reported by a verifier', async () => {
    const cast = randomCast();
    const record = await agreed(cast);
    await record.event(read, cast.verifier, at(1));
    expect(verifyBundle(record.toBundle()).authenticity.ok).toBe(false);
  });
});

describe('observations', () => {
  it('come only from the witness, also after the work was accepted', async () => {
    const cast = randomCast();
    const record = await completed(cast);
    await record.observe('content-deleted', [RAW.commitment], cast.witness, at(9));
    expect(verifyBundle(record.toBundle())).toMatchObject({
      integrity: { ok: true },
      authenticity: { ok: true },
      deadline: 'not-reported-missed',
      outcome: 'accepted',
    });
    await record.observe('deadline-missed', [], cast.requester, at(9));
    expect(verifyBundle(record.toBundle()).authenticity.ok).toBe(false);
  });

  it('show a missed deadline, which is not an outcome', async () => {
    const cast = randomCast();
    const record = await agreed(cast);
    await record.observe('deadline-missed', [], cast.witness, at(60 - 1));
    expect(verifyBundle(record.toBundle())).toMatchObject({ deadline: 'missed', outcome: 'none' });
  });

  it('are impossible without a witness in the agreement', async () => {
    const cast = randomCast();
    const terms = termsFor(cast);
    delete terms.witness;
    const record = await TaskRecord.propose(TASK_ID, terms, cast.requester, at(0));
    await record.observe('deadline-missed', [], cast.witness, at(1));
    expect(verifyBundle(record.toBundle()).authenticity.ok).toBe(false);
  });
});

describe('wrong signers', () => {
  it.each(['delivery', 'verdict', 'outcome'] as const)(
    'rejects a %s signed by the wrong party',
    async (kind) => {
      const cast = randomCast();
      const record = await agreed(cast);
      const signer = kind === 'delivery' ? cast.requester : cast.provider;
      await record.deliver([CLEAN.commitment], signer, at(1));
      if (kind === 'verdict') await record.verdict(results(), cast.provider, at(2));
      if (kind === 'outcome') await record.outcome('accepted', cast.provider, at(2));
      const report = verifyBundle(record.toBundle(), { trustedKeys: trustFor(cast) });
      expect(report.authenticity.ok).toBe(false);
      expect(report.correctness).toEqual({ status: 'unavailable' });
      expect(report.outcome).toBe('none');
      expect(report.statements).toEqual([]);
    },
  );
});

describe('rule violations signed by the right party', () => {
  it('rejects a verdict on a criterion that belongs to another verifier', async () => {
    const cast = randomCast();
    const second = generateSigner();
    const terms = termsFor(cast);
    const record = await delivered(cast, {
      verifiers: [
        ...terms.verifiers,
        { organization: 'org-b', member: 'friend', keyId: second.keyId },
      ],
    });
    await record.verdict(results(), second, at(2));
    expect(verifyBundle(record.toBundle()).integrity.problems).toEqual([
      'Record 2: verdict does not match the agreed criteria',
    ]);
  });

  it('rejects a verdict that used a different method or invented a criterion', async () => {
    for (const change of [{ method: 'model' as const }, { criterionId: 'looks-nice' }]) {
      const cast = randomCast();
      const record = await delivered(cast);
      await record.verdict([{ ...results()[0]!, ...change }], cast.verifier, at(2));
      expect(verifyBundle(record.toBundle()).integrity.ok).toBe(false);
    }
  });

  it('rejects anything but observations after acceptance', async () => {
    const cast = randomCast();
    const record = await completed(cast);
    await record.deliver([content('late').commitment], cast.provider, at(9));
    expect(verifyBundle(record.toBundle()).integrity.problems).toContain(
      'Record 5: added after the work was accepted',
    );
  });

  it('rejects a second signature on anything but the agreement', async () => {
    const cast = randomCast();
    const record = await agreed(cast);
    const event = { actor: 'provider', action: 'a', contents: [] } as const;
    await record.event(event, cast.provider, at(1));
    const bundle = record.toBundle();
    const copy = await agreed(cast);
    await copy.event(event, cast.requester, at(1));
    bundle.envelopes[1]!.signatures.push(...copy.toBundle().envelopes[1]!.signatures);
    expect(verifyBundle(bundle).authenticity.problems).toContain(
      'Record 1: must have exactly one signature',
    );
  });
});

describe('contents', () => {
  it('can be removed without breaking the record, and can be hidden from the start', async () => {
    const bundle = (await completed(randomCast())).toBundle();
    bundle.contents = bundle.contents.slice(1);
    delete bundle.contents[0]!.data;
    expect(verifyBundle(bundle)).toMatchObject({
      integrity: { ok: true },
      contents: { referenced: 5, described: 4, withData: 3 },
      correctness: { status: 'passed' },
    });
  });

  it('cannot be exchanged, renamed, repeated or added', async () => {
    const bundle = (await completed(randomCast())).toBundle();
    const problems = (edit: (contents: Bundle['contents']) => unknown) => {
      const copy = clone(bundle);
      edit(copy.contents);
      return verifyBundle(copy).integrity.problems.length;
    };
    expect(problems(() => undefined)).toBe(0);
    expect(problems((c) => (c[0]!.data = Buffer.from('other').toString('base64')))).toBe(1);
    expect(problems((c) => (c[0]!.name = 'other'))).toBe(1);
    expect(problems((c) => (c[0]!.salt = 'ab'.repeat(32)))).toBe(1);
    expect(problems((c) => c.push(c[0]!))).toBe(1);
    expect(problems((c) => c.push(content('unrelated').content))).toBe(1);
  });

  it('cannot be guessed from a statement', async () => {
    const bundle = (await completed(randomCast())).toBundle();
    const statements = bundle.envelopes.map((e) => Buffer.from(e.payload, 'base64').toString());
    for (const c of [RAW, CLEAN, SCHEMA, ROWS]) {
      expect(statements.join()).toContain(c.commitment);
      expect(statements.join()).not.toContain(c.opening.sha256);
      expect(statements.join()).not.toContain(c.opening.salt);
    }
  });
});

describe('tampering', () => {
  it('detects a change to any single character, also in contents and the log', async () => {
    const cast = randomCast();
    const record = await completed(cast);
    const bundle = await withLog(record.toBundle(), cast.witness);
    const text = JSON.stringify(bundle);
    const passed: string[] = [];
    let tried = 0;
    for (let i = 0; i < text.length; i++) {
      const original = text.charAt(i);
      if (!/[A-Za-z0-9+/_-]/.test(original)) continue;
      // Digits stay digits so that numbers remain valid JSON.
      const isDigit = /[0-9]/.test(original);
      const other = isDigit ? String((Number(original) + 1) % 10) : original === 'A' ? 'B' : 'A';
      const changed = text.slice(0, i) + other + text.slice(i + 1);
      tried++;
      const report = verifyBundle(JSON.parse(changed));
      const ok = report.integrity.ok && report.authenticity.ok && report.log.status === 'included';
      if (ok) passed.push(text.slice(i - 20, i + 5));
    }
    expect(tried).toBeGreaterThan(8000);
    expect(passed).toEqual([]);
  }, 60_000);

  it('detects reordered, removed and duplicated records', async () => {
    const bundle = (await completed(randomCast())).toBundle();
    const change = (edit: (b: Bundle) => void) => {
      const copy = clone(bundle);
      edit(copy);
      return verifyBundle(copy).integrity.ok;
    };
    expect(change((b) => b.envelopes.reverse())).toBe(false);
    expect(change((b) => b.envelopes.splice(1, 1))).toBe(false);
    expect(change((b) => b.envelopes.shift())).toBe(false);
    expect(change((b) => b.envelopes.push(...b.envelopes.slice(-1)))).toBe(false);
  });

  it('detects records removed from the end only when the expected head is known', async () => {
    const record = await completed(randomCast());
    const bundle = record.toBundle();
    bundle.envelopes.pop();
    // Documented limit: a shortened record looks like an unfinished one.
    expect(verifyBundle(bundle)).toMatchObject({
      integrity: { ok: true },
      completeness: 'not-checked',
    });
    expect(verifyBundle(bundle, { expectedHead: record.head })).toMatchObject({
      integrity: { ok: false },
      completeness: 'mismatch',
    });
  });

  it('rejects a payload that is valid JSON but not canonical', async () => {
    const bundle = (await agreed(randomCast())).toBundle();
    const envelope = bundle.envelopes[0]!;
    const json = Buffer.from(envelope.payload, 'base64').toString();
    envelope.payload = Buffer.from(` ${json}`).toString('base64');
    expect(verifyBundle(bundle).integrity.problems[0]).toContain('not canonical');
  });

  it('refuses a private key in a bundle', async () => {
    const bundle = clone((await agreed(randomCast())).toBundle());
    Object.assign(bundle.keys[0]!, { d: 'secret' });
    expect(verifyBundle(bundle).integrity.ok).toBe(false);
  });

  it.each([null, undefined, 1, 'x', [], {}, { format: 'task-record-bundle', version: 1 }])(
    'returns a failed report for junk input %j',
    (input) => {
      const report = verifyBundle(input);
      expect(report.integrity.ok || report.authenticity.ok).toBe(false);
    },
  );
});
