import { loadConfig } from './platform/config.js';
import { createLogger } from './platform/logger.js';
import { migrate } from './platform/migrate.js';
import { start } from './platform/start.js';

await start(async () => {
  const config = loadConfig('migrate', process.env);
  const applied = await migrate(
    config.OWNER_DATABASE_URL,
    new URL('../migrations/', import.meta.url),
  );
  createLogger(config.LOG_LEVEL, 'migrate').info({ applied }, 'Database is up to date');
});
