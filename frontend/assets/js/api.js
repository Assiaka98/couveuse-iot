/**
 * @file frontend/assets/js/api.js
 * @desc API backend Express : génération + téléchargement du rapport Excel
 * (GET /api/export/excel?batchId=...&days=... puis GET /api/export/excel/:fileName).
 */

var API_BASE = (typeof window !== "undefined" && window.location && window.location.origin) ? window.location.origin : "http://localhost:3000";
var excelDownloadState = { loading: false };

async function apiFetch(path, options) {
  options = options || {};
  var headers = Object.assign({}, options.headers || {});
  if (options.body) headers["Content-Type"] = "application/json";
  var res = await fetch(API_BASE + path, {
    method: options.method || "GET",
    headers: headers,
    body: options.body,
  });
  var data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!res.ok) {
    var errMsg = (data && data.error) ? data.error : ("Erreur HTTP " + res.status);
    throw new Error(errMsg);
  }
  return data;
}

/**
 * Télécharge le rapport Excel multi-onglets.
 * - batchId : optionnel (vide = analyse globale)
 * - days    : fenêtre d'analyse (défaut 30)
 * - GET /api/export/excel?batchId=..&days=..  -> { status, files }
 * - GET /api/export/excel/:fileName        -> .xlsx (download)
 */
async function downloadExcelReport(batchId, days) {
  if (excelDownloadState.loading) {
    if (typeof logSyncEvent === "function") logSyncEvent("warn", "Téléchargement du rapport déjà en cours");
    return null;
  }
  var btn = document.getElementById("excelDownloadBtn");
  var statusEl = document.getElementById("excelStatus");
  excelDownloadState.loading = true;
  if (btn) { btn.disabled = true; btn.classList.add("opacity-60"); btn.classList.add("cursor-not-allowed"); btn.textContent = "Génération du rapport…"; }
  if (statusEl) { statusEl.textContent = "Génération du rapport Excel…"; statusEl.className = "text-xs font-mono text-amber-400"; }

  try {
    var bId = typeof batchId === "string" ? batchId.trim() : (((document.getElementById("batchIdInput") || {}).value) || "").trim();
    var parsedDays = Number(days);
    var d = Number.isFinite(parsedDays) && parsedDays > 0 ? parsedDays : (parseInt((document.getElementById("daysInput") || {}).value, 10) || 30);

    var params = new URLSearchParams();
    if (bId) params.append("batchId", bId);
    params.append("days", String(d));

    var data = await apiFetch("/api/export/excel?" + params.toString());
    if (!data || data.status !== "ok") {
      throw new Error((data && data.error) || "Réponse d'export inattendue");
    }
    var files = Array.isArray(data.files) ? data.files : [];
    if (!files.length) throw new Error("Aucun fichier Excel retourné par le serveur");

    var fileName = String(files[0]).split("/").pop();
    var a = document.createElement("a");
    a.href = API_BASE + "/api/export/excel/" + encodeURIComponent(fileName);
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();

    if (typeof logSyncEvent === "function") logSyncEvent("info", "Rapport Excel généré : " + fileName);
    if (typeof showNotification === "function") showNotification("Rapport Excel généré : " + fileName, "success");
    return fileName;
  } catch (err) {
    var msg = (err && err.message) ? err.message : "Erreur inconnue";
    if (typeof logSyncEvent === "error") logSyncEvent("error", "Échec génération rapport Excel : " + msg);
    if (typeof showNotification === "function") showNotification("Échec génération du rapport Excel : " + msg, "error");
    return null;
  } finally {
    excelDownloadState.loading = false;
    if (btn) { btn.disabled = false; btn.classList.remove("opacity-60"); btn.classList.remove("cursor-not-allowed"); btn.textContent = "Télécharger le rapport Excel"; }
    if (statusEl) { statusEl.textContent = "Prêt"; statusEl.className = "text-xs font-mono text-gray-400"; }
  }
}

async function fetchLastTelemetry() {
  try {
    var data = await apiFetch("/api/telemetry/last");
    return (data && data.last) ? data.last : null;
  } catch (e) {
    return null;
  }
}
