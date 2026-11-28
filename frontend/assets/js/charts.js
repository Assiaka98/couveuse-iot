/**
 * @file frontend/assets/js/charts.js
 * @desc Graphique Chart.js temps réel — température (°C) & humidité (%) pour le suivi incubation.
 */

var incubationChart = null;
var chartMaxPoints = 60;

function initChart(canvasId) {
  var canvas = document.getElementById(canvasId);
  if (!canvas) return null;
  if (incubationChart) {
    try { incubationChart.destroy(); } catch (e) { incubationChart = null; }
  }
  if (typeof Chart === "undefined") {
    var status = document.getElementById("chartStatus");
    if (status) status.textContent = "Graphique indisponible (Chart.js non chargé)";
    return null;
  }
  incubationChart = new Chart(canvas.getContext("2d"), {
    type: "line",
    data: {
      labels: [],
      datasets: [
        {
          id: "temp",
          label: "Température (°C)",
          data: [],
          borderColor: "#58a6ff",
          backgroundColor: "rgba(88, 166, 255, 0.12)",
          borderWidth: 2,
          tension: 0.3,
          fill: true,
          pointRadius: 2,
          pointHitRadius: 6,
        },
        {
          id: "hum",
          label: "Humidité (%)",
          data: [],
          borderColor: "#f0883e",
          backgroundColor: "rgba(240, 136, 62, 0.10)",
          borderWidth: 2,
          tension: 0.3,
          fill: true,
          pointRadius: 2,
          pointHitRadius: 6,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "nearest", intersect: false },
      plugins: {
        legend: { display: true, position: "top", labels: { boxWidth: 10, color: "#9ca3af", font: { size: 10 } } },
      },
      scales: {
        x: { type: "linear", display: false, min: "dataMin", max: "dataMax" },
        y: {
          min: 30,
          max: 45,
          grid: { color: "rgba(48, 54, 61, 0.5)" },
          ticks: { color: "#6b7280", font: { size: 10 } },
        },
      },
    },
  });
  return incubationChart;
}

function updateTelemetryChart(point) {
  if (!incubationChart) return;
  if (!point) return;
  var t = point.temperatureC == null ? null : Number(point.temperatureC);
  var h = point.humidityPct == null ? null : Number(point.humidityPct);
  if (t == null && h == null) return;

  var timestamp = point.timestamp != null ? new Date(point.timestamp).getTime() : null;
  var label = timestamp ? new Date(timestamp).toLocaleTimeString("fr-FR", { hour12: false }) : String(incubationChart.data.labels.length);
  incubationChart.data.labels.push(label);

  var tempDs = incubationChart.data.datasets[0];
  var humDs = incubationChart.data.datasets[1];
  tempDs.data.push(t);
  humDs.data.push(h);

  if (incubationChart.data.labels.length > chartMaxPoints) {
    var excess = incubationChart.data.labels.length - chartMaxPoints;
    incubationChart.data.labels.splice(0, excess);
    tempDs.data.splice(0, excess);
    humDs.data.splice(0, excess);
  }
  incubationChart.update();
}

function resetTelemetryChart() {
  if (!incubationChart) return;
  incubationChart.data.labels = [];
  incubationChart.data.datasets[0].data = [];
  incubationChart.data.datasets[1].data = [];
  incubationChart.update();
}

function setChartStatus(text) {
  var el = document.getElementById("chartStatus");
  if (el) el.textContent = text || "En attente de données…";
}
