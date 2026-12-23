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
    expect(css.headers.etag).toBeTruthy();
    expect(css.headers["cache-control"]).toBe("public, max-age=60");
  });

  it("returns 304 Not Modified when If-None-Match matches the asset ETag", async () => {
    const first = await app.inject({ method: "GET", url: "/" });
    expect(first.statusCode).toBe(200);
    const etag = first.headers.etag;
    expect(typeof etag).toBe("string");

    const second = await app.inject({
      method: "GET",
      url: "/",
      headers: { "if-none-match": String(etag) },
    });
    expect(second.statusCode).toBe(304);
    expect(second.body).toBe("");
  });
});
