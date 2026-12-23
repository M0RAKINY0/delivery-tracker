import { and, desc, eq, gte, inArray, lte } from "drizzle-orm";
import type { Database } from "../db/index.js";
import {
  type CourierRow,
  couriers,
  type LocationPingRow,
  locationPings,
  type ShipmentRow,
  shipments,
} from "../db/schema.js";
import {
  type DomainError,
  internalError,
  notFoundError,
} from "../domain/errors.js";
import { err, fromPromise, ok, type Result } from "../domain/result.js";
import {
  ACTIVE_SHIPMENT_STATUSES,
  type ShipmentStatus,
} from "../domain/state-machine.js";

export interface PingWindowOptions {
  since?: Date | null;
  until?: Date | null;
  limit: number;
}

export interface ShipmentWithCourier {
  shipment: ShipmentRow;
  courier: CourierRow | null;
}

export interface DeliveryRepository {
  createCourier(input: {
    name: string;
  }): Promise<Result<CourierRow, DomainError>>;
  listCouriers(): Promise<Result<CourierRow[], DomainError>>;
  findCourierById(
    id: string,
  ): Promise<Result<CourierRow | undefined, DomainError>>;

  createShipment(input: {
    trackingNumber: string;
    pickupAddress: string;
    dropoffAddress: string;
  }): Promise<Result<ShipmentRow, DomainError>>;
  listShipments(): Promise<Result<ShipmentRow[], DomainError>>;
  findShipmentById(
    id: string,
  ): Promise<Result<ShipmentRow | undefined, DomainError>>;
  findShipmentByTrackingNumber(
    trackingNumber: string,
  ): Promise<Result<ShipmentRow | undefined, DomainError>>;
  findShipmentWithCourierById(
    id: string,
  ): Promise<Result<ShipmentWithCourier | undefined, DomainError>>;
  findShipmentWithCourierByTrackingNumber(
    trackingNumber: string,
  ): Promise<Result<ShipmentWithCourier | undefined, DomainError>>;
  findActiveShipmentsByCourierId(
    courierId: string,
  ): Promise<Result<ShipmentRow[], DomainError>>;
  assignCourierToShipment(input: {
    shipmentId: string;
    courierId: string;
    assignedAt: Date;
  }): Promise<Result<ShipmentRow, DomainError>>;
  updateShipmentStatus(input: {
    shipmentId: string;
    status: ShipmentStatus;
    updatedAt: Date;
    completedAt?: Date | null;
  }): Promise<Result<ShipmentRow, DomainError>>;

  createLocationPing(input: {
    courierId: string;
    latitude: number;
    longitude: number;
    recordedAt?: Date;
  }): Promise<Result<LocationPingRow, DomainError>>;
  listRecentLocationPings(
    courierId: string,
    options: PingWindowOptions,
  ): Promise<Result<LocationPingRow[], DomainError>>;
}

function getPostgresErrorCode(error: Error): string | undefined {
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === "string") return direct;
  const cause = (error as { cause?: { code?: unknown } }).cause;
  return typeof cause?.code === "string" ? cause.code : undefined;
}

async function runQuery<T>(
  query: Promise<T>,
  failureMessage: string,
): Promise<Result<T, DomainError>> {
  const result = await fromPromise(query);
  if (!result.ok) {
    return err(internalError(`${failureMessage}: ${result.error.message}`));
  }
  return ok(result.value);
}

export class DrizzleDeliveryRepository implements DeliveryRepository {
  constructor(private readonly db: Database) {}

  async createCourier(input: {
    name: string;
  }): Promise<Result<CourierRow, DomainError>> {
    const result = await runQuery(
      this.db.insert(couriers).values({ name: input.name }).returning(),
      "Failed to insert courier",
    );
    if (!result.ok) return result;
    const row = result.value[0];
    return row ? ok(row) : err(internalError("Failed to insert courier"));
  }

  listCouriers(): Promise<Result<CourierRow[], DomainError>> {
    return runQuery(
      this.db.select().from(couriers).orderBy(desc(couriers.createdAt)),
      "Failed to list couriers",
    );
  }

  async findCourierById(
    id: string,
  ): Promise<Result<CourierRow | undefined, DomainError>> {
    const result = await runQuery(
      this.db.select().from(couriers).where(eq(couriers.id, id)).limit(1),
      "Failed to find courier",
    );
    if (!result.ok) return result;
    return ok(result.value[0]);
  }

  async createShipment(input: {
    trackingNumber: string;
    pickupAddress: string;
    dropoffAddress: string;
  }): Promise<Result<ShipmentRow, DomainError>> {
    const result = await runQuery(
      this.db
        .insert(shipments)
        .values({
          trackingNumber: input.trackingNumber,
          pickupAddress: input.pickupAddress,
          dropoffAddress: input.dropoffAddress,
          status: "created",
        })
        .returning(),
      "Failed to insert shipment",
    );
    if (!result.ok) return result;
    const row = result.value[0];
    return row ? ok(row) : err(internalError("Failed to insert shipment"));
  }

  listShipments(): Promise<Result<ShipmentRow[], DomainError>> {
    return runQuery(
      this.db.select().from(shipments).orderBy(desc(shipments.createdAt)),
      "Failed to list shipments",
    );
  }

