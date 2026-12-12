#include "sensors.h"
#include "config.h"

#include <Arduino.h>
#include <Wire.h>
#include <Adafruit_SHT31.h>
#include <math.h>

static Adafruit_SHT31 sht31 = Adafruit_SHT31();
static uint8_t driftCounter = 0;

// --- Filtrage NTC 10K (moyenne glissante sur 8 échantillons) ---
#define NTC_FILTER_SIZE 8
static float ntcRawBuffer[NTC_FILTER_SIZE] = {0};
static uint8_t ntcBufIdx = 0;
static bool ntcBufFull = false;

// Compteurs pour log de débranchement/absence capteurs (éviter spam UART)
static uint16_t sht31FaultLogCounter = 0;
static uint16_t ntc10kFaultLogCounter = 0;
static const uint16_t FAULT_LOG_THROTTLE = 300; // Log toutes ~10 min (300 * 2s)

static float ntcFilterAdd(float raw) {
  ntcRawBuffer[ntcBufIdx++] = raw;
  if (ntcBufIdx >= NTC_FILTER_SIZE) {
    ntcBufIdx = 0;
    ntcBufFull = true;
  }
  float sum = 0.0f;
  uint8_t count = ntcBufFull ? NTC_FILTER_SIZE : ntcBufIdx;
  for (uint8_t i = 0; i < count; i++) {
    sum += ntcRawBuffer[i];
  }
  return sum / count;
}

static bool isValidTemp(float t) {
  return !isnan(t) && !isinf(t) && t >= SENSOR_TEMP_MIN_C && t <= SENSOR_TEMP_MAX_C;
}

static bool isValidHum(float h) {
  return !isnan(h) && !isinf(h) && h >= SENSOR_HUM_MIN_PCT && h <= SENSOR_HUM_MAX_PCT;
}

// Valide qu'une température est dans la plage opérationnelle couveuse (backend-compatible)
static bool isValidIncubatorTemp(float t) {
  return !isnan(t) && !isinf(t) && t >= INCUBATOR_TEMP_MIN_C && t <= INCUBATOR_TEMP_MAX_C;
}

static bool isValidIncubatorHum(float h) {
  return !isnan(h) && !isinf(h) && h >= INCUBATOR_HUM_MIN_PCT && h <= INCUBATOR_HUM_MAX_PCT;
}

/**
 * Lecture NTC 10K sur ADC (GPIO34) avec équation Beta / Steinhart-Hart simplifiée.
 * Détecte circuit ouvert (ADC ~0), court-circuit (ADC ~4095) et plage hors couveuse.
 * Retourne NAN si la sonde est absente, débranchée, grillée ou hors plage réaliste.
 */
