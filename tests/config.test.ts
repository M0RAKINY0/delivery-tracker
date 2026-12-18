import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("parses valid environment variables with defaults", () => {
    const result = loadConfig({
      DATABASE_URL:
        "postgres://postgres:postgres@localhost:5432/delivery_tracker",
      REDIS_URL: "redis://localhost:6379",
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual({
        NODE_ENV: "development",
        HOST: "0.0.0.0",
        PORT: 3232,
        LOG_LEVEL: "info",
        DATABASE_URL:
          "postgres://postgres:postgres@localhost:5432/delivery_tracker",
        REDIS_URL: "redis://localhost:6379",
      });
    }
  });

  it("coerces PORT and respects explicit overrides", () => {
    const result = loadConfig({
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: "8080",
      LOG_LEVEL: "warn",
      DATABASE_URL: "postgres://db/test",
      REDIS_URL: "redis://cache:6379",
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.PORT).toBe(8080);
      expect(result.value.HOST).toBe("127.0.0.1");
      expect(result.value.NODE_ENV).toBe("production");
      expect(result.value.LOG_LEVEL).toBe("warn");
    }
  });

  it("returns an error result when required variables are missing", () => {
    const result = loadConfig({});
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/Invalid environment configuration/);
    }
  });

  it("rejects invalid port numbers", () => {
    const result = loadConfig({
      DATABASE_URL: "postgres://db/test",
      REDIS_URL: "redis://cache:6379",
      PORT: "99999",
    });
    expect(result.ok).toBe(false);
  });
});
