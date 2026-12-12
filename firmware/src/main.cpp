#include <Arduino.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <freertos/queue.h>
#include <freertos/semphr.h>
#include <string.h>
#include <stdlib.h>
#include <math.h>

#include "config.h"
#include "types.h"
#include "sensors.h"
#include "safety.h"
#include "control.h"
#include "network_client.h"

static HardwareSerial NextionSerial(NEXTION_UART_NUM);
static QueueHandle_t cmdQueue = nullptr;
static SemaphoreHandle_t stateMutex = nullptr;
static SemaphoreHandle_t nextionMutex = nullptr;

static IncubatorState incubatorState = {
  DEVICE_ID,
  DEFAULT_BATCH_ID,
  IncubationSpecies::POULE,
  IncubatorPhase::INCUBATION,
  1U,
  21U,
  37.6f,          // tempCurrent
  37.6f,          // tempSht31C
  37.6f,          // tempNtc10kC (sonde NTC 10K sur GPIO34)
  37.6f,          // tempTarget
  55.0f,          // humCurrent
  55.0f,          // humTarget
  0U,             // pidPowerPct
  TempSensorSource::FUSED_DUAL,
  true,           // sht31Ok
  true,           // ntc10kOk
  false,                        // sensorDriftWarning
  false,                        // doorOpen
  false,                        // waterLevelLow
  false,                        // alarmActive
  false,                        // heaterOn
  false,                        // humidifierOn
  false,                        // fanOn
  TURN_ANGLE_DEG,               // turnAngleDeg
  TURN_INTERVAL_SEC,            // turnCountdownSec
  false,                        // turnRequestedNow
  false,                        // wifiConnected
  false,                        // timeSynced
  false,                        // offlineMode
  "2026-11-29T15:28:00Z",       // timestampIso
  "2026-11-29"                  // dayStr
};
static void enqueueCommand(const IncubatorCommand& cmd) {
  if (cmdQueue != nullptr) {
    xQueueSend(cmdQueue, &cmd, pdMS_TO_TICKS(25));
  }
}

static void nextionSendRaw(const char* cmd) {
  if (nextionMutex != nullptr && xSemaphoreTake(nextionMutex, pdMS_TO_TICKS(100)) == pdTRUE) {
    NextionSerial.print(cmd);
    NextionSerial.write(0xFF);
    NextionSerial.write(0xFF);
    NextionSerial.write(0xFF);
    xSemaphoreGive(nextionMutex);
  }
}

static void nextionSetTxt(const char* compName, const char* txt) {
  char buf[128];
  snprintf(buf, sizeof(buf), "%s.txt=\"%s\"", compName, txt);
  nextionSendRaw(buf);
}

static void nextionSetVal(const char* compName, int val) {
  char buf[96];
  snprintf(buf, sizeof(buf), "%s.val=%d", compName, val);
  nextionSendRaw(buf);
}

static void nextionSyncSnapshot(const IncubatorState& snap) {
  char tempBuf[16];
  char tempSetBuf[16];
  char humBuf[16];
  char humSetBuf[16];
  char cdBuf[24];
  char dayBuf[32];

  if (!isnan(snap.tempCurrent)) {
    snprintf(tempBuf, sizeof(tempBuf), "%.1f", snap.tempCurrent);
  } else {
    snprintf(tempBuf, sizeof(tempBuf), "--.-");
  }

  snprintf(tempSetBuf, sizeof(tempSetBuf), "%.1f", snap.tempTarget);
  snprintf(humBuf, sizeof(humBuf), "%.1f", isnan(snap.humCurrent) ? 0.0f : snap.humCurrent);
  snprintf(humSetBuf, sizeof(humSetBuf), "%.0f", snap.humTarget);

  if (snap.phase == IncubatorPhase::ECLOSION) {
    snprintf(cdBuf, sizeof(cdBuf), "ARRET (ECLOS.)");
  } else {
    uint32_t s = snap.turnCountdownSec;
    snprintf(cdBuf, sizeof(cdBuf), "%02lu:%02lu:%02lu",
             static_cast<unsigned long>(s / 3600U),
             static_cast<unsigned long>((s % 3600U) / 60U),
             static_cast<unsigned long>(s % 60U));
  }

  const char* phaseLabel = (snap.phase == IncubatorPhase::ECLOSION) ? "ECLOS." : "INCUB.";
  snprintf(dayBuf, sizeof(dayBuf), "J%u/%u • %s", snap.dayCurrent, snap.dayTotal, phaseLabel);

  nextionSetTxt("tTemp", tempBuf);
  nextionSetTxt("tTempSet", tempSetBuf);
  nextionSetTxt("tHum", humBuf);
  nextionSetTxt("tHumSet", humSetBuf);
  nextionSetTxt("tTurnCd", cdBuf);
  nextionSetTxt("tDayPhase", dayBuf);
  nextionSetVal("nPidPct", static_cast<int>(snap.pidPowerPct));
  nextionSetVal("swAlarm", snap.alarmActive ? 1 : 0);
}

