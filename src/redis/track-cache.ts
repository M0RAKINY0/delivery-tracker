import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { fromPromise } from "../domain/result.js";
import type { TrackingSnapshot } from "../services/delivery.service.js";

const DEFAULT_TTL_SECONDS = 30;
// Must outlive any cached copy plus the slowest /track read.
const VERSION_TTL_SECONDS = 300;
const KEY_PREFIX = "delivery:track:v2:";
const VERSION_KEY_PREFIX = "delivery:track-version:";

export interface TrackCacheLookup {
  raw: string | null;
  /** Pass to `set` after reading the database. Null when Redis is unavailable. */
  version: string | null;
}

export interface TrackCache {
  get(identifier: string): Promise<TrackingSnapshot | null>;
  lookup(identifier: string): Promise<TrackCacheLookup>;
  /**
   * `version` must come from a `lookup` made before the database read. If a
   * write invalidated the shipment since then, later lookups ignore this copy.
   */
  set(
    identifiers: readonly string[],
    snapshot: TrackingSnapshot,
    version: string,
  ): Promise<void>;
  invalidate(identifiers: readonly string[]): Promise<void>;
}

function cacheKey(identifier: string): string {
  return `${KEY_PREFIX}${identifier.trim().toLowerCase()}`;
}

function versionKey(identifier: string): string {
  return `${VERSION_KEY_PREFIX}${identifier.trim().toLowerCase()}`;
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

  async lookup(identifier: string): Promise<TrackCacheLookup> {
    const result = await fromPromise(
      this.redis.mget(cacheKey(identifier), versionKey(identifier)),
    );
    if (!result.ok) return { raw: null, version: null };

    const [entry, storedVersion] = result.value;
    const version = storedVersion ?? "";
    const prefix = `${version}\n`;
    const raw = entry?.startsWith(prefix) ? entry.slice(prefix.length) : null;
    return { raw, version };
  }

  async get(identifier: string): Promise<TrackingSnapshot | null> {
    const { raw } = await this.lookup(identifier);
    if (raw === null) {
      return null;
    }
    return safeParseJson<TrackingSnapshot>(raw);
  }

  async set(
    identifiers: readonly string[],
    snapshot: TrackingSnapshot,
    version: string,
  ): Promise<void> {
    const keys = [...new Set(identifiers.map(cacheKey))];
    if (keys.length === 0) return;

    const payload = `${version}\n${JSON.stringify(snapshot)}`;
    const pipeline = this.redis.pipeline();
    for (const key of keys) {
      pipeline.set(key, payload, "EX", this.ttlSeconds);
    }
    await fromPromise(pipeline.exec());
  }

  async invalidate(identifiers: readonly string[]): Promise<void> {
    const keys = [...new Set(identifiers.map(versionKey))];
    if (keys.length === 0) return;

    const version = randomUUID();
    const transaction = this.redis.multi();
    for (const key of keys) {
      transaction.set(key, version, "EX", VERSION_TTL_SECONDS);
    }
    await fromPromise(transaction.exec());
  }
}
