import "dotenv/config";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createDb } from "./db/index.js";
import { fromPromise } from "./domain/result.js";
import { createRedis } from "./redis/index.js";
import { DrizzleDeliveryRepository } from "./repositories/delivery.repository.js";
import { DeliveryService } from "./services/delivery.service.js";

async function start(): Promise<void> {
  const configResult = loadConfig();
  if (!configResult.ok) {
    process.stderr.write(`${configResult.error}\n`);
    process.exit(1);
  }

  const config = configResult.value;
  const dbConnection = createDb(config.DATABASE_URL);
  const redisConnection = createRedis(config.REDIS_URL);
  const repository = new DrizzleDeliveryRepository(dbConnection.db);
  const deliveryService = new DeliveryService(repository);

  const app = await buildApp({
    logger: { level: config.LOG_LEVEL },
    health: {
      checkPostgres: dbConnection.checkHealth,
      checkRedis: redisConnection.checkHealth,
    },
    deliveryService,
  });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "Shutting down gracefully");
    const closeResult = await fromPromise(app.close());
    await Promise.allSettled([redisConnection.close(), dbConnection.close()]);

    if (!closeResult.ok) {
      app.log.error(closeResult.error, "Error during shutdown");
      process.exit(1);
    }
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  const listenResult = await fromPromise(
    app.listen({ port: config.PORT, host: config.HOST }),
  );
  if (!listenResult.ok) {
    app.log.error(listenResult.error, "Failed to start server");
    await Promise.allSettled([redisConnection.close(), dbConnection.close()]);
    process.exit(1);
  }
}

void start();
