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

static void buildTelemetryJson(const IncubatorState& state, String& outJson) {
  JsonDocument doc;

  doc["deviceId"] = state.deviceId;
  doc["batchId"] = state.batchId;
  doc["day"] = state.dayStr;
  doc["phase"] = (state.phase == IncubatorPhase::ECLOSION) ? "eclosion" : "incubation";
  doc["timestamp"] = (uint64_t)millis();

  JsonObject telemetry = doc["telemetry"].to<JsonObject>();
  if (!isnan(state.tempCurrent)) {
    telemetry["temperatureC"] = state.tempCurrent;
  } else {
    telemetry["temperatureC"] = nullptr;
  }

  if (!isnan(state.tempSht31C)) {
    telemetry["tempSht31C"] = state.tempSht31C;
  } else {
    telemetry["tempSht31C"] = nullptr;
  }

  if (!isnan(state.tempNtc10kC)) {
    telemetry["tempNtc10kC"] = state.tempNtc10kC;
  } else {
    telemetry["tempNtc10kC"] = nullptr;
  }

  telemetry["humidityPct"] = isnan(state.humCurrent) ? 0.0f : state.humCurrent;

  JsonObject actuators = doc["actuators"].to<JsonObject>();
  actuators["heaterOn"] = state.heaterOn;
  actuators["humidifierOn"] = state.humidifierOn;
  actuators["fanOn"] = state.fanOn;
  actuators["turnerActive"] = (state.phase == IncubatorPhase::INCUBATION) && (state.turnAngleDeg != 0);

  doc["offlineMode"] = state.offlineMode;

  serializeJson(doc, outJson);
}

static bool postJsonPayload(const String& payload) {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("[HTTP] POST ignore : WiFi non connecte");
    return false;
  }

  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  http.setTimeout(HTTP_REQUEST_TIMEOUT_MS);
  if (!http.begin(client, API_TELEMETRY_URL)) {
    Serial.println("[HTTP] Echec http.begin() sur URL télémétrie");
    return false;
  }

  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Id", DEVICE_ID);
  http.addHeader("X-Device-Key", DEVICE_API_KEY);
  int httpCode = http.POST(payload);
  Serial.printf("[HTTP] POST telemetry -> code %d\n", httpCode);
  if (httpCode <= 0) {
    Serial.printf("[HTTP] Erreur transport : %s\n", http.errorToString(httpCode).c_str());
  }
  http.end();

  return (httpCode >= 200 && httpCode < 300);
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

  while (src.available()) {
    String line = src.readStringUntil('\n');
    line.trim();
    if (line.length() == 0) continue;

    if (!postJsonPayload(line)) {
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
    flushSpiffsBuffer();
    if (!postJsonPayload(payload)) {
      appendSpiffsBuffer(payload);
    }
  } else {
    appendSpiffsBuffer(payload);
  }
}



