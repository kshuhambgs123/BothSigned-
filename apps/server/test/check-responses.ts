import type { NestInterceptor } from '@nestjs/common';
import { tap } from 'rxjs';
import { expect } from 'vitest';
import { DOCUMENTATION, type RouteDocumentation } from '../src/platform/documented.js';

/** Compares every successful response with its documented shape. */
export const checkResponses: NestInterceptor = {
  intercept: (context, next) =>
    next.handle().pipe(
      tap((value: unknown) => {
        const documented = Reflect.getMetadata(DOCUMENTATION, context.getHandler()) as
          RouteDocumentation | undefined;
        const sent: unknown = value === undefined ? undefined : JSON.parse(JSON.stringify(value));
        if (documented?.response) documented.response.parse(sent);
        else expect(sent).toBeUndefined();
      }),
    ),
};
