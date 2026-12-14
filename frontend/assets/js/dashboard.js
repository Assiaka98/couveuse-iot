/**
 * @file frontend/assets/js/dashboard.js
 * @desc Supervision temps réel — Sangué (Incubateur Connecté & IHM Nextion NX3224T024).
 * - État machineState alimenté par les événements WS (telemetry / alert / sync / export_ready)
 * - Synchronisation du graphique Chart.js et du panneau IHM
 * - Notifications, scénarios, mode hors-ligne / tampon SPIFFS
 */

var machineState = {
  phase: "eclosion",
  status: "en_marche",
  batchId: "",
  day: "",
  deviceId: "SIM-01",
  temperatureC: null,
  humidityPct: null,
  targetTempC: null,
  targetHumidityPct: null,
  doorOpen: false,
  waterLevelLow: false,
  heaterOn: false,
  humidifierOn: false,
  fanOn: false,
  turnerActive: false,
  offlineMode: false,
  updatedAt: null,
  species: "Poule (21j)",
  eggs: 12,
  dayIndex: 1,
  turnover: { active: false, endsAt: null, positionDeg: 0 },
};

var SPECIES_CONFIG = {
  "Poule (21j)": { key: "Poule (21j)", days: 21, temperatureC: 37.5, humidityPct: 55, eggs: 12, mirage1Day: 7, mirage2Day: 14, stopTurnDay: 18 },
  "Caille (17j)": { key: "Caille (17j)", days: 17, temperatureC: 38.2, humidityPct: 50, eggs: 8, mirage1Day: 7, mirage2Day: 14, stopTurnDay: 15 },
  "Pintade (28j)": { key: "Pintade (28j)", days: 28, temperatureC: 37.8, humidityPct: 58, eggs: 6, mirage1Day: 14, mirage2Day: 21, stopTurnDay: 24 },
};

var turnoverTimer = null;
var TURNOVER_DURATION_MS = 45 * 60 * 1000;

function updateMachineStateBadge() {
  var badge = document.getElementById("machineStateBadge");
  if (!badge) return;
  var label = machineState.phase || "inconnu";
  if (machineState.offlineMode) label = "hors-ligne · " + label;
  badge.textContent = label;
  badge.className = "px-2.5 py-1 rounded-full text-xs font-semibold bg-[#0d1117] text-sky-400 border border-[#38bdf8]/40";
}

function updateOfflineBadge() {
  var el = document.getElementById("offlineStatus");
  if (!el) return;
  if (machineState.offlineMode) {
    el.textContent = "Mode hors-ligne";
    el.className = "px-2.5 py-1 rounded-full text-xs font-semibold bg-[#0d1117] text-amber-400 border border-[#f59e0b]/40";
  } else {
    el.textContent = "Mode normal";
    el.className = "px-2.5 py-1 rounded-full text-xs font-semibold bg-[#0d1117] text-emerald-400 border border-[#10b981]/40";
  }
}

// ---------------------------------------------------------------------------
// État matériel ESP32 (heartbeat) — distinct du lien WebSocket navigateur
// ---------------------------------------------------------------------------

var espState = {
  deviceId: "ESP32-SANGUE-01",
  online: false,
  lastTelemetryAt: null,
  lastTelemetryAtMs: null, // Date.parse(lastTelemetryAt) pour le calcul d'ancienneté local
  ageMs: null,
  transition: null,
};

var espLocalTimer = null;
const ESP_OFFLINE_TIMEOUT_MS = 25000; // doit coïncider avec DEVICE_OFFLINE_TIMEOUT_MS côté serveur

function formatEspAgeLabel(ms) {
  if (!Number.isFinite(ms)) return "";
  var seconds = Math.floor(Math.max(0, ms) / 1000);
  if (seconds < 60) {
    return "dernière trame il y a " + seconds + " s";
  }
  var d = new Date(ms);
  return "dernière trame " + d.toLocaleTimeString("fr-FR", { hour12: false });
}

