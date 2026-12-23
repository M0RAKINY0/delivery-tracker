import Fastify, { type FastifyInstance, LogController } from "fastify";
import {
  createSocketRealtime,
  type RealtimeBroadcaster,
} from "./realtime/broadcaster.js";
import type { RateLimiter } from "./redis/rate-limiter.js";
import type { TrackCache } from "./redis/track-cache.js";
import { registerCourierRoutes } from "./routes/couriers.js";
import { type HealthCheckDeps, registerHealthRoutes } from "./routes/health.js";
import { registerShipmentRoutes } from "./routes/shipments.js";
import { registerUiRoutes } from "./routes/ui.js";
import type { DeliveryService } from "./services/delivery.service.js";

export interface BuildAppOptions {
  logger?: boolean | { level: string };
  disableRequestLogging?: boolean;
  health: HealthCheckDeps;
  deliveryService?: DeliveryService;
  realtime?: RealtimeBroadcaster | false;
  trackCache?: TrackCache;
  locationRateLimiter?: RateLimiter;
}

export async function buildApp(
  options: BuildAppOptions,
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? true,
    logController: new LogController({
      disableRequestLogging: options.disableRequestLogging ?? true,
    }),
  });

  const realtime =
    options.realtime === false
      ? undefined
      : (options.realtime ?? createSocketRealtime(app.server));

  if (realtime) {
    app.addHook("onClose", async () => {
      await realtime.close();
    });
  }

  await registerHealthRoutes(app, options.health);
  await registerUiRoutes(app);

  if (options.deliveryService) {
    await registerCourierRoutes(app, {
      service: options.deliveryService,
      ...(realtime ? { realtime } : {}),
      ...(options.trackCache ? { trackCache: options.trackCache } : {}),
      ...(options.locationRateLimiter
        ? { locationRateLimiter: options.locationRateLimiter }
        : {}),
    });
    await registerShipmentRoutes(app, {
      service: options.deliveryService,
      ...(realtime ? { realtime } : {}),
      ...(options.trackCache ? { trackCache: options.trackCache } : {}),
    });
  }

  return app;
}
