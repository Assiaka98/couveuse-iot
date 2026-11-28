# AGENTS.md — Couveuse Connectée & Intelligente (NÉÉW-IoT)

## Identité & Architecture du Projet
Système complet de couveuse connectée et intelligente conçu à Dakar, structuré en 4 couches :
1. **Firmware (`firmware/`)** : ESP32 sous PlatformIO (C++). Régulation thermique et hydrique autonome, retournement automatique des œufs, mode dégradé *offline* obligatoire en cas de coupure réseau/Wi-Fi.
2. **Backend & Data Pipelines (`backend/`)** : Node.js (ES Modules), Express, WebSockets (`ws`) et MongoDB (collections Time-Series `telemetry_logs`, agrégations `telemetry_hourly`, `alert_events`, `batches`).
3. **Data Analytics (`analytics/`)** : Python 3 (`pymongo`, `pandas`, `openpyxl`, `python-dotenv`) pour l'extraction MongoDB et la génération de classeurs Excel BI multi-onglets (`Synthese_KPI`, `Suivi_Horaire`, `Journal_Alertes`, `Parametres_Cycle`).
4. **Frontend (`frontend/`)** : Dashboard temps réel HTML5, Tailwind CSS, Chart.js et WebSockets (référence maquette : `frontend/ui-reference/interface-link.txt`).

## Règles de Développement (Strictes)
- **Sécurité matérielle prioritaire** : Les garde-fous critiques (coupure surchauffe >= 39.2 °C, arrêt retournement en phase éclosion J18+, autonomie offline) doivent toujours être gérés localement sur ESP32 sans dépendre du cloud.
- **Contrat JSON unique** : Respecter la structure `deviceId`, `timestamp`, `batchId`, `day`, `phase`, `telemetry` (`temperatureC`, `targetTempC`, `humidityPct`, `targetHumidityPct`, `doorOpen`, `waterLevelLow`), `actuators` (`heaterOn`, `humidifierOn`, `fanOn`, `turnerActive`, `nextTurnInSec`) et `offlineMode`.
- **Code modulaire & propre** : Ne jamais mélanger logique métier, accès MongoDB et routes HTTP. Valider systématiquement les payloads entrants.
- **Confidentialité** : Ne jamais committer `.env`, les clés API Google AI Studio (`GEMINI_API_KEY`) ou les URI MongoDB Atlas.
