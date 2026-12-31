import 'reflect-metadata';
import { ApiModule } from './app.modules.js';
import { loadConfig } from './platform/config.js';
import { createHttpApp, listen } from './platform/http-app.js';
import { createLogger } from './platform/logger.js';
import { start } from './platform/start.js';

await start(async () => {
  const config = loadConfig('api', process.env);
  const logger = createLogger(config.LOG_LEVEL, 'api');
  const app = await createHttpApp(ApiModule.forRoot(config, logger), logger);
  app.set('trust proxy', config.TRUST_PROXY);
  await listen(app, config);
  logger.info({ host: config.HTTP_HOST, port: config.PORT }, 'Ready');
});