function updateEspBadge() {
  var el = document.getElementById("espStatus");
  if (!el) return;
  var now = Date.now();
  if (espState.online === true) {
    var ageLabel = espState.lastTelemetryAtMs != null ? " · " + formatEspAgeLabel(now - espState.lastTelemetryAtMs) : "";
    el.textContent = "● ESP32 en ligne" + ageLabel;
    el.className = "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-[#0d1117] text-emerald-400 border border-[#10b981]/40";
  } else {
    var ageLabel = espState.lastTelemetryAtMs != null ? " · " + formatEspAgeLabel(now - espState.lastTelemetryAtMs) : "";
    el.textContent = "○ ESP32 hors-ligne" + ageLabel;
    el.className = "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-[#0d1117] text-rose-400 border border-[#f43f5e]/40";
  }
}

/**
 * Met à jour l'état matériel de l'ESP32.
 * Une ligne de journal n'est ajoutée que sur une véritable transition d'état
 * (en ligne <-> hors-ligne), jamais à chaque trame de télémétrie.
 */
function setEspOnline(online, transition, lastTelemetryAt) {
  var previous = espState.online;
  espState.online = online === true;
  espState.transition = transition || null;
  if (lastTelemetryAt) {
    espState.lastTelemetryAt = lastTelemetryAt;
    var ms = Date.parse(lastTelemetryAt);
    espState.lastTelemetryAtMs = Number.isFinite(ms) ? ms : null;
  }
  if (previous !== espState.online) {
    if (espState.online) {
      logSyncEvent("info", "ESP32-SANGUE-01 en ligne");
    } else {
      var suffix = transition === "offline" ? " — aucune trame reçue depuis plus de 25 s" : "";
      logSyncEvent("warn", "ESP32-SANGUE-01 hors ligne" + suffix);
    }
  }
  updateEspBadge();
}

function handleDeviceStatusEvent(data) {
  if (!data || typeof data !== "object") return data;
  espState.deviceId = data.deviceId || espState.deviceId;
  espState.ageMs = Number.isFinite(data.ageMs) ? data.ageMs : null;
  setEspOnline(data.online === true, data.transition || null, data.lastTelemetryAt || null);
  return data;
}

async function fetchDeviceStatus() {
  try {
    var data = await apiFetch("/api/device/status");
    if (data) {
      espState.deviceId = data.deviceId || espState.deviceId;
      espState.ageMs = data.ageMs;
      setEspOnline(data.online === true, null, data.lastTelemetryAt || null);
    }
  } catch (e) {
    // Endpoint indisponible : le statut sera corrigé à l'ouverture WebSocket
  }
}

function startEspLocalWatchdog() {
  if (espLocalTimer) {
    clearInterval(espLocalTimer);
    espLocalTimer = null;
  }
  // Contrôle local toutes les secondes : bascule en hors-ligne même sans nouveau
  // message WebSocket si aucune trame n'est reçue depuis plus de 25 s.
  espLocalTimer = setInterval(function () {
    if (espState.online !== true) return;
    if (espState.lastTelemetryAtMs == null) return;
    if (Date.now() - espState.lastTelemetryAtMs > ESP_OFFLINE_TIMEOUT_MS) {
      setEspOnline(false, "offline", null);
    }
  }, 1000);
}

function stopEspLocalWatchdog() {
  if (espLocalTimer) {
    clearInterval(espLocalTimer);
    espLocalTimer = null;
  }
}

function updateKpiUI() {
  var tempEl = document.getElementById("kpiTempValue");
  var humEl = document.getElementById("kpiHumValue");
  var phaseEl = document.getElementById("kpiPhaseValue");
  var offlineEl = document.getElementById("kpiOfflineValue");
  var batchEl = document.getElementById("kpiBatch");
  var doorEl = document.getElementById("kpiDoor");
  var waterEl = document.getElementById("kpiWater");

  if (tempEl) tempEl.textContent = machineState.temperatureC == null ? "—" : Number(machineState.temperatureC).toFixed(1) + " °C";
  if (humEl) humEl.textContent = machineState.humidityPct == null ? "—" : Number(machineState.humidityPct).toFixed(1) + " %";
  if (phaseEl) phaseEl.textContent = machineState.phase || "—";
  if (batchEl) batchEl.textContent = machineState.batchId || "—";
  if (offlineEl) offlineEl.textContent = machineState.offlineMode ? "Mode hors-ligne" : "Mode normal";
  if (doorEl) doorEl.textContent = machineState.doorOpen ? "OUVERTE" : "fermée";
  if (waterEl) waterEl.textContent = machineState.waterLevelLow ? "BAS" : "OK";

  var tempTarget = document.getElementById("kpiTempTarget");
  var humTarget = document.getElementById("kpiHumTarget");
  if (tempTarget) tempTarget.textContent = machineState.targetTempC == null ? "—" : Number(machineState.targetTempC).toFixed(1);
  if (humTarget) humTarget.textContent = machineState.targetHumidityPct == null ? "—" : Number(machineState.targetHumidityPct).toFixed(1);
}

