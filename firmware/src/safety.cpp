#include "safety.h"
#include "config.h"

#include <Arduino.h>
#include <math.h>

void safetyInit() {
  pinMode(PIN_BUZZER, OUTPUT);
  digitalWrite(PIN_BUZZER, LOW);
}

void safetyEvaluate(IncubatorState& state) {
  bool tempInvalid = (state.activeTempSource == TempSensorSource::NONE_FAULT) ||
                     isnan(state.tempCurrent);
  bool overTemp = (!isnan(state.tempCurrent)) &&
                  (state.tempCurrent >= TEMP_CRITICAL_HIGH_C);

  if (tempInvalid || overTemp) {
    state.heaterOn = false;
    state.pidPowerPct = 0;
    state.alarmActive = true;
  }

  if (state.doorOpen || state.waterLevelLow || state.sensorDriftWarning) {
    state.alarmActive = true;
  }

  digitalWrite(PIN_BUZZER, state.alarmActive ? HIGH : LOW);
}

void safetyAcknowledgeAlarm(IncubatorState& state) {
  bool criticalConditionStillPresent =
      (state.activeTempSource == TempSensorSource::NONE_FAULT) ||
      isnan(state.tempCurrent) ||
      (state.tempCurrent >= TEMP_CRITICAL_HIGH_C) ||
      state.doorOpen ||
      state.waterLevelLow;

  if (!criticalConditionStillPresent) {
    state.alarmActive = false;
    state.sensorDriftWarning = false;
    digitalWrite(PIN_BUZZER, LOW);
  }
}