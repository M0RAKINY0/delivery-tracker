import { Redis } from "ioredis";
import { fromPromise } from "../domain/result.js";

export interface RedisConnection {
  client: Redis;
  checkHealth: () => Promise<boolean>;
  close: () => Promise<void>;
}

export function createRedis(redisUrl: string): RedisConnection {
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    lazyConnect: false,
  });

  return {
    client,
    async checkHealth(): Promise<boolean> {
      const result = await fromPromise(client.ping());
      return result.ok && result.value === "PONG";
    },
    async close(): Promise<void> {
      if (client.status !== "end") {
        await fromPromise(client.quit());
      }
    },
  };
}
