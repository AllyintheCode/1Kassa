export interface ErrorDetail {
  path: string;
  issue: string;
}

/** Business/API error with a stable code and a localised (az) message. */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: ErrorDetail[],
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const Errors = {
  unauthorized: (code = 'UNAUTHORIZED', message = 'Avtorizasiya tələb olunur') => new AppError(401, code, message),
  forbidden: (code = 'FORBIDDEN', message = 'Bu əməliyyat üçün icazəniz yoxdur') => new AppError(403, code, message),
  notFound: (code = 'NOT_FOUND', message = 'Tapılmadı') => new AppError(404, code, message),
  conflict: (code: string, message: string) => new AppError(409, code, message),
  badRequest: (code: string, message: string, details?: ErrorDetail[]) => new AppError(400, code, message, details),
};
