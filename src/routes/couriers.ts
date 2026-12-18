import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RealtimeBroadcaster } from "../realtime/broadcaster.js";
import type { DeliveryService } from "../services/delivery.service.js";
import { parseWithSchema, sendError, sendResult } from "./http-helpers.js";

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
}

export async function registerCourierRoutes(
  app: FastifyInstance,
  deps: CourierRouteDeps,
): Promise<void> {
  const { service, realtime } = deps;

  app.post("/couriers", async (request, reply) => {
    const body = parseWithSchema(createCourierBodySchema, request.body);
    if (!body.ok) return sendError(reply, body.error);

    const result = await service.createCourier(body.value);
    return sendResult(reply, result, 201);
  });

  app.get("/couriers", async (_request, reply) => {
    const result = await service.listCouriers();
    return sendResult(reply, result);
  });

  app.post("/couriers/:id/location", async (request, reply) => {
    const params = parseWithSchema(courierIdParamsSchema, request.params);
    if (!params.ok) return sendError(reply, params.error);

    const body = parseWithSchema(locationPingBodySchema, request.body);
    if (!body.ok) return sendError(reply, body.error);

    const result = await service.recordLocationPing({
      courierId: params.value.id,
      latitude: body.value.latitude,
      longitude: body.value.longitude,
      ...(body.value.recordedAt ? { recordedAt: body.value.recordedAt } : {}),
    });

    if (!result.ok) return sendError(reply, result.error);

    const { ping, activeShipmentIds } = result.value;
    if (realtime) {
      for (const shipmentId of activeShipmentIds) {
        realtime.emitLocationUpdate({
          shipmentId,
          courierId: ping.courierId,
          latitude: ping.latitude,
          longitude: ping.longitude,
          recordedAt: ping.recordedAt.toISOString(),
        });
      }
    }

    return reply.code(201).send(ping);
  });
}