function updateNextionUI() {
  var batchEl = document.getElementById("nextionBatch");
  var phaseEl = document.getElementById("nextionPhase");
  var tempEl = document.getElementById("nextionTemp");
  var humEl = document.getElementById("nextionHum");
  var frame = document.getElementById("nextionFrame");

  if (batchEl) batchEl.textContent = "Lot : " + (machineState.batchId || "—");
  if (phaseEl) phaseEl.textContent = "Phase : " + (machineState.phase || "—");
  if (tempEl) tempEl.textContent = "Température : " + (machineState.temperatureC == null ? "—" : Number(machineState.temperatureC).toFixed(1)) + " °C";
  if (humEl) humEl.textContent = "Humidité : " + (machineState.humidityPct == null ? "—" : Number(machineState.humidityPct).toFixed(1)) + " %";
  if (frame) {
    frame.classList.toggle("touch-active", Boolean(machineState.offlineMode));
  }
  var off = document.getElementById("nextionOffline");
  if (off) off.textContent = "OFFLINE MODE: " + (machineState.offlineMode ? "OUI" : "NON");
}

function setOfflineMode(enabled, reason) {
  machineState.offlineMode = enabled === true;
  machineState.status = enabled ? "hors_ligne" : "en_marche";
  updateOfflineBadge();
  updateMachineStateBadge();
  updateKpiUI();
  updateNextionUI();
  if (enabled) {
    logSyncEvent("warn", "Mode hors-ligne / tampon SPIFFS activé" + (reason ? " — " + reason : ""));
  } else {
    logSyncEvent("info", "Mode hors-ligne / tampon SPIFFS désactivé");
  }
}

function applyMachineState(next) {
  if (!next || typeof next !== "object") return;
  if (next.phase) machineState.phase = next.phase;
  if (next.status) machineState.status = next.status;
  if (next.batchId) machineState.batchId = next.batchId;
  if (next.day) machineState.day = next.day;
  if (next.deviceId) machineState.deviceId = next.deviceId;
  if (next.temperatureC != null) machineState.temperatureC = Number(next.temperatureC);
  if (next.humidityPct != null) machineState.humidityPct = Number(next.humidityPct);
  if (next.targetTempC != null) machineState.targetTempC = Number(next.targetTempC);
  if (next.targetHumidityPct != null) machineState.targetHumidityPct = Number(next.targetHumidityPct);
  if (next.doorOpen != null) machineState.doorOpen = next.doorOpen === true;
  if (next.waterLevelLow != null) machineState.waterLevelLow = next.waterLevelLow === true;
  if (next.heaterOn != null) machineState.heaterOn = next.heaterOn === true;
  if (next.humidifierOn != null) machineState.humidifierOn = next.humidifierOn === true;
  if (next.fanOn != null) machineState.fanOn = next.fanOn === true;
  if (next.turnerActive != null) machineState.turnerActive = next.turnerActive === true;
  if (next.offlineMode != null) machineState.offlineMode = next.offlineMode === true;
  if (next.updatedAt) machineState.updatedAt = next.updatedAt;
}

function handleTelemetryEvent(data) {
  if (!data || typeof data !== "object") return data;
  var t = (data.telemetry && typeof data.telemetry === "object") ? data.telemetry : {};
  var a = (data.actuators && typeof data.actuators === "object") ? data.actuators : {};

  applyMachineState({
    phase: data.phase,
    status: data.offlineMode ? "hors_ligne" : "en_marche",
    batchId: data.batchId,
    day: data.day,
    deviceId: data.deviceId,
    temperatureC: t.temperatureC,
    humidityPct: t.humidityPct,
    targetTempC: t.targetTempC,
    targetHumidityPct: t.targetHumidityPct,
    doorOpen: t.doorOpen,
    waterLevelLow: t.waterLevelLow,
    heaterOn: a.heaterOn,
    humidifierOn: a.humidifierOn,
    fanOn: a.fanOn,
    turnerActive: a.turnerActive,
    offlineMode: data.offlineMode,
    updatedAt: data.timestamp,
  });

  machineState.updatedAt = data.timestamp || machineState.updatedAt;
  updateMachineStateBadge();
  updateOfflineBadge();
  updateKpiUI();
  updateNextionUI();

  if (typeof updateTelemetryChart === "function") {
    updateTelemetryChart({
      timestamp: data.timestamp,
      temperatureC: machineState.temperatureC,
      humidityPct: machineState.humidityPct,
    });
  }

  logSyncEvent("telemetry", "Télémétrie reçue — " + (machineState.temperatureC == null ? "?" : Number(machineState.temperatureC).toFixed(1)) + " °C / " + (machineState.humidityPct == null ? "?" : Number(machineState.humidityPct).toFixed(1)) + " %");
  return data;
}

function handleAlertEvent(data) {
  if (!data || typeof data !== "object") return data;
  var type = data.type || data.alertType || data.code || "info";
  var message = data.message || (data.details && data.details.message) || ("Alerte : " + type);
  var severity = data.severity || "warning";
  var list = document.getElementById("alertsList");
  if (list) {
    list.innerHTML = "";
    var li = document.createElement("li");
    li.className = "px-2 py-1.5 rounded bg-[#0d1117] border border-[#f59e0b]/30 text-amber-300";
    li.textContent = "[" + (data.timestamp ? new Date(data.timestamp).toLocaleTimeString("fr-FR", { hour12: false }) : "") + "] " + message;
    list.appendChild(li);
  }
  logSyncEvent("alert", "Alerte reçue : " + message);
  return data;
}

function handleSyncEvent(data) {
  if (data && data.type === "sync") {
    logSyncEvent("info", "Événement de synchronisation reçu");
  }
  if (data && data.machineState && typeof data.machineState === "object") {
    applyMachineState(data.machineState);
    updateMachineStateBadge();
    updateOfflineBadge();
    updateKpiUI();
    updateNextionUI();
  }
  return data;
}

function handleExportReadyEvent(data) {
  var fileName = data ? (data.fileName || (data.payload && (data.payload.fileName || data.payload.file))) : null;
  logSyncEvent("info", "Rapport Excel prêt — " + (fileName || "inconnu"));
  if (typeof showNotification === "function") showNotification("Rapport Excel prêt : " + (fileName || ""), "success");
  return data;
}

function sendCommand(actuator, value) {
  var payload = {
    type: "command",
    deviceId: machineState.deviceId || "SIM-01",
    actuator: actuator,
    value: value === true,
    timestamp: Date.now(),
    batchId: machineState.batchId || "",
    phase: machineState.phase || "",
    offlineMode: machineState.offlineMode === true,
  };
  var ok = false;
  if (typeof sendWsMessage === "function") ok = sendWsMessage(payload);
  if (actuator === "heaterOn") machineState.heaterOn = value === true;
  if (actuator === "humidifierOn") machineState.humidifierOn = value === true;
  if (actuator === "fanOn") machineState.fanOn = value === true;
  if (actuator === "turnerActive") machineState.turnerActive = value === true;
  logSyncEvent(ok ? "info" : "warn", "Commande envoyée : " + actuator + " = " + (value === true));
  return ok;
}

function runScenario(name) {
  if (name === "offline") {
    setOfflineMode(true, "Scénario manuel IHM");
  } else if (name === "online") {
    setOfflineMode(false, null);
  } else if (name === "retour") {
    sendCommand("turnerActive", true);
  }
  return name;
}

function getSpeciesConfig() {
  return SPECIES_CONFIG[machineState.species] || SPECIES_CONFIG["Poule (21j)"];
}

