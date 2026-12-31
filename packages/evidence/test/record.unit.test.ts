import { describe, expect, it } from 'vitest';
import { generateSigner, TaskRecord, verifyBundle, type Bundle } from '../src/index.js';
import {
  agreed,
  artifacts,
  at,
  completed,
  randomCast,
  results,
  TASK_ID,
  termsFor,
  trustFor,
} from './fixtures.js';

const clone = (bundle: Bundle): Bundle => structuredClone(bundle);

describe('a complete record', () => {
  it('cannot be changed by editing an exported copy', async () => {
    const record = await completed(randomCast());
    const before = JSON.stringify(record.toBundle());
    record.toBundle().envelopes[0]!.signatures.length = 0;
    expect(JSON.stringify(record.toBundle())).toBe(before);
  });

  it('reports every property separately, with Ed25519 and ES256 keys', async () => {
    const cast = randomCast();
    const record = await completed(cast);
    const report = verifyBundle(record.toBundle(), {
      trustedKeys: trustFor(cast),
      expectedHead: record.head,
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
      correctness: {
        status: 'passed',
        verifier: 'org-v',
        independent: true,
        usesModel: false,
      },
      outcome: 'accepted',
    });
  });

  it('survives a JSON round trip', async () => {
    const bundle = (await completed(randomCast())).toBundle();
    const report = verifyBundle(JSON.parse(JSON.stringify(bundle)));
    expect(report.integrity.ok && report.authenticity.ok).toBe(true);
  });
});

describe('valid signatures do not mean correct work', () => {
  it('keeps a failed verdict failed even though everything is signed', async () => {
    const cast = randomCast();
    const record = await agreed(cast);
    await record.deliver(artifacts(), cast.provider, at(1));
    await record.verdict(results('pass', 'fail'), cast.verifier, at(2));
    const report = verifyBundle(record.toBundle(), { trustedKeys: trustFor(cast) });
    expect(report.authenticity.ok).toBe(true);
    expect(report.correctness).toMatchObject({ status: 'failed' });
  });

  it('does not turn an inconclusive check into a pass', async () => {
    const cast = randomCast();
    const record = await agreed(cast);
    await record.deliver(artifacts(), cast.provider, at(1));
    await record.verdict(results('pass', 'inconclusive'), cast.verifier, at(2));
    expect(verifyBundle(record.toBundle()).correctness).toMatchObject({ status: 'inconclusive' });
  });

  it('says not-checked when nobody verified the delivery, even if it was accepted', async () => {
    const cast = randomCast();
    const record = await agreed(cast);
    await record.deliver(artifacts(), cast.provider, at(1));
    await record.outcome('accepted', cast.requester, at(2));
    const report = verifyBundle(record.toBundle());
    expect(report.correctness).toEqual({ status: 'not-checked' });
    expect(report.outcome).toBe('accepted');
  });

  it('does not carry an old verdict or rejection over to a new delivery', async () => {
    const cast = randomCast();
    const record = await agreed(cast);
    await record.deliver(artifacts('first'), cast.provider, at(1));
    await record.verdict(results(), cast.verifier, at(2));
    await record.outcome('rejected', cast.requester, at(3), 'Wrong file');
    await record.deliver(artifacts('second'), cast.provider, at(4));
    const report = verifyBundle(record.toBundle());
    expect(report.integrity.ok).toBe(true);
    expect(report.correctness).toEqual({ status: 'not-checked' });
    expect(report.outcome).toBe('none');
  });

  it('flags a verifier that belongs to one of the parties', async () => {
    const cast = { ...randomCast() };
    const terms = termsFor(cast);
    terms.verifiers = [{ organization: 'org-b', agent: 'self', keyId: cast.verifier.keyId }];
    const record = await TaskRecord.propose(TASK_ID, terms, cast.requester, at(0));
    await record.countersign(cast.provider);
    await record.deliver(artifacts(), cast.provider, at(1));
    await record.verdict(results(), cast.verifier, at(2));
    expect(verifyBundle(record.toBundle()).correctness).toMatchObject({ independent: false });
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
});

describe('agreement', () => {
  it('marks a record with one signature as unilateral', async () => {
    const cast = randomCast();
    const record = await TaskRecord.propose(TASK_ID, termsFor(cast), cast.requester, at(0));
    const report = verifyBundle(record.toBundle());
    expect(report.agreement).toBe('unilateral');
    expect(report.authenticity.ok).toBe(true);
  });

  it('refuses to countersign twice or after work has started', async () => {
    const cast = randomCast();
    const record = await agreed(cast);
    await expect(record.countersign(cast.provider)).rejects.toThrow('already signed');
    await record.deliver(artifacts(), cast.provider, at(1));
    await expect(record.countersign(generateSigner())).rejects.toThrow('Only a new agreement');
  });
});

describe('wrong signers', () => {
  it.each(['delivery', 'verdict', 'outcome'] as const)(
    'rejects a %s signed by the wrong party',
    async (kind) => {
      const cast = randomCast();
      const record = await agreed(cast);
      await record.deliver(
        artifacts(),
        kind === 'delivery' ? cast.requester : cast.provider,
        at(1),
      );
      if (kind === 'verdict') await record.verdict(results(), cast.provider, at(2));
      if (kind === 'outcome') await record.outcome('accepted', cast.provider, at(2));
      const report = verifyBundle(record.toBundle(), { trustedKeys: trustFor(cast) });
      expect(report.authenticity.ok).toBe(false);
      expect(report.correctness).toEqual({ status: 'unavailable' });
      expect(report.outcome).toBe('none');
    },
  );
});

describe('rule violations signed by the right party', () => {
  it('rejects a verdict that skips an agreed criterion', async () => {
    const cast = randomCast();
    const record = await agreed(cast);
    await record.deliver(artifacts(), cast.provider, at(1));
    await record.verdict(results().slice(0, 1), cast.verifier, at(2));
    expect(verifyBundle(record.toBundle()).integrity.ok).toBe(false);
  });

  it('rejects a verdict that used a different method than agreed', async () => {
    const cast = randomCast();
    const record = await agreed(cast);
    await record.deliver(artifacts(), cast.provider, at(1));
    const swapped = results().map((r) => ({ ...r, method: 'model' as const }));
    await record.verdict(swapped, cast.verifier, at(2));
    expect(verifyBundle(record.toBundle()).integrity.ok).toBe(false);
  });

  it('rejects anything added after acceptance', async () => {
    const cast = randomCast();
    const record = await completed(cast);
    await record.deliver(artifacts('late'), cast.provider, at(9));
    expect(verifyBundle(record.toBundle()).integrity.problems).toContain(
      'Record 4: added after the work was accepted',
    );
  });
});

describe('tampering', () => {
  it('detects a change to any single character of any payload, signature or key', async () => {
    const bundle = (await completed(randomCast())).toBundle();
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
      if (report.integrity.ok && report.authenticity.ok) passed.push(text.slice(i - 20, i + 5));
    }
    expect(tried).toBeGreaterThan(3000);
    expect(passed).toEqual([]);
  });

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
