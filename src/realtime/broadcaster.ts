import type { Server as HttpServer } from "node:http";
import { Server as SocketIOServer } from "socket.io";
import { z } from "zod";
import type { ShipmentStatus } from "../domain/state-machine.js";

export interface LocationUpdateEvent {
  shipmentId: string;
  courierId: string;
  latitude: number;
  longitude: number;
  recordedAt: string;
}

export interface StatusUpdateEvent {
  shipmentId: string;
  status: ShipmentStatus;
  updatedAt: string;
  completedAt: string | null;
}

export interface CourierAssignedEvent {
  shipmentId: string;
  courierId: string;
  assignedAt: string;
}

export type SubscribeAck =
  { ok: true; room: string } | { ok: false; error: string };

export interface ServerToClientEvents {
  "shipment:location": (payload: LocationUpdateEvent) => void;
  "shipment:status": (payload: StatusUpdateEvent) => void;
  "shipment:assigned": (payload: CourierAssignedEvent) => void;
}

export interface ClientToServerEvents {
  "shipment:subscribe": (
    shipmentId: string,
    ack?: (response: SubscribeAck) => void,
  ) => void;
  "shipment:unsubscribe": (
    shipmentId: string,
    ack?: (response: SubscribeAck) => void,
  ) => void;
}

export interface RealtimeBroadcaster {
  emitLocationUpdate(event: LocationUpdateEvent): void;
  emitStatusUpdate(event: StatusUpdateEvent): void;
  emitCourierAssigned(event: CourierAssignedEvent): void;
  close(): Promise<void>;
}

const shipmentIdSchema = z.uuid("shipmentId must be a valid UUID");

export function shipmentRoom(shipmentId: string): string {
  return `shipment:${shipmentId}`;
}

export function createSocketRealtime(
  httpServer: HttpServer,
): RealtimeBroadcaster {
  const io = new SocketIOServer<ClientToServerEvents, ServerToClientEvents>(
    httpServer,
    {
      cors: {
        origin: "*",
        methods: ["GET", "POST"],
      },
    },
  );

  io.on("connection", (socket) => {
    socket.on("shipment:subscribe", (shipmentId, ack) => {
      const parsed = shipmentIdSchema.safeParse(shipmentId);
      if (!parsed.success) {
        ack?.({ ok: false, error: "Invalid shipment ID" });
        return;
      }

      const room = shipmentRoom(parsed.data);
      void socket.join(room);
      ack?.({ ok: true, room });
    });

    socket.on("shipment:unsubscribe", (shipmentId, ack) => {
      const parsed = shipmentIdSchema.safeParse(shipmentId);
      if (!parsed.success) {
        ack?.({ ok: false, error: "Invalid shipment ID" });
        return;
      }

      const room = shipmentRoom(parsed.data);
      void socket.leave(room);
      ack?.({ ok: true, room });
    });
  });

  return {
    emitLocationUpdate(event: LocationUpdateEvent): void {
      io.to(shipmentRoom(event.shipmentId)).emit("shipment:location", event);
    },
    emitStatusUpdate(event: StatusUpdateEvent): void {
      io.to(shipmentRoom(event.shipmentId)).emit("shipment:status", event);
    },
    emitCourierAssigned(event: CourierAssignedEvent): void {
      io.to(shipmentRoom(event.shipmentId)).emit("shipment:assigned", event);
    },
    close(): Promise<void> {
      io.disconnectSockets(true);
      io.removeAllListeners();
      if (!httpServer.listening) {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        io.close(() => resolve());
      });
    },
  };
}
