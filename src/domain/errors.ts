export type DomainErrorCode =
  | "VALIDATION_ERROR"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "INTERNAL_ERROR";

export interface DomainError {
  readonly statusCode: number;
  readonly code: DomainErrorCode;
  readonly message: string;
  readonly details?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

export function validationError(
  message: string,
  details?: unknown,
): DomainError {
  return {
    statusCode: 400,
    code: "VALIDATION_ERROR",
    message,
    ...(details !== undefined ? { details } : {}),
  };
}

export function notFoundError(message: string, details?: unknown): DomainError {
  return {
    statusCode: 404,
    code: "NOT_FOUND",
    message,
    ...(details !== undefined ? { details } : {}),
  };
}

export function conflictError(message: string, details?: unknown): DomainError {
  return {
    statusCode: 409,
    code: "CONFLICT",
    message,
    ...(details !== undefined ? { details } : {}),
  };
}

export function rateLimitError(
  message: string,
  retryAfterSeconds: number,
  headers?: Readonly<Record<string, string>>,
): DomainError {
  return {
    statusCode: 429,
    code: "RATE_LIMITED",
    message,
    details: { retryAfterSeconds },
    headers: {
      "Retry-After": String(retryAfterSeconds),
      ...headers,
    },
  };
}

export function internalError(message: string): DomainError {
  return {
    statusCode: 500,
    code: "INTERNAL_ERROR",
    message,
  };
}
