import type { CourierRow, LocationPingRow, ShipmentRow } from "../db/schema.js";
import {
  conflictError,
  type DomainError,
  notFoundError,
} from "../domain/errors.js";
import { err, ok, type Result } from "../domain/result.js";
import {
  isShipmentStatus,
  isTerminalStatus,
  type ShipmentStatus,
  validateTransition,
} from "../domain/state-machine.js";
import { generateTrackingNumber } from "../domain/tracking-number.js";
import type {
  DeliveryRepository,
  ShipmentWithCourier,
} from "../repositories/delivery.repository.js";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TRACK_HISTORY_LIMIT = 20;

export interface TrackingSnapshot {
  shipment: ShipmentRow;
  courier: CourierRow | null;
  latestLocation: LocationPingRow | null;
  locationHistory: LocationPingRow[];
}

export interface RecordedPingResult {
  ping: LocationPingRow;
  activeShipments: Array<{ id: string; trackingNumber: string }>;
}

export class DeliveryService {
  constructor(private readonly repo: DeliveryRepository) {}

  createCourier(input: {
    name: string;
  }): Promise<Result<CourierRow, DomainError>> {
    return this.repo.createCourier({ name: input.name.trim() });
  }

  listCouriers(): Promise<Result<CourierRow[], DomainError>> {
    return this.repo.listCouriers();
  }

  createShipment(input: {
    pickupAddress: string;
    dropoffAddress: string;
  }): Promise<Result<ShipmentRow, DomainError>> {
    return this.repo.createShipment({
      trackingNumber: generateTrackingNumber(),
      pickupAddress: input.pickupAddress.trim(),
      dropoffAddress: input.dropoffAddress.trim(),
    });
  }

  listShipments(): Promise<Result<ShipmentRow[], DomainError>> {
    return this.repo.listShipments();
  }

  async getShipment(
    idOrTracking: string,
  ): Promise<Result<ShipmentRow, DomainError>> {
    const found = await this.findShipmentByIdentifier(idOrTracking);
    if (!found.ok) return found;
    if (!found.value) {
      return err(notFoundError(`Shipment '${idOrTracking}' not found`));
    }
    return ok(found.value);
  }

  async assignCourier(input: {
    shipmentId: string;
    courierId: string;
  }): Promise<Result<ShipmentRow, DomainError>> {
    const [shipmentResult, courierResult, activeResult] = await Promise.all([
      this.repo.findShipmentById(input.shipmentId),
      this.repo.findCourierById(input.courierId),
      this.repo.findActiveShipmentsByCourierId(input.courierId),
    ]);

    if (!shipmentResult.ok) return shipmentResult;
    const shipment = shipmentResult.value;
    if (!shipment) {
      return err(notFoundError(`Shipment '${input.shipmentId}' not found`));
    }

    if (
      isShipmentStatus(shipment.status) &&
      isTerminalStatus(shipment.status)
    ) {
      return err(
        conflictError(
          `Cannot assign a courier to shipment in terminal status '${shipment.status}'`,
        ),
      );
    }

    if (!courierResult.ok) return courierResult;
    if (!courierResult.value) {
      return err(notFoundError(`Courier '${input.courierId}' not found`));
    }

    if (!activeResult.ok) return activeResult;
    const conflicting = activeResult.value.find((s) => s.id !== shipment.id);
    if (conflicting) {
      return err(
        conflictError(
          `Courier '${input.courierId}' already has an active shipment ('${conflicting.id}')`,
          { activeShipmentId: conflicting.id },
        ),
      );
    }

    return this.repo.assignCourierToShipment({
      shipmentId: shipment.id,
      courierId: input.courierId,
      assignedAt: new Date(),
    });
  }

  async updateShipmentStatus(input: {
    shipmentId: string;
    status: ShipmentStatus;
  }): Promise<Result<ShipmentRow, DomainError>> {
    const shipmentResult = await this.repo.findShipmentById(input.shipmentId);
    if (!shipmentResult.ok) return shipmentResult;
    const shipment = shipmentResult.value;
    if (!shipment) {
      return err(notFoundError(`Shipment '${input.shipmentId}' not found`));
    }

    if (!isShipmentStatus(shipment.status)) {
      return err(
        conflictError(`Unknown current shipment status '${shipment.status}'`),
      );
    }

    const transition = validateTransition(shipment.status, input.status);
    if (!transition.ok) return transition;

    if (input.status !== "failed" && !shipment.courierId) {
      return err(
        conflictError(
          `Shipment '${shipment.id}' must have an assigned courier before transitioning to '${input.status}'`,
        ),
      );
    }

    const now = new Date();
    return this.repo.updateShipmentStatus({
      shipmentId: shipment.id,
      status: input.status,
      updatedAt: now,
      completedAt: isTerminalStatus(input.status) ? now : null,
    });
  }

  async recordLocationPing(input: {
    courierId: string;
    latitude: number;
    longitude: number;
    recordedAt?: Date;
  }): Promise<Result<RecordedPingResult, DomainError>> {
    const [pingResult, activeResult] = await Promise.all([
      this.repo.createLocationPing(input),
      this.repo.findActiveShipmentsByCourierId(input.courierId),
    ]);

    if (!pingResult.ok) return pingResult;
    if (!activeResult.ok) return activeResult;

    return ok({
      ping: pingResult.value,
      activeShipments: activeResult.value.map((shipment) => ({
        id: shipment.id,
        trackingNumber: shipment.trackingNumber,
      })),
    });
  }

  async trackShipment(
    idOrTracking: string,
  ): Promise<Result<TrackingSnapshot, DomainError>> {
    const joinedResult =
      await this.findShipmentWithCourierByIdentifier(idOrTracking);
    if (!joinedResult.ok) return joinedResult;
    if (!joinedResult.value) {
      return err(notFoundError(`Shipment '${idOrTracking}' not found`));
    }

    const { shipment, courier } = joinedResult.value;

    if (!shipment.courierId) {
      return ok({
        shipment,
        courier: null,
        latestLocation: null,
        locationHistory: [],
      });
    }

    const pingsResult = await this.repo.listRecentLocationPings(
      shipment.courierId,
      {
        since: shipment.assignedAt,
        until: shipment.completedAt,
        limit: TRACK_HISTORY_LIMIT,
      },
    );

    if (!pingsResult.ok) return pingsResult;

    const history = pingsResult.value;
    return ok({
      shipment,
      courier,
      latestLocation: history[0] ?? null,
      locationHistory: history,
    });
  }

  private findShipmentByIdentifier(
    idOrTracking: string,
  ): Promise<Result<ShipmentRow | undefined, DomainError>> {
    if (UUID_REGEX.test(idOrTracking)) {
      return this.repo.findShipmentById(idOrTracking);
    }
    return this.repo.findShipmentByTrackingNumber(idOrTracking.toUpperCase());
  }

  private findShipmentWithCourierByIdentifier(
    idOrTracking: string,
  ): Promise<Result<ShipmentWithCourier | undefined, DomainError>> {
    if (UUID_REGEX.test(idOrTracking)) {
      return this.repo.findShipmentWithCourierById(idOrTracking);
    }
    return this.repo.findShipmentWithCourierByTrackingNumber(
      idOrTracking.toUpperCase(),
    );
  }
}
