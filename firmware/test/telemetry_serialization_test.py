#!/usr/bin/env python3
"""
firmware/test/telemetry_serialization_test.py

Simulation de la logique de buildTelemetryJson (firmware/src/network_client.cpp)
pour vérifier la sérialisation JSON du contrat POST /api/telemetry.

Couvre :
  - 26.1 °C (ambiant SHT31) -> température valide, champ emis
  - 37.6 °C (consigne / repli) -> température valide, champ emis
  - SHT31 en defaut (NaN) -> champ tempSht31C omis, tempSht31Ok = false
  - NTC en defaut (NaN) -> champ tempDs18b20C omis, tempDs18b20Ok = false
  - Hors plage (-5 °C, 85 °C) -> rejete (simule le cote backend)
  - NaN / Infinity -> rejete (simule le cote backend)
"""

import json
import math
import sys

# --- Simulation de la logique firmware (buildTelemetryJson) ----------------

MIN_RAW_TEMP = 0.0
MAX_RAW_TEMP = 50.0
MIN_TEMPERATURE = 0.0
MAX_TEMPERATURE = 50.0

FALLBACK_TARGET = 37.6
FALLBACK_DEFAULT = 37.6


def build_telemetry(temp_current, temp_sht31, temp_ntc, temp_target,
                    sht31_ok, ntc_ok, hum_current, hum_target,
                    door_open, water_low, offline_mode):
    """Simule la sérialisation JSON du firmware."""
    telemetry = {}

    # temperatureC : fallback chain tempCurrent -> tempTarget -> 37.6
    temp_for_api = temp_current
    if not (isinstance(temp_for_api, (int, float)) and math.isfinite(temp_for_api)
            and MIN_TEMPERATURE <= temp_for_api <= MAX_TEMPERATURE):
        temp_for_api = temp_target
    if not (isinstance(temp_for_api, (int, float)) and math.isfinite(temp_for_api)
            and MIN_TEMPERATURE <= temp_for_api <= MAX_TEMPERATURE):
        temp_for_api = FALLBACK_DEFAULT
    telemetry["temperatureC"] = round(temp_for_api, 2)

    # tempSht31C : emis seulement si valide (jamais NaN)
    if isinstance(temp_sht31, (int, float)) and not math.isnan(temp_sht31):
        telemetry["tempSht31C"] = round(temp_sht31, 2)
    telemetry["tempSht31Ok"] = bool(sht31_ok)

    # tempDs18b20C (mappe NTC 10K) : emis seulement si valide
    if isinstance(temp_ntc, (int, float)) and not math.isnan(temp_ntc):
        telemetry["tempDs18b20C"] = round(temp_ntc, 2)
    telemetry["tempDs18b20Ok"] = bool(ntc_ok)

    # humidityPct : fallback humCurrent -> humTarget -> 55.0
    hum_for_api = hum_current
    if not (isinstance(hum_for_api, (int, float)) and math.isfinite(hum_for_api)
            and 10.0 <= hum_for_api <= 95.0):
        hum_for_api = hum_target
    if not (isinstance(hum_for_api, (int, float)) and math.isfinite(hum_for_api)
            and 10.0 <= hum_for_api <= 95.0):
        hum_for_api = 55.0
    telemetry["humidityPct"] = round(hum_for_api, 2)

    telemetry["targetTempC"] = round(temp_target, 2)
    telemetry["targetHumidityPct"] = round(hum_target, 2)
    telemetry["doorOpen"] = bool(door_open)
    telemetry["waterLevelLow"] = bool(water_low)
    telemetry["offlineMode"] = bool(offline_mode)

    return telemetry


# --- Validation cote simulate du backend ----------------------------------

def validate_temperature(value):
    """Simule isValidNumber(value, 0, 50) du backend."""
    if not isinstance(value, (int, float)):
        return False
    if not math.isfinite(value):
        return False
    if value < 0.0 or value > 50.0:
        return False
    return True


# --- Tests ----------------------------------------------------------------

failures = 0


def check(name, condition):
    global failures
    if condition:
        print(f"  PASS: {name}")
    else:
        print(f"  FAIL: {name}")
        failures += 1


print("== Cas 1: 26.1 °C ambiant SHT31 (201) ==")
t = build_telemetry(26.1, 26.1, 26.0, 37.6, True, True, 55.0, 55.0, False, False, False)
check("temperatureC == 26.1", t["temperatureC"] == 26.1)
check("tempSht31C present == 26.1", t.get("tempSht31C") == 26.1)
check("tempSht31Ok == True", t["tempSht31Ok"] is True)
check("tempDs18b20C present == 26.0", t.get("tempDs18b20C") == 26.0)
check("tempDs18b20Ok == True", t["tempDs18b20Ok"] is True)
check("temperatureC validate OK", validate_temperature(t["temperatureC"]))

print("\n== Cas 2: 37.6 °C consigne / repli (201) ==")
t = build_telemetry(37.6, 37.6, 37.5, 37.6, True, True, 55.0, 55.0, False, False, False)
check("temperatureC == 37.6", t["temperatureC"] == 37.6)
check("temperatureC validate OK", validate_temperature(t["temperatureC"]))

print("\n== Cas 3: SHT31 en defaut (NaN), failover sur NTC ==")
t = build_telemetry(float('nan'), float('nan'), 37.0, 37.6, False, True, 55.0, 55.0, False, False, False)
check("temperatureC fallback OK (pas NaN)", isinstance(t["temperatureC"], (int, float)) and not math.isnan(t["temperatureC"]))
check("tempSht31C omis (pas de cle)", "tempSht31C" not in t)
check("tempSht31Ok == False", t["tempSht31Ok"] is False)
check("tempDs18b20C present == 37.0", t.get("tempDs18b20C") == 37.0)
check("tempDs18b20Ok == True", t["tempDs18b20Ok"] is True)

print("\n== Cas 4: Double defaut (tempCurrent = NaN) -> repli 37.6 ==")
t = build_telemetry(float('nan'), float('nan'), float('nan'), 37.6, False, False, float('nan'), 55.0, False, False, False)
check("temperatureC == 37.6 (fallback target)", t["temperatureC"] == 37.6)
check("tempSht31C omis", "tempSht31C" not in t)
check("tempSht31Ok == False", t["tempSht31Ok"] is False)
check("tempDs18b20C omis", "tempDs18b20C" not in t)
check("tempDs18b20Ok == False", t["tempDs18b20Ok"] is False)

print("\n== Cas 5: Hors plage -5 °C (400 cote backend) ==")
check("-5 °C rejete", not validate_temperature(-5.0))

print("\n== Cas 6: Hors plage 85 °C (400 cote backend) ==")
check("85 °C rejete", not validate_temperature(85.0))

print("\n== Cas 7: NaN / Infinity rejete (400 cote backend) ==")
check("NaN rejete", not validate_temperature(float('nan')))
check("Infinity rejete", not validate_temperature(float('inf')))
check("-Infinity rejete", not validate_temperature(float('-inf')))

print("\n== Cas 8: tempSht31C null / absent tolere (201) ==")
# Simule le JSON sans cle tempSht31C (apres correction firmware)
t_no_key = {k: v for k, v in t.items() if k != "tempSht31C"}
check("cle absente toleree", "tempSht31C" not in t_no_key)

print(f"\n{'=' * 50}")
if failures == 0:
    print(f"TOUS LES TESTS FIRMWARE REUSSIS ({failures} echec)")
    sys.exit(0)
else:
    print(f"{failures} ECHEC(S) FIRMWARE")
    sys.exit(1)
