#pragma once

#include <stdint.h>
#include <stdbool.h>

enum class IncubationSpecies : uint8_t {
  POULE   = 0,  // 21 jours
  CAILLE  = 1,  // 17 jours
  PINTADE = 2   // 28 jours
};

enum class IncubatorPhase : uint8_t {
  INCUBATION = 0,
  ECLOSION   = 1
};

enum class TempSensorSource : uint8_t {
  FUSED_DUAL   = 0,  // Moyenne pondérée SHT31 + NTC 10K
  SHT31_ONLY   = 1,  // NTC 10K en défaut
  NTC10K_ONLY  = 2,  // Bascule secours (SHT31 en panne/déconnecté)
  NONE_FAULT   = 3   // Double défaut capteur -> coupure chauffage
};

enum class CommandSource : uint8_t {
  LOCAL_AUTO  = 0,
  NEXTION_HMI = 1,
  NETWORK_AI  = 2
};

enum class CommandType : uint8_t {
  SET_SPECIES = 1,
  SET_TEMP_TARGET,
  SET_HUM_TARGET,
  SET_PHASE,
  FORCE_TURN,
  TOGGLE_HEATER,
  TOGGLE_HUMIDIFIER,
  TOGGLE_FAN,
  ACK_ALARM,
  SET_OFFLINE_MODE
};

struct SpeciesProfile {
  IncubationSpecies species;
  const char* label;
  uint16_t totalDays;
  uint16_t lockTurnFromDay;
  float defaultTempIncubC;
  float defaultHumIncubPct;
  float defaultTempHatchC;
  float defaultHumHatchPct;
};

struct IncubatorCommand {
  CommandType type;
  CommandSource source;
  float floatVal;
  int intVal;
};

struct IncubatorState {
  // Identification & cycle
  char deviceId[24];
  char batchId[32];
  IncubationSpecies species;
  IncubatorPhase phase;
  uint16_t dayCurrent;
  uint16_t dayTotal;

  // Mesures capteurs (SHT31 + NTC 10K) & sécurité
  float tempCurrent;            // Température retenue pour régulation & API
  float tempSht31C;             // Mesure brute SHT31
  float tempNtc10kC;            // Mesure brute NTC 10K (GPIO34 ADC)
  float tempTarget;
  float humCurrent;
  float humTarget;
  uint8_t pidPowerPct;

  TempSensorSource activeTempSource;
  bool sht31Ok;
  bool ntc10kOk;
  bool sensorDriftWarning;
  bool doorOpen;
  bool waterLevelLow;
  bool alarmActive;

  // Actionneurs & retournement (±45°)
  bool heaterOn;
  bool humidifierOn;
  bool fanOn;
  int8_t turnAngleDeg;
  uint32_t turnCountdownSec;
  bool turnRequestedNow;

  // Connectivité & contrat JSON (/api/telemetry)
  bool wifiConnected;
  bool timeSynced;
  bool offlineMode;
  char timestampIso[25];        // ex: "2026-11-29T02:00:00Z"
  char dayStr[11];              // ex: "2026-11-29" (format AAAA-MM-JJ)
};