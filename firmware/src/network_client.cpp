#include "network_client.h"
#include "config.h"
#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <SPIFFS.h>
#include <ArduinoJson.h>
#include <time.h>
#include <math.h>

static bool spiffsReady = false;
static bool ntpConfigured = false;
static unsigned long lastWifiAttemptMs = 0;

static void updateClockFields(IncubatorState& state) {
  struct tm timeinfo;
  if (state.wifiConnected && ntpConfigured && getLocalTime(&timeinfo, 20)) {
    state.timeSynced = true;
    strftime(state.timestampIso, sizeof(state.timestampIso), "%Y-%m-%dT%H:%M:%SZ", &timeinfo);
    strftime(state.dayStr, sizeof(state.dayStr), "%Y-%m-%d", &timeinfo);
  } else {
    state.timeSynced = false;
    if (state.timestampIso[0] == '\0') {
      snprintf(state.timestampIso, sizeof(state.timestampIso), "2026-11-29T00:00:00Z");
    }
    if (state.dayStr[0] == '\0') {
      snprintf(state.dayStr, sizeof(state.dayStr), "2026-11-29");
    }
  }
}

static inline bool isValidBackendTemp(float t) {
  return isfinite(t) && t >= 0.0f && t <= 50.0f;
}

static inline bool isValidBackendHum(float h) {
  return isfinite(h) && h >= 10.0f && h <= 95.0f;
}

static void buildTelemetryJson(const IncubatorState& state, String& outJson) {
  JsonDocument doc;

  doc["deviceId"] = state.deviceId;
  doc["batchId"] = state.batchId;
  doc["day"] = state.dayStr;
  doc["phase"] = (state.phase == IncubatorPhase::ECLOSION) ? "eclosion" : "incubation";
  doc["timestamp"] = state.timestampIso;

  JsonObject telemetry = doc["telemetry"].to<JsonObject>();

  float tempForApi = state.tempCurrent;
  if (!isValidBackendTemp(tempForApi) && isValidBackendTemp(state.tempSht31C)) {
    tempForApi = state.tempSht31C;
  }
  if (!isValidBackendTemp(tempForApi)) {
    tempForApi = isValidBackendTemp(state.tempTarget) ? state.tempTarget : 37.6f;
  }
  telemetry["temperatureC"] = tempForApi;

  if (isValidBackendTemp(state.tempSht31C)) {
    telemetry["tempSht31C"] = state.tempSht31C;
  }

  if (isfinite(state.tempNtc10kC) && state.tempNtc10kC >= 0.0f && state.tempNtc10kC <= 60.0f) {
    telemetry["tempDs18b20C"] = state.tempNtc10kC;
  }

  float humForApi = state.humCurrent;
  if (!isValidBackendHum(humForApi)) {
    humForApi = isValidBackendHum(state.humTarget) ? state.humTarget : 55.0f;
  }
  if (humForApi < 10.0f) humForApi = 10.0f;
  if (humForApi > 95.0f) humForApi = 95.0f;
  telemetry["humidityPct"] = humForApi;

  telemetry["targetTempC"] = state.tempTarget;
  telemetry["targetHumidityPct"] = state.humTarget;

  telemetry["doorOpen"] = state.doorOpen;
  telemetry["waterLevelLow"] = state.waterLevelLow;

  JsonObject actuators = doc["actuators"].to<JsonObject>();
  actuators["heaterOn"] = state.heaterOn;
  actuators["humidifierOn"] = state.humidifierOn;
  actuators["fanOn"] = state.fanOn;
  actuators["turnerActive"] = (state.phase == IncubatorPhase::INCUBATION) && (state.turnAngleDeg != 0);
  actuators["turnerAngleDeg"] = state.turnAngleDeg;
  actuators["nextTurnInSec"] = (state.phase == IncubatorPhase::INCUBATION) ? state.turnCountdownSec : 0;

  doc["offlineMode"] = state.offlineMode;

  serializeJson(doc, outJson);
}

static int postJsonPayloadWithStatus(const String& payload, int& outCode) {
  outCode = -1;
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("[HTTP] POST ignore : WiFi non connecte");
    return -1;
  }

  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  http.setTimeout(HTTP_REQUEST_TIMEOUT_MS);
  if (!http.begin(client, API_TELEMETRY_URL)) {
    Serial.println("[HTTP] Echec http.begin() sur URL télémétrie");
    return -1;
  }

  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Id", DEVICE_ID);
  http.addHeader("X-Device-Key", DEVICE_API_KEY);

  unsigned long startMs = millis();
  int httpCode = http.POST(payload);
  unsigned long elapsedMs = millis() - startMs;

  outCode = httpCode;
  Serial.printf("[HTTP] POST telemetry -> code %d (%lu ms, len=%u, rssi=%d dBm)\n",
                httpCode,
                elapsedMs,
                static_cast<unsigned int>(payload.length()),
                WiFi.RSSI());

  if (httpCode <= 0) {
    Serial.printf("[HTTP] Erreur transport : %s\n", http.errorToString(httpCode).c_str());
  } else if (httpCode >= 400) {
    String resp = http.getString();
    Serial.printf("[HTTP] Response body: %s\n", resp.c_str());
  }
  http.end();

  return httpCode;
}

