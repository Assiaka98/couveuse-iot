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
  return !isnan(t) && t > -10.0f && t < 85.0f;
}

static bool isValidHum(float h) {
  return !isnan(h) && h >= 0.0f && h <= 100.0f;
}

/**
 * Lecture NTC 10K sur ADC (GPIO34) avec équation Beta / Steinhart-Hart simplifiée.
 * Détecte circuit ouvert (ADC ~0) et court-circuit (ADC ~4095).
 * Retourne NAN si la sonde est en défaut.
 */
static float readNtc10kC(bool& ok) {
  // Lecture brute ADC 12 bits (0-4095), référence 3.3V
  int raw = analogRead(PIN_NTC_10K_ADC);
  float rawFiltered = ntcFilterAdd(static_cast<float>(raw));

  // Détection défauts : court-circuit (ADC saturé) ou circuit ouvert (ADC ~0)
  if (rawFiltered <= 10.0f || rawFiltered >= 4085.0f) {
    ok = false;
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

  if (rNtc <= 0.0f) {
    ok = false;
    return NAN;
  }

  // Équation Beta (Steinhart-Hart simplifiée) :
  // 1/T = 1/T0 + (1/Beta) * ln(R/R0)
  float ratio = rNtc / NTC_NOMINAL_OHMS;
  float steinhart = logf(ratio) / NTC_BETA_COEFF;
  steinhart += 1.0f / (NTC_NOMINAL_TEMP_C + 273.15f);
  float tempC = (1.0f / steinhart) - 273.15f;
  tempC += NTC_OFFSET_C;

  ok = isValidTemp(tempC);
  return ok ? tempC : NAN;
}

void sensorsInit() {
  Wire.begin(PIN_SHT31_SDA, PIN_SHT31_SCL);
  sht31.begin(SHT31_I2C_ADDR);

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
    state.tempSht31C = tSht;
    state.humCurrent = hSht;
  } else {
    state.tempSht31C = NAN;
  }

  // 2. Lecture NTC 10K (ADC GPIO34)
  bool ntcValid = false;
  float tNtc = readNtc10kC(ntcValid);
  state.ntc10kOk = ntcValid;
  state.tempNtc10kC = state.ntc10kOk ? tNtc : NAN;

  // 3. Arbitrage, fusion et failover automatique (SHT31 + NTC 10K)
  if (state.sht31Ok && state.ntc10kOk) {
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

  } else if (state.sht31Ok && !state.ntc10kOk) {
    driftCounter = 0;
    state.sensorDriftWarning = false;
    state.tempCurrent = state.tempSht31C;
    state.activeTempSource = TempSensorSource::SHT31_ONLY;

  } else if (!state.sht31Ok && state.ntc10kOk) {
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

  // 4. Lecture capteurs TOR de sécurité
  state.doorOpen = (digitalRead(PIN_DOOR_SENSOR) == HIGH);
  state.waterLevelLow = (digitalRead(PIN_WATER_LOW_SENSOR) == HIGH);
  if (state.doorOpen || state.waterLevelLow) {
    state.alarmActive = true;
  }
}
