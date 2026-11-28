#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build_excel_report.py — Génération du classeur Excel BI (rapport multi-onglets).

Onglets générés :
    - Synthese_KPI     : synthèse des indicateurs clés (moyennes, alertes, etc.)
    - Suivi_Horaire    : suivi température / humidité par jour et heure + graphique
    - Journal_Alertes  : journal des alertes
    - Parametres_Cycle : paramètres de cycle en vigueur

Ce script est invoqué par le backend (backend/src/routes/exportRoutes.js) :

    python3 analytics/reports/build_excel_report.py \
        --output-dir <EXPORT_DIR> \
        --batch-id <batchId> \
        --days <30>

Entrées (CLI) :
    --output-dir : répertoire de sortie du fichier .xlsx
    --batch-id   : identifiant du lot (batchId) ; sans valeur = analyse globale
    --days       : fenêtre d'analyse en jours (défaut : 30)
    --device-id  : identifiant du device (optionnel, permet le filtrage)

Sortie :
    stdout : JSON listant le chemin du fichier .xlsx généré,
             ex. : ["/chemin/vers/rapport_global_30j.xlsx"]

Données :
    - MongoDB Atlas : MONGO_URI / MONGO_DB (backend/.env ou variables d'environnement)
    - Collections : telemetry_logs, telemetry_hourly, alert_events, batches
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

from dotenv import load_dotenv
from openpyxl.chart import LineChart, Reference
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from pymongo import MongoClient

import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUTPUT_DIR = PROJECT_ROOT / "analytics" / "exports"
DEFAULT_MONGO_DB = "couveuse_iot"


# ---------------------------------------------------------------------------
# Configuration MongoDB (MONGO_URI / MONGO_DB via backend/.env ou variables d'env)
# ---------------------------------------------------------------------------
def _load_env() -> None:
    candidates = [
        PROJECT_ROOT / "backend" / ".env",
        Path("/home/theboomer/Dev/couveuse-iot/backend/.env"),
    ]
    for candidate in candidates:
        if candidate.is_file():
            load_dotenv(candidate)
            return
    load_dotenv()


def _mongo_uri() -> str:
    return (
        os.environ.get("MONGO_URI")
        or os.environ.get("MONGODB_URI")
        or os.environ.get("MONGODB_URL")
        or "mongodb://localhost:27017"
    )


def _mongo_db() -> str:
    return (
        os.environ.get("MONGO_DB")
        or os.environ.get("MONGODB_DB")
        or os.environ.get("MONGODB_NAME")
        or DEFAULT_MONGO_DB
    )


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description=(
            "Génère le classeur Excel BI multi-onglets "
            "(Synthese_KPI, Suivi_Horaire, Journal_Alertes, Parametres_Cycle)."
        )
    )
    parser.add_argument(
        "--output-dir",
        type=str,
        default="",
        help="Répertoire de sortie du fichier .xlsx (transmis par exportRoutes.js).",
    )
    parser.add_argument(
        "--batch-id",
        nargs="?",
        type=str,
        default="",
        help="Identifiant du lot (batchId). Vide = analyse globale sur --days.",
    )
    parser.add_argument(
        "--days",
        type=int,
        default=30,
        help="Fenêtre d'analyse en jours (par défaut : 30).",
    )
    parser.add_argument(
        "--device-id",
        type=str,
        default="",
        help="Identifiant du device (optionnel, permet le filtrage).",
    )
    return parser.parse_args(argv)


# ---------------------------------------------------------------------------
# Accès MongoDB
# ---------------------------------------------------------------------------
def fetch_telemetry(db, batch_id: str, since: datetime, device_id: str = ""):
    query: dict = {"timestamp": {"$gte": since}}
    if batch_id:
        query["batchId"] = batch_id
    if device_id:
        query["deviceId"] = device_id
    return db.telemetry_logs.find(query).sort("timestamp", 1)


def fetch_alerts(db, batch_id: str):
    query: dict = {}
    if batch_id:
        query["batchId"] = batch_id
    return db.alert_events.find(query).sort("timestamp", -1)


def fetch_batch(db, batch_id: str):
    query = {"batchId": batch_id} if batch_id else {}
    if not query:
        return db.batches.find_one({}, sort=[("createdAt", -1)])
    return db.batches.find_one(query)


# ---------------------------------------------------------------------------
# Helpers de normalisation / agrégation
# ---------------------------------------------------------------------------
def _first_value(mapping, keys, default=None):
    source = mapping or {}
    for key in keys:
        value = source.get(key)
        if value is not None and value != "":
            return value
    return default


def _to_float_or_none(value) -> "float | None":
    try:
        if value is None or value == "":
            return None
        return float(value)
    except (TypeError, ValueError):
        return None


def _to_float(value, default=0.0) -> float:
    parsed = _to_float_or_none(value)
    return float(default) if parsed is None else parsed


def _to_bool(value, default: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    if value is None or value == "":
        return default
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on", "oui"}
    return bool(value)


def _to_utc_naive_datetime(value) -> "datetime | None":
    dt: datetime | None = None
    if isinstance(value, datetime):
        dt = value
    elif value is not None and value != "":
        try:
            dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except ValueError:
            return None

    if dt is None:
        return None
    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


def _mean(values) -> float:
    cleaned = [v for v in values if v is not None]
    if not cleaned:
        return 0.0
    return round(float(sum(cleaned) / len(cleaned)), 2)


def normalize_records(records) -> list[dict]:
    rows = []
    for record in records or []:
        telemetry = record.get("telemetry") if isinstance(record.get("telemetry"), dict) else {}
        actuators = record.get("actuators") if isinstance(record.get("actuators"), dict) else {}
        rows.append({
            "deviceId": str(record.get("deviceId") or ""),
            "timestamp": _to_utc_naive_datetime(record.get("timestamp")) or record.get("timestamp"),
            "batchId": str(record.get("batchId") or ""),
            "day": str(record.get("day") or ""),
            "phase": str(record.get("phase") or ""),
            "offlineMode": _to_bool(_first_value(record, ["offlineMode"], False)),
            "temperatureC": _to_float_or_none(
                _first_value(record, ["temperatureC", "temperature"], telemetry.get("temperatureC"))
            ),
            "targetTempC": _to_float_or_none(
                _first_value(record, ["targetTempC", "targetTemperatureC"], telemetry.get("targetTempC"))
            ),
            "humidityPct": _to_float_or_none(
                _first_value(record, ["humidityPct", "humidity"], telemetry.get("humidityPct"))
            ),
            "targetHumidityPct": _to_float_or_none(
                _first_value(record, ["targetHumidityPct", "targetHumidity"], telemetry.get("targetHumidityPct"))
            ),
            "doorOpen": _to_bool(_first_value(record, ["doorOpen"], telemetry.get("doorOpen"))),
            "waterLevelLow": _to_bool(_first_value(record, ["waterLevelLow"], telemetry.get("waterLevelLow"))),
            "heaterOn": _to_bool(_first_value(record, ["heaterOn"], actuators.get("heaterOn"))),
            "humidifierOn": _to_bool(_first_value(record, ["humidifierOn"], actuators.get("humidifierOn"))),
            "fanOn": _to_bool(_first_value(record, ["fanOn"], actuators.get("fanOn"))),
            "turnerActive": _to_bool(_first_value(record, ["turnerActive"], actuators.get("turnerActive"))),
            "nextTurnInSec": _first_value(record, ["nextTurnInSec"], actuators.get("nextTurnInSec")),
        })
    return rows


# ---------------------------------------------------------------------------
# Construction des DataFrames / feuilles Excel
# ---------------------------------------------------------------------------
def build_synthese_kpi_frame(rows, alerts, batch_id: str, since, until) -> "pd.DataFrame":
    temps = [r["temperatureC"] for r in rows if r.get("temperatureC") is not None]
    humidities = [r["humidityPct"] for r in rows if r.get("humidityPct") is not None]
    target_temps = [r["targetTempC"] for r in rows if r.get("targetTempC") is not None]
    target_hums = [r["targetHumidityPct"] for r in rows if r.get("targetHumidityPct") is not None]

    summary = {
        "batchId": batch_id or "global",
        "periode_debut": since.strftime("%Y-%m-%d") if since else "",
        "periode_fin": until.strftime("%Y-%m-%d") if until else "",
        "nb_lignes": len(rows),
        "temperatureC_moyenne": _mean(temps),
        "temperatureC_max": round(max(temps), 2) if temps else 0.0,
        "temperatureC_min": round(min(temps), 2) if temps else 0.0,
        "temperatureC_cible_moyenne": _mean(target_temps),
        "humidityPct_moyenne": _mean(humidities),
        "humidityPct_max": round(max(humidities), 2) if humidities else 0.0,
        "humidityPct_min": round(min(humidities), 2) if humidities else 0.0,
        "humidityPct_cible_moyenne": _mean(target_hums),
        "doorOpen_count": sum(1 for r in rows if r.get("doorOpen")),
        "waterLevelLow_count": sum(1 for r in rows if r.get("waterLevelLow")),
        "offline_count": sum(1 for r in rows if r.get("offlineMode")),
        "heaterOn_count": sum(1 for r in rows if r.get("heaterOn")),
        "humidifierOn_count": sum(1 for r in rows if r.get("humidifierOn")),
        "fanOn_count": sum(1 for r in rows if r.get("fanOn")),
        "turnerActive_count": sum(1 for r in rows if r.get("turnerActive")),
        "alertes_count": len(alerts or []),
    }
    return pd.DataFrame([summary])


def build_suivi_horaire_frame(rows) -> "pd.DataFrame":
    columns = ["jour", "heure", "temperatureC_moyenne", "humidityPct_moyenne", "nb_lignes"]
    if not rows:
        return pd.DataFrame(columns=columns)
    frame = pd.DataFrame(rows)
    timestamps = pd.to_datetime(frame.get("timestamp"), errors="coerce", utc=True)
    frame["jour"] = timestamps.dt.strftime("%Y-%m-%d")
    frame["heure"] = timestamps.dt.hour
    hourly = (
        frame.groupby(["jour", "heure"], as_index=False)
        .agg(
            temperatureC_moyenne=("temperatureC", "mean"),
            humidityPct_moyenne=("humidityPct", "mean"),
            nb_lignes=("timestamp", "count"),
        )
        .sort_values(["jour", "heure"])
        .reset_index(drop=True)
    )
    hourly["temperatureC_moyenne"] = hourly["temperatureC_moyenne"].round(2)
    hourly["humidityPct_moyenne"] = hourly["humidityPct_moyenne"].round(2)
    return hourly[columns]


def build_journal_alertes_frame(alerts) -> "pd.DataFrame":
    columns = [
        "timestamp",
        "deviceId",
        "batchId",
        "phase",
        "type",
        "severity",
        "message",
        "temperatureC",
        "humidityPct",
        "heaterOn",
        "offlineMode",
    ]
    rows = []
    for alert in alerts or []:
        telemetry = alert.get("telemetry") if isinstance(alert.get("telemetry"), dict) else {}
        actuators = alert.get("actuators") if isinstance(alert.get("actuators"), dict) else {}
        rows.append({
            "timestamp": alert.get("timestamp") or alert.get("createdAt") or alert.get("date"),
            "deviceId": str(alert.get("deviceId") or ""),
            "batchId": str(alert.get("batchId") or ""),
            "phase": str(alert.get("phase") or ""),
            "type": str(_first_value(alert, ["type", "alertType", "code"], "info") or "info"),
            "severity": str(_first_value(alert, ["severity", "level"], "info") or "info"),
            "message": str(_first_value(alert, ["message", "description", "details"], "") or ""),
            "temperatureC": _to_float(
                _first_value(alert, ["temperatureC"], telemetry.get("temperatureC"))
            ),
            "humidityPct": _to_float(
                _first_value(alert, ["humidityPct"], telemetry.get("humidityPct"))
            ),
            "heaterOn": _to_bool(
                _first_value(alert, ["heaterOn"], actuators.get("heaterOn"))
            ),
            "offlineMode": _to_bool(alert.get("offlineMode")),
        })
    return pd.DataFrame(rows, columns=columns)


def build_parametres_cycle_frame(batch) -> "pd.DataFrame":
    row = {
        "batchId": str(batch.get("batchId") or "") if batch else "",
        "deviceId": str(batch.get("deviceId") or "") if batch else "",
        "phase": str(batch.get("phase") or "") if batch else "",
        "temperatureC_cible": _to_float(
            _first_value(batch, ["targetTempC", "targetTemperatureC", "temperatureC"], 37.5), 37.5
        ),
        "humidityPct_cible": _to_float(
            _first_value(batch, ["targetHumidityPct", "targetHumidity", "humidityPct"], 60.0), 60.0
        ),
        "offlineMode": _to_bool(_first_value(batch, ["offlineMode", "modeDegrade"], False), False),
    }
    return pd.DataFrame([row])


# ---------------------------------------------------------------------------
# Écriture et mise en forme Excel (openpyxl)
# ---------------------------------------------------------------------------
def _add_hourly_chart(ws) -> None:
    if ws.max_row < 3:
        return
    chart = LineChart()
    chart.title = "Évolution Horaire : Température (°C) & Humidité (%)"
    chart.style = 10
    chart.y_axis.title = "Valeur mesurée"
    chart.x_axis.title = "Heure"
    chart.width = 20
    chart.height = 11

    data = Reference(ws, min_col=3, min_row=1, max_col=4, max_row=ws.max_row)
    cats = Reference(ws, min_col=2, min_row=2, max_row=ws.max_row)
    chart.add_data(data, titles_from_data=True)
    chart.set_categories(cats)
    ws.add_chart(chart, "G2")


def write_excel(path, sheets) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)

    header_fill = PatternFill(start_color="1F4E78", end_color="1F4E78", fill_type="solid")
    header_font = Font(name="Calibri", size=11, color="FFFFFF", bold=True)
    zebra_fill = PatternFill(start_color="F4F7FA", end_color="F4F7FA", fill_type="solid")
    thin_side = Side(style="thin", color="D9E1EC")
    cell_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)

    with pd.ExcelWriter(path, engine="openpyxl") as writer:
        for sheet_name, frame in sheets:
            frame.to_excel(writer, sheet_name=sheet_name, index=False)
            ws = writer.sheets[sheet_name]
            ws.views.sheetView[0].showGridLines = True
            ws.freeze_panes = "A2"

            if ws.max_row >= 1 and ws.max_column >= 1:
                ws.auto_filter.ref = ws.dimensions

            for cell in ws[1]:
                cell.fill = header_fill
                cell.font = header_font
                cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
                cell.border = cell_border
            ws.row_dimensions[1].height = 26

            for row_idx, row in enumerate(ws.iter_rows(min_row=2, max_row=ws.max_row), start=2):
                ws.row_dimensions[row_idx].height = 20
                is_even = row_idx % 2 == 0
                for cell in row:
                    cell.border = cell_border
                    if is_even:
                        cell.fill = zebra_fill
                    if isinstance(cell.value, float):
                        cell.number_format = "0.00"
                        cell.alignment = Alignment(horizontal="right", vertical="center")
                    elif isinstance(cell.value, int) and not isinstance(cell.value, bool):
                        cell.number_format = "#,##0"
                        cell.alignment = Alignment(horizontal="right", vertical="center")
                    elif isinstance(cell.value, datetime):
                        cell.number_format = "yyyy-mm-dd hh:mm:ss"
                        cell.alignment = Alignment(horizontal="center", vertical="center")
                    else:
                        cell.alignment = Alignment(horizontal="left", vertical="center")

            for col in ws.columns:
                col_letter = col[0].column_letter
                max_len = max(len(str(cell.value or "")) for cell in col)
                ws.column_dimensions[col_letter].width = min(max(max_len + 5, 14), 38)

            if sheet_name == "Suivi_Horaire":
                _add_hourly_chart(ws)


# ---------------------------------------------------------------------------
# Point d'entrée
# ---------------------------------------------------------------------------
def main(argv=None) -> int:
    args = parse_args(argv)
    _load_env()

    output_dir = (
        Path((args.output_dir or "").strip())
        if (args.output_dir or "").strip()
        else DEFAULT_OUTPUT_DIR
    )
    output_dir.mkdir(parents=True, exist_ok=True)

    days = int(args.days) if args.days and args.days > 0 else 30
    batch_id = (args.batch_id or "").strip()
    device_id = (args.device_id or "").strip()

    client = MongoClient(
        _mongo_uri(),
        serverSelectionTimeoutMS=10000,
        connectTimeoutMS=8000,
        socketTimeoutMS=45000,
    )
    try:
        db = client[_mongo_db()]

        until = datetime.now(timezone.utc).replace(tzinfo=None)
        since = until - timedelta(days=days)

        batch = fetch_batch(db, batch_id)
        if batch is not None:
            batch_start = _to_utc_naive_datetime(
                _first_value(batch, ["startDate", "start", "dateDebut", "debut", "createdAt"])
            )
            batch_end = _to_utc_naive_datetime(
                _first_value(batch, ["endDate", "end", "dateFin", "fin", "updatedAt"])
            )
            if batch_start:
                since = batch_start
            if batch_end:
                until = batch_end

        records = list(fetch_telemetry(db, batch_id, since, device_id))
        alerts = list(fetch_alerts(db, batch_id))

        rows = normalize_records(records)

        sheets = [
            ("Synthese_KPI", build_synthese_kpi_frame(rows, alerts, batch_id, since, until)),
            ("Suivi_Horaire", build_suivi_horaire_frame(rows)),
            ("Journal_Alertes", build_journal_alertes_frame(alerts)),
            ("Parametres_Cycle", build_parametres_cycle_frame(batch)),
        ]

        batch_tag = batch_id or "global"
        output_file = output_dir / f"rapport_{batch_tag}_{days}j.xlsx"
        write_excel(output_file, sheets)

        print(json.dumps([str(output_file.resolve())]))
        return 0
    finally:
        client.close()


def run(argv=None) -> int:
    try:
        return main(argv)
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"error": str(exc)}), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(run())