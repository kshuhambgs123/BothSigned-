import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { STATUS_CODES } from 'node:http';
import type { Logger } from 'pino';
import { OAuthError, UnauthorizedError, ValidationError } from './errors.js';

/** Finds a client error status set by Express itself, such as 413 for a large body. */
function statusOf(error: unknown): number {
  if (error instanceof HttpException) return error.getStatus();
  const status =
    typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined;
  return typeof status === 'number' && status >= 400 && status < 500 ? status : 500;
}

/** Every error leaves as RFC 9457 problem details. Internal messages are logged, never sent. */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  constructor(private readonly logger: Logger) {}

  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const status = statusOf(error);
    const requestId = response.getHeader('x-request-id');
    if (status >= 500) this.logger.error({ err: error, requestId }, 'Request failed');
    if (error instanceof UnauthorizedError) {
      response.setHeader('www-authenticate', error.challenge);
    }
    if (response.headersSent) {
      response.end();
      return;
    }
    if (error instanceof OAuthError) {
      // RFC 6749 section 5.2 defines its own error format for the token endpoint.
      response
        .status(status)
        .setHeader('cache-control', 'no-store')
        .json({ error: error.code, error_description: error.message });
      return;
    }
    response
      .status(status)
      .type('application/problem+json')
      .send(
        JSON.stringify({
          type: 'about:blank',
          title: STATUS_CODES[status] ?? 'Error',
          status,
          ...(error instanceof HttpException && status < 500 ? { detail: error.message } : {}),
          ...(error instanceof ValidationError ? { errors: error.errors } : {}),
          requestId,
        }),
      );
  }
}
