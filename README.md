# couveuse-iot — Système de couveuse connectée et intelligente (Sangué / NÉÉW-IoT)

Système complet de régulation thermique et hydrique pour couveuse, structuré en 4 couches :

1. **Firmware (`firmware/`)** : ESP32 (PlatformIO, Arduino, FreeRTOS). Capteurs redondants SHT31 (I2C) + NTC 10K (ADC), écran Nextion NX3224T024 (UART2), retournement des œufs ±45°, mode offline SPIFFS.
2. **Backend (`backend/`)** : Node.js ES Modules, Express, WebSocket (`ws`), MongoDB. Ingestion `POST /api/telemetry`, présence device, rollup horaire, export Excel, conseiller IA (Ollama).
3. **Analytics (`analytics/`)** : Python 3 (pymongo, pandas, openpyxl). Génération de classeurs Excel BI multi-onglets.
4. **Frontend (`frontend/`)** : Dashboard HTML5, Tailwind CSS, Chart.js, WebSocket.

## Contrat API — POST /api/telemetry

Le backend valide chaque trame via `backend/src/pipelines/telemetryPipeline.js` (`validatePayload`). Les champs numériques sont strictement bornés ; `NaN`, `Infinity` et `-Infinity` sont rejetés (HTTP 400).

### Température

| Champ | Requis | Borne | Comportement si absent/défaillant |
|-------|--------|-------|-----------------------------------|
| `telemetry.temperatureC` | Oui | `[0.0, 50.0]` °C | Valeur finie bornée (fallback `tempTarget` puis `37.6 °C`), **jamais `NaN`** |
| `telemetry.tempSht31C` | Non | `[0.0, 50.0]` °C | Omis si le SHT31 est en défaut |
| `telemetry.tempSht31Ok` | Non | booléen | `true` si lecture SHT31 valide, `false` sinon |
| `telemetry.tempDs18b20C` | Non | `[0.0, 50.0]` °C | Omis si la sonde redondante est en défaut |
| `telemetry.tempDs18b20Ok` | Non | booléen | `true` si lecture valide, `false` sinon |

### Humidité

| Champ | Requis | Borne |
|-------|--------|-------|
| `telemetry.humidityPct` | Oui | `[10, 95]` % |

### Cas de test couverts (backend/test/telemetryValidation.test.js)

- `26.1 °C` (ambiant SHT31) → **201**
- `37.6 °C` (consigne / repli) → **201**
- `0.0 °C` / `50.0 °C` (bornes) → **201**
- `-5 °C` / `85 °C` (hors plage) → **400**
- `NaN` / `Infinity` / `-Infinity` → **400**
- `tempSht31C` omis ou `null` → **201** (traité comme absent)

## Firmware — propagation des capteurs

`firmware/src/sensors.cpp` met `tempSht31C = NaN` quand le SHT31 est invalide. `firmware/src/network_client.cpp` (`buildTelemetryJson`) **omet** le champ JSON quand la valeur est `NaN` (plus d'émission de `null`). Les flags `tempSht31Ok` / `tempDs18b20Ok` reflètent l'état de chaque sonde.

## Variables d'environnement

Voir `.env.example` (à copier en `.env`). Aucune variable de plage dédiée n'est ajoutée : les bornes sont codées en dur dans `backend/src/pipelines/telemetryPipeline.js` (`MIN_TEMPERATURE=0`, `MAX_TEMPERATURE=50`, `MIN_RAW_TEMP=0`, `MAX_RAW_TEMP=50`).

## Sécurité

- Les garde-fous critiques (coupure chauffage sur surchauffe ≥ 40,5 °C, double défaut capteur, arrêt retournement en phase éclosion, alarme porte/niveau d'eau) sont gérés localement sur l'ESP32 sans dépendre du cloud.
- Ne jamais committer `.env`, les clés API ou les URI MongoDB.
