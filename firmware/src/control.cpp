#include "control.h"
#include "config.h"
#include "safety.h"

#include <Arduino.h>
#include <math.h>

static const SpeciesProfile kSpeciesProfiles[] = {
  { IncubationSpecies::POULE,   "Poule",   21U, 19U, 37.6f, 55.0f, 37.2f, 65.0f },
  { IncubationSpecies::CAILLE,  "Caille",  17U, 15U, 37.7f, 55.0f, 37.3f, 68.0f },
  { IncubationSpecies::PINTADE, "Pintade", 28U, 25U, 37.6f, 55.0f, 37.1f, 65.0f }
};

static const SpeciesProfile& getProfile(IncubationSpecies species) {
  for (const auto& profile : kSpeciesProfiles) {
    if (profile.species == species) {
      return profile;
    }
  }
  return kSpeciesProfiles[0];
}

static void applySpeciesProfile(IncubatorState& state, IncubationSpecies species) {
  const SpeciesProfile& p = getProfile(species);
  state.species = p.species;
  state.dayTotal = p.totalDays;
  if (state.dayCurrent > state.dayTotal) {
    state.dayCurrent = state.dayTotal;
  }

  bool isHatch = (state.phase == IncubatorPhase::ECLOSION) ||
                 (state.dayCurrent >= p.lockTurnFromDay);
  state.phase = isHatch ? IncubatorPhase::ECLOSION : IncubatorPhase::INCUBATION;

  state.tempTarget = isHatch ? p.defaultTempHatchC : p.defaultTempIncubC;
  state.humTarget  = isHatch ? p.defaultHumHatchPct : p.defaultHumIncubPct;

  if (isHatch) {
    state.turnAngleDeg = 0;
    state.turnRequestedNow = false;
  } else if (state.turnAngleDeg == 0) {
    state.turnAngleDeg = TURN_ANGLE_DEG;
    state.turnCountdownSec = TURN_INTERVAL_SEC;
  }
}

static void runTurnerMotor(int8_t targetAngleDeg) {
  digitalWrite(PIN_TURN_DIR, (targetAngleDeg >= 0) ? HIGH : LOW);
  for (int i = 0; i < 40; i++) {
    digitalWrite(PIN_TURN_PULSE, HIGH);
    delay(10);
    digitalWrite(PIN_TURN_PULSE, LOW);
    delay(10);
  }
}

void controlInit(IncubatorState& state) {
  pinMode(PIN_HEATER, OUTPUT);
  pinMode(PIN_HUMIDIFIER, OUTPUT);
  pinMode(PIN_FAN, OUTPUT);
  pinMode(PIN_TURN_DIR, OUTPUT);
  pinMode(PIN_TURN_PULSE, OUTPUT);

  digitalWrite(PIN_HEATER, LOW);
  digitalWrite(PIN_HUMIDIFIER, LOW);
  digitalWrite(PIN_FAN, HIGH);
  digitalWrite(PIN_TURN_DIR, LOW);
  digitalWrite(PIN_TURN_PULSE, LOW);

  state.fanOn = true;
  state.turnCountdownSec = TURN_INTERVAL_SEC;
  applySpeciesProfile(state, state.species);
}