  async findShipmentById(
    id: string,
  ): Promise<Result<ShipmentRow | undefined, DomainError>> {
    const result = await runQuery(
      this.db.select().from(shipments).where(eq(shipments.id, id)).limit(1),
      "Failed to find shipment",
    );
    if (!result.ok) return result;
    return ok(result.value[0]);
  }

  async findShipmentByTrackingNumber(
    trackingNumber: string,
  ): Promise<Result<ShipmentRow | undefined, DomainError>> {
    const result = await runQuery(
      this.db
        .select()
        .from(shipments)
        .where(eq(shipments.trackingNumber, trackingNumber))
        .limit(1),
      "Failed to find shipment by tracking number",
    );
    if (!result.ok) return result;
    return ok(result.value[0]);
  }

  async findShipmentWithCourierById(
    id: string,
  ): Promise<Result<ShipmentWithCourier | undefined, DomainError>> {
    const result = await runQuery(
      this.db
        .select({ shipment: shipments, courier: couriers })
        .from(shipments)
        .leftJoin(couriers, eq(shipments.courierId, couriers.id))
        .where(eq(shipments.id, id))
        .limit(1),
      "Failed to find shipment with courier",
    );
    if (!result.ok) return result;
    return ok(result.value[0]);
  }

  async findShipmentWithCourierByTrackingNumber(
    trackingNumber: string,
  ): Promise<Result<ShipmentWithCourier | undefined, DomainError>> {
    const result = await runQuery(
      this.db
        .select({ shipment: shipments, courier: couriers })
        .from(shipments)
        .leftJoin(couriers, eq(shipments.courierId, couriers.id))
        .where(eq(shipments.trackingNumber, trackingNumber))
        .limit(1),
      "Failed to find shipment with courier by tracking number",
    );
    if (!result.ok) return result;
    return ok(result.value[0]);
  }

  findActiveShipmentsByCourierId(
    courierId: string,
  ): Promise<Result<ShipmentRow[], DomainError>> {
    return runQuery(
      this.db
        .select()
        .from(shipments)
        .where(
          and(
            eq(shipments.courierId, courierId),
            inArray(shipments.status, [...ACTIVE_SHIPMENT_STATUSES]),
          ),
        ),
      "Failed to list active shipments for courier",
    );
  }

  async assignCourierToShipment(input: {
    shipmentId: string;
    courierId: string;
    assignedAt: Date;
  }): Promise<Result<ShipmentRow, DomainError>> {
    const result = await runQuery(
      this.db
        .update(shipments)
        .set({
          courierId: input.courierId,
          assignedAt: input.assignedAt,
          updatedAt: input.assignedAt,
        })
        .where(eq(shipments.id, input.shipmentId))
        .returning(),
      "Failed to assign courier to shipment",
    );
    if (!result.ok) return result;
    const row = result.value[0];
    return row
      ? ok(row)
      : err(internalError("Failed to assign courier to shipment"));
  }

  async updateShipmentStatus(input: {
    shipmentId: string;
    status: ShipmentStatus;
    updatedAt: Date;
    completedAt?: Date | null;
  }): Promise<Result<ShipmentRow, DomainError>> {
    const result = await runQuery(
      this.db
        .update(shipments)
        .set({
          status: input.status,
          updatedAt: input.updatedAt,
          ...(input.completedAt !== undefined
            ? { completedAt: input.completedAt }
            : {}),
        })
        .where(eq(shipments.id, input.shipmentId))
        .returning(),
      "Failed to update shipment status",
    );
    if (!result.ok) return result;
    const row = result.value[0];
    return row
      ? ok(row)
      : err(internalError("Failed to update shipment status"));
  }

  async createLocationPing(input: {
    courierId: string;
    latitude: number;
    longitude: number;
    recordedAt?: Date;
  }): Promise<Result<LocationPingRow, DomainError>> {
    const result = await fromPromise(
      this.db
        .insert(locationPings)
        .values({
          courierId: input.courierId,
          latitude: input.latitude,
          longitude: input.longitude,
          ...(input.recordedAt ? { recordedAt: input.recordedAt } : {}),
        })
        .returning(),
    );
    if (!result.ok) {
      if (getPostgresErrorCode(result.error) === "23503") {
        return err(notFoundError(`Courier '${input.courierId}' not found`));
      }
      return err(
        internalError(
          `Failed to insert location ping: ${result.error.message}`,
        ),
      );
    }
    const row = result.value[0];
    return row ? ok(row) : err(internalError("Failed to insert location ping"));
  }

  listRecentLocationPings(
    courierId: string,
    options: PingWindowOptions,
  ): Promise<Result<LocationPingRow[], DomainError>> {
    const conditions = [eq(locationPings.courierId, courierId)];
    if (options.since) {
      conditions.push(gte(locationPings.recordedAt, options.since));
    }
    if (options.until) {
      conditions.push(lte(locationPings.recordedAt, options.until));
    }

    return runQuery(
      this.db
        .select()
        .from(locationPings)
        .where(and(...conditions))
        .orderBy(desc(locationPings.recordedAt))
        .limit(options.limit),
      "Failed to list location pings",
    );
  }
}
