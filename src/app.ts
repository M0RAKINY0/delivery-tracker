import Fastify, { type FastifyInstance } from "fastify";
import { registerCourierRoutes } from "./routes/couriers.js";
import { type HealthCheckDeps, registerHealthRoutes } from "./routes/health.js";
import { registerShipmentRoutes } from "./routes/shipments.js";
import type { DeliveryService } from "./services/delivery.service.js";

export interface BuildAppOptions {
  logger?: boolean | { level: string };
  health: HealthCheckDeps;
  deliveryService?: DeliveryService;
}

export async function buildApp(
  options: BuildAppOptions,
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? true,
  });

  await registerHealthRoutes(app, options.health);

  if (options.deliveryService) {
    await registerCourierRoutes(app, options.deliveryService);
    await registerShipmentRoutes(app, options.deliveryService);
  }

  return app;
}
