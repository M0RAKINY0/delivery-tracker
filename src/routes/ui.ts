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

export async function registerUiRoutes(app: FastifyInstance): Promise<void> {
  for (const [routePath, asset] of Object.entries(STATIC_ASSETS)) {
    app.get(routePath, async (_request, reply) => {
      const filePath = resolve(PUBLIC_DIR, asset.fileName);
      const readResult = await fromPromise(readFile(filePath, "utf8"));
      if (!readResult.ok) {
        return reply.code(404).send({
          error: {
            code: "NOT_FOUND",
            message: `Asset '${asset.fileName}' not found`,
          },
        });
      }
      return reply
        .code(200)
        .header("Content-Type", asset.contentType)
        .send(readResult.value);
    });
  }
}
