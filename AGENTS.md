# AGENTS.md — Couveuse Connectée & Intelligente Sangué (NÉÉW-IoT / `couveuse-iot`)

## Identité & Architecture du Projet
Système complet de couveuse connectée et intelligente conçu à Dakar, structuré en 4 couches :
1. **Firmware (`firmware/`)** : ESP32 (`esp32dev`, `framework = arduino`, partition `spiffs`) sous PlatformIO (C++ / FreeRTOS). Régulation thermique et hydrique autonome, redondance capteurs **SHT31 (I2C) + DS18B20 (1-Wire)**, interface locale **Nextion NX3224T024** (UART2), retournement automatique des œufs (`±45°`) et mode dégradé *offline* avec tampon **SPIFFS** en cas de coupure réseau/Wi-Fi.
2. **Backend & Data Pipelines (`backend/`)** : Node.js (ES Modules), Express, WebSockets (`ws`) et MongoDB (collections Time-Series `telemetry_logs`, agrégations `telemetry_hourly`, `alert_events`, `batches`).
3. **Data Analytics (`analytics/`)** : Python 3 (`pymongo`, `pandas`, `openpyxl`, `python-dotenv`) pour l'extraction MongoDB et la génération de classeurs Excel BI multi-onglets (`Synthese_KPI`, `Suivi_Horaire`, `Journal_Alertes`, `Parametres_Cycle`).
4. **Frontend (`frontend/`)** : Dashboard temps réel HTML5, Tailwind CSS, Chart.js et WebSockets (référence maquette : `frontend/ui-reference/interface-link.txt`).

## Règles de Développement (Strictes)
- **Sécurité matérielle prioritaire** : Les garde-fous critiques (coupure chauffage sur surchauffe ou double défaillance capteurs, arrêt du retournement en phase éclosion / fin de cycle par espèce `Poule 21j` / `Caille 17j` / `Pintade 28j`, alarme porte ouverte / niveau d'eau bas, autonomie offline) doivent toujours être gérés localement sur ESP32 sans dépendre du cloud.
- **Architecture Firmware (`firmware/`)** :
  - Dépendances PlatformIO : `Adafruit SHT31 Library`, `Adafruit BusIO`, `ArduinoJson`, `OneWire`, `DallasTemperature`.
  - Découpage modulaire : en-têtes dans `firmware/include/` (`config.h`, `types.h`, `sensors.h`, `safety.h`, `control.h`, `network_client.h`) et sources dans `firmware/src/` (`sensors.cpp`, `safety.cpp`, `control.cpp`, `network_client.cpp`, `main.cpp`).
  - Redondance thermique : fusion pondérée `SHT31 + DS18B20` en régime nominal, alerte de dérive si écart excessif, bascule automatique sur `DS18B20` si le `SHT31` tombe en panne ou se déconnecte, et coupure chauffage immédiate si les deux sondes sont en défaut.
  - Liaison IHM Nextion (`NX3224T024`) : UART2 (`RX=16`, `TX=17`, `115200` bauds) avec terminaison systématique `0xFF 0xFF 0xFF`.
- **Contrat JSON unique (`POST /api/telemetry`)** :
  - Respecter la structure racine : `deviceId`, `timestamp` (ISO UTC), `batchId`, `day` (chaîne au format strict `AAAA-MM-JJ`), `phase` (`incubation` ou `eclosion`), `telemetry` (`temperatureC`, `tempSht31C`, `tempDs18b20C`, `targetTempC`, `humidityPct`, `targetHumidityPct`, `doorOpen`, `waterLevelLow`), `actuators` (`heaterOn`, `humidifierOn`, `fanOn`, `turnerActive`, `turnerAngleDeg`, `nextTurnInSec`) et `offlineMode`.
  - Ne jamais envoyer les mesures capteurs à plat hors de l'objet `telemetry`.
- **Code modulaire & propre** : Ne jamais mélanger logique métier, accès MongoDB et routes HTTP. Valider systématiquement les payloads entrants.
- **Vérification & preuves réelles** : Tout diagnostic ou contrôle doit s'appuyer sur des commandes réellement exécutées et des sorties vérifiables (**PASS / FAIL**), sans jamais inventer de log ou de statut HTTP.
- **Confidentialité** : Ne jamais committer `.env`, les clés API Google AI Studio (`GEMINI_API_KEY`) ou les URI MongoDB Atlas.