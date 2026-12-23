import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import {
  evaluateTokenBucket,
  type RateLimitDecision,
  type RateLimiter,
  type TokenBucketState,
} from "../src/redis/rate-limiter.js";
import { RedisTrackCache } from "../src/redis/track-cache.js";
import { DeliveryService } from "../src/services/delivery.service.js";
import { InMemoryDeliveryRepository } from "./helpers/in-memory-repository.js";

/** Map-backed stand-in for the few ioredis calls RedisTrackCache makes. */
function createMapRedis(): Redis {
  const store = new Map<string, string>();
  const batch = () => {
    const writes: Array<() => void> = [];
    const chain = {
      set(key: string, value: string) {
        writes.push(() => store.set(key, value));
        return chain;
      },
      async exec() {
        for (const write of writes) write();
        return [];
      },
    };
    return chain;
  };

  return {
    mget: async (...keys: string[]) => keys.map((k) => store.get(k) ?? null),
    pipeline: batch,
    multi: batch,
  } as unknown as Redis;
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
    const trackCache = new RedisTrackCache(createMapRedis());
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

  it("does not serve a location that a ping replaced while /track was loading", async () => {
    const repo = new InMemoryDeliveryRepository();
    const server = await buildApp({
      logger: false,
      realtime: false,
      health: {
        checkPostgres: async () => true,
        checkRedis: async () => true,
      },
      deliveryService: new DeliveryService(repo),
      trackCache: new RedisTrackCache(createMapRedis()),
    });
    app = server;

    const courier = (
      await server.inject({
        method: "POST",
        url: "/couriers",
        payload: { name: "Emeka" },
      })
    ).json<{ id: string }>();
    const shipment = (
      await server.inject({
        method: "POST",
        url: "/shipments",
        payload: { pickupAddress: "Yaba", dropoffAddress: "Ikeja" },
      })
    ).json<{ id: string; trackingNumber: string }>();
    await server.inject({
      method: "POST",
      url: `/shipments/${shipment.id}/assign`,
      payload: { courierId: courier.id },
    });

    const sendPing = (latitude: number) =>
      server.inject({
        method: "POST",
        url: `/couriers/${courier.id}/location`,
        payload: { latitude, longitude: 3.37 },
      });
    await sendPing(6.51);

    // A new ping lands after /track has read the old one from the database.
    const readPings = repo.listRecentLocationPings.bind(repo);
    vi.spyOn(repo, "listRecentLocationPings").mockImplementationOnce(
      async (...args) => {
        const oldPings = await readPings(...args);
        await sendPing(6.6);
        return oldPings;
      },
    );
    await server.inject({
      method: "GET",
      url: `/shipments/${shipment.id}/track`,
    });

    for (const identifier of [shipment.id, shipment.trackingNumber]) {
      const next = await server.inject({
        method: "GET",
        url: `/shipments/${identifier}/track`,
      });
      const latitudes = next
        .json<{ locationHistory: Array<{ latitude: number }> }>()
        .locationHistory.map((ping) => ping.latitude);
      expect(latitudes).toContain(6.6);
    }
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
