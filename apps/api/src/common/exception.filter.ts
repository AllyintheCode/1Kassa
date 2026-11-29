import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import type { Response } from 'express';
import { AppError, type ErrorDetail } from './errors';

interface Mapped {
  status: number;
  code: string;
  message: string;
  details?: ErrorDetail[];
}

const STATUS_CODES: Record<number, { code: string; message: string }> = {
  400: { code: 'BAD_REQUEST', message: 'Sorğu düzgün deyil' },
  401: { code: 'UNAUTHORIZED', message: 'Avtorizasiya tələb olunur' },
  403: { code: 'FORBIDDEN', message: 'Bu əməliyyat üçün icazəniz yoxdur' },
  404: { code: 'NOT_FOUND', message: 'Tapılmadı' },
  429: { code: 'RATE_LIMITED', message: 'Çox sayda sorğu göndərildi. Bir az sonra yenidən cəhd edin.' },
};

/** Converts every error into the standard error envelope; never leaks internals. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  constructor(private readonly cls: ClsService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const mapped = this.map(exception);
    if (mapped.status >= 500) this.logger.error(exception instanceof Error ? exception.stack ?? exception.message : String(exception));
    res.status(mapped.status).json({
      error: { code: mapped.code, message: mapped.message, ...(mapped.details ? { details: mapped.details } : {}) },
      meta: { correlationId: this.cls.getId() },
    });
  }

  private map(e: unknown): Mapped {
    if (e instanceof AppError) return { status: e.status, code: e.code, message: e.message, details: e.details };
    if (e instanceof HttpException) {
      const status = e.getStatus();
      const known = STATUS_CODES[status];
      return { status, code: known?.code ?? `HTTP_${status}`, message: known?.message ?? e.message };
    }
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (e.code === 'P2002') return { status: 409, code: 'UNIQUE_VIOLATION', message: 'Bu dəyər artıq mövcuddur' };
      if (e.code === 'P2025') return { status: 404, code: 'NOT_FOUND', message: 'Tapılmadı' };
    }
    return { status: HttpStatus.INTERNAL_SERVER_ERROR, code: 'INTERNAL_ERROR', message: 'Daxili xəta baş verdi' };
  }
}
