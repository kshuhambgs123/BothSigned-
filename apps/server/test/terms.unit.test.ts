import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  broaderThan,
  chainRefusal,
  coversResource,
  grantTerms,
  patternsFor,
  refusal,
  resourceName,
  type AccessRequest,
  type ChainLink,
  type Terms,
} from '../src/access/terms.js';

const NOW = new Date('2027-01-01T00:00:00Z');
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

// Very few names, so that random grants and requests often overlap.
const action = fc.constantFrom('read', 'write', 'pay');
const segment = fc.constantFrom('a', 'ab', 'b');
const path = fc.array(segment, { minLength: 1, maxLength: 3 }).map((p) => p.join('/'));
const type = fc.constantFrom('doc', 'docs');
const resource = fc.tuple(type, path).map(([t, p]) => `${t}:${p}`);
const pattern = fc.oneof(
  resource,
  resource.map((r) => `${r}/`),
  type.map((t) => `${t}:`),
);
const amount = fc.integer({ min: 0, max: 5 });
const limits = fc.dictionary(fc.constantFrom('amount', 'count'), amount, { maxKeys: 2 });
const terms: fc.Arbitrary<Terms> = fc.record({
  actions: fc.uniqueArray(action, { minLength: 1 }),
  resources: fc.uniqueArray(pattern, { minLength: 1, maxLength: 3 }),
  limits,
  maxDelegations: fc.integer({ min: 0, max: 5 }),
  expiresAt: fc.integer({ min: -2, max: 5 }).map(later),
});
const request: fc.Arbitrary<AccessRequest> = fc.record({
  action,
  resource,
  input: fc.dictionary(
    fc.constantFrom('amount', 'count'),
    fc.oneof(fc.integer({ min: -2, max: 7 }), fc.constantFrom('1', true)),
    { maxKeys: 2 },
  ),
});
/** Half of the questions are about something the grant names, as purely random ones rarely are. */
const requestFor = (grant: Terms) => {
  const covered = fc
    .tuple(fc.constantFrom(...grant.resources), path)
    .map(([p, rest]) => (/[:/]$/.test(p) ? p + rest : p));
  // Values around each limit, so that both sides of it are tried.
  const input = fc.record(
    Object.fromEntries(
      Object.entries(grant.limits).map(([name, most]) => [
        name,
        fc.integer({ min: 0, max: most + 1 }),
      ]),
    ),
  );
  const named = fc.record({ action: fc.constantFrom(...grant.actions), resource: covered, input });
  return fc.oneof(request, named);
};
const oneInFour = fc.integer({ min: 0, max: 3 }).map((n) => n === 0);
/** Like `parent`, with a few random changes, so that many are allowed and many only just not. */
const childOf = (parent: Terms) =>
  fc
    .record({ other: terms, take: fc.array(oneInFour, { minLength: 5, maxLength: 5 }) })
    .map(({ other, take }): Terms => ({
      actions: take[0] ? other.actions : parent.actions,
      resources: take[1] ? other.resources : parent.resources,
      limits: take[2] ? other.limits : { ...other.limits, ...parent.limits },
      expiresAt: take[3] ? other.expiresAt : parent.expiresAt,
      maxDelegations: take[4] ? other.maxDelegations : Math.max(0, parent.maxDelegations - 1),
    }));
const pair = terms.chain((parent) => fc.tuple(fc.constant(parent), childOf(parent)));

describe('delegated authority never grows', () => {
  it('anything an accepted child allows, its parent allows too', async () => {
    const asked = pair.chain(([a, b]) => requestFor(b).map((q) => [a, b, q] as const));
    let accepted = 0;
    let allowed = 0;
    await fc.assert(
      fc.property(asked, ([parent, child, question]) => {
        if (broaderThan(child, parent) !== null) return;
        accepted++;
        if (refusal(child, question, NOW) !== null) return;
        allowed++;
        expect(refusal(parent, question, NOW)).toBeNull();
      }),
      { numRuns: 50_000 },
    );
    // Shows that the test really reached the interesting cases.
    expect(accepted).toBeGreaterThan(5_000);
    expect(allowed).toBeGreaterThan(2_000);
  });

  it('a chain never allows more than any one of its grants', async () => {
    let allowed = 0;
    const chain = terms.chain((a) =>
      childOf(a).chain((b) =>
        childOf(b).chain((c) => requestFor(c).map((q) => [[a, b, c], q] as const)),
      ),
    );
    await fc.assert(
      fc.property(chain, ([all, question]) => {
        // Not checked with `broaderThan` first, as if someone had written to the database directly.
        if (chainRefusal(link(...all), question, NOW) !== null) return;
        allowed++;
        for (const one of all) expect(refusal(one, question, NOW)).toBeNull();
      }),
      { numRuns: 50_000 },
    );
    expect(allowed).toBeGreaterThan(500);
  });

  it('being no broader carries over from grant to grant', async () => {
    const three = pair.chain(([a, b]) => childOf(b).map((c) => [a, b, c] as const));
    await fc.assert(
      fc.property(three, ([a, b, c]) => {
        if (broaderThan(b, a) === null && broaderThan(c, b) === null) {
          expect(broaderThan(c, a)).toBeNull();
        }
      }),
      { numRuns: 20_000 },
    );
  });

  it('finds every pattern that covers a resource', async () => {
    await fc.assert(
      fc.property(pattern, resource, (p, r) => {
        expect(patternsFor(r).includes(p)).toBe(coversResource(p, r));
      }),
      { numRuns: 20_000 },
    );
  });
});

