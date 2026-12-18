import { randomBytes } from "node:crypto";

export function generateTrackingNumber(): string {
  return `TRK-${randomBytes(4).toString("hex").toUpperCase()}`;
}
