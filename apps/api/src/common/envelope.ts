import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { map, type Observable } from 'rxjs';

/** Return from a controller to produce a paginated envelope. */
export class Paged<T> {
  constructor(
    public readonly items: T[],
    public readonly page: number,
    public readonly pageSize: number,
    public readonly total: number,
  ) {}
}

/** Wraps every successful response as { data, meta: { correlationId, ...paging } }. */
@Injectable()
export class EnvelopeInterceptor implements NestInterceptor {
  constructor(private readonly cls: ClsService) {}

  intercept(_ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      map((value: unknown) => {
        const correlationId = this.cls.getId();
        if (value instanceof Paged) {
          return {
            data: value.items,
            meta: { correlationId, page: value.page, pageSize: value.pageSize, total: value.total },
          };
        }
        return { data: value ?? null, meta: { correlationId } };
      }),
    );
  }
}
