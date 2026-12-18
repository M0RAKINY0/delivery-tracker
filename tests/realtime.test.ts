import type { FastifyInstance } from "fastify";
import { io as createClient, type Socket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type {
  ClientToServerEvents,
  CourierAssignedEvent,
  LocationUpdateEvent,
  ServerToClientEvents,
  StatusUpdateEvent,
  SubscribeAck,
} from "../src/realtime/broadcaster.js";
import { DeliveryService } from "../src/services/delivery.service.js";
import { InMemoryDeliveryRepository } from "./helpers/in-memory-repository.js";

type TypedClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

function waitForEvent<T>(
  socket: TypedClientSocket,
  event: keyof ServerToClientEvents,
): Promise<T> {
  return new Promise((resolve) => {
    socket.once(event, (payload: unknown) => resolve(payload as T));
  });
}

function connectClient(baseUrl: string): Promise<TypedClientSocket> {
  return new Promise((resolve, reject) => {
    const socket: TypedClientSocket = createClient(baseUrl, {
      transports: ["websocket"],
      forceNew: true,
    });
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", reject);
  });
}

function subscribe(
  socket: TypedClientSocket,
  shipmentId: string,
): Promise<SubscribeAck> {
  return new Promise((resolve) => {
    socket.emit("shipment:subscribe", shipmentId, (ack) => resolve(ack));
  });
}

function unsubscribe(
  socket: TypedClientSocket,
  shipmentId: string,
): Promise<SubscribeAck> {
  return new Promise((resolve) => {
    socket.emit("shipment:unsubscribe", shipmentId, (ack) => resolve(ack));
  });
}

describe("Socket.io real-time updates", () => {
  let app: FastifyInstance;
  let baseUrl: string;
  const openSockets: TypedClientSocket[] = [];

  beforeEach(async () => {
    const repo = new InMemoryDeliveryRepository();
    const deliveryService = new DeliveryService(repo);
    app = await buildApp({
      logger: false,
      health: {
        checkPostgres: async () => true,
        checkRedis: async () => true,
      },
      deliveryService,
    });
    baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
  });

  afterEach(async () => {
    for (const socket of openSockets.splice(0)) {
      socket.disconnect();
    }
    await app.close();
  });

  it("rejects invalid shipment IDs on subscribe", async () => {
    const client = await connectClient(baseUrl);
    openSockets.push(client);

    const ack = await subscribe(client, "not-a-uuid");
    expect(ack).toEqual({ ok: false, error: "Invalid shipment ID" });
  });

  it("broadcasts assignment, status, and location events to subscribed shipment rooms with room isolation", async () => {
    const courier = (
      await app.inject({
        method: "POST",
        url: "/couriers",
        payload: { name: "Kemi" },
      })
    ).json<{ id: string }>();

    const shipmentA = (
      await app.inject({
        method: "POST",
        url: "/shipments",
        payload: { pickupAddress: "VI", dropoffAddress: "Ikeja" },
      })
    ).json<{ id: string }>();

    const shipmentB = (
      await app.inject({
        method: "POST",
        url: "/shipments",
        payload: { pickupAddress: "Yaba", dropoffAddress: "Surulere" },
      })
    ).json<{ id: string }>();

    const clientA = await connectClient(baseUrl);
    const clientB = await connectClient(baseUrl);
    openSockets.push(clientA, clientB);

    const ackA = await subscribe(clientA, shipmentA.id);
    const ackB = await subscribe(clientB, shipmentB.id);
    expect(ackA).toEqual({ ok: true, room: `shipment:${shipmentA.id}` });
    expect(ackB).toEqual({ ok: true, room: `shipment:${shipmentB.id}` });

    const leakedToB: unknown[] = [];
    clientB.on("shipment:assigned", (ev) => leakedToB.push(ev));
    clientB.on("shipment:status", (ev) => leakedToB.push(ev));
    clientB.on("shipment:location", (ev) => leakedToB.push(ev));

    // 1. Assign courier -> shipment:assigned
    const assignedPromise = waitForEvent<CourierAssignedEvent>(
      clientA,
      "shipment:assigned",
    );
    await app.inject({
      method: "POST",
      url: `/shipments/${shipmentA.id}/assign`,
      payload: { courierId: courier.id },
    });
    const assignedEvent = await assignedPromise;
    expect(assignedEvent.shipmentId).toBe(shipmentA.id);
    expect(assignedEvent.courierId).toBe(courier.id);

    // 2. Status transition -> shipment:status
    const statusPromise = waitForEvent<StatusUpdateEvent>(
      clientA,
      "shipment:status",
    );
    await app.inject({
      method: "POST",
      url: `/shipments/${shipmentA.id}/status`,
      payload: { status: "picked_up" },
    });
    const statusEvent = await statusPromise;
    expect(statusEvent.shipmentId).toBe(shipmentA.id);
    expect(statusEvent.status).toBe("picked_up");

    // 3. Location ping -> shipment:location
    const locationPromise = waitForEvent<LocationUpdateEvent>(
      clientA,
      "shipment:location",
    );
    await app.inject({
      method: "POST",
      url: `/couriers/${courier.id}/location`,
      payload: { latitude: 6.5244, longitude: 3.3792 },
    });
    const locationEvent = await locationPromise;
    expect(locationEvent.shipmentId).toBe(shipmentA.id);
    expect(locationEvent.latitude).toBe(6.5244);
    expect(locationEvent.longitude).toBe(3.3792);

    // Unsubscribe clientA and verify no more events are delivered
    const unsubAck = await unsubscribe(clientA, shipmentA.id);
    expect(unsubAck).toEqual({ ok: true, room: `shipment:${shipmentA.id}` });

    const afterUnsub: unknown[] = [];
    clientA.on("shipment:location", (ev) => afterUnsub.push(ev));
    await app.inject({
      method: "POST",
      url: `/couriers/${courier.id}/location`,
      payload: { latitude: 6.53, longitude: 3.38 },
    });

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(leakedToB).toHaveLength(0);
    expect(afterUnsub).toHaveLength(0);
  });
});