static float readNtc10kC(bool& ok) {
  // Lecture brute ADC 12 bits (0-4095), référence 3.3V
  int raw = analogRead(PIN_NTC_10K_ADC);
  float rawFiltered = ntcFilterAdd(static_cast<float>(raw));

  // Détection défauts électriques : court-circuit (ADC saturé) ou circuit ouvert (ADC ~0)
  if (rawFiltered <= 10.0f || rawFiltered >= 4085.0f) {
    ok = false;
    if (ntc10kFaultLogCounter >= FAULT_LOG_THROTTLE) {
      Serial.printf("[SENSORS] NTC 10K défaut électrique : ADC=%.1f (sonde absente/court-circuit/ouverte)\n", rawFiltered);
      ntc10kFaultLogCounter = 0;
    } else {
      ntc10kFaultLogCounter++;
    }
    return NAN;
  }

  // Diviseur de tension : R_NTC = R_series * (Vcc / V_adc - 1)
  // Sur ESP32, analogRead retourne 0-4095 pour 0-3.3V (atténuation 11dB par défaut sur GPIO34)
  float vAdc = (rawFiltered / 4095.0f) * 3.3f;
  if (vAdc <= 0.001f) {
    ok = false;
    return NAN;
  }
  float rNtc = NTC_SERIES_RESISTOR_OHMS * ((3.3f / vAdc) - 1.0f);

  if (rNtc <= 0.0f || isinf(rNtc) || isnan(rNtc)) {
    ok = false;
    return NAN;
  }

  // Équation Beta (Steinhart-Hart simplifiée) :
  // 1/T = 1/T0 + (1/Beta) * ln(R/R0)
  float ratio = rNtc / NTC_NOMINAL_OHMS;
  if (ratio <= 0.0f || isinf(ratio) || isnan(ratio)) {
    ok = false;
    return NAN;
  }
  float steinhart = logf(ratio) / NTC_BETA_COEFF;
  steinhart += 1.0f / (NTC_NOMINAL_TEMP_C + 273.15f);
  if (steinhart <= 0.0f || isinf(steinhart) || isnan(steinhart)) {
    ok = false;
    return NAN;
  }
  float tempC = (1.0f / steinhart) - 273.15f;
  tempC += NTC_OFFSET_C;

  // Validation physique réaliste (0-60°C) + plage opérationnelle couveuse (15-50°C)
  if (!isValidTemp(tempC)) {
    ok = false;
    if (ntc10kFaultLogCounter >= FAULT_LOG_THROTTLE) {
      Serial.printf("[SENSORS] NTC 10K température hors plage physique : %.2f°C (ADC=%.1f, R=%.0f Ω)\n", tempC, rawFiltered, rNtc);
      ntc10kFaultLogCounter = 0;
    } else {
      ntc10kFaultLogCounter++;
    }
    return NAN;
  }

  // Validé physiquement, mais vérifier si dans plage opérationnelle couveuse
  ok = isValidIncubatorTemp(tempC);
  if (!ok) {
    if (ntc10kFaultLogCounter >= FAULT_LOG_THROTTLE) {
      Serial.printf("[SENSORS] NTC 10K température hors plage couveuse : %.2f°C (valide physiquement mais non opérationnel)\n", tempC);
      ntc10kFaultLogCounter = 0;
    } else {
      ntc10kFaultLogCounter++;
    }
  }
  return ok ? tempC : NAN;
}

void sensorsInit() {
  Wire.begin(PIN_SHT31_SDA, PIN_SHT31_SCL);
  bool sht31Found = sht31.begin(SHT31_I2C_ADDR);
  if (!sht31Found) {
    Serial.println("[SENSORS] SHT31 non détecté sur I2C (adresse 0x44) — capteur absent ou débranché");
  } else {
    Serial.println("[SENSORS] SHT31 détecté et initialisé sur I2C");
  }

  // Configuration ADC pour lecture NTC 10K sur GPIO34
  analogReadResolution(12);
  analogSetAttenuation(ADC_11db);  // Plage ~0-3.3V sur GPIO34

  pinMode(PIN_DOOR_SENSOR, INPUT);
  pinMode(PIN_WATER_LOW_SENSOR, INPUT);
}

