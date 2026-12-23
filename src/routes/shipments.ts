import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { SHIPMENT_STATUSES } from "../domain/state-machine.js";
import type { RealtimeBroadcaster } from "../realtime/broadcaster.js";
import type { TrackCache } from "../redis/track-cache.js";
import type { DeliveryService } from "../services/delivery.service.js";
import { parseWithSchema, sendError, sendResult } from "./http-helpers.js";
import {
  shipmentListResponseSchema,
  shipmentResponseSchema,
  trackSnapshotResponseSchema,
} from "./response-schemas.js";

const shipmentUuidParamsSchema = z.object({
  id: z.uuid("Invalid shipment ID"),
});

const shipmentIdentifierParamsSchema = z.object({
  id: z.string().trim().min(1, "Shipment identifier is required"),
});

const createShipmentBodySchema = z.object({
  pickupAddress: z
    .string()
    .trim()
    .min(1, "Pickup address is required")
    .max(300),
  dropoffAddress: z
    .string()
    .trim()
    .min(1, "Dropoff address is required")
    .max(300),
});

const assignCourierBodySchema = z.object({
  courierId: z.uuid("Invalid courier ID"),
});

const updateStatusBodySchema = z.object({
  status: z.enum(SHIPMENT_STATUSES),
});

export interface ShipmentRouteDeps {
  service: DeliveryService;
  realtime?: RealtimeBroadcaster;
  trackCache?: TrackCache;
}

export async function registerShipmentRoutes(
  app: FastifyInstance,
  deps: ShipmentRouteDeps,
): Promise<void> {
  const { service, realtime, trackCache } = deps;

  app.post(
    "/shipments",
    { schema: { response: { 201: shipmentResponseSchema } } },
    async (request, reply) => {
      const body = parseWithSchema(createShipmentBodySchema, request.body);
      if (!body.ok) return sendError(reply, body.error);

      const result = await service.createShipment(body.value);
      return sendResult(reply, result, 201);
    },
  );

  app.get(
    "/shipments",
    { schema: { response: { 200: shipmentListResponseSchema } } },
    async (_request, reply) => {
      const result = await service.listShipments();
      return sendResult(reply, result);
    },
  );

  app.get(
    "/shipments/:id",
    { schema: { response: { 200: shipmentResponseSchema } } },
    async (request, reply) => {
      const params = parseWithSchema(
        shipmentIdentifierParamsSchema,
        request.params,
      );
      if (!params.ok) return sendError(reply, params.error);

      const result = await service.getShipment(params.value.id);
      return sendResult(reply, result);
    },
  );

  app.post(
    "/shipments/:id/assign",
    { schema: { response: { 200: shipmentResponseSchema } } },
    async (request, reply) => {
      const params = parseWithSchema(shipmentUuidParamsSchema, request.params);
      if (!params.ok) return sendError(reply, params.error);

      const body = parseWithSchema(assignCourierBodySchema, request.body);
      if (!body.ok) return sendError(reply, body.error);

      const result = await service.assignCourier({
        shipmentId: params.value.id,
        courierId: body.value.courierId,
      });
      if (!result.ok) return sendError(reply, result.error);

      const shipment = result.value;
      if (trackCache) {
        await trackCache.invalidate([shipment.id, shipment.trackingNumber]);
      }

      if (realtime && shipment.courierId && shipment.assignedAt) {
        realtime.emitCourierAssigned({
          shipmentId: shipment.id,
          courierId: shipment.courierId,
          assignedAt: shipment.assignedAt.toISOString(),
        });
      }

      return reply.code(200).send(shipment);
    },
  );

  app.post(
    "/shipments/:id/status",
    { schema: { response: { 200: shipmentResponseSchema } } },
    async (request, reply) => {
      const params = parseWithSchema(shipmentUuidParamsSchema, request.params);
      if (!params.ok) return sendError(reply, params.error);

      const body = parseWithSchema(updateStatusBodySchema, request.body);
      if (!body.ok) return sendError(reply, body.error);

      const result = await service.updateShipmentStatus({
        shipmentId: params.value.id,
        status: body.value.status,
      });
      if (!result.ok) return sendError(reply, result.error);

      const shipment = result.value;
      if (trackCache) {
        await trackCache.invalidate([shipment.id, shipment.trackingNumber]);
      }

      if (realtime) {
        realtime.emitStatusUpdate({
          shipmentId: shipment.id,
          status: body.value.status,
          updatedAt: shipment.updatedAt.toISOString(),
          completedAt: shipment.completedAt
            ? shipment.completedAt.toISOString()
            : null,
        });
      }

      return reply.code(200).send(shipment);
    },
  );

  app.get(
    "/shipments/:id/track",
    { schema: { response: { 200: trackSnapshotResponseSchema } } },
    async (request, reply) => {
      const params = parseWithSchema(
        shipmentIdentifierParamsSchema,
        request.params,
      );
      if (!params.ok) return sendError(reply, params.error);

      const cached = await trackCache?.lookup(params.value.id);
      if (cached && cached.raw !== null) {
        return reply
          .code(200)
          .header("X-Cache", "HIT")
          .type("application/json; charset=utf-8")
          .send(Buffer.from(cached.raw));
      }

      const result = await service.trackShipment(params.value.id);
      if (!result.ok) return sendError(reply, result.error);

      if (trackCache && cached) {
        if (cached.version !== null) {
          void trackCache.set(
            [result.value.shipment.id, result.value.shipment.trackingNumber],
            result.value,
            cached.version,
          );
        }
        reply.header("X-Cache", "MISS");
      }

      return reply.code(200).send(result.value);
    },
  );
}
