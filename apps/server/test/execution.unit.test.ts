import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { webhookDelay } from '../src/execution/execution.worker.js';
import { allPublic, isPublicAddress } from '../src/execution/public-address.js';
import { retryDelay } from '../src/execution/task-log.js';
import { WebhookKeys } from '../src/execution/webhook-keys.js';
import { webhookUrlProblem } from '../src/execution/webhook-url.js';

describe('public addresses', () => {
  it('exclude everything that is not on the open internet', () => {
    for (const address of [
      '0.0.0.0',
      '10.1.2.3',
      '100.64.0.1',
      '127.0.0.1',
      '127.255.255.255',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.255',
      '192.0.0.8',
      '192.168.1.1',
      '198.18.0.1',
      '203.0.113.9',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      '::ffff:10.0.0.1',
      '::ffff:8.8.8.8',
      '64:ff9b::a00:1',
      'fc00::1',
      'fd12::1',
      'fe80::1',
      'fe80::1%en0',
      'ff02::1',
      '2001::1',
      '2001:db8::1',
      '2002:a00:1::',
      '3fff::1',
      'localhost',
      '',
      '1.2.3',
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of [
      '1.1.1.1',
      '8.8.8.8',
      '100.63.255.255',
      '100.128.0.1',
      '172.15.0.1',
      '172.32.0.1',
      '192.167.0.1',
      '223.255.255.255',
      '2606:4700:4700::1111',
      '2a00:1450:4001::1',
    ]) {
      expect(isPublicAddress(address), address).toBe(true);
    }
  });

  it('are required for every address of a name', () => {
    const [good, bad] = ['8.8.8.8', '10.0.0.1'].map((address) => ({ address, family: 4 }));
    expect(allPublic([good!, good!])).toBe(true);
    for (const found of [[], [bad!], [good!, bad!], [bad!, good!]]) {
      expect(allPublic(found)).toBe(false);
    }
  });

  it('are recognized however a URL spells them', async () => {
    await fc.assert(
      fc.property(fc.ipV4(), (ip) => {
        const [a, b, c, d] = ip.split('.').map(Number) as [number, number, number, number];
        const number = ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
        for (const host of [ip, String(number), `0x${number.toString(16)}`]) {
          const problem = webhookUrlProblem(`https://${host}/`, false);
          expect(problem === null, host).toBe(isPublicAddress(ip));
        }
        expect(webhookUrlProblem(`https://[::ffff:${ip}]/`, false)).not.toBeNull();
      }),
    );
  });
});

it('waits longer after each failure, but not for ever', () => {
  const average = (f: (n: number, r: number) => number, last: number) =>
    Array.from({ length: last }, (_, n) => f(n + 1, 0.5));
  expect(average(retryDelay, 8)).toEqual([5, 10, 20, 40, 80, 160, 300, 300]);
  const waits = average(webhookDelay, 7);
  expect(waits.slice(0, 3)).toEqual([10, 30, 90]);
  expect(waits.reduce((a, b) => a + b) / 3600).toBeCloseTo(3.04, 1);
  expect(retryDelay(1, 0)).toBe(3.75);
  expect(retryDelay(1, 1)).toBe(6.25);
});

it('derives the same webhook keys from the same secret, and never the secret itself', () => {
  const [a, b, c] = [1, 1, 2].map((n) => new WebhookKeys(Buffer.alloc(32, n)));
  expect(a!.publicJwk).toEqual(b!.publicJwk);
  expect(a!.publicJwk.kid).not.toBe(c!.publicJwk.kid);
  expect(b!.read(a!.store({ token: 't' }, 'task'), 'task')).toEqual({ token: 't' });
  expect(() => c!.read(a!.store({ token: 't' }, 'task'), 'task')).toThrow();
});
