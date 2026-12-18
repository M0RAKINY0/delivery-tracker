/* global L, io */

const STATUS_ORDER = ["created", "picked_up", "in_transit", "delivered"];

const DEMO_ROUTE = [
  [6.4549, 3.4246],
  [6.4512, 3.4315],
  [6.4478, 3.4402],
  [6.4445, 3.4495],
  [6.4418, 3.4581],
  [6.4396, 3.4673],
  [6.4372, 3.4754],
];

const socketBadge = document.getElementById("socket-badge");
const trackForm = document.getElementById("track-form");
const shipmentInput = document.getElementById("shipment-input");
const metaTracking = document.getElementById("meta-tracking");
const metaStatus = document.getElementById("meta-status");
const metaCourier = document.getElementById("meta-courier");
const metaCache = document.getElementById("meta-cache");
const statusSteps = document.querySelectorAll("#status-steps li");
const simulateBtn = document.getElementById("simulate-btn");
const burstBtn = document.getElementById("burst-btn");
const eventLog = document.getElementById("event-log");

const map = L.map("map").setView([6.4478, 3.4495], 13);
L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: "&copy; OpenStreetMap contributors",
}).addTo(map);

let marker = null;
let polyline = null;
let routePoints = [];
let activeShipmentId = null;
let activeCourierId = null;

const socket = io();

function appendLog(message, level = "info") {
  const item = document.createElement("li");
  if (level !== "info") {
    item.classList.add(level);
  }
  const timestamp = new Date().toLocaleTimeString();
  item.textContent = `[${timestamp}] ${message}`;
  eventLog.prepend(item);
}

function updateStatusPipeline(status) {
  metaStatus.textContent = status;
  const activeIdx = STATUS_ORDER.indexOf(status);

  for (const el of statusSteps) {
    const step = el.dataset.step;
    const stepIdx = STATUS_ORDER.indexOf(step);
    el.classList.remove("active", "done");

    if (status === "failed") {
      continue;
    }
    if (stepIdx < activeIdx) {
      el.classList.add("done");
    } else if (stepIdx === activeIdx) {
      el.classList.add("active");
    }
  }
}

function renderMapPoints(points) {
  routePoints = points;
  if (polyline) {
    map.removeLayer(polyline);
    polyline = null;
  }

  if (routePoints.length === 0) {
    return;
  }

  polyline = L.polyline(routePoints, { color: "#38bdf8", weight: 4 }).addTo(
    map,
  );
  const latest = routePoints[routePoints.length - 1];

  if (!marker) {
    marker = L.marker(latest).addTo(map);
  } else {
    marker.setLatLng(latest);
  }

  map.panTo(latest);
}

function appendMapPoint(lat, lng) {
  const next = [lat, lng];
  renderMapPoints([...routePoints, next]);
}

function jsonRequest(url, options) {
  return fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...options,
  }).then(
    async (response) => {
      const data = await response.json().then(
        (parsed) => parsed,
        () => null,
      );
      return {
        ok: response.ok,
        status: response.status,
        headers: response.headers,
        data,
      };
    },
    (error) => ({
      ok: false,
      status: 0,
      headers: new Headers(),
      data: { error: { message: String(error) } },
    }),
  );
}

function subscribeToShipment(shipmentId) {
  if (activeShipmentId && activeShipmentId !== shipmentId) {
    socket.emit("shipment:unsubscribe", activeShipmentId);
  }
  activeShipmentId = shipmentId;
  socket.emit("shipment:subscribe", shipmentId, (ack) => {
    if (ack?.ok) {
      appendLog(`Joined Socket.io room ${ack.room}`);
    } else {
      appendLog(`Subscribe failed: ${ack?.error ?? "unknown"}`, "error");
    }
  });
}

