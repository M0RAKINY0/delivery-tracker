import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import {
  evaluateTokenBucket,
  type RateLimitDecision,
  type RateLimiter,
  type TokenBucketState,
} from "../src/redis/rate-limiter.js";
import type { TrackCache } from "../src/redis/track-cache.js";
import {
  DeliveryService,
  type TrackingSnapshot,
} from "../src/services/delivery.service.js";
import { InMemoryDeliveryRepository } from "./helpers/in-memory-repository.js";

class InMemoryTrackCache implements TrackCache {
  private readonly store = new Map<string, string>();

  async getRaw(identifier: string): Promise<string | null> {
    return this.store.get(identifier.trim().toLowerCase()) ?? null;
  }

  async get(identifier: string): Promise<TrackingSnapshot | null> {
    const raw = await this.getRaw(identifier);
    return raw ? (JSON.parse(raw) as TrackingSnapshot) : null;
  }

  async set(
    identifiers: readonly string[],
    snapshot: TrackingSnapshot,
  ): Promise<void> {
    const serialized = JSON.stringify(snapshot);
    for (const id of identifiers) {
      this.store.set(id.trim().toLowerCase(), serialized);
    }
  }

  async invalidate(identifiers: readonly string[]): Promise<void> {
    for (const id of identifiers) {
      this.store.delete(id.trim().toLowerCase());
    }
  }
}

class ClockTokenBucketRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, TokenBucketState>();

  constructor(
    private readonly capacity: number,
    private readonly refillRatePerSecond: number,
    private readonly getNowMs: () => number,
  ) {}

  async consume(key: string): Promise<RateLimitDecision> {
    const { decision, nextState } = evaluateTokenBucket(
      this.buckets.get(key),
      this.getNowMs(),
      {
        capacity: this.capacity,
        refillRatePerSecond: this.refillRatePerSecond,
      },
    );
    this.buckets.set(key, nextState);
    return decision;
  }
}

describe("Token bucket evaluation", () => {
  it("allows burst up to capacity, rejects once empty, and refills over time", () => {
    const config = { capacity: 3, refillRatePerSecond: 1 };
    let state: TokenBucketState | undefined;

    for (let i = 0; i < 3; i++) {
      const step = evaluateTokenBucket(state, 1_000, config);
      expect(step.decision.allowed).toBe(true);
      expect(step.decision.remaining).toBe(2 - i);
      state = step.nextState;
    }

    const blocked = evaluateTokenBucket(state, 1_000, config);
    expect(blocked.decision.allowed).toBe(false);
    expect(blocked.decision.remaining).toBe(0);
    expect(blocked.decision.retryAfterSeconds).toBe(1);

    const refilled = evaluateTokenBucket(blocked.nextState, 2_100, config);
    expect(refilled.decision.allowed).toBe(true);
    expect(refilled.decision.remaining).toBe(0);
  });
});

describe("Track cache and location ping rate limiting", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it("caches GET /shipments/:id/track and invalidates on assign, status, and ping writes", async () => {
    const repo = new InMemoryDeliveryRepository();
    const trackCache = new InMemoryTrackCache();
    app = await buildApp({
      logger: false,
      realtime: false,
      health: {
        checkPostgres: async () => true,
        checkRedis: async () => true,
      },
      deliveryService: new DeliveryService(repo),
      trackCache,
    });

    const courier = (
      await app.inject({
        method: "POST",
        url: "/couriers",
        payload: { name: "Bola" },
      })
    ).json<{ id: string }>();

    const shipment = (
      await app.inject({
        method: "POST",
        url: "/shipments",
        payload: { pickupAddress: "Ikoyi", dropoffAddress: "Lekki" },
      })
    ).json<{ id: string; trackingNumber: string }>();

    const first = await app.inject({
      method: "GET",
      url: `/shipments/${shipment.id}/track`,
    });
    expect(first.statusCode).toBe(200);
    expect(first.headers["x-cache"]).toBe("MISS");

    // Second read by trackingNumber also hits cache
    const second = await app.inject({
      method: "GET",
      url: `/shipments/${shipment.trackingNumber}/track`,
    });
    expect(second.statusCode).toBe(200);
    expect(second.headers["x-cache"]).toBe("HIT");

    // Assign invalidates cache
    await app.inject({
      method: "POST",
      url: `/shipments/${shipment.id}/assign`,
      payload: { courierId: courier.id },
    });
    const afterAssign = await app.inject({
      method: "GET",
      url: `/shipments/${shipment.id}/track`,
    });
    expect(afterAssign.headers["x-cache"]).toBe("MISS");
    expect(afterAssign.json().courier.id).toBe(courier.id);

    // Status update invalidates cache
    await app.inject({
      method: "POST",
      url: `/shipments/${shipment.id}/status`,
      payload: { status: "picked_up" },
    });
    const afterStatus = await app.inject({
      method: "GET",
      url: `/shipments/${shipment.id}/track`,
    });
    expect(afterStatus.headers["x-cache"]).toBe("MISS");
    expect(afterStatus.json().shipment.status).toBe("picked_up");

    // Location ping invalidates cache for the active shipment
    await app.inject({
      method: "POST",
      url: `/couriers/${courier.id}/location`,
      payload: { latitude: 6.45, longitude: 3.43 },
    });
    const afterPing = await app.inject({
      method: "GET",
      url: `/shipments/${shipment.trackingNumber}/track`,
    });
    expect(afterPing.headers["x-cache"]).toBe("MISS");
    expect(afterPing.json().latestLocation.latitude).toBe(6.45);
  });

  it("enforces per-courier token-bucket rate limits on POST /couriers/:id/location", async () => {
    let nowMs = 10_000;
    const repo = new InMemoryDeliveryRepository();
    const rateLimiter = new ClockTokenBucketRateLimiter(2, 1, () => nowMs);
    app = await buildApp({
      logger: false,
      realtime: false,
      health: {
        checkPostgres: async () => true,
        checkRedis: async () => true,
      },
      deliveryService: new DeliveryService(repo),
      locationRateLimiter: rateLimiter,
    });

    const courier = (
      await app.inject({
        method: "POST",
        url: "/couriers",
        payload: { name: "Damilola" },
      })
    ).json<{ id: string }>();

    const r1 = await app.inject({
      method: "POST",
      url: `/couriers/${courier.id}/location`,
      payload: { latitude: 6.41, longitude: 3.41 },
    });
    expect(r1.statusCode).toBe(201);
    expect(r1.headers["x-ratelimit-limit"]).toBe("2");
    expect(r1.headers["x-ratelimit-remaining"]).toBe("1");

    const r2 = await app.inject({
      method: "POST",
      url: `/couriers/${courier.id}/location`,
      payload: { latitude: 6.42, longitude: 3.42 },
    });
    expect(r2.statusCode).toBe(201);
    expect(r2.headers["x-ratelimit-remaining"]).toBe("0");

    const r3 = await app.inject({
      method: "POST",
      url: `/couriers/${courier.id}/location`,
      payload: { latitude: 6.43, longitude: 3.43 },
    });
    expect(r3.statusCode).toBe(429);
    expect(r3.headers["retry-after"]).toBe("1");
    expect(r3.json().error.code).toBe("RATE_LIMITED");

    // Advance virtual clock by 1 second -> 1 token refills
    nowMs += 1_000;
    const r4 = await app.inject({
      method: "POST",
      url: `/couriers/${courier.id}/location`,
      payload: { latitude: 6.44, longitude: 3.44 },
    });
    expect(r4.statusCode).toBe(201);
  });
});
