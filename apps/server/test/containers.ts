import { fileURLToPath } from 'node:url';
import { GenericContainer, Wait } from 'testcontainers';
import type { TestProject } from 'vitest/node';
import { migrate } from '../src/platform/migrate.js';

declare module 'vitest' {
  export interface ProvidedContext {
    admin: string;
    owner: string;
    app: string;
    worker: string;
    valkey: string;
  }
}

export const MIGRATIONS = new URL('../migrations/', import.meta.url);

/** Starts throwaway containers. Tests never use databases already running on the machine. */
export default async function setup(project: TestProject) {
  const [postgres, valkey] = await Promise.all([
    new GenericContainer('postgres:18-alpine')
      .withEnvironment({
        POSTGRES_PASSWORD: 'test',
        BOTHSIGNED_DB: 'bothsigned',
        BOTHSIGNED_OWNER_PASSWORD: 'owner-test',
        BOTHSIGNED_APP_PASSWORD: 'app-test',
        BOTHSIGNED_WORKER_PASSWORD: 'worker-test',
      })
      // The same role script that Docker Compose uses.
      .withCopyFilesToContainer([
        {
          source: fileURLToPath(new URL('../../../deploy/postgres/init-roles.sh', import.meta.url)),
          target: '/docker-entrypoint-initdb.d/init-roles.sh',
          mode: 0o755,
        },
      ])
      .withExposedPorts(5432)
      .withWaitStrategy(Wait.forLogMessage(/ready to accept connections/, 2))
      .start(),
    new GenericContainer('valkey/valkey:9-alpine')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
      .start(),
  ]);
  const at = `${postgres.getHost()}:${postgres.getMappedPort(5432)}`;
  const owner = `postgres://bothsigned_owner:owner-test@${at}/bothsigned`;
  await migrate(owner, MIGRATIONS);
  project.provide('admin', `postgres://postgres:test@${at}/postgres`);
  project.provide('owner', owner);
  project.provide('app', `postgres://bothsigned_app:app-test@${at}/bothsigned`);
  project.provide('worker', `postgres://bothsigned_worker:worker-test@${at}/bothsigned`);
  project.provide('valkey', `redis://${valkey.getHost()}:${valkey.getMappedPort(6379)}`);
  return async () => {
    await Promise.all([postgres.stop(), valkey.stop()]);
  };
}
