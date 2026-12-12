#pragma once

#include <stdint.h>

// ============================================================================
// 1. IDENTIFICATION PROJET & API BACKEND SANGUÉ
// ============================================================================
#define DEVICE_ID                   "ESP32-SANGUE-01"
#define DEVICE_API_KEY              "sgk-prod-8492-x9"   // Clé d'authentification envoyée au backend (X-Device-Key)
#define DEFAULT_BATCH_ID            "LOT-DKR-2026-04"
#define API_TELEMETRY_URL           "https://couveuse-iot-ad04f79a.platform-systalink.com/api/telemetry" // À adapter pour Systalink
#define HTTP_REQUEST_TIMEOUT_MS     5000U
#define SPIFFS_BUFFER_PATH          "/sangue_offline.jsonl"

// ============================================================================
// 2. RÉSEAU WI-FI & SYNCHRONISATION HORAIRE (NTP)
// ============================================================================
#define WIFI_SSID                   "A07 de issiaka"
#define WIFI_PASSWORD               "7fc48ax4snyk7k5"
#define WIFI_RECONNECT_MS           5000U
#define NTP_SERVER_PRIMARY          "pool.ntp.org"
#define NTP_SERVER_SECONDARY        "time.nist.gov"
#define GMT_OFFSET_SEC              0L
#define DAYLIGHT_OFFSET_SEC         0L

// ============================================================================
// 3. BROCHAGE MATÉRIEL ESP32 (SHT31, NTC 10K, NEXTION, RELAIS & SÉCURITÉ)
// ============================================================================
// Capteur principal Température / Humidité SHT31 (I2C)
#define PIN_SHT31_SDA               21
#define PIN_SHT31_SCL               22
#define SHT31_I2C_ADDR              0x44U

// Sonde redondante Température NTC 10K (ADC analogique sur GPIO34)
#define PIN_NTC_10K_ADC             34      // GPIO34 (ADC1_CH6, input only)
#define NTC_SERIES_RESISTOR_OHMS    10000.0f
#define NTC_NOMINAL_OHMS            10000.0f
#define NTC_NOMINAL_TEMP_C          25.0f
#define NTC_BETA_COEFF              3950.0f
#define NTC_OFFSET_C                0.0f

// Écran tactile Nextion NX3224T024 (UART2)
#define NEXTION_UART_NUM            2
#define PIN_NEXTION_RX              16
#define PIN_NEXTION_TX              17
#define NEXTION_BAUD_RATE           115200UL
#define NEXTION_BUF_SIZE            256U

// Relais & Actionneurs
#define PIN_HEATER                  25
#define PIN_HUMIDIFIER              26
#define PIN_FAN                     27
#define PIN_TURN_DIR                32
#define PIN_TURN_PULSE              33
#define PIN_BUZZER                  14

// Capteurs de sécurité
#define PIN_DOOR_SENSOR             23      // Déplacé de GPIO34 (conflit avec NTC 10K ADC)
#define PIN_WATER_LOW_SENSOR        35

// ============================================================================
// 4. LOGIQUE MÉTIER INCUBATION, REDONDANCE & SÉCURITÉ
// ============================================================================
#define TURN_ANGLE_DEG              45
#define TURN_INTERVAL_SEC           5400U     // 90 min (1h30)
#define ECLOSION_LOCK_DAYS_BEFORE   3U        // Arrêt retournement les 3 derniers jours

#define TEMP_TARGET_MIN_C           35.0f
#define TEMP_TARGET_MAX_C           39.5f
#define HUM_TARGET_MIN_PCT          35.0f
#define HUM_TARGET_MAX_PCT          85.0f
#define TEMP_CRITICAL_HIGH_C        40.5f

// Seuils de fusion / bascule capteurs SHT31 <-> NTC 10K
#define SENSOR_MAX_DELTA_C          0.8f      // Écart max toléré avant alerte dérive
#define SENSOR_DRIFT_CONFIRM_COUNT  15U       // 15 lectures consécutives (~30s)

// Plages physiques réalistes pour validation capteurs (couveuse 30-45°C, 10-95% HR)
// Utilisées pour rejeter lectures aberrantes (capteur absent, débranché, grillé, GPIO flottant)
#define SENSOR_TEMP_MIN_C           0.0f      // Minimum physique absolu capteur
#define SENSOR_TEMP_MAX_C           60.0f     // Maximum physique absolu capteur
#define SENSOR_HUM_MIN_PCT          0.0f      // Minimum physique absolu humidité
#define SENSOR_HUM_MAX_PCT          100.0f    // Maximum physique absolu humidité

// Plage opérationnelle couveuse (backend attend temperatureC ∈ [30,45], humidityPct ∈ [10,95])
#define INCUBATOR_TEMP_MIN_C        15.0f     // Seuil bas fallback temperatureC (marge sécurité)
#define INCUBATOR_TEMP_MAX_C        50.0f     // Seuil haut fallback temperatureC
#define INCUBATOR_HUM_MIN_PCT       0.0f      // Seuil bas fallback humidityPct
#define INCUBATOR_HUM_MAX_PCT       100.0f    // Seuil haut fallback humidityPct

// ============================================================================
// 5. PÉRIODES D'EXÉCUTION DES TÂCHES FREERTOS (ms)
// ============================================================================
#define MONITOR_SERIAL_BAUD         115200UL
#define TASK_SENSORS_PERIOD_MS      2000UL
#define TASK_CONTROL_PERIOD_MS      1000UL
#define TASK_NEXTION_PERIOD_MS      500UL
#define TASK_NETWORK_PERIOD_MS      5000UL
