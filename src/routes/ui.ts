import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { fromPromise } from "../domain/result.js";

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = resolve(CURRENT_DIR, "..", "..", "public");

const STATIC_ASSETS: Readonly<
  Record<string, { fileName: string; contentType: string }>
> = {
  "/": { fileName: "index.html", contentType: "text/html; charset=utf-8" },
  "/app.js": {
    fileName: "app.js",
    contentType: "application/javascript; charset=utf-8",
  },
  "/styles.css": {
    fileName: "styles.css",
    contentType: "text/css; charset=utf-8",
  },
};

interface CachedAsset {
  body: Buffer;
  etag: string;
  contentType: string;
}

async function preloadAssets(): Promise<Map<string, CachedAsset>> {
  const entries = await Promise.all(
    Object.entries(STATIC_ASSETS).map(async ([routePath, asset]) => {
      const filePath = resolve(PUBLIC_DIR, asset.fileName);
      const readResult = await fromPromise(readFile(filePath));
      if (!readResult.ok) {
        return [routePath, null] as const;
      }
      const etag = `"${createHash("sha256").update(readResult.value).digest("hex").slice(0, 16)}"`;
      return [
        routePath,
        {
          body: readResult.value,
          etag,
          contentType: asset.contentType,
        },
      ] as const;
    }),
  );

  const map = new Map<string, CachedAsset>();
  for (const [routePath, cached] of entries) {
    if (cached) {
      map.set(routePath, cached);
    }
  }
  return map;
}

export async function registerUiRoutes(app: FastifyInstance): Promise<void> {
  const cachedAssets = await preloadAssets();

  for (const [routePath, asset] of Object.entries(STATIC_ASSETS)) {
    const cached = cachedAssets.get(routePath);

    app.get(routePath, async (request, reply) => {
      if (!cached) {
        return reply.code(404).send({
          error: {
            code: "NOT_FOUND",
            message: `Asset '${asset.fileName}' not found`,
          },
        });
      }

      if (request.headers["if-none-match"] === cached.etag) {
        return reply
          .code(304)
          .header("ETag", cached.etag)
          .header("Cache-Control", "public, max-age=60")
          .send();
      }

      return reply
        .code(200)
        .header("Content-Type", cached.contentType)
        .header("ETag", cached.etag)
        .header("Cache-Control", "public, max-age=60")
        .send(cached.body);
    });
  }
}