void controlApplyCommand(IncubatorState& state, const IncubatorCommand& cmd) {
  switch (cmd.type) {
    case CommandType::SET_SPECIES: {
      IncubationSpecies sp = IncubationSpecies::POULE;
      if (cmd.intVal == 1) sp = IncubationSpecies::CAILLE;
      else if (cmd.intVal == 2) sp = IncubationSpecies::PINTADE;
      applySpeciesProfile(state, sp);
      break;
    }

    case CommandType::SET_TEMP_TARGET:
      if (cmd.floatVal >= TEMP_TARGET_MIN_C && cmd.floatVal <= TEMP_TARGET_MAX_C) {
        state.tempTarget = cmd.floatVal;
      }
      break;

    case CommandType::SET_HUM_TARGET:
      if (cmd.floatVal >= HUM_TARGET_MIN_PCT && cmd.floatVal <= HUM_TARGET_MAX_PCT) {
        state.humTarget = cmd.floatVal;
      }
      break;

    case CommandType::SET_PHASE: {
      const SpeciesProfile& p = getProfile(state.species);
      state.phase = (cmd.intVal == 1) ? IncubatorPhase::ECLOSION : IncubatorPhase::INCUBATION;
      if (state.phase == IncubatorPhase::ECLOSION) {
        state.tempTarget = p.defaultTempHatchC;
        state.humTarget = p.defaultHumHatchPct;
        state.turnAngleDeg = 0;
        state.turnRequestedNow = false;
      } else {
        state.tempTarget = p.defaultTempIncubC;
        state.humTarget = p.defaultHumIncubPct;
        if (state.turnAngleDeg == 0) {
          state.turnAngleDeg = TURN_ANGLE_DEG;
          state.turnCountdownSec = TURN_INTERVAL_SEC;
        }
      }
      break;
    }

    case CommandType::FORCE_TURN: {
      const SpeciesProfile& p = getProfile(state.species);
      if (state.phase == IncubatorPhase::INCUBATION && state.dayCurrent < p.lockTurnFromDay) {
        state.turnRequestedNow = true;
      }
      break;
    }

    case CommandType::TOGGLE_HEATER:
      state.heaterOn = !state.heaterOn;
      break;

    case CommandType::TOGGLE_HUMIDIFIER:
      state.humidifierOn = !state.humidifierOn;
      break;

    case CommandType::TOGGLE_FAN:
      state.fanOn = !state.fanOn;
      break;

    case CommandType::ACK_ALARM:
      safetyAcknowledgeAlarm(state);
      break;

    case CommandType::SET_OFFLINE_MODE:
      state.offlineMode = (cmd.intVal != 0);
      break;
  }
}

void controlStep(IncubatorState& state) {
  const SpeciesProfile& p = getProfile(state.species);

  // 1. Gestion retournement (±45°) et verrouillage avant éclosion
  bool turningAllowed = (state.phase == IncubatorPhase::INCUBATION) &&
                        (state.dayCurrent < p.lockTurnFromDay) &&
                        !state.doorOpen;

  bool triggerTurn = false;
  if (!turningAllowed) {
    if (state.phase == IncubatorPhase::ECLOSION || state.dayCurrent >= p.lockTurnFromDay) {
      state.turnAngleDeg = 0;
    }
    state.turnRequestedNow = false;
  } else {
    if (state.turnRequestedNow) {
      state.turnRequestedNow = false;
      state.turnAngleDeg = (state.turnAngleDeg >= 0) ? -TURN_ANGLE_DEG : TURN_ANGLE_DEG;
      state.turnCountdownSec = TURN_INTERVAL_SEC;
      triggerTurn = true;
    } else if (state.turnCountdownSec > 0) {
      state.turnCountdownSec--;
      if (state.turnCountdownSec == 0) {
        state.turnAngleDeg = (state.turnAngleDeg >= 0) ? -TURN_ANGLE_DEG : TURN_ANGLE_DEG;
        state.turnCountdownSec = TURN_INTERVAL_SEC;
        triggerTurn = true;
      }
    }
  }

  // 2. Régulation chauffage & humidité
  if (!isnan(state.tempCurrent) && state.activeTempSource != TempSensorSource::NONE_FAULT) {
    float diff = state.tempTarget - state.tempCurrent;
    state.heaterOn = (diff > 0.1f) && !state.doorOpen;
    int power = static_cast<int>(35.0f + diff * 45.0f);
    if (power < 0) power = 0;
    if (power > 100) power = 100;
    state.pidPowerPct = state.heaterOn ? static_cast<uint8_t>(power) : 0U;
  } else {
    state.heaterOn = false;
    state.pidPowerPct = 0U;
  }

  if (!isnan(state.humCurrent) && state.sht31Ok) {
    state.humidifierOn = (state.humCurrent < (state.humTarget - 1.5f)) && !state.waterLevelLow;
  } else {
    state.humidifierOn = false;
  }

  // 3. Évaluation sécurité matérielle & sorties GPIO
  safetyEvaluate(state);

  digitalWrite(PIN_HEATER, state.heaterOn ? HIGH : LOW);
  digitalWrite(PIN_HUMIDIFIER, state.humidifierOn ? HIGH : LOW);
  digitalWrite(PIN_FAN, state.fanOn ? HIGH : LOW);

  if (triggerTurn) {
    runTurnerMotor(state.turnAngleDeg);
  }
}