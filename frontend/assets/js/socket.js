/**
 * @file frontend/assets/js/socket.js
 * @desc Client WebSocket temps réel — Sangué (Incubateur Connecté & IHM Nextion NX3224T024).
 * - Connexion / reconnexion automatique (backoff exponentiel)
 * - Émission de commandes bidirectionnelles Web <-> Nextion
 * - Réception normalisée des événements : telemetry, alert, sync, export_ready
 */

var WS_URL = (function resolveWsUrl() {
  if (typeof window !== "undefined" && window.WS_URL) {
    return window.WS_URL;
  }
  if (typeof window !== "undefined" && window.location && window.location.host) {
    var protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    return protocol + "//" + window.location.host;
  }
  return "ws://localhost:3000";
})();

var wsInstance = null;
var wsReconnectTimer = null;
var wsReconnectAttempts = 0;
var wsReconnectDelay = 1000;
var wsShouldReconnect = true;

function setWsStatus(connected) {
  var el = document.getElementById("wsStatus");
  if (!el) return;
  if (connected) {
    el.textContent = "● Connecté";
    el.className = "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-[#0d1117] text-emerald-400 border border-[#10b981]/40";
  } else {
    el.textContent = "○ Reconnexion…";
    el.className = "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-[#0d1117] text-amber-400 border border-[#f59e0b]/40";
  }
}

function logSyncEvent(level, message) {
  var safeLevel = ["debug", "info", "warn", "error"].indexOf(level) !== -1 ? level : "info";
  var consoleFn = safeLevel === "error" ? console.error : safeLevel === "warn" ? console.warn : console.log;
  try { consoleFn("[sangué][ws:" + safeLevel + "]", message); } catch (e) { /* console indisponible */ }
  var logEl = document.getElementById("syncLog");
  if (logEl) {
    var line = document.createElement("div");
    line.className = "flex gap-2 text-[11px] font-mono";
    var time = new Date().toLocaleTimeString("fr-FR", { hour12: false });
    line.innerHTML =
      '<span class="text-gray-500">' + time + "</span> " +
      '<span class="text-' + (safeLevel === "error" ? "red" : safeLevel === "warn" ? "amber" : "emerald") + '-400">' + safeLevel.toUpperCase() + "</span> " +
      '<span class="text-gray-300">' + String(message).replace(/</g, "&lt;") + "</span>";
    logEl.appendChild(line);
    while (logEl.children.length > 50) {
      logEl.removeChild(logEl.firstChild);
    }
  }
}

function scheduleReconnect() {
  if (wsReconnectTimer) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  if (!wsShouldReconnect) return;
  if (wsReconnectAttempts >= 10) {
    logSyncEvent("error", "WebSocket : trop de tentatives de reconnexion, abandon.");
    return;
  }
  var delay = Math.min(wsReconnectDelay, 8000);
  wsReconnectAttempts += 1;
  wsReconnectTimer = setTimeout(function () {
    initWebSocket();
  }, delay);
  wsReconnectDelay = Math.min(wsReconnectDelay * 2, 8000);
}

function initWebSocket(url) {
  var socketUrl = url || WS_URL;
  wsShouldReconnect = true;
  try {
    var ws = new WebSocket(socketUrl);
    var activeSocket = ws;
    wsInstance = ws;
    ws.onopen = function () {
      if (activeSocket !== ws) return;
      wsReconnectAttempts = 0;
      wsReconnectDelay = 1000;
      setWsStatus(true);
      logSyncEvent("info", "WebSocket connecté à " + socketUrl);
      if (typeof handleSyncEvent === "function") {
        handleSyncEvent({ type: "sync", message: "websocket_open", connected: true });
      }
    };
    ws.onmessage = function (event) {
      if (activeSocket !== ws) return;
      handleWsRawMessage(event && event.data);
    };
    ws.onclose = function () {
      if (activeSocket !== ws) return;
      setWsStatus(false);
      scheduleReconnect();
    };
    ws.onerror = function () {
      if (activeSocket !== ws) return;
      logSyncEvent("error", "Erreur WebSocket (tentative de reconnexion planifiée)");
    };
  } catch (err) {
    console.error("[sangué][ws] échec instanciation WebSocket", err);
    logSyncEvent("error", "Échec instanciation WebSocket : " + (err && err.message ? err.message : "inconnu"));
    scheduleReconnect();
  }
}

function reconnectWebSocket() {
  if (wsInstance) {
    try { wsInstance.close(); } catch (e) { /* noop */ }
  }
  initWebSocket();
}

function sendWsMessage(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    logSyncEvent("warn", "sendWsMessage : payload invalide, ignoré");
    return false;
  }
  var data;
  try { data = JSON.stringify(payload); } catch (e) {
    logSyncEvent("error", "sendWsMessage : payload non-serialisable, ignoré");
    return false;
  }
  if (wsInstance && (wsInstance.readyState === 1 || wsInstance.readyState === 2)) {
    try { wsInstance.send(data); return true; } catch (e) { logSyncEvent("error", "sendWsMessage : envoi impossible"); return false; }
  }
  logSyncEvent("warn", "sendWsMessage : socket non connecté, message mis en attente de reconnexion");
  return false;
}

function handleWsRawMessage(raw) {
  var data = null;
  try {
    data = typeof raw === "string" ? JSON.parse(raw) : (raw ? JSON.parse(JSON.stringify(raw)) : null);
  } catch (e) {
    logSyncEvent("error", "Message WebSocket non-JSON, ignoré");
    return null;
  }
  if (!data) { logSyncEvent("warn", "Message WebSocket vide, ignoré"); return null; }

  var type = data.type || data.event || (data.payload && (data.payload.type || data.payload.event)) || "sync";

  if (type === "telemetry") {
    if (typeof handleTelemetryEvent === "function") return handleTelemetryEvent(data);
    logSyncEvent("info", "Événement telemetry reçu (aucun handler UI attaché)");
    return data;
  }
  if (type === "alert") {
    if (typeof handleAlertEvent === "function") return handleAlertEvent(data);
    logSyncEvent("alert", "Alerte reçue : " + JSON.stringify(data).slice(0, 200));
    return data;
  }
  if (type === "export_ready") {
    if (typeof handleExportReadyEvent === "function") return handleExportReadyEvent(data);
    logSyncEvent("info", "Événement export_ready reçu");
    return data;
  }
  if (type === "device_status") {
    if (typeof handleDeviceStatusEvent === "function") return handleDeviceStatusEvent(data);
    logSyncEvent("info", "État appareil (device_status) reçu : " + type);
    return data;
  }

  if (typeof handleSyncEvent === "function") return handleSyncEvent(data);
  logSyncEvent("info", "Événement temps réel reçu : " + type);

  if (type === "ai_advice") {
    var advicePayload = data.payload || data.advice || data;
    if (typeof handleAiAdviceEvent === "function") return handleAiAdviceEvent(advicePayload);
    logSyncEvent("info", "Événement ai_advice reçu");
    return data;
  }

  return data;
}

window.addEventListener("beforeunload", function () {
  wsShouldReconnect = false;
  if (wsInstance) { try { wsInstance.close(); } catch (e) { /* noop */ } }
});
