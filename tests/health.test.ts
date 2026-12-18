import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";

describe("GET /health", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it("returns 200 when both Postgres and Redis are healthy", async () => {
    app = await buildApp({
      logger: false,
      health: {
        checkPostgres: async () => true,
        checkRedis: async () => true,
      },
    });

    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      status: "ok",
      checks: { postgres: "ok", redis: "ok" },
    });
  });

  it("returns 503 when Postgres check fails", async () => {
    app = await buildApp({
      logger: false,
      health: {
        checkPostgres: async () => false,
        checkRedis: async () => true,
      },
    });

    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({
      status: "degraded",
      checks: { postgres: "error", redis: "ok" },
    });
  });

  it("returns 503 when Redis check rejects", async () => {
    app = await buildApp({
      logger: false,
      health: {
        checkPostgres: async () => true,
        checkRedis: async () => Promise.reject(new Error("ECONNREFUSED")),
      },
    });

    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({
      status: "degraded",
      checks: { postgres: "ok", redis: "error" },
    });
  });
});
