import type { PipeTransform } from '@nestjs/common';
import { z } from 'zod';
import { ValidationError } from './errors.js';

/** Validates one input with a schema. Use strict objects so unknown fields are rejected. */
export class Valid<T extends z.ZodType> implements PipeTransform<unknown, z.infer<T>> {
  constructor(readonly schema: T) {}

  transform(value: unknown): z.infer<T> {
    const result = this.schema.safeParse(value);
    if (result.success) {
      if (!hasNull(result.data)) return result.data;
      throw new ValidationError([{ field: '', message: 'must not contain a null character' }]);
    }
    throw new ValidationError(
      result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    );
  }
}

/** PostgreSQL cannot store the character U+0000 in text. */
function hasNull(value: unknown): boolean {
  const waiting = [value];
  while (waiting.length > 0) {
    const next = waiting.pop();
    if (typeof next === 'string' && next.includes('\0')) return true;
    if (typeof next === 'object' && next !== null) {
      waiting.push(...Object.keys(next), ...(Object.values(next) as unknown[]));
    }
  }
  return false;
}

export const uuid = new Valid(z.uuid());
export const pageQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  after: z.uuid().optional(),
});
export type PageQuery = z.infer<typeof pageQuery>;