function renderSpeciesInfo() {
  var cfg = getSpeciesConfig();
  var el = document.getElementById("speciesInfo");
  if (!el) return;
  el.textContent = "Durée totale : " + cfg.days + " j · Jour " + machineState.dayIndex + "/" + cfg.days + " · Œufs : " + machineState.eggs;
}

function renderMilestones() {
  var cfg = getSpeciesConfig();
  var grid = document.getElementById("milestonesGrid");
  if (!grid) return;
  var milestones = [
    { key: "Mirage 1", day: cfg.mirage1Day, desc: "Pre-incubation" },
    { key: "Mirage 2", day: cfg.mirage2Day, desc: "Incubation" },
    { key: "Arret rotation", day: cfg.stopTurnDay, desc: "Tourniquet" },
    { key: "Eclosion", day: cfg.days, desc: "Eclosion" },
  ];
  var html = "";
  for (var i = 0; i < milestones.length; i++) {
    var m = milestones[i];
    var reached = machineState.dayIndex >= m.day;
    var isCurrent = !reached && machineState.phase === "Incubation" && machineState.dayIndex === m.day;
    var stateClass = reached
      ? "text-emerald-400 border-emerald-500/40 bg-emerald-500/5"
      : (isCurrent ? "text-amber-400 border-amber-500/40 bg-amber-500/5" : "text-gray-400 border-[#30363d] bg-[#0d1117]");
    html += '<div class="rounded-lg border p-2 ' + stateClass + '">';
    html += '<div class="text-[11px] font-bold uppercase tracking-wide">' + m.key + '</div>';
    html += '<div class="text-[10px] font-mono mt-1">' + (reached ? "Atteint · J+" + m.day : "J+" + m.day) + " · " + m.desc + "</div>";
    html += "</div>";
  }
  grid.innerHTML = html;
}

function updateCycleProgress() {
  var cfg = getSpeciesConfig();
  var total = cfg.days;
  var dayIndex = machineState.dayIndex || 1;
  var pct = Math.round((dayIndex / total) * 1000) / 10;
  var fill = document.getElementById("cycleProgressBar");
  if (fill) fill.style.width = Math.min(100, pct) + "%";
  var label = document.getElementById("cycleProgressLabel");
  if (label) label.textContent = "Jour " + dayIndex + " / " + total + " — " + pct + "%";
}

function setPhase(phase) {
  machineState.phase = phase;
  if (phase === "Eclosion") {
    machineState.turnover = { active: false, endsAt: null, positionDeg: 0 };
    stopTurnoverTimer();
    if (typeof sendWsMessage === "function") {
      sendWsMessage({
        type: "command",
        deviceId: machineState.deviceId || "SIM-01",
        actuator: "turnerActive",
        value: false,
        timestamp: Date.now(),
        batchId: machineState.batchId || "",
        phase: machineState.phase || "",
        offlineMode: machineState.offlineMode === true,
      });
    }
  }
  updateMachineStateBadge();
  updateOfflineBadge();
  updateKpiUI();
  updateNextionUI();
  renderMilestones();
  updateCycleProgress();
  logSyncEvent("info", "Phase changee : " + phase);
  return phase;
}

function startTurnoverTimer() {
  if (turnoverTimer) clearInterval(turnoverTimer);
  turnoverTimer = setInterval(function () { tickTurnover(); }, 1000);
}

function stopTurnoverTimer() {
  if (turnoverTimer) { clearInterval(turnoverTimer); turnoverTimer = null; }
}