static void parseNextionLine(const char* line) {
  IncubatorCommand cmd{};
  cmd.source = CommandSource::NEXTION_HMI;
  cmd.floatVal = 0.0f;
  cmd.intVal = 0;

  if (strncmp(line, "CMD:TEMP=", 9) == 0) {
    cmd.type = CommandType::SET_TEMP_TARGET;
    cmd.floatVal = strtof(line + 9, nullptr);
    enqueueCommand(cmd);
  } else if (strncmp(line, "CMD:HUM=", 8) == 0) {
    cmd.type = CommandType::SET_HUM_TARGET;
    cmd.floatVal = strtof(line + 8, nullptr);
    enqueueCommand(cmd);
  } else if (strncmp(line, "CMD:PHASE=", 10) == 0) {
    cmd.type = CommandType::SET_PHASE;
    cmd.intVal = (strncmp(line + 10, "ECLOSION", 8) == 0) ? 1 : 0;
    enqueueCommand(cmd);
  } else if (strncmp(line, "CMD:SPECIES=", 12) == 0) {
    cmd.type = CommandType::SET_SPECIES;
    if (strncmp(line + 12, "CAILLE", 6) == 0) cmd.intVal = 1;
    else if (strncmp(line + 12, "PINTADE", 7) == 0) cmd.intVal = 2;
    else cmd.intVal = 0;
    enqueueCommand(cmd);
  } else if (strcmp(line, "CMD:TURN") == 0) {
    cmd.type = CommandType::FORCE_TURN;
    enqueueCommand(cmd);
  } else if (strcmp(line, "CMD:ACK") == 0) {
    cmd.type = CommandType::ACK_ALARM;
    enqueueCommand(cmd);
  } else if (strncmp(line, "CMD:OFFLINE=", 12) == 0) {
    cmd.type = CommandType::SET_OFFLINE_MODE;
    cmd.intVal = (atoi(line + 12) != 0) ? 1 : 0;
    enqueueCommand(cmd);
  }
}

static void taskSensors(void* pvParameters) {
  (void)pvParameters;
  TickType_t lastWake = xTaskGetTickCount();

  for (;;) {
    IncubatorState localSnap{};
    if (stateMutex != nullptr && xSemaphoreTake(stateMutex, pdMS_TO_TICKS(100)) == pdTRUE) {
      localSnap = incubatorState;
      xSemaphoreGive(stateMutex);
    }

    sensorsUpdate(localSnap);

    if (stateMutex != nullptr && xSemaphoreTake(stateMutex, pdMS_TO_TICKS(100)) == pdTRUE) {
      incubatorState.tempCurrent = localSnap.tempCurrent;
      incubatorState.tempSht31C = localSnap.tempSht31C;
      incubatorState.tempNtc10kC = localSnap.tempNtc10kC;
      incubatorState.humCurrent = localSnap.humCurrent;
      incubatorState.activeTempSource = localSnap.activeTempSource;
      incubatorState.sht31Ok = localSnap.sht31Ok;
      incubatorState.ntc10kOk = localSnap.ntc10kOk;
      incubatorState.sensorDriftWarning = localSnap.sensorDriftWarning;
      incubatorState.doorOpen = localSnap.doorOpen;
      incubatorState.waterLevelLow = localSnap.waterLevelLow;
      if (localSnap.alarmActive) {
        incubatorState.alarmActive = true;
      }
      xSemaphoreGive(stateMutex);
    }

    vTaskDelayUntil(&lastWake, pdMS_TO_TICKS(TASK_SENSORS_PERIOD_MS));
  }
}

