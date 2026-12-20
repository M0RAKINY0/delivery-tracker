import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { DeliveryService } from "../src/services/delivery.service.js";
import { InMemoryDeliveryRepository } from "./helpers/in-memory-repository.js";

describe("Delivery REST API", () => {
  let app: FastifyInstance;
  let repo: InMemoryDeliveryRepository;

  beforeEach(async () => {
    repo = new InMemoryDeliveryRepository();
    const deliveryService = new DeliveryService(repo);
    app = await buildApp({
      logger: false,
      health: {
        checkPostgres: async () => true,
        checkRedis: async () => true,
      },
      deliveryService,
    });
  });

  afterEach(async () => {
    await app.close();
  });

  it("supports the full shipment lifecycle and tracking by ID or tracking number", async () => {
    const courierRes = await app.inject({
      method: "POST",
      url: "/couriers",
      payload: { name: "Ada Lovelace" },
    });
    expect(courierRes.statusCode).toBe(201);
    const courier = courierRes.json<{ id: string; name: string }>();

    const shipmentRes = await app.inject({
      method: "POST",
      url: "/shipments",
      payload: {
        pickupAddress: "12 Marina Rd, Lagos",
        dropoffAddress: "44 Admiralty Way, Lekki",
      },
    });
    expect(shipmentRes.statusCode).toBe(201);
    const shipment = shipmentRes.json<{
      id: string;
      trackingNumber: string;
      status: string;
    }>();
    expect(shipment.status).toBe("created");
    expect(shipment.trackingNumber).toMatch(/^TRK-[0-9A-F]{8}$/);

    // Cannot pick up before courier is assigned
    const unassignedPickup = await app.inject({
      method: "POST",
      url: `/shipments/${shipment.id}/status`,
      payload: { status: "picked_up" },
    });
    expect(unassignedPickup.statusCode).toBe(409);

    const assignRes = await app.inject({
      method: "POST",
      url: `/shipments/${shipment.id}/assign`,
      payload: { courierId: courier.id },
    });
    expect(assignRes.statusCode).toBe(200);
    expect(assignRes.json().courierId).toBe(courier.id);

    for (const nextStatus of ["picked_up", "in_transit"] as const) {
      const statusRes = await app.inject({
        method: "POST",
        url: `/shipments/${shipment.id}/status`,
        payload: { status: nextStatus },
      });
      expect(statusRes.statusCode).toBe(200);
      expect(statusRes.json().status).toBe(nextStatus);
    }

    const pingRes = await app.inject({
      method: "POST",
      url: `/couriers/${courier.id}/location`,
      payload: { latitude: 6.4549, longitude: 3.4246 },
    });
    expect(pingRes.statusCode).toBe(201);

    const trackByTracking = await app.inject({
      method: "GET",
      url: `/shipments/${shipment.trackingNumber}/track`,
    });
    expect(trackByTracking.statusCode).toBe(200);
    const snapshot = trackByTracking.json();
    expect(snapshot.shipment.status).toBe("in_transit");
    expect(snapshot.courier.name).toBe("Ada Lovelace");
    expect(snapshot.latestLocation.latitude).toBe(6.4549);
    expect(snapshot.locationHistory).toHaveLength(1);

    const deliverRes = await app.inject({
      method: "POST",
      url: `/shipments/${shipment.id}/status`,
      payload: { status: "delivered" },
    });
    expect(deliverRes.statusCode).toBe(200);
    expect(deliverRes.json().completedAt).not.toBeNull();

    // Terminal state rejects further transitions
    const afterDeliver = await app.inject({
      method: "POST",
      url: `/shipments/${shipment.id}/status`,
      payload: { status: "failed" },
    });
    expect(afterDeliver.statusCode).toBe(409);
  });

  it("returns location pings newest-first, capped at 20, and scoped to each shipment", async () => {
    const courier = (
      await app.inject({
        method: "POST",
        url: "/couriers",
        payload: { name: "Tunde" },
      })
    ).json<{ id: string }>();

    const firstShipment = (
      await app.inject({
        method: "POST",
        url: "/shipments",
        payload: { pickupAddress: "A", dropoffAddress: "B" },
      })
    ).json<{ id: string }>();

    await app.inject({
      method: "POST",
      url: `/shipments/${firstShipment.id}/assign`,
      payload: { courierId: courier.id },
    });

    const baseTime = Date.now() + 1_000;
    for (let i = 1; i <= 25; i++) {
      await app.inject({
        method: "POST",
        url: `/couriers/${courier.id}/location`,
        payload: {
          latitude: 6.4 + i * 0.001,
          longitude: 3.4 + i * 0.001,
          recordedAt: new Date(baseTime + i * 1_000).toISOString(),
        },
      });
    }

    const trackFirst = await app.inject({
      method: "GET",
      url: `/shipments/${firstShipment.id}/track`,
    });
    expect(trackFirst.statusCode).toBe(200);
    const history = trackFirst.json().locationHistory as Array<{
      latitude: number;
      recordedAt: string;
    }>;

    expect(history).toHaveLength(20);
    expect(history[0]?.latitude).toBeCloseTo(6.425, 5);
    expect(history[19]?.latitude).toBeCloseTo(6.406, 5);

    // Complete first shipment so courier can take a second one
    await app.inject({
      method: "POST",
      url: `/shipments/${firstShipment.id}/status`,
      payload: { status: "failed" },
    });

    const secondShipment = (
      await app.inject({
        method: "POST",
        url: "/shipments",
        payload: { pickupAddress: "C", dropoffAddress: "D" },
      })
    ).json<{ id: string }>();

    // Simulate second assignment occurring after first shipment's pings
    await repo.assignCourierToShipment({
      shipmentId: secondShipment.id,
      courierId: courier.id,
      assignedAt: new Date(baseTime + 60_000),
    });

    const trackSecond = await app.inject({
      method: "GET",
      url: `/shipments/${secondShipment.id}/track`,
    });
    expect(trackSecond.statusCode).toBe(200);
    expect(trackSecond.json().locationHistory).toHaveLength(0);
  });

  it("rejects invalid payloads and missing resources with 400 / 404 / 409", async () => {
    const badPing = await app.inject({
      method: "POST",
      url: "/couriers/not-a-uuid/location",
      payload: { latitude: 120, longitude: 3.4 },
    });
    expect(badPing.statusCode).toBe(400);

    const missingShipment = await app.inject({
      method: "GET",
      url: "/shipments/TRK-00000000/track",
    });
    expect(missingShipment.statusCode).toBe(404);

    const missingCourierPing = await app.inject({
      method: "POST",
      url: "/couriers/00000000-0000-4000-8000-000000000000/location",
      payload: { latitude: 6.45, longitude: 3.42 },
    });
    expect(missingCourierPing.statusCode).toBe(404);

    // Courier cannot hold two active shipments simultaneously
    const courier = (
      await app.inject({
        method: "POST",
        url: "/couriers",
        payload: { name: "Ngozi" },
      })
    ).json<{ id: string }>();

    const s1 = (
      await app.inject({
        method: "POST",
        url: "/shipments",
        payload: { pickupAddress: "P1", dropoffAddress: "D1" },
      })
    ).json<{ id: string }>();

    const s2 = (
      await app.inject({
        method: "POST",
        url: "/shipments",
        payload: { pickupAddress: "P2", dropoffAddress: "D2" },
      })
    ).json<{ id: string }>();

    const a1 = await app.inject({
      method: "POST",
      url: `/shipments/${s1.id}/assign`,
      payload: { courierId: courier.id },
    });
    expect(a1.statusCode).toBe(200);

    const a2 = await app.inject({
      method: "POST",
      url: `/shipments/${s2.id}/assign`,
      payload: { courierId: courier.id },
    });
    expect(a2.statusCode).toBe(409);
  });
});