function formatHMS(seconds) {
  var s = Math.max(0, Math.floor(Number(seconds) || 0));
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var sec = s % 60;
  return (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m + ":" + (sec < 10 ? "0" : "") + sec;
}

function updateTurnoverUI() {
  var el = document.getElementById("turnoverCountdown");
  var posEl = document.getElementById("turnoverPosition");
  if (!machineState.turnover || !machineState.turnover.active) {
    if (el) el.textContent = "--:--:--";
    if (posEl) posEl.textContent = "Position : 0°";
    return;
  }
  var remaining = Math.max(0, (machineState.turnover.endsAt || 0) - Date.now());
  if (el) el.textContent = formatHMS(Math.ceil(remaining / 1000));
  if (posEl) {
    var pos = machineState.phase === "Eclosion" ? 0 : machineState.turnover.positionDeg;
    posEl.textContent = "Position : " + (pos > 0 ? "+" + pos + "°" : pos + "°");
  }
}

function tickTurnover() {
  if (!machineState.turnover || !machineState.turnover.active) return;
  var remaining = (machineState.turnover.endsAt || 0) - Date.now();
  if (remaining <= 0) { stopTurnover(); return; }
  updateTurnoverUI();
}

function stopTurnover() {
  machineState.turnover = { active: false, endsAt: null, positionDeg: 0 };
  stopTurnoverTimer();
  updateTurnoverUI();
  if (typeof sendWsMessage === "function") {
    sendWsMessage({
      type: "command",
      deviceId: machineState.deviceId || "SIM-01",
      actuator: "turnerActive",
      value: false,
      timestamp: Date.now(),
      batchId: machineState.batchId || "",
      phase: machineState.phase || "",
      offlineMode: machineState.offlineMode === true,
    });
  }
}

function triggerTurnover() {
  if (machineState.phase === "Eclosion") {
    logSyncEvent("info", "Retournement impossible : phase Eclosion");
    return false;
  }
  machineState.turnover = { active: true, endsAt: Date.now() + TURNOVER_DURATION_MS, positionDeg: 45 };
  startTurnoverTimer();
  updateTurnoverUI();
  sendCommand("turnerActive", true);
  logSyncEvent("info", "Retournement declare : position +45°, compte a rebours lance");
  return true;
}

function selectSpecies(name) {
  var cfg = SPECIES_CONFIG[name];
  if (!cfg) return;
  machineState.species = name;
  machineState.eggs = cfg.eggs;
  machineState.dayIndex = 1;
  machineState.phase = "Incubation";
  machineState.targetTempC = cfg.temperatureC;
  machineState.targetHumidityPct = cfg.humidityPct;
  machineState.turnover = { active: false, endsAt: null, positionDeg: 0 };
  stopTurnoverTimer();
  renderSpeciesInfo();
  renderMilestones();
  updateCycleProgress();
  updateMachineStateBadge();
  updateOfflineBadge();
  updateKpiUI();
  updateNextionUI();
  logSyncEvent("info", "Espece selectionnee : " + name);
  return name;
}

function showNotification(message, type) {
  var container = document.getElementById("notifications");
  if (!container) return;
  var toast = document.createElement("div");
  toast.className = "fixed bottom-4 right-4 z-50 px-4 py-3 rounded-lg border text-sm shadow-xl max-w-sm";
  toast.className = type === "error"
    ? "bg-red-500/15 border-red-500/40 text-red-300"
    : "bg-emerald-500/10 border-emerald-500/40 text-emerald-300";
  toast.textContent = message;
  container.appendChild(toast);
  try { setTimeout(function () { toast.remove(); }, 6000); } catch (e) { /* noop */ }
}

function initDashboard() {
  if (typeof initChart === "function") initChart("telemetryChart");
  if (typeof initWebSocket === "function") initWebSocket();

  updateMachineStateBadge();
  updateOfflineBadge();
  updateEspBadge();
  updateKpiUI();
  updateNextionUI();
  setChartStatus("En attente de données…");

  var tempEl = document.getElementById("kpiTempValue");
  if (tempEl) tempEl.textContent = "—";
  var humEl = document.getElementById("kpiHumValue");
  if (humEl) humEl.textContent = "—";

  if (typeof fetchLastTelemetry === "function") {
    fetchLastTelemetry().then(function (last) {
      if (!last) return;
      applyMachineState({
        phase: last.phase,
        batchId: last.batchId,
        day: last.day,
        temperatureC: last.temperatureC,
        humidityPct: last.humidityPct,
        doorOpen: last.doorOpen,
        waterLevelLow: last.waterLevelLow,
        heaterOn: last.heaterOn,
        humidifierOn: last.humidifierOn,
        fanOn: last.fanOn,
        turnerActive: last.turnerActive,
        offlineMode: last.offlineMode,
      });
      updateMachineStateBadge();
      updateOfflineBadge();
      updateKpiUI();
      updateNextionUI();
      if (typeof updateTelemetryChart === "function" && last.temperatureC != null) {
        updateTelemetryChart({ timestamp: last.timestamp, temperatureC: last.temperatureC, humidityPct: last.humidityPct });
      }
    }).catch(function () { /* état initial statique */ });
  }

  fetchDeviceStatus().then(function () {
    startEspLocalWatchdog();
  });
}

if (document.readyState !== "loading") {
  initDashboard();
} else {
  document.addEventListener("DOMContentLoaded", initDashboard);
}

window.addEventListener("beforeunload", function () {
  stopEspLocalWatchdog();
});

function renderAiAdvice(advice) {
  if (!advice || typeof advice !== "object") return;
  var badge = document.getElementById("aiRiskBadge");
  var summaryEl = document.getElementById("aiSummary");
  var listEl = document.getElementById("aiRecommendations");
  var metaEl = document.getElementById("aiMeta");

  var risk = String(advice.riskLevel || "normal").toLowerCase();
  if (badge) {
    var badgeClass = risk === "critique"
      ? "px-2.5 py-0.5 rounded-full text-xs font-mono bg-rose-500/15 text-rose-300 border border-rose-500/40"
      : (risk === "vigilance"
          ? "px-2.5 py-0.5 rounded-full text-xs font-mono bg-amber-500/15 text-amber-300 border border-amber-500/40"
          : "px-2.5 py-0.5 rounded-full text-xs font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-500/40");
    badge.className = badgeClass;
    badge.textContent = risk.toUpperCase();
  }

  if (summaryEl) {
    summaryEl.textContent = advice.summary || "Diagnostic disponible.";
  }

  if (listEl) {
    var recs = Array.isArray(advice.recommendations) ? advice.recommendations : [];
    listEl.innerHTML = "";
    recs.forEach(function (rec) {
      var li = document.createElement("li");
      li.className = "px-2.5 py-2 rounded-lg bg-[#0d1117] border border-[#30363d] text-gray-200";
      var targets = "";
      if (rec.suggestedTargetTempC != null || rec.suggestedTargetHumidityPct != null) {
        targets = " · Cibles suggérées : " +
          (rec.suggestedTargetTempC != null ? rec.suggestedTargetTempC + " °C" : "—") +
          " / " +
          (rec.suggestedTargetHumidityPct != null ? rec.suggestedTargetHumidityPct + " %" : "—");
      }
      li.textContent = "[" + (rec.code || "CONSEIL") + "] " + (rec.message || "") + targets;
      listEl.appendChild(li);
    });
  }

  if (metaEl) {
    metaEl.textContent =
      "Modèle : " + (advice.model || "local") +
      " · Mode : " + (advice.fallbackUsed ? "Repli déterministe (" + (advice.fallbackReason || "local") + ")" : "LLM Ollama") +
      " · Sécurités critiques : locales ESP32";
  }
}

function handleAiAdviceEvent(advice) {
  machineState.aiAdvice = advice;
  renderAiAdvice(advice);
  logSyncEvent("info", "Diagnostic IA mis à jour (" + (advice && advice.riskLevel ? advice.riskLevel : "ok") + ")");
  return advice;
}

function requestAiAdvice() {
  var btn = document.getElementById("aiRefreshBtn");
  if (btn) btn.disabled = true;
  if (summaryEl = document.getElementById("aiSummary")) {
    summaryEl.textContent = "Analyse en cours via le conseiller IA...";
  }

  var speciesKey = String(machineState.species || "poule").split(" ")[0].toLowerCase();
  var body = {
    species: speciesKey,
  };
  if (machineState.batchId) body.batchId = machineState.batchId;
  if (machineState.deviceId) body.deviceId = machineState.deviceId;

  return fetch("/api/ai/advise", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
    .then(function (res) { return res.json(); })
    .then(function (json) {
      if (json && json.ok && json.advice) {
        handleAiAdviceEvent(json.advice);
      } else {
        logSyncEvent("warn", "Réponse IA incomplète");
      }
      return json;
    })
    .catch(function (err) {
      logSyncEvent("error", "Erreur appel /api/ai/advise : " + (err && err.message ? err.message : "réseau"));
    })
    .finally(function () {
      if (btn) btn.disabled = false;
    });
}
