import type { FastifyInstance } from "fastify";
import { fromPromise } from "../domain/result.js";

export interface HealthCheckDeps {
  checkPostgres: () => Promise<boolean>;
  checkRedis: () => Promise<boolean>;
}

export async function registerHealthRoutes(
  app: FastifyInstance,
  deps: HealthCheckDeps,
): Promise<void> {
  app.get("/health", async (_request, reply) => {
    const [pgResult, redisResult] = await Promise.all([
      fromPromise(deps.checkPostgres()),
      fromPromise(deps.checkRedis()),
    ]);

    const postgresOk = pgResult.ok && pgResult.value;
    const redisOk = redisResult.ok && redisResult.value;
    const healthy = postgresOk && redisOk;

    return reply.code(healthy ? 200 : 503).send({
      status: healthy ? "ok" : "degraded",
      checks: {
        postgres: postgresOk ? "ok" : "error",
        redis: redisOk ? "ok" : "error",
      },
    });
  });
}
