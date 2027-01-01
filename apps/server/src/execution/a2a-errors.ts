import {
  Catch,
  HttpException,
  Inject,
  Injectable,
  type ArgumentsHost,
  type CanActivate,
  type ExceptionFilter,
  type ExecutionContext,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Logger } from 'pino';
import { z } from 'zod';
import { UnauthorizedError, ValidationError } from '../platform/errors.js';
import { LOGGER } from '../platform/tokens.js';
import { A2A_MEDIA_TYPE, A2A_VERSION } from './a2a.js';
import { TaskError, type TaskProblem } from './task-log.js';

class VersionNotSupported extends HttpException {
  constructor() {
    super(`Send the header "A2A-Version: ${A2A_VERSION}". No other version is supported`, 400);
  }
}

/** A request without a version means version 0.3 (A2A 1.0, section 3.6.2). */
@Injectable()
export class A2aVersionGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const version = request.headers['a2a-version'] ?? request.query['A2A-Version'];
    if (version !== A2A_VERSION) throw new VersionNotSupported();
    return true;
  }
}

/** The names A2A gives to problems. The others are described by their status alone. */
const REASONS: Partial<Record<TaskProblem, string>> = {
  not_found: 'TASK_NOT_FOUND',
  not_cancelable: 'TASK_NOT_CANCELABLE',
  unsupported: 'UNSUPPORTED_OPERATION',
};
const STATUS: Record<number, string> = {
  400: 'INVALID_ARGUMENT',
  401: 'UNAUTHENTICATED',
  403: 'PERMISSION_DENIED',
  404: 'NOT_FOUND',
  409: 'ALREADY_EXISTS',
  413: 'RESOURCE_EXHAUSTED',
  429: 'RESOURCE_EXHAUSTED',
  500: 'INTERNAL',
};

export const a2aError = z.strictObject({
  error: z.strictObject({
    code: z.int(),
    status: z.string(),
    message: z.string(),
    details: z.array(z.looseObject({ '@type': z.string() })),
  }),
});

/** Errors in the format of A2A 1.0, section 11.6. */
@Catch()
export class A2aErrorFilter implements ExceptionFilter {
  constructor(@Inject(LOGGER) private readonly logger: Logger) {}

  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const code = error instanceof HttpException ? error.getStatus() : 500;
    const requestId = response.getHeader('x-request-id');
    if (code >= 500) this.logger.error({ err: error, requestId }, 'Request failed');
    if (response.headersSent) {
      response.end();
      return;
    }
    if (error instanceof UnauthorizedError) {
      response.setHeader('www-authenticate', error.challenge);
    }
    const reason =
      error instanceof VersionNotSupported
        ? 'VERSION_NOT_SUPPORTED'
        : error instanceof TaskError
          ? REASONS[error.problem]
          : undefined;
    const details = [
      ...(reason
        ? [
            {
              '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
              reason,
              domain: 'a2a-protocol.org',
            },
          ]
        : []),
      ...(error instanceof ValidationError
        ? [
            {
              '@type': 'type.googleapis.com/google.rpc.BadRequest',
              fieldViolations: error.errors.map((e) => ({
                field: e.field,
                description: e.message,
              })),
            },
          ]
        : []),
      { '@type': 'type.googleapis.com/google.rpc.RequestInfo', requestId },
    ];
    const status = reason && code === 400 ? 'FAILED_PRECONDITION' : (STATUS[code] ?? 'UNKNOWN');
    response
      .status(code)
      .type(A2A_MEDIA_TYPE)
      .send(
        JSON.stringify({
          error: {
            code,
            status,
            message:
              error instanceof HttpException && code < 500 ? error.message : 'Internal error',
            details,
          },
        } satisfies z.output<typeof a2aError>),
      );
  }
}
