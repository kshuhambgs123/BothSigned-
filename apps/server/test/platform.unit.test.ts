import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/platform/config.js';
import { createLogger } from '../src/platform/logger.js';

const valid = {
  APP_DATABASE_URL: 'postgres://u:p@localhost/db',
  VALKEY_URL: 'redis://localhost:6379',
  PUBLIC_URL: 'http://127.0.0.1:3000',
  KEY_ENCRYPTION_KEY: 'ab'.repeat(32),
  WEBHOOK_KEY: 'cd'.repeat(32),
};

it.each([
  'http://example.com',
  'https://example.com/path',
  'https://example.com/?q=1',
  'https://user:pw@example.com',
  'ftp://example.com',
])('refuses %s as the public address', (PUBLIC_URL) => {
  expect(() => loadConfig('api', { ...valid, PUBLIC_URL })).toThrow('PUBLIC_URL');
});

it('removes a trailing slash from the public address', () => {
  const config = loadConfig('api', { ...valid, PUBLIC_URL: 'https://api.example.com/' });
  expect(config.PUBLIC_URL).toBe('https://api.example.com');
});

it('fills in safe defaults', () => {
  expect(loadConfig('api', valid)).toMatchObject({ HTTP_HOST: '127.0.0.1', PORT: 3000 });
});

it('names every bad setting without printing its value', () => {
  const load = () =>
    loadConfig('api', { APP_DATABASE_URL: 'mysql://root:hunter2@db/x', API_PORT: '99999' });
  expect(load).toThrow(/APP_DATABASE_URL[\s\S]*VALKEY_URL|VALKEY_URL[\s\S]*APP_DATABASE_URL/);
  expect(load).toThrow('API_PORT');
  expect(load).not.toThrow('hunter2');
});

it('does not hand the worker or owner database URL to the API', () => {
  const config = loadConfig('api', { ...valid, OWNER_DATABASE_URL: 'postgres://owner:x@h/db' });
  expect(Object.keys(config)).not.toContain('OWNER_DATABASE_URL');
});

it('redacts secret fields in logs', () => {
  const lines: string[] = [];
  const logger = createLogger('info', 'test', { write: (l) => void lines.push(l) });
  logger.info({ password: 'hunter2', user: { token: 'hunter3' } }, 'login');
  expect(lines.join('')).toContain('[redacted]');
  expect(lines.join('')).not.toContain('hunter');
});

describe('the settings of the worker', () => {
  const worker = {
    WORKER_DATABASE_URL: 'postgres://localhost/x',
    VALKEY_URL: 'redis://localhost:6379',
    WEBHOOK_KEY: 'cd'.repeat(32),
    EVIDENCE_KEYS: 'ef'.repeat(32),
  };

  it('list the witness keys, and keep contents unless told otherwise', () => {
    const keys = ['ef'.repeat(32), '12'.repeat(32)];
    const config = loadConfig('worker', { ...worker, EVIDENCE_KEYS: keys.join(',') });
    expect(config).toMatchObject({ EVIDENCE_KEYS: keys, CONTENT_RETENTION_DAYS: 0 });
  });

  it.each([
    ['EVIDENCE_KEYS', ''],
    ['EVIDENCE_KEYS', 'secret'],
    ['EVIDENCE_KEYS', `${'ef'.repeat(32)},`],
    ['EVIDENCE_KEYS', `${'ef'.repeat(32)},${'ef'.repeat(32)}`],
    ['CONTENT_RETENTION_DAYS', '-1'],
    ['CONTENT_RETENTION_DAYS', 'soon'],
  ])('refuse %s=%s without repeating the value', (name, value) => {
    const load = () => loadConfig('worker', { ...worker, [name]: value });
    expect(load).toThrow(name);
    if (name === 'EVIDENCE_KEYS' && value) expect(load).not.toThrow(value);
  });
});