static void taskControl(void* pvParameters) {
  (void)pvParameters;
  TickType_t lastWake = xTaskGetTickCount();
  IncubatorCommand cmd{};

  for (;;) {
    while (cmdQueue != nullptr && xQueueReceive(cmdQueue, &cmd, 0) == pdPASS) {
      if (stateMutex != nullptr && xSemaphoreTake(stateMutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        controlApplyCommand(incubatorState, cmd);
        xSemaphoreGive(stateMutex);
      }
    }

    if (stateMutex != nullptr && xSemaphoreTake(stateMutex, pdMS_TO_TICKS(100)) == pdTRUE) {
      controlStep(incubatorState);
      xSemaphoreGive(stateMutex);
    }

    vTaskDelayUntil(&lastWake, pdMS_TO_TICKS(TASK_CONTROL_PERIOD_MS));
  }
}

static void taskNextion(void* pvParameters) {
  (void)pvParameters;
  char lineBuf[NEXTION_BUF_SIZE];
  size_t linePos = 0;
  TickType_t lastWake = xTaskGetTickCount();

  for (;;) {
    while (NextionSerial.available() > 0) {
      char c = static_cast<char>(NextionSerial.read());
      if (c == '\n' || c == '\r') {
        if (linePos > 0) {
          lineBuf[linePos] = '\0';
          parseNextionLine(lineBuf);
          linePos = 0;
        }
      } else if (linePos < sizeof(lineBuf) - 1) {
        lineBuf[linePos++] = c;
      } else {
        linePos = 0;
      }
    }

    IncubatorState snap{};
    if (stateMutex != nullptr && xSemaphoreTake(stateMutex, pdMS_TO_TICKS(50)) == pdTRUE) {
      snap = incubatorState;
      xSemaphoreGive(stateMutex);
    }
    nextionSyncSnapshot(snap);

    vTaskDelayUntil(&lastWake, pdMS_TO_TICKS(TASK_NEXTION_PERIOD_MS));
  }
}

static void taskNetwork(void* pvParameters) {
  (void)pvParameters;
  TickType_t lastWake = xTaskGetTickCount();

  for (;;) {
    IncubatorState localSnap{};
    if (stateMutex != nullptr && xSemaphoreTake(stateMutex, pdMS_TO_TICKS(100)) == pdTRUE) {
      localSnap = incubatorState;
      xSemaphoreGive(stateMutex);
    }

    Serial.println("[TaskNetwork] Execution networkClientStep...");
    networkClientStep(localSnap);

    if (stateMutex != nullptr && xSemaphoreTake(stateMutex, pdMS_TO_TICKS(100)) == pdTRUE) {
      incubatorState.wifiConnected = localSnap.wifiConnected;
      incubatorState.timeSynced = localSnap.timeSynced;
      strlcpy(incubatorState.timestampIso, localSnap.timestampIso, sizeof(incubatorState.timestampIso));
      strlcpy(incubatorState.dayStr, localSnap.dayStr, sizeof(incubatorState.dayStr));
      xSemaphoreGive(stateMutex);
    }

    vTaskDelayUntil(&lastWake, pdMS_TO_TICKS(TASK_NETWORK_PERIOD_MS));
  }
}

void setup() {
  Serial.begin(MONITOR_SERIAL_BAUD);
  delay(1000);
  Serial.println("=== Couveuse IoT - Firmware v1.0.0 ===");
  Serial.println("Initialisation du système...");
  NextionSerial.begin(NEXTION_BAUD_RATE, SERIAL_8N1, PIN_NEXTION_RX, PIN_NEXTION_TX);

  cmdQueue = xQueueCreate(16, sizeof(IncubatorCommand));
  stateMutex = xSemaphoreCreateMutex();
  nextionMutex = xSemaphoreCreateMutex();

  sensorsInit();
  safetyInit();

  if (stateMutex != nullptr && xSemaphoreTake(stateMutex, pdMS_TO_TICKS(200)) == pdTRUE) {
    controlInit(incubatorState);
    networkClientInit(incubatorState);
    xSemaphoreGive(stateMutex);
  }

  xTaskCreatePinnedToCore(taskSensors, "TaskSensors", 4096, nullptr, 3, nullptr, 0);
  xTaskCreatePinnedToCore(taskNextion, "TaskNextion", 4096, nullptr, 2, nullptr, 0);
  xTaskCreatePinnedToCore(taskControl, "TaskControl", 4096, nullptr, 4, nullptr, 1);
  xTaskCreatePinnedToCore(taskNetwork, "TaskNetwork", 6144, nullptr, 2, nullptr, 1);
}

void loop() {
  vTaskDelay(pdMS_TO_TICKS(1000));
}