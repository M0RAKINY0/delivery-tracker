import { randomUUID } from "node:crypto";
import type {
  CourierRow,
  LocationPingRow,
  ShipmentRow,
} from "../../src/db/schema.js";
import { type DomainError, notFoundError } from "../../src/domain/errors.js";
import { err, ok, type Result } from "../../src/domain/result.js";
import {
  ACTIVE_SHIPMENT_STATUSES,
  isShipmentStatus,
  type ShipmentStatus,
} from "../../src/domain/state-machine.js";
import type {
  DeliveryRepository,
  PingWindowOptions,
  ShipmentWithCourier,
} from "../../src/repositories/delivery.repository.js";

export class InMemoryDeliveryRepository implements DeliveryRepository {
  private readonly couriers = new Map<string, CourierRow>();
  private readonly shipments = new Map<string, ShipmentRow>();
  private readonly pings: LocationPingRow[] = [];

  async createCourier(input: {
    name: string;
  }): Promise<Result<CourierRow, DomainError>> {
    const row: CourierRow = {
      id: randomUUID(),
      name: input.name,
      createdAt: new Date(),
    };
    this.couriers.set(row.id, row);
    return ok(row);
  }

  async listCouriers(): Promise<Result<CourierRow[], DomainError>> {
    return ok(
      [...this.couriers.values()].sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      ),
    );
  }

  async findCourierById(
    id: string,
  ): Promise<Result<CourierRow | undefined, DomainError>> {
    return ok(this.couriers.get(id));
  }

  async createShipment(input: {
    trackingNumber: string;
    pickupAddress: string;
    dropoffAddress: string;
  }): Promise<Result<ShipmentRow, DomainError>> {
    const now = new Date();
    const row: ShipmentRow = {
      id: randomUUID(),
      trackingNumber: input.trackingNumber,
      pickupAddress: input.pickupAddress,
      dropoffAddress: input.dropoffAddress,
      status: "created",
      courierId: null,
      assignedAt: null,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.shipments.set(row.id, row);
    return ok(row);
  }

  async listShipments(): Promise<Result<ShipmentRow[], DomainError>> {
    return ok(
      [...this.shipments.values()].sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      ),
    );
  }

  async findShipmentById(
    id: string,
  ): Promise<Result<ShipmentRow | undefined, DomainError>> {
    return ok(this.shipments.get(id));
  }

  async findShipmentByTrackingNumber(
    trackingNumber: string,
  ): Promise<Result<ShipmentRow | undefined, DomainError>> {
    const found = [...this.shipments.values()].find(
      (s) => s.trackingNumber === trackingNumber,
    );
    return ok(found);
  }

  async findShipmentWithCourierById(
    id: string,
  ): Promise<Result<ShipmentWithCourier | undefined, DomainError>> {
    const shipment = this.shipments.get(id);
    if (!shipment) return ok(undefined);
    const courier = shipment.courierId
      ? (this.couriers.get(shipment.courierId) ?? null)
      : null;
    return ok({ shipment, courier });
  }

  async findShipmentWithCourierByTrackingNumber(
    trackingNumber: string,
  ): Promise<Result<ShipmentWithCourier | undefined, DomainError>> {
    const shipment = [...this.shipments.values()].find(
      (s) => s.trackingNumber === trackingNumber,
    );
    if (!shipment) return ok(undefined);
    const courier = shipment.courierId
      ? (this.couriers.get(shipment.courierId) ?? null)
      : null;
    return ok({ shipment, courier });
  }

  async findActiveShipmentsByCourierId(
    courierId: string,
  ): Promise<Result<ShipmentRow[], DomainError>> {
    return ok(
      [...this.shipments.values()].filter(
        (s) =>
          s.courierId === courierId &&
          isShipmentStatus(s.status) &&
          ACTIVE_SHIPMENT_STATUSES.includes(s.status),
      ),
    );
  }

  async assignCourierToShipment(input: {
    shipmentId: string;
    courierId: string;
    assignedAt: Date;
  }): Promise<Result<ShipmentRow, DomainError>> {
    const existing = this.shipments.get(input.shipmentId);
    if (!existing) {
      return err(notFoundError(`Shipment '${input.shipmentId}' not found`));
    }
    const updated: ShipmentRow = {
      ...existing,
      courierId: input.courierId,
      assignedAt: input.assignedAt,
      updatedAt: input.assignedAt,
    };
    this.shipments.set(updated.id, updated);
    return ok(updated);
  }

  async updateShipmentStatus(input: {
    shipmentId: string;
    status: ShipmentStatus;
    updatedAt: Date;
    completedAt?: Date | null;
  }): Promise<Result<ShipmentRow, DomainError>> {
    const existing = this.shipments.get(input.shipmentId);
    if (!existing) {
      return err(notFoundError(`Shipment '${input.shipmentId}' not found`));
    }
    const updated: ShipmentRow = {
      ...existing,
      status: input.status,
      updatedAt: input.updatedAt,
      completedAt:
        input.completedAt !== undefined
          ? input.completedAt
          : existing.completedAt,
    };
    this.shipments.set(updated.id, updated);
    return ok(updated);
  }

  async createLocationPing(input: {
    courierId: string;
    latitude: number;
    longitude: number;
    recordedAt?: Date;
  }): Promise<Result<LocationPingRow, DomainError>> {
    if (!this.couriers.has(input.courierId)) {
      return err(notFoundError(`Courier '${input.courierId}' not found`));
    }
    const row: LocationPingRow = {
      id: randomUUID(),
      courierId: input.courierId,
      latitude: input.latitude,
      longitude: input.longitude,
      recordedAt: input.recordedAt ?? new Date(),
    };
    this.pings.push(row);
    return ok(row);
  }

  async listRecentLocationPings(
    courierId: string,
    options: PingWindowOptions,
  ): Promise<Result<LocationPingRow[], DomainError>> {
    const filtered = this.pings
      .filter((ping) => {
        if (ping.courierId !== courierId) return false;
        if (options.since && ping.recordedAt < options.since) return false;
        if (options.until && ping.recordedAt > options.until) return false;
        return true;
      })
      .sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime())
      .slice(0, options.limit);

    return ok(filtered);
  }
}
