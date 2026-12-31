import 'reflect-metadata';
import { WorkerModule } from './app.modules.js';
import { loadConfig } from './platform/config.js';
import { createHttpApp, listen } from './platform/http-app.js';
import { createLogger } from './platform/logger.js';
import { start } from './platform/start.js';

await start(async () => {
  const config = loadConfig('worker', process.env);
  const logger = createLogger(config.LOG_LEVEL, 'worker');
  const app = await createHttpApp(WorkerModule.forRoot(config, logger), logger);
  await listen(app, config);
  logger.info({ host: config.HTTP_HOST, port: config.PORT }, 'Ready');
});
