import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { rateLimitError } from "../domain/errors.js";
import type { RealtimeBroadcaster } from "../realtime/broadcaster.js";
import type { RateLimiter } from "../redis/rate-limiter.js";
import type { TrackCache } from "../redis/track-cache.js";
import type { DeliveryService } from "../services/delivery.service.js";
import { parseWithSchema, sendError, sendResult } from "./http-helpers.js";
import {
  courierListResponseSchema,
  courierResponseSchema,
  locationPingResponseSchema,
} from "./response-schemas.js";

const courierIdParamsSchema = z.object({
  id: z.uuid("Invalid courier ID"),
});

const createCourierBodySchema = z.object({
  name: z.string().trim().min(1, "Courier name is required").max(120),
});

const locationPingBodySchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  recordedAt: z.coerce.date().optional(),
});

export interface CourierRouteDeps {
  service: DeliveryService;
  realtime?: RealtimeBroadcaster;
  trackCache?: TrackCache;
  locationRateLimiter?: RateLimiter;
}

export async function registerCourierRoutes(
  app: FastifyInstance,
  deps: CourierRouteDeps,
): Promise<void> {
  const { service, realtime, trackCache, locationRateLimiter } = deps;

  app.post(
    "/couriers",
    { schema: { response: { 201: courierResponseSchema } } },
    async (request, reply) => {
      const body = parseWithSchema(createCourierBodySchema, request.body);
      if (!body.ok) return sendError(reply, body.error);

      const result = await service.createCourier(body.value);
      return sendResult(reply, result, 201);
    },
  );

  app.get(
    "/couriers",
    { schema: { response: { 200: courierListResponseSchema } } },
    async (_request, reply) => {
      const result = await service.listCouriers();
      return sendResult(reply, result);
    },
  );

  app.post(
    "/couriers/:id/location",
    { schema: { response: { 201: locationPingResponseSchema } } },
    async (request, reply) => {
      const params = parseWithSchema(courierIdParamsSchema, request.params);
      if (!params.ok) return sendError(reply, params.error);

      if (locationRateLimiter) {
        const decision = await locationRateLimiter.consume(params.value.id);
        const headers = {
          "X-RateLimit-Limit": String(decision.limit),
          "X-RateLimit-Remaining": String(decision.remaining),
        };
        reply.header("X-RateLimit-Limit", headers["X-RateLimit-Limit"]);
        reply.header("X-RateLimit-Remaining", headers["X-RateLimit-Remaining"]);

        if (!decision.allowed) {
          return sendError(
            reply,
            rateLimitError(
              "Location ping rate limit exceeded",
              decision.retryAfterSeconds,
              headers,
            ),
          );
        }
      }

      const body = parseWithSchema(locationPingBodySchema, request.body);
      if (!body.ok) return sendError(reply, body.error);

      const result = await service.recordLocationPing({
        courierId: params.value.id,
        latitude: body.value.latitude,
        longitude: body.value.longitude,
        ...(body.value.recordedAt ? { recordedAt: body.value.recordedAt } : {}),
      });

      if (!result.ok) return sendError(reply, result.error);

      const { ping, activeShipments } = result.value;

      if (trackCache && activeShipments.length > 0) {
        const keysToInvalidate = activeShipments.flatMap((s) => [
          s.id,
          s.trackingNumber,
        ]);
        await trackCache.invalidate(keysToInvalidate);
      }

      if (realtime) {
        for (const shipment of activeShipments) {
          realtime.emitLocationUpdate({
            shipmentId: shipment.id,
            courierId: ping.courierId,
            latitude: ping.latitude,
            longitude: ping.longitude,
            recordedAt: ping.recordedAt.toISOString(),
          });
        }
      }

      return reply.code(201).send(ping);
    },
  );
}
