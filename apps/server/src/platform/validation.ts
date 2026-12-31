import type { PipeTransform } from '@nestjs/common';
import { z } from 'zod';
import { ValidationError } from './errors.js';

/** Validates one input with a schema. Use strict objects so unknown fields are rejected. */
export class Valid<T extends z.ZodType> implements PipeTransform<unknown, z.infer<T>> {
  constructor(private readonly schema: T) {}

  transform(value: unknown): z.infer<T> {
    const result = this.schema.safeParse(value);
    if (result.success) return result.data;
    throw new ValidationError(
      result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    );
  }
}

export const uuid = new Valid(z.uuid());
export const pageQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  after: z.uuid().optional(),
});
export type PageQuery = z.infer<typeof pageQuery>;
