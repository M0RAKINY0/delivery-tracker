import Fastify, { type FastifyInstance } from "fastify";
import { type HealthCheckDeps, registerHealthRoutes } from "./routes/health.js";

export interface BuildAppOptions {
  logger?: boolean | { level: string };
  health: HealthCheckDeps;
}

export async function buildApp(
  options: BuildAppOptions,
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? true,
  });

  await registerHealthRoutes(app, options.health);

  return app;
}
