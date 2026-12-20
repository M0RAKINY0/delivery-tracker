import type { Redis } from "ioredis";
import { fromPromise } from "../domain/result.js";

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  consume(key: string): Promise<RateLimitDecision>;
}

export interface TokenBucketConfig {
  capacity: number;
  refillRatePerSecond: number;
  keyPrefix?: string;
}

export interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

const TOKEN_BUCKET_LUA = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refill_rate = tonumber(ARGV[2])
local now_ms = tonumber(ARGV[3])
local ttl_ms = tonumber(ARGV[4])

local data = redis.call("HMGET", key, "tokens", "last_refill_ms")
local tokens = tonumber(data[1])
local last_refill_ms = tonumber(data[2])

if tokens == nil or last_refill_ms == nil then
  tokens = capacity
  last_refill_ms = now_ms
else
  local elapsed_sec = math.max(0, (now_ms - last_refill_ms) / 1000)
  tokens = math.min(capacity, tokens + elapsed_sec * refill_rate)
  last_refill_ms = now_ms
end

local allowed = 0
local retry_after_sec = 0

if tokens >= 1 then
  allowed = 1
  tokens = tokens - 1
else
  retry_after_sec = math.ceil((1 - tokens) / refill_rate)
end

redis.call("HMSET", key, "tokens", tokens, "last_refill_ms", last_refill_ms)
redis.call("PEXPIRE", key, ttl_ms)

return { allowed, math.floor(tokens), retry_after_sec }
`;

interface RedisWithTokenBucket extends Redis {
  consumeTokenBucket?: (
    key: string,
    capacity: string,
    refillRate: string,
    nowMs: string,
    ttlMs: string,
  ) => Promise<unknown>;
}

export function evaluateTokenBucket(
  previous: TokenBucketState | undefined,
  nowMs: number,
  config: Pick<TokenBucketConfig, "capacity" | "refillRatePerSecond">,
): { decision: RateLimitDecision; nextState: TokenBucketState } {
  const { capacity, refillRatePerSecond } = config;
  let tokens = capacity;

  if (previous) {
    const elapsedSeconds = Math.max(0, (nowMs - previous.lastRefillMs) / 1000);
    tokens = Math.min(
      capacity,
      previous.tokens + elapsedSeconds * refillRatePerSecond,
    );
  }

  if (tokens >= 1) {
    const remainingTokens = tokens - 1;
    return {
      decision: {
        allowed: true,
        limit: capacity,
        remaining: Math.floor(remainingTokens),
        retryAfterSeconds: 0,
      },
      nextState: { tokens: remainingTokens, lastRefillMs: nowMs },
    };
  }

  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((1 - tokens) / refillRatePerSecond),
  );
  return {
    decision: {
      allowed: false,
      limit: capacity,
      remaining: 0,
      retryAfterSeconds,
    },
    nextState: { tokens, lastRefillMs: nowMs },
  };
}

export class RedisTokenBucketRateLimiter implements RateLimiter {
  private readonly capacity: number;
  private readonly refillRatePerSecond: number;
  private readonly keyPrefix: string;
  private readonly ttlMs: number;
  private readonly redis: RedisWithTokenBucket;

  constructor(redis: Redis, config: TokenBucketConfig) {
    this.redis = redis as RedisWithTokenBucket;
    this.capacity = config.capacity;
    this.refillRatePerSecond = config.refillRatePerSecond;
    this.keyPrefix = config.keyPrefix ?? "delivery:ratelimit:location:";
    this.ttlMs =
      Math.ceil((this.capacity / this.refillRatePerSecond) * 2) * 1000;

    if (!this.redis.consumeTokenBucket) {
      this.redis.defineCommand("consumeTokenBucket", {
        numberOfKeys: 1,
        lua: TOKEN_BUCKET_LUA,
      });
    }
  }

  async consume(key: string): Promise<RateLimitDecision> {
    const redisKey = `${this.keyPrefix}${key}`;
    const command = this.redis.consumeTokenBucket;
    const evalPromise = command
      ? command.call(
          this.redis,
          redisKey,
          String(this.capacity),
          String(this.refillRatePerSecond),
          String(Date.now()),
          String(this.ttlMs),
        )
      : this.redis.eval(
          TOKEN_BUCKET_LUA,
          1,
          redisKey,
          String(this.capacity),
          String(this.refillRatePerSecond),
          String(Date.now()),
          String(this.ttlMs),
        );

    const evalResult = await fromPromise(evalPromise);

    if (!evalResult.ok || !Array.isArray(evalResult.value)) {
      return {
        allowed: true,
        limit: this.capacity,
        remaining: this.capacity,
        retryAfterSeconds: 0,
      };
    }

    const [allowedRaw, remainingRaw, retryAfterRaw] = evalResult.value as [
      number,
      number,
      number,
    ];

    return {
      allowed: Number(allowedRaw) === 1,
      limit: this.capacity,
      remaining: Math.max(0, Number(remainingRaw)),
      retryAfterSeconds: Math.max(0, Number(retryAfterRaw)),
    };
  }
}
