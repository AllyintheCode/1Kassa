import { PipeTransform } from '@nestjs/common';
import type { ZodTypeAny, z } from 'zod';
import { AppError } from './errors';

/** Validates input with a shared Zod schema from @birkassa/contracts. */
export class ZodPipe<T extends ZodTypeAny> implements PipeTransform<unknown, z.infer<T>> {
  constructor(private readonly schema: T) {}

  transform(value: unknown): z.infer<T> {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Göndərilən məlumatlar düzgün deyil',
        result.error.issues.map((i) => ({ path: i.path.join('.'), issue: i.message })),
      );
    }
    return result.data;
  }
}
