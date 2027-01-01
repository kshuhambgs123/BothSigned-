import { isIP } from 'node:net';
import { z } from 'zod';

const url = (...protocols: string[]) =>
  z.url().refine((v) => protocols.includes(new URL(v).protocol), {
    error: `must start with ${protocols.map((p) => `${p}//`).join(' or ')}`,
  });
const port = z.coerce.number().int().min(0).max(65535);
const postgres = url('postgres:', 'postgresql:');

const common = {
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
};
const http = {
  ...common,
  HTTP_HOST: z.string().min(1).default('127.0.0.1'),
  VALKEY_URL: url('redis:', 'rediss:'),
};

/** 32 bytes as hex. */
const encryptionKey = z.string().regex(/^[0-9a-f]{64}$/i, 'must be 64 hexadecimal characters');

/** Newest first. Older ones are kept to continue records that name them. */
const keyList = z
  .string({ error: 'is required' })
  .transform((v) => v.split(',').map((k) => k.trim()))
  .refine(
    (keys) => keys.every((k) => /^[0-9a-f]{64}$/i.test(k)) && new Set(keys).size === keys.length,
    'must be different keys of 64 hex characters, separated by commas',
  );

const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

/** Clients sign this address, so it must be exact: HTTPS (or local HTTP) and no path. */
const publicUrl = url('http:', 'https:')
  .refine((v) => {
    const u = new URL(v);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    return u.protocol === 'https:' || local;
  }, 'must use https unless it is a local address')
  .refine((v) => new URL(v).href === `${new URL(v).origin}/`, 'must not have a path or query')
  .transform((v) => new URL(v).origin);

/** Addresses such as `1.1.1.1` or `127.0.0.1:5353`. Empty means those of the machine. */
const dnsServers = z
  .string()
  .default('')
  .transform((v) => v.split(',').flatMap((s) => s.trim() || []))
  .refine(
    (all) =>
      all.every((s) => isIP(s.replace(/^\[(.+)\](:\d+)?$/, '$1').replace(/^([\d.]+):\d+$/, '$1'))),
    'must be IP addresses, separated by commas',
  );

const schemas = {
  api: z
    .object({
      ...http,
      API_PORT: port.default(3000),
      APP_DATABASE_URL: postgres,
      PUBLIC_URL: publicUrl,
      KEY_ENCRYPTION_KEY: encryptionKey,
      WEBHOOK_KEY: encryptionKey,
      ALLOW_PRIVATE_WEBHOOKS: flag,
      DNS_SERVERS: dnsServers,
      TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
      RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(600),
    })
    .transform((e) => ({ ...e, PORT: e.API_PORT, DATABASE_URL: e.APP_DATABASE_URL })),
  worker: z
    .object({
      ...http,
      WORKER_PORT: port.default(3001),
      WORKER_DATABASE_URL: postgres,
      WEBHOOK_KEY: encryptionKey,
      ALLOW_PRIVATE_WEBHOOKS: flag,
      EVIDENCE_KEYS: keyList,
      CONTENT_RETENTION_DAYS: z.coerce.number().int().min(0).max(36_500).default(0),
    })
    .transform((e) => ({ ...e, PORT: e.WORKER_PORT, DATABASE_URL: e.WORKER_DATABASE_URL })),
  migrate: z.object({ ...common, OWNER_DATABASE_URL: postgres }),
  admin: z.object({
    ...common,
    APP_DATABASE_URL: postgres,
    KEY_ENCRYPTION_KEY: encryptionKey,
  }),
};

export type Config<K extends keyof typeof schemas> = z.infer<(typeof schemas)[K]>;
export type ServerConfig = Pick<
  Config<'api'>,
  'NODE_ENV' | 'LOG_LEVEL' | 'HTTP_HOST' | 'VALKEY_URL' | 'PORT' | 'DATABASE_URL'
>;

export class ConfigError extends Error {}

/** Each process reads only the settings it needs, so the API never holds the owner password. */
export function loadConfig<K extends keyof typeof schemas>(
  process: K,
  env: Record<string, string | undefined>,
): Config<K> {
  const result = schemas[process].safeParse(env);
  if (!result.success) {
    // Names and rules only. Values may be secrets.
    const lines = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new ConfigError(`Invalid configuration:\n${lines.join('\n')}\nSee .env.example.`);
  }
  return result.data as Config<K>;
}
