import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";

describe("Live tracking map UI routes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await buildApp({
      logger: false,
      realtime: false,
      health: {
        checkPostgres: async () => true,
        checkRedis: async () => true,
      },
    });
  });

  afterEach(async () => {
    await app.close();
  });

  it("serves index.html, app.js, and styles.css with expected content types", async () => {
    const html = await app.inject({ method: "GET", url: "/" });
    expect(html.statusCode).toBe(200);
    expect(html.headers["content-type"]).toContain("text/html");
    expect(html.body).toContain("Delivery Tracker");
    expect(html.body).toContain("/socket.io/socket.io.js");

    const js = await app.inject({ method: "GET", url: "/app.js" });
    expect(js.statusCode).toBe(200);
    expect(js.headers["content-type"]).toContain("application/javascript");

    const css = await app.inject({ method: "GET", url: "/styles.css" });
    expect(css.statusCode).toBe(200);
    expect(css.headers["content-type"]).toContain("text/css");
  });
});
