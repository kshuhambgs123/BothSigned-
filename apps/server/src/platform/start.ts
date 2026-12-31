import { ConfigError } from './config.js';

/** Runs a process entry point. A setup error prints one clear message and exits with 1. */
export async function start(main: () => Promise<void>): Promise<void> {
  try {
    await main();
  } catch (error) {
    const text =
      error instanceof ConfigError
        ? error.message
        : error instanceof Error
          ? (error.stack ?? error.message) +
            (error.cause
              ? `\nCause: ${error.cause instanceof Error ? error.cause.message : 'unknown'}`
              : '')
          : String(error);
    process.stderr.write(`${text}\n`);
    process.exit(1);
  }
}