void sensorsUpdate(IncubatorState& state) {
  // 1. Lecture SHT31 (I2C)
  float tSht = sht31.readTemperature();
  float hSht = sht31.readHumidity();
  state.sht31Ok = isValidTemp(tSht) && isValidHum(hSht);

  if (state.sht31Ok) {
    // Vérification supplémentaire : température dans plage opérationnelle couveuse
    if (!isValidIncubatorTemp(tSht)) {
      state.sht31Ok = false;
      if (sht31FaultLogCounter >= FAULT_LOG_THROTTLE) {
        Serial.printf("[SENSORS] SHT31 température hors plage couveuse : %.2f°C (capteur présent mais valeur non opérationnelle)\n", tSht);
        sht31FaultLogCounter = 0;
      } else {
        sht31FaultLogCounter++;
      }
    }
    if (!isValidIncubatorHum(hSht)) {
      state.sht31Ok = false;
      if (sht31FaultLogCounter >= FAULT_LOG_THROTTLE) {
        Serial.printf("[SENSORS] SHT31 humidité hors plage couveuse : %.2f%% (capteur présent mais valeur non opérationnelle)\n", hSht);
        sht31FaultLogCounter = 0;
      } else {
        sht31FaultLogCounter++;
      }
    }
  }

  if (state.sht31Ok) {
    state.tempSht31C = tSht;
    state.humCurrent = hSht;
    sht31FaultLogCounter = 0; // Reset compteur si OK
  } else {
    state.tempSht31C = NAN;
    if (sht31FaultLogCounter >= FAULT_LOG_THROTTLE) {
      Serial.printf("[SENSORS] SHT31 lecture invalide : T=%.2f°C, H=%.2f%% (capteur absent/défaillant/hors plage)\n", tSht, hSht);
      sht31FaultLogCounter = 0;
    } else {
      sht31FaultLogCounter++;
    }
  }

  // 2. Lecture NTC 10K (ADC GPIO34)
  bool ntcValid = false;
  float tNtc = readNtc10kC(ntcValid);
  state.ntc10kOk = ntcValid;
  state.tempNtc10kC = state.ntc10kOk ? tNtc : NAN;

  // 3. Arbitrage, fusion et failover automatique (SHT31 + NTC 10K)
  // Ne considère valide pour la régulation que si dans la plage opérationnelle couveuse
  bool sht31OpOk = state.sht31Ok && isValidIncubatorTemp(state.tempSht31C);
  bool ntcOpOk = state.ntc10kOk && isValidIncubatorTemp(state.tempNtc10kC);

  if (sht31OpOk && ntcOpOk) {
    float delta = fabsf(state.tempSht31C - state.tempNtc10kC);
    if (delta > SENSOR_MAX_DELTA_C) {
      if (driftCounter < 255) driftCounter++;
      state.sensorDriftWarning = (driftCounter >= SENSOR_DRIFT_CONFIRM_COUNT);
      // Prudence thermique : on retient la valeur la plus élevée pour éviter toute surchauffe
      state.tempCurrent = fmaxf(state.tempSht31C, state.tempNtc10kC);
    } else {
      driftCounter = 0;
      state.sensorDriftWarning = false;
      state.tempCurrent = (0.6f * state.tempSht31C) + (0.4f * state.tempNtc10kC);
    }
    state.activeTempSource = TempSensorSource::FUSED_DUAL;

  } else if (sht31OpOk && !ntcOpOk) {
    driftCounter = 0;
    state.sensorDriftWarning = false;
    state.tempCurrent = state.tempSht31C;
    state.activeTempSource = TempSensorSource::SHT31_ONLY;
    if (state.ntc10kOk && !ntcOpOk) {
      // NTC physiquement valide mais hors plage couveuse
      state.alarmActive = true;
    }

  } else if (!sht31OpOk && ntcOpOk) {
    // Bascule de secours immédiate sur la sonde NTC 10K
    driftCounter = 0;
    state.sensorDriftWarning = false;
    state.tempCurrent = state.tempNtc10kC;
    state.activeTempSource = TempSensorSource::NTC10K_ONLY;
    state.alarmActive = true;

  } else {
    // Double défaut : alarme critique (control.cpp coupera immédiatement le chauffage)
    state.tempCurrent = NAN;
    state.activeTempSource = TempSensorSource::NONE_FAULT;
    state.alarmActive = true;
  }

  // Humidité : seulement SHT31, fallback géré côté network_client
  if (!state.sht31Ok || !isValidIncubatorHum(state.humCurrent)) {
    state.humCurrent = NAN;
  }

  // 4. Lecture capteurs TOR de sécurité
  state.doorOpen = (digitalRead(PIN_DOOR_SENSOR) == HIGH);
  state.waterLevelLow = (digitalRead(PIN_WATER_LOW_SENSOR) == HIGH);
  if (state.doorOpen || state.waterLevelLow) {
    state.alarmActive = true;
  }
}
