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

const schemas = {
  api: z
    .object({ ...http, API_PORT: port.default(3000), APP_DATABASE_URL: postgres })
    .transform((e) => ({ ...e, PORT: e.API_PORT, DATABASE_URL: e.APP_DATABASE_URL })),
  worker: z
    .object({ ...http, WORKER_PORT: port.default(3001), WORKER_DATABASE_URL: postgres })
    .transform((e) => ({ ...e, PORT: e.WORKER_PORT, DATABASE_URL: e.WORKER_DATABASE_URL })),
  migrate: z.object({ ...common, OWNER_DATABASE_URL: postgres }),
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
