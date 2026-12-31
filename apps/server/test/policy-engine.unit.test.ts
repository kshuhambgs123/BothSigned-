import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { PolicyEngine, type PolicyQuestion } from '../src/access/policy-engine.js';
import { createLogger } from '../src/platform/logger.js';

const engine = new PolicyEngine(createLogger('silent', 'test'));
afterAll(() => engine.onApplicationShutdown());

const ask = async (policy: string, change: Partial<PolicyQuestion['request']> = {}) =>
  (
    await engine.decide({
      policy,
      request: {
        agent: 'https://x.example/agent',
        agentOrganization: 'org-1',
        ownAgent: false,
        action: 'pay',
        resource: 'invoice:2026/7',
        input: { amount: 50, urgent: true },
        delegations: 1,
        now: 1_800_000_000,
        ...change,
      },
    })
  ).result;
const forbid = (when: string) => `forbid (principal, action, resource) when { ${when} };`;

describe('organization policies', () => {
  it.each([
    ['action == Action::"pay"', 'forbid'],
    ['action == Action::"read"', 'allow'],
    ['principal == Agent::"https://x.example/agent"', 'forbid'],
    ['!principal.own', 'forbid'],
    ['principal.organization == "org-2"', 'allow'],
    ['resource.type == "invoice" && resource.path like "2026/*"', 'forbid'],
    ['context.input.amount > 49', 'forbid'],
    ['context.input.amount > 50', 'allow'],
    ['context.delegations > 0', 'forbid'],
    ['context.now > 1900000000', 'allow'],
  ])('%s: %s', async (when, expected) => {
    expect(await ask(forbid(when))).toBe(expected);
  });

  it('refuses when a rule fails, although Cedar itself would skip the rule and allow', async () => {
    expect(await ask(forbid('context.input.missing > 5'))).toBe('error');
    expect(await ask(forbid('principal.organisation == "x"'))).toBe('error');
    expect(await ask(forbid('context.input.amount > "5"'))).toBe('error');
  });

  it('accepts only rules that forbid', async () => {
    expect(await engine.findProblem('permit (principal, action, resource);')).toContain('grant');
    expect(await engine.findProblem(`${forbid('false')}\nnot cedar`)).toContain('line 2');
    expect(
      await engine.findProblem('forbid (principal == ?principal, action, resource);'),
    ).toContain('templates');
    expect(await engine.findProblem(forbid('principal.organisation == "x"'))).toContain(
      'organisation',
    );
    expect(await engine.findProblem(forbid('context.now > 5'))).toBeNull();
    expect(await ask('permit (principal, action, resource);')).toBe('error');
  });
});

it('evaluates the example in the documentation', async () => {
  const text = readFileSync(new URL('../../../docs/ACCESS.md', import.meta.url), 'utf8');
  const policy = /```cedar\n([^]*?)```/.exec(text)?.[1] ?? '';
  expect(policy).toContain('forbid');
  expect(await engine.findProblem(policy)).toBeNull();
  const pay = { action: 'invoice.pay' };
  expect(await ask(policy, { ...pay, input: { amount: 1000 } })).toBe('allow');
  expect(await ask(policy, { ...pay, input: { amount: 1001 } })).toBe('forbid');
  expect(await ask(policy, { ...pay, input: {} })).toBe('allow');
  expect(await ask(policy, { action: 'document.delete' })).toBe('forbid');
  expect(await ask(policy, { action: 'document.delete', ownAgent: true })).toBe('allow');
});

it('never mixes up policies, even with more of them than it remembers', async () => {
  // Policy n forbids only the amount n, so an answer from any other policy is noticed.
  const right = async (n: number) => {
    const policy = forbid(`context.input.amount == ${String(n)}`);
    return (
      (await ask(policy, { input: { amount: n } })) === 'forbid' &&
      (await ask(policy, { input: { amount: n + 1 } })) === 'allow'
    );
  };
  const wrong: number[] = [];
  for (let n = 0; n < 450; n++) {
    // Each one is asked about again later, when many others were loaded in between.
    for (const m of [n, n - 1, n - 60, n - 199, n - 201]) {
      if (m >= 0 && !(await right(m))) wrong.push(m);
    }
  }
  expect(wrong).toEqual([]);
});

it('survives a policy that crashes Cedar, and refuses meanwhile', async () => {
  const deep = forbid(`${'('.repeat(5_000)}true${')'.repeat(5_000)}`);
  expect(await engine.findProblem(deep)).toBe('the policy could not be evaluated');
  const all = await Promise.all([ask(forbid('false')), ask(deep), ask(forbid('false'))]);
  expect(all[0]).toBe('allow');
  expect(all[1]).toBe('error');
  // Asked while the thread was dying: refused, never allowed by accident.
  expect(all[2]).toBe('error');
  expect(await ask(forbid('false'))).toBe('allow');
});

it('answers quickly', async () => {
  const start = performance.now();
  for (let i = 0; i < 200; i++) await ask(forbid('context.input.amount > 500'));
  expect((performance.now() - start) / 200).toBeLessThan(20);
});
