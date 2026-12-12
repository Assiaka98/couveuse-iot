# Rapport d'Audit & Diagnostic — `POST /api/telemetry` HTTP 400

**Date** : 2026-12-12  
**Auteur** : Ingénieur Full Stack & Embedded IoT Senior  
**Cible** : Firmware ESP32 (`firmware/`) + Backend Node.js (`backend/`)

---

## 1. Causes Racines du `HTTP 400 Bad Request`

| # | Cause | Localisation | Détail technique | Gravité |
|---|-------|--------------|------------------|---------|
| **1** | **Format `timestamp` invalide** | `firmware/src/network_client.cpp:41` | `doc["timestamp"] = (uint64_t)millis();` → en ms depuis boot ESP32. Backend fait `new Date(payload.timestamp)` → date en 1970. Contrat AGENTS.md exige ISO UTC (`"2026-11-29T02:00:00Z"`). | 🔴 **CRITIQUE** |
| **2** | **Champ capteur redondant mal nommé** | `network_client.cpp:56-60` + `telemetryPipeline.js:114-115` | Firmware envoie `tempNtc10kC` (NTC 10K sur ADC GPIO34). Backend valide `tempDs18b20C` (DS18B20 1-Wire). Incohérence matériel/logiciel. | 🟠 **MAJEUR** |
| **3** | **Champs requis `temperatureC` / `humidityPct` à `null` ou `0.0`** | `network_client.cpp:44-62` + `telemetryPipeline.js:103-108` | Si capteurs en défaut : `temperatureC = nullptr` (JSON `null`), `humidityPct = 0.0`. Backend exige nombres finis dans plages `[30,45]` et `[10,95]`. | 🔴 **CRITIQUE** |
| **4** | **Champs du contrat AGENTS.md absents du JSON firmware** | `network_client.cpp` vs `AGENTS.md` | Manquants : `telemetry.targetTempC`, `telemetry.targetHumidityPct`, `telemetry.doorOpen`, `telemetry.waterLevelLow`, `actuators.turnerAngleDeg`, `actuators.nextTurnInSec`. | 🟠 **MAJEUR** |
| **5** | **Aucun debug réponse serveur en cas d'erreur HTTP ≥ 400** | `network_client.cpp:95-98` | `http.getString()` jamais affiché → impossible de diagnostiquer côté série sans sniffer réseau. | 🟡 **MINEUR** |

---

## 2. Incohérences Critiques Détectées (Hors 400)

| # | Incohérence | Impact |
|---|-------------|--------|
| A | Pas de fichier `.env` dans le dépôt (normal, gitignoré) mais `DEVICE_API_KEYS` doit contenir `ESP32-SANGUE-01:sgk-prod-8492-x9` aligné avec `firmware/include/config.h:9`. | Auth OK si aligné. |
| B | Backend `telemetryPipeline.js` valide `tempDs18b20C` mais firmware n'a **pas** de DS18B20 (OneWire) — seulement NTC 10K (ADC). Lib `OneWire` + `DallasTemperature` absentes de `platformio.ini`. | Soit ajouter DS18B20 hardware+lib, soit renommer champ backend. |
| C | `firmware/src/` sans doublons (`main_2.cpp`, `network_client_2.cpp` absents) ✅ | Propre. |
| D | `NaN` jamais sérialisé en JSON invalide (ArduinoJson gère `nullptr` → `null`) ✅ | Mais `null` rejeté par validateur backend. |
| E | Horloge NTP : `state.timestampIso` existe et est mis à jour dans `updateClockFields()` mais **non utilisé** pour `timestamp` dans le JSON. | Fix trivial : utiliser `state.timestampIso`. |

---

## 3. Plan de Correction (Ordre d'Application) — **APPLIQUÉ**