static bool postJsonPayload(const String& payload) {
  int code = -1;
  postJsonPayloadWithStatus(payload, code);
  return (code >= 200 && code < 300);
}

static void appendSpiffsBuffer(const String& payload) {
  if (!spiffsReady) return;
  File f = SPIFFS.open(SPIFFS_BUFFER_PATH, FILE_APPEND);
  if (!f) return;
  f.println(payload);
  f.close();
}

static void flushSpiffsBuffer() {
  if (!spiffsReady || WiFi.status() != WL_CONNECTED) return;
  if (!SPIFFS.exists(SPIFFS_BUFFER_PATH)) return;

  File src = SPIFFS.open(SPIFFS_BUFFER_PATH, FILE_READ);
  if (!src) return;

  const char* tempPath = "/sangue_buffer_tmp.jsonl";
  File dst = SPIFFS.open(tempPath, FILE_WRITE);
  if (!dst) {
    src.close();
    return;
  }

  const int MAX_REPLAY_PER_CYCLE = 2;
  int replayed = 0;

  while (src.available()) {
    String line = src.readStringUntil('\n');
    line.trim();
    if (line.length() == 0) continue;

    if (replayed >= MAX_REPLAY_PER_CYCLE) {
      dst.println(line);
      continue;
    }

    // Garde rapide : ignorer les lignes manifestement corrompues / non-JSON
    if (!line.startsWith("{") || !line.endsWith("}")) {
      Serial.println("[SPIFFS] Ligne non-JSON abandonnee lors du replay");
      continue;
    }

    replayed++;
    int httpCode = -1;
    postJsonPayloadWithStatus(line, httpCode);

    if (httpCode >= 200 && httpCode < 300) {
      // Acceptée : supprimée du tampon
    } else if (httpCode == 400) {
      // Rejet permanent (payload obsolète / invalide) : abandonné pour stopper la boucle
      Serial.println("[SPIFFS] Trame 400 abandonnee lors du replay");
    } else {
      // Panne réseau, timeout TLS ou 5xx : conservée pour un cycle ultérieur
      dst.println(line);
    }
  }

  src.close();
  dst.close();

  SPIFFS.remove(SPIFFS_BUFFER_PATH);
  SPIFFS.rename(tempPath, SPIFFS_BUFFER_PATH);
}

static void ensureWifiConnection(IncubatorState& state) {
  wl_status_t status = WiFi.status();
  if (status == WL_CONNECTED) {
    if (!state.wifiConnected) {
      Serial.print("[WiFi] Connecte ! IP : ");
      Serial.println(WiFi.localIP());
    }
    state.wifiConnected = true;
    if (!ntpConfigured) {
      configTime(GMT_OFFSET_SEC, DAYLIGHT_OFFSET_SEC, NTP_SERVER_PRIMARY, NTP_SERVER_SECONDARY);
      ntpConfigured = true;
    }
    return;
  }

  state.wifiConnected = false;

  unsigned long now = millis();
  if (status != WL_IDLE_STATUS && (now - lastWifiAttemptMs >= WIFI_RECONNECT_MS)) {
    lastWifiAttemptMs = now;
    Serial.printf("[WiFi] Connexion a %s (status=%d)...\n", WIFI_SSID, status);
    WiFi.disconnect(false);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  }
}

void networkClientInit(IncubatorState& state) {
  spiffsReady = SPIFFS.begin(true);
  ntpConfigured = false;
  lastWifiAttemptMs = millis();

  WiFi.disconnect(true);
  delay(100);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);

  if (WIFI_SSID[0] != '\0' && strcmp(WIFI_SSID, "TON_WIFI_SSID") != 0) {
    Serial.printf("[WiFi] Demarrage vers %s\n", WIFI_SSID);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  }

  state.wifiConnected = (WiFi.status() == WL_CONNECTED);
  updateClockFields(state);
}

void networkClientStep(IncubatorState& state) {
  ensureWifiConnection(state);
  updateClockFields(state);

  String payload;
  buildTelemetryJson(state, payload);

  if (!state.offlineMode && state.wifiConnected) {
    if (postJsonPayload(payload)) {
      flushSpiffsBuffer();
    } else {
      appendSpiffsBuffer(payload);
    }
  } else {
    appendSpiffsBuffer(payload);
  }
}