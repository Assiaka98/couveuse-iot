/**
 * @file backend/test/telemetryValidation.test.js
 * @desc Tests unitaires de validatePayload (contrat POST /api/telemetry).
 * Couvre : 26.1 °C (ambiant → 201), 37.6 °C (consigne/repli → 201),
 * NaN / hors plage (-5 °C, 85 °C → 400), tolérance null sur capteurs bruts,
 * flags de fiabilité tempSht31Ok / tempDs18b20Ok.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validatePayload, ValidationError } from '../src/pipelines/telemetryPipeline.js';

const BASE = {
  deviceId: 'ESP32-SANGUE-01',
  timestamp: '2026-12-18T10:00:00Z',
  batchId: 'LOT-DKR-2026-04',
  day: '2026-12-18',
  phase: 'incubation',
  telemetry: {
    temperatureC: 37.6,
    humidityPct: 55.0,
    targetTempC: 37.6,
    targetHumidityPct: 55.0,
    doorOpen: false,
    waterLevelLow: false,
  },
  actuators: {
    heaterOn: false,
    humidifierOn: false,
    fanOn: true,
    turnerActive: false,
    nextTurnInSec: 5400,
  },
  offlineMode: false,
};

function mergeTelemetry(payload) {
  return {
    ...BASE,
    telemetry: { ...BASE.telemetry, ...(payload?.telemetry ?? {}) },
    actuators: { ...BASE.actuators, ...(payload?.actuators ?? {}) },
    ...(payload?.deviceId !== undefined ? { deviceId: payload.deviceId } : {}),
    ...(payload?.timestamp !== undefined ? { timestamp: payload.timestamp } : {}),
    ...(payload?.batchId !== undefined ? { batchId: payload.batchId } : {}),
    ...(payload?.day !== undefined ? { day: payload.day } : {}),
    ...(payload?.phase !== undefined ? { phase: payload.phase } : {}),
    ...(payload?.offlineMode !== undefined ? { offlineMode: payload.offlineMode } : {}),
  };
}

function expect201(payload) {
  assert.doesNotThrow(() => validatePayload(mergeTelemetry(payload)));
}

function expect400(payload) {
  assert.throws(() => validatePayload(mergeTelemetry(payload)), ValidationError);
}

describe('validatePayload — température', () => {
  it('26.1 °C (ambiant SHT31) est accepté → 201', () => {
    expect201({ telemetry: { temperatureC: 26.1 } });
  });

  it('37.6 °C (consigne / repli) est accepté → 201', () => {
    expect201({ telemetry: { temperatureC: 37.6 } });
  });

  it('0.0 °C (borne basse) est accepté → 201', () => {
    expect201({ telemetry: { temperatureC: 0.0 } });
  });

  it('50.0 °C (borne haute) est accepté → 201', () => {
    expect201({ telemetry: { temperatureC: 50.0 } });
  });

  it('-5 °C (hors plage basse) est rejeté → 400', () => {
    expect400({ telemetry: { temperatureC: -5 } });
  });

  it('85 °C (hors plage haute) est rejeté → 400', () => {
    expect400({ telemetry: { temperatureC: 85 } });
  });

  it('NaN est rejeté → 400', () => {
    expect400({ telemetry: { temperatureC: NaN } });
  });

  it('Infinity est rejeté → 400', () => {
    expect400({ telemetry: { temperatureC: Infinity } });
  });

  it('-Infinity est rejeté → 400', () => {
    expect400({ telemetry: { temperatureC: -Infinity } });
  });
});

describe('validatePayload — capteur brut tempSht31C (optionnel)', () => {
  it('champ omis est accepté → 201', () => {
    const { telemetry, ...rest } = BASE;
    delete telemetry.tempSht31C;
    assert.doesNotThrow(() => validatePayload({ ...BASE, telemetry }));
  });

  it('valeur null est tolérée comme absent → 201', () => {
    expect201({ telemetry: { tempSht31C: null } });
  });

  it('valeur 25.5 est accepté → 201', () => {
    expect201({ telemetry: { tempSht31C: 25.5 } });
  });

  it('valeur -1 est rejeté → 400', () => {
    expect400({ telemetry: { tempSht31C: -1 } });
  });

  it('valeur 51 est rejeté → 400', () => {
    expect400({ telemetry: { tempSht31C: 51 } });
  });
});

describe('validatePayload — flags de fiabilité', () => {
  it('tempSht31Ok true est accepté → 201', () => {
    expect201({ telemetry: { tempSht31Ok: true } });
  });

  it('tempSht31Ok false est accepté → 201', () => {
    expect201({ telemetry: { tempSht31Ok: false } });
  });

  it('tempSht31Ok non booléen est rejeté → 400', () => {
    expect400({ telemetry: { tempSht31Ok: 'oui' } });
  });

  it('tempDs18b20Ok true est accepté → 201', () => {
    expect201({ telemetry: { tempDs18b20Ok: true } });
  });

  it('tempDs18b20Ok non booléen est rejeté → 400', () => {
    expect400({ telemetry: { tempDs18b20Ok: 1 } });
  });
});

describe('validatePayload — humidité', () => {
  it('humidityPct 10.0 (borne basse) est accepté → 201', () => {
    expect201({ telemetry: { humidityPct: 10.0 } });
  });

  it('humidityPct 95.0 (borne haute) est accepté → 201', () => {
    expect201({ telemetry: { humidityPct: 95.0 } });
  });

  it('humidityPct 5.0 (hors plage) est rejeté → 400', () => {
    expect400({ telemetry: { humidityPct: 5.0 } });
  });

  it('humidityPct 100.0 (hors plage) est rejeté → 400', () => {
    expect400({ telemetry: { humidityPct: 100.0 } });
  });
});