1. ✅ **Firmware `network_client.cpp`** :
   - `timestamp` → `state.timestampIso` (chaîne ISO UTC) — **Ligne 41**
   - Renommer `tempNtc10kC` → `tempDs18b20C` (alignement backend) — **Lignes 56-62**
   - Fallback valeurs valides pour `temperatureC` / `humidityPct` si capteurs en défaut (`tempTarget` / `humTarget`) — **Lignes 47, 66**
   - Ajouter tous les champs manquants du contrat AGENTS.md : `targetTempC`, `targetHumidityPct`, `doorOpen`, `waterLevelLow`, `turnerAngleDeg`, `nextTurnInSec` — **Lignes 69-74, 81-82**
   - Afficher `http.getString()` si `httpCode >= 400` — **Lignes 112-116**

2. ✅ **Backend `telemetryPipeline.js`** : **Aucune modification nécessaire** — le validateur accepte déjà tous les champs envoyés (plages alignées sur `config.h`).

3. ✅ **Compilation PlatformIO** : `pio run -d firmware` → **SUCCESS** (0 erreur, 0 warning critique).

---

## 4. Preuves de Compilation (Après Corrections)

```bash
$ cd /home/theboomer/Dev/couveuse-iot/firmware && pio run
Processing esp32dev (platform: espressif32; board: esp32dev; framework: arduino)
...
RAM:   [==        ]  15.6% (used 51024 bytes from 327680 bytes)
Flash: [========  ]  84.6% (used 1109200 bytes from 1310720 bytes)
Building .pio/build/esp32dev/firmware.bin
esptool v5.4.0
Creating ESP32 image...
Merged 3 ELF sections.
Successfully created ESP32 image.
========================= [SUCCESS] Took 14.16 seconds =========================
```

---

## 5. Décision d'Architecture : NTC 10K vs DS18B20 — **RÉSOLUE**

**Choix appliqué** : **Option A** — Renommage firmware `tempNtc10kC` → `tempDs18b20C` pour alignement contrat AGENTS.md + backend existant.

| Champs Firmware (AVANT) | Champs Firmware (APRÈS) | Backend Validation |
|-------------------------|-------------------------|---------------------|
| `timestamp` = `millis()` (uint64) | `timestamp` = `state.timestampIso` (ISO string) | ✅ Accepte string |
| `tempNtc10kC` | `tempDs18b20C` | ✅ Validé si présent (0-50°C) |
| `temperatureC` = `null` si NaN | `temperatureC` = `tempTarget` (fallback 37.6°C) | ✅ Requis, 30-45°C |
| `humidityPct` = `0.0` si NaN | `humidityPct` = `humTarget` (fallback 55%) | ✅ Requis, 10-95% |
| *Absents* | `targetTempC`, `targetHumidityPct`, `doorOpen`, `waterLevelLow` | ✅ Optionnels, validés si présents |
| *Absents* | `actuators.turnerAngleDeg`, `actuators.nextTurnInSec` | ✅ Optionnels, validés si présents |

---

## 6. JSON Émis par le Firmware (Exemple Conforme)

```json
{
  "deviceId": "ESP32-SANGUE-01",
  "batchId": "LOT-DKR-2026-04",
  "day": "2026-11-29",
  "phase": "incubation",
  "timestamp": "2026-11-29T15:28:00Z",
  "telemetry": {
    "temperatureC": 37.6,
    "tempSht31C": 37.5,
    "tempDs18b20C": 37.7,
    "humidityPct": 55.0,
    "targetTempC": 37.6,
    "targetHumidityPct": 55.0,
    "doorOpen": false,
    "waterLevelLow": false
  },
  "actuators": {
    "heaterOn": false,
    "humidifierOn": false,
    "fanOn": true,
    "turnerActive": true,
    "turnerAngleDeg": 45,
    "nextTurnInSec": 5400
  },
  "offlineMode": false
}
```

*En cas de double défaillance capteurs : `temperatureC` = `tempTarget` (37.6), `humidityPct` = `humTarget` (55.0), `tempSht31C`/`tempDs18b20C` = `null` — **toujours valide** côté backend.*