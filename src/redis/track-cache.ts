import type { Redis } from "ioredis";
import { fromPromise } from "../domain/result.js";
import type { TrackingSnapshot } from "../services/delivery.service.js";

const DEFAULT_TTL_SECONDS = 30;
const KEY_PREFIX = "delivery:track:";

export interface TrackCache {
  get(identifier: string): Promise<TrackingSnapshot | null>;
  getRaw(identifier: string): Promise<string | null>;
  set(
    identifiers: readonly string[],
    snapshot: TrackingSnapshot,
  ): Promise<void>;
  invalidate(identifiers: readonly string[]): Promise<void>;
}

function cacheKey(identifier: string): string {
  return `${KEY_PREFIX}${identifier.trim().toLowerCase()}`;
}

async function safeParseJson<T>(raw: string): Promise<T | null> {
  const parsed = await fromPromise(
    Promise.resolve(raw).then((text) => JSON.parse(text) as T),
  );
  return parsed.ok ? parsed.value : null;
}

export class RedisTrackCache implements TrackCache {
  private readonly ttlSeconds: number;

  constructor(
    private readonly redis: Redis,
    options?: { ttlSeconds?: number },
  ) {
    this.ttlSeconds = options?.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  }

  async getRaw(identifier: string): Promise<string | null> {
    const rawResult = await fromPromise(this.redis.get(cacheKey(identifier)));
    if (!rawResult.ok || rawResult.value === null) {
      return null;
    }
    return rawResult.value;
  }

  async get(identifier: string): Promise<TrackingSnapshot | null> {
    const raw = await this.getRaw(identifier);
    if (raw === null) {
      return null;
    }
    return safeParseJson<TrackingSnapshot>(raw);
  }

  async set(
    identifiers: readonly string[],
    snapshot: TrackingSnapshot,
  ): Promise<void> {
    const keys = [...new Set(identifiers.map(cacheKey))];
    if (keys.length === 0) return;

    const payload = JSON.stringify(snapshot);
    const pipeline = this.redis.pipeline();
    for (const key of keys) {
      pipeline.set(key, payload, "EX", this.ttlSeconds);
    }
    await fromPromise(pipeline.exec());
  }

  async invalidate(identifiers: readonly string[]): Promise<void> {
    const keys = [...new Set(identifiers.map(cacheKey))];
    if (keys.length === 0) return;
    await fromPromise(this.redis.del(...keys));
  }
}