const base: Terms = {
  actions: ['read', 'pay'],
  resources: ['doc:a/', 'doc:x'],
  limits: { amount: 100 },
  maxDelegations: 2,
  expiresAt: later(60),
};
const less = { ...base, maxDelegations: 1 };
const link = (...all: Terms[]): ChainLink[] =>
  all.map((t, i) => ({
    id: `g${i}`,
    parentId: i === 0 ? null : `g${i - 1}`,
    organizationId: 'org',
    revoked: false,
    holderActive: true,
    terms: t,
  }));

it.each<[string, Partial<Terms>]>([
  ['action delete', { actions: ['read', 'delete'] }],
  ['resource doc:', { resources: ['doc:'] }],
  ['resource doc:ab', { resources: ['doc:ab'] }],
  ['resource doc:x/', { resources: ['doc:x/'] }],
  ['resource docs:a/b', { resources: ['docs:a/b'] }],
  ['limit amount', { limits: { amount: 101 } }],
  ['limit amount', { limits: {} }],
  ['expiresAt', { expiresAt: later(61) }],
  ['maxDelegations', { maxDelegations: 2 }],
])('refuses a child that is broader by %s', (reason, change) => {
  expect(broaderThan(less, base)).toBeNull();
  expect(broaderThan({ ...less, ...change }, base)).toBe(reason);
});

it('needs a number for each limit', () => {
  const ask = (input: AccessRequest['input']) =>
    refusal(base, { action: 'pay', resource: 'doc:x', input }, NOW);
  expect(ask({ amount: 100 })).toBeNull();
  for (const input of [{}, { amount: 101 }, { amount: -1 }, { amount: '1' }, { amount: true }]) {
    expect(ask(input)).toBe('limit');
  }
  // Names that every object has must not count as limits or values.
  const odd = { ...base, limits: JSON.parse('{"constructor":5}') as Record<string, number> };
  expect(refusal(odd, { action: 'pay', resource: 'doc:x', input: {} }, NOW)).toBe('limit');
  expect(broaderThan({ ...less, limits: {} }, odd)).toBe('limit constructor');
});

it('refuses a chain with any bad link', () => {
  const question = { action: 'read', resource: 'doc:a/b', input: { amount: 1 } };
  const good = () => link(base, less, { ...less, maxDelegations: 0 });
  expect(chainRefusal(good(), question, NOW)).toBeNull();
  expect(chainRefusal([], question, NOW)).toBe('broken_chain');
  expect(chainRefusal(good().slice(1), question, NOW)).toBe('broken_chain');
  for (const i of [0, 1, 2]) {
    const change = (part: Partial<ChainLink>) =>
      chainRefusal(
        good().map((l, j) => (i === j ? { ...l, ...part } : l)),
        question,
        NOW,
      );
    expect(change({ revoked: true })).toBe('revoked');
    expect(change({ holderActive: false })).toBe('holder_inactive');
    expect(change({ terms: { ...less, expiresAt: NOW } })).toBe('expired');
    expect(change({ parentId: 'other' })).toBe('broken_chain');
    expect(change({ organizationId: 'other' })).toBe('broken_chain');
  }
});

it.each([
  'doc:a/../b',
  'doc:..',
  'doc:./a',
  'doc:a//b',
  'doc:/a',
  'doc:a/',
  'doc:',
  'doc:a b',
  'doc:a%2fb',
  'doc:a\\b',
  'doc:*',
  'doc:a\n',
  'Doc:a',
  'a',
  ':a',
])('refuses the resource name %j', (name) => {
  expect(resourceName.safeParse(name).success).toBe(false);
});

it('accepts ordinary names and refuses unclear grants', () => {
  for (const name of ['doc:a', 'doc:2026/Report_1.v2', 'mail:olga@example.com', 'x:...', 'x:a:b']) {
    expect(resourceName.safeParse(name).success).toBe(true);
  }
  const good = {
    actions: ['read'],
    resources: ['doc:a/'],
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  expect(grantTerms.parse(good)).toMatchObject({ limits: {}, maxDelegations: 0 });
  for (const change of [
    { actions: [] },
    { actions: ['*'] },
    { resources: ['*'] },
    { resources: ['doc:../'] },
    { limits: { amount: 1.5 } },
    { limits: { amount: -1 } },
    { maxDelegations: 6 },
    { expiresAt: undefined },
    { expiresAt: '2020-01-01T00:00:00Z' },
    { expiresAt: new Date(Date.now() + 400 * 86_400_000).toISOString() },
  ]) {
    expect(grantTerms.safeParse({ ...good, ...change }).success).toBe(false);
  }
});
