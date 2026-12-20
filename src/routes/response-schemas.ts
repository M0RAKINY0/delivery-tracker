export const courierResponseSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    createdAt: { type: "string" },
  },
  required: ["id", "name", "createdAt"],
} as const;

export const courierListResponseSchema = {
  type: "array",
  items: courierResponseSchema,
} as const;

export const shipmentResponseSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    trackingNumber: { type: "string" },
    pickupAddress: { type: "string" },
    dropoffAddress: { type: "string" },
    status: { type: "string" },
    courierId: { type: ["string", "null"] },
    assignedAt: { type: ["string", "null"] },
    completedAt: { type: ["string", "null"] },
    createdAt: { type: "string" },
    updatedAt: { type: "string" },
  },
  required: [
    "id",
    "trackingNumber",
    "pickupAddress",
    "dropoffAddress",
    "status",
    "courierId",
    "assignedAt",
    "completedAt",
    "createdAt",
    "updatedAt",
  ],
} as const;

export const shipmentListResponseSchema = {
  type: "array",
  items: shipmentResponseSchema,
} as const;

export const locationPingResponseSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    courierId: { type: "string" },
    latitude: { type: "number" },
    longitude: { type: "number" },
    recordedAt: { type: "string" },
  },
  required: ["id", "courierId", "latitude", "longitude", "recordedAt"],
} as const;

export const trackSnapshotResponseSchema = {
  type: "object",
  properties: {
    shipment: shipmentResponseSchema,
    courier: {
      anyOf: [courierResponseSchema, { type: "null" }],
    },
    latestLocation: {
      anyOf: [locationPingResponseSchema, { type: "null" }],
    },
    locationHistory: {
      type: "array",
      items: locationPingResponseSchema,
    },
  },
  required: ["shipment", "courier", "latestLocation", "locationHistory"],
} as const;

export const healthResponseSchema = {
  type: "object",
  properties: {
    status: { type: "string" },
    checks: {
      type: "object",
      properties: {
        postgres: { type: "string" },
        redis: { type: "string" },
      },
      required: ["postgres", "redis"],
    },
  },
  required: ["status", "checks"],
} as const;