async function loadShipment(identifier) {
  const res = await jsonRequest(
    `/shipments/${encodeURIComponent(identifier)}/track`,
  );
  if (!res.ok || !res.data) {
    appendLog(
      `Track failed (${res.status}): ${res.data?.error?.message ?? "not found"}`,
      "error",
    );
    return;
  }

  const { shipment, courier, locationHistory } = res.data;
  metaTracking.textContent = shipment.trackingNumber;
  metaCourier.textContent = courier ? courier.name : "Unassigned";
  metaCache.textContent = res.headers.get("x-cache") ?? "N/A";
  updateStatusPipeline(shipment.status);

  activeCourierId = courier ? courier.id : null;
  burstBtn.disabled = !activeCourierId;

  const chronological = [...locationHistory]
    .reverse()
    .map((ping) => [ping.latitude, ping.longitude]);
  renderMapPoints(chronological);

  subscribeToShipment(shipment.id);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function simulateDelivery() {
  simulateBtn.disabled = true;
  appendLog("Starting demo delivery simulation...");

  const courierRes = await jsonRequest("/couriers", {
    method: "POST",
    body: JSON.stringify({
      name: `Courier-${Math.floor(Math.random() * 900 + 100)}`,
    }),
  });
  if (!courierRes.ok) {
    appendLog("Failed to create courier", "error");
    simulateBtn.disabled = false;
    return;
  }

  const shipmentRes = await jsonRequest("/shipments", {
    method: "POST",
    body: JSON.stringify({
      pickupAddress: "Marina Hub, Lagos",
      dropoffAddress: "Admiralty Way, Lekki",
    }),
  });
  if (!shipmentRes.ok) {
    appendLog("Failed to create shipment", "error");
    simulateBtn.disabled = false;
    return;
  }

  const courierId = courierRes.data.id;
  const shipment = shipmentRes.data;
  shipmentInput.value = shipment.trackingNumber;
  await loadShipment(shipment.trackingNumber);

  await jsonRequest(`/shipments/${shipment.id}/assign`, {
    method: "POST",
    body: JSON.stringify({ courierId }),
  });
  activeCourierId = courierId;
  metaCourier.textContent = courierRes.data.name;
  burstBtn.disabled = false;

  await sleep(600);
  await jsonRequest(`/shipments/${shipment.id}/status`, {
    method: "POST",
    body: JSON.stringify({ status: "picked_up" }),
  });

  await sleep(600);
  await jsonRequest(`/shipments/${shipment.id}/status`, {
    method: "POST",
    body: JSON.stringify({ status: "in_transit" }),
  });

  for (const [latitude, longitude] of DEMO_ROUTE) {
    await sleep(900);
    const pingRes = await jsonRequest(`/couriers/${courierId}/location`, {
      method: "POST",
      body: JSON.stringify({ latitude, longitude }),
    });
    if (pingRes.status === 429) {
      appendLog("Rate limited (429) while simulating!", "warn");
      break;
    }
  }

  await sleep(600);
  await jsonRequest(`/shipments/${shipment.id}/status`, {
    method: "POST",
    body: JSON.stringify({ status: "delivered" }),
  });

  simulateBtn.disabled = false;
}

async function burstPings() {
  if (!activeCourierId) return;
  burstBtn.disabled = true;
  appendLog("Firing 12 rapid pings to test Redis token bucket...");

  const requests = Array.from({ length: 12 }, (_, idx) =>
    jsonRequest(`/couriers/${activeCourierId}/location`, {
      method: "POST",
      body: JSON.stringify({
        latitude: 6.44 + idx * 0.0002,
        longitude: 3.45 + idx * 0.0002,
      }),
    }),
  );

  const responses = await Promise.all(requests);
  const okCount = responses.filter((r) => r.status === 201).length;
  const limitedCount = responses.filter((r) => r.status === 429).length;
  appendLog(
    `Burst result: ${okCount} accepted (201), ${limitedCount} rate-limited (429)`,
    limitedCount > 0 ? "warn" : "info",
  );
  burstBtn.disabled = false;
}

socket.on("connect", () => {
  socketBadge.textContent = "Connected";
  socketBadge.className = "badge badge-ok";
  if (activeShipmentId) {
    subscribeToShipment(activeShipmentId);
  }
});

socket.on("disconnect", () => {
  socketBadge.textContent = "Disconnected";
  socketBadge.className = "badge badge-muted";
});

socket.on("shipment:assigned", (event) => {
  appendLog(`Courier assigned (${event.courierId.slice(0, 8)}...)`);
});

socket.on("shipment:status", (event) => {
  updateStatusPipeline(event.status);
  appendLog(`Status updated -> ${event.status}`);
});

socket.on("shipment:location", (event) => {
  appendMapPoint(event.latitude, event.longitude);
  appendLog(
    `Live ping (${event.latitude.toFixed(4)}, ${event.longitude.toFixed(4)})`,
  );
});

trackForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const value = shipmentInput.value.trim();
  if (value) {
    void loadShipment(value);
  }
});

simulateBtn.addEventListener("click", () => {
  void simulateDelivery();
});

burstBtn.addEventListener("click", () => {
  void burstPings();
});
