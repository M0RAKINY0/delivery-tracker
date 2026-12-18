import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { SHIPMENT_STATUSES } from "../domain/state-machine.js";
import type { DeliveryService } from "../services/delivery.service.js";
import { parseWithSchema, sendError, sendResult } from "./http-helpers.js";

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

export async function registerShipmentRoutes(
  app: FastifyInstance,
  service: DeliveryService,
): Promise<void> {
  app.post("/shipments", async (request, reply) => {
    const body = parseWithSchema(createShipmentBodySchema, request.body);
    if (!body.ok) return sendError(reply, body.error);

    const result = await service.createShipment(body.value);
    return sendResult(reply, result, 201);
  });

  app.get("/shipments", async (_request, reply) => {
    const result = await service.listShipments();
    return sendResult(reply, result);
  });

  app.get("/shipments/:id", async (request, reply) => {
    const params = parseWithSchema(
      shipmentIdentifierParamsSchema,
      request.params,
    );
    if (!params.ok) return sendError(reply, params.error);

    const result = await service.getShipment(params.value.id);
    return sendResult(reply, result);
  });

  app.post("/shipments/:id/assign", async (request, reply) => {
    const params = parseWithSchema(shipmentUuidParamsSchema, request.params);
    if (!params.ok) return sendError(reply, params.error);

    const body = parseWithSchema(assignCourierBodySchema, request.body);
    if (!body.ok) return sendError(reply, body.error);

    const result = await service.assignCourier({
      shipmentId: params.value.id,
      courierId: body.value.courierId,
    });
    return sendResult(reply, result);
  });

  app.post("/shipments/:id/status", async (request, reply) => {
    const params = parseWithSchema(shipmentUuidParamsSchema, request.params);
    if (!params.ok) return sendError(reply, params.error);

    const body = parseWithSchema(updateStatusBodySchema, request.body);
    if (!body.ok) return sendError(reply, body.error);

    const result = await service.updateShipmentStatus({
      shipmentId: params.value.id,
      status: body.value.status,
    });
    return sendResult(reply, result);
  });

  app.get("/shipments/:id/track", async (request, reply) => {
    const params = parseWithSchema(
      shipmentIdentifierParamsSchema,
      request.params,
    );
    if (!params.ok) return sendError(reply, params.error);

    const result = await service.trackShipment(params.value.id);
    return sendResult(reply, result);
  });
}
