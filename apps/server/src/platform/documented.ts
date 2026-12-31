import { SetMetadata } from '@nestjs/common';
import type { z } from 'zod';

export interface RouteDocumentation {
  summary: string;
  /** Null when the response has no body. */
  response: z.ZodType | null;
  /** For routes that read a form themselves instead of using a validation pipe. */
  form?: z.ZodType;
  /** Further statuses that return the same body. */
  alsoStatus?: number;
}
export const DOCUMENTATION = 'route-documentation';

/** Describes a route for the OpenAPI document. Its inputs and access rule are read from the code. */
export const Documented = (
  summary: string,
  response: z.ZodType | null,
  more: Pick<RouteDocumentation, 'form' | 'alsoStatus'> = {},
) => SetMetadata(DOCUMENTATION, { summary, response, ...more } satisfies RouteDocumentation);
