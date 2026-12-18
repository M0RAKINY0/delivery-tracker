import { conflictError, type DomainError } from "./errors.js";
import { err, ok, type Result } from "./result.js";

export const SHIPMENT_STATUSES = [
  "created",
  "picked_up",
  "in_transit",
  "delivered",
  "failed",
] as const;

export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export const ACTIVE_SHIPMENT_STATUSES: readonly ShipmentStatus[] = [
  "created",
  "picked_up",
  "in_transit",
];

export const TERMINAL_SHIPMENT_STATUSES: readonly ShipmentStatus[] = [
  "delivered",
  "failed",
];

export const TRANSITIONS: Readonly<
  Record<ShipmentStatus, readonly ShipmentStatus[]>
> = {
  created: ["picked_up", "failed"],
  picked_up: ["in_transit", "failed"],
  in_transit: ["delivered", "failed"],
  delivered: [],
  failed: [],
};

export function isShipmentStatus(value: string): value is ShipmentStatus {
  return (SHIPMENT_STATUSES as readonly string[]).includes(value);
}

export function isTerminalStatus(status: ShipmentStatus): boolean {
  return TERMINAL_SHIPMENT_STATUSES.includes(status);
}

export function canTransition(
  from: ShipmentStatus,
  to: ShipmentStatus,
): boolean {
  return TRANSITIONS[from].includes(to);
}

export function validateTransition(
  from: ShipmentStatus,
  to: ShipmentStatus,
): Result<ShipmentStatus, DomainError> {
  if (!canTransition(from, to)) {
    return err(
      conflictError(
        `Invalid shipment status transition from '${from}' to '${to}'`,
        { from, to, allowed: TRANSITIONS[from] },
      ),
    );
  }
  return ok(to);
}
