import type { FastifyReply } from "fastify";
import type { z } from "zod";
import { type DomainError, validationError } from "../domain/errors.js";
import { err, ok, type Result } from "../domain/result.js";

export function parseWithSchema<T extends z.ZodType>(
  schema: T,
  input: unknown,
): Result<z.infer<T>, DomainError> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    }));
    return err(validationError("Request validation failed", details));
  }
  return ok(parsed.data);
}

export function sendError(reply: FastifyReply, error: DomainError) {
  if (error.headers) {
    for (const [key, value] of Object.entries(error.headers)) {
      reply.header(key, value);
    }
  }

  return reply.code(error.statusCode).send({
    error: {
      code: error.code,
      message: error.message,
      ...(error.details !== undefined ? { details: error.details } : {}),
    },
  });
}

export function sendResult<T>(
  reply: FastifyReply,
  result: Result<T, DomainError>,
  successStatus = 200,
) {
  if (!result.ok) {
    return sendError(reply, result.error);
  }
  return reply.code(successStatus).send(result.value);
}
