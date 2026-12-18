export type Result<T, E = Error> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

export function toError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason));
}

export function fromPromise<T>(promise: Promise<T>): Promise<Result<T, Error>> {
  return promise.then(
    (value) => ok(value),
    (reason) => err(toError(reason)),
  );
}
