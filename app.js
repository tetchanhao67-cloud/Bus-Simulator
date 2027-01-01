const REPORT_STORAGE_LIMIT = 100;
const REPORT_STORAGE_KEY = "nishitetsu_daily_reports_v1";
const REPORT_OVERFLOW_STORAGE_KEY = "nishitetsu_daily_reports_overflow_v1";
const ROUTE_GEOMETRY_CACHE_PREFIX = "nishitetsu_route_geom_v1_";
const SUPPORTED_REPORT_ARCHIVE_KINDS = new Set(["backup", "overflow_archive"]);

/*
 * 全エリア拡張用マスタ
 * ここに渡してもらった各PDF（福岡・北九州・鳥栖・佐賀・大牟田・古賀・筑紫野など）の
 * 西鉄バス一般路線を同じ形式で追加していけば、そのまま地図＋運転デッキで動く。
 */
const AREAS = {
  kurume: {
    name: "久留米エリア（久留米・八女・大川・小郡・善導寺）",
    shifts: {
      KURUME_35_3_A: {
        id: "KURUME_35_3_A",
        label: "A仕業（07:10〜 35→3番 JR久留米〜のぞえの丘）",
        depot: "久留米営業所",
        routeLabel: "35番→3番（西鉄久留米切替）",
        startMin: 7 * 60 + 10,
        stops: [
          { name: "JR久留米駅", routeCode: "35", scheduledMin: 7 * 60 + 10, speedLimit: 40, lat: 33.3207, lng: 130.5036 },
          { name: "市役所前", routeCode: "35", scheduledMin: 7 * 60 + 16, speedLimit: 40, lat: 33.3198, lng: 130.5082 },
          { name: "西鉄久留米（35→3番切替）", routeCode: "35-3", scheduledMin: 7 * 60 + 23, speedLimit: 40, lat: 33.3189, lng: 130.5177 },
          { name: "諏訪野町五丁目", routeCode: "3", scheduledMin: 7 * 60 + 30, speedLimit: 50, lat: 33.3075, lng: 130.5162 },
          { name: "のぞえの丘病院", routeCode: "3", scheduledMin: 7 * 60 + 42, speedLimit: 40, lat: 33.2682, lng: 130.5315 }
        ]
      },
      KURUME_35_B: {
        id: "KURUME_35_B",
        label: "B仕業（08:30〜 35番 JR久留米〜西鉄久留米）",
        depot: "久留米営業所",
        routeLabel: "35番（JR久留米〜西鉄久留米）",
        startMin: 8 * 60 + 30,
        stops: [
          { name: "JR久留米駅", routeCode: "35", scheduledMin: 8 * 60 + 30, speedLimit: 40, lat: 33.3207, lng: 130.5036 },
          { name: "六ツ門・シティプラザ前", routeCode: "35", scheduledMin: 8 * 60 + 37, speedLimit: 40, lat: 33.3176, lng: 130.5105 },
          { name: "西鉄久留米", routeCode: "35", scheduledMin: 8 * 60 + 44, speedLimit: 40, lat: 33.3189, lng: 130.5177 }
        ]
      }
    }
  },
  fukuoka: { name: "福岡都市圏（順次追加）", shifts: {} },
  kitakyushu: { name: "北九州都市圏（順次追加）", shifts: {} },
  tosu: { name: "鳥栖エリア（順次追加）", shifts: {} },
  saga: { name: "佐賀エリア（順次追加）", shifts: {} },
  omuta: { name: "大牟田エリア（順次追加）", shifts: {} },
  koga: { name: "古賀エリア（順次追加）", shifts: {} },
  chikushino: { name: "筑紫野エリア（順次追加）", shifts: {} }
};

let selectedReportDepot = "ALL";
let lastOverflowArchive = null;
let lastOverflowStorageError = "";
let lastReportStorageError = "";
let pendingJsonRestoreMode = "merge";
let toastTimerId = null;
let urgentToastUntil = 0;

let mapInstance = null;
let routePolyline = null;
let busMarker = null;
let stopMarkers = [];

let dutyState = {
  phase: "pre_roll_call",
  areaId: "kurume",
  shiftId: "KURUME_35_3_A",
  busNumber: "9412",
  preAlc: "0.00",
  health: "ok",
  stopIndex: 0,
  clockMin: 7 * 60 + 10,
  speed: 0,
  midDoorOpen: false,
  frontDoorOpen: false,
  signal: "green",
  redLights: 0,
  speedViolations: 0,
  doorStartViolations: 0,
  passengersBoarded: 0,
  passengersAlighted: 0,
  events: []
};

const areaSelect = document.getElementById("areaSelect");
const shiftSelect = document.getElementById("shiftSelect");
const btnExportJson = document.getElementById("btnExportJson");
const btnExportCsv = document.getElementById("btnExportCsv");
const btnRestoreJsonMerge = document.getElementById("btnRestoreJsonMerge");
const btnRestoreJsonReplace = document.getElementById("btnRestoreJsonReplace");
const inputRestoreJson = document.getElementById("inputRestoreJson");
const btnRedownloadOverflow = document.getElementById("btnRedownloadOverflow");
const btnRestoreOverflow = document.getElementById("btnRestoreOverflow");
const reportStorageMeta = document.getElementById("reportStorageMeta");
const reportOverflowMeta = document.getElementById("reportOverflowMeta");
const mapRouteStatus = document.getElementById("mapRouteStatus");

function getCurrentShift() {
  const area = AREAS[dutyState.areaId] || AREAS.kurume;
  return area.shifts[dutyState.shiftId] || AREAS.kurume.shifts.KURUME_35_3_A;
}

function populateAreaAndShiftSelects() {
  if (!areaSelect || !shiftSelect) return;
  areaSelect.innerHTML = Object.entries(AREAS)
    .map(([id, area]) => `<option value="${id}">${area.name}</option>`)
    .join("");
  areaSelect.value = dutyState.areaId;
  refreshShiftOptions();
}

function refreshShiftOptions() {
  const area = AREAS[areaSelect.value] || AREAS.kurume;
  const entries = Object.values(area.shifts);
  if (entries.length === 0) {
    shiftSelect.innerHTML = `<option value="">（このエリアの路線は順次追加予定）</option>`;
    return;
  }
  shiftSelect.innerHTML = entries
    .map((s) => `<option value="${s.id}">${s.label}</option>`)
    .join("");
  if (area.shifts[dutyState.shiftId]) {
    shiftSelect.value = dutyState.shiftId;
  } else {
    dutyState.shiftId = entries[0].id;
  }
}

areaSelect?.addEventListener("change", () => {
  dutyState.areaId = areaSelect.value;
  refreshShiftOptions();
});

function showToast(message, options = {}) {
  const toast = document.getElementById("toast");
  if (!toast) return;
  const urgent = Boolean(options.urgent);
  const now = Date.now();
  if (!urgent && now < urgentToastUntil) return;
  toast.textContent = message;
  toast.classList.add("is-visible");
  toast.classList.toggle("is-urgent", urgent);
  if (urgent) urgentToastUntil = now + 7000;
  if (toastTimerId) clearTimeout(toastTimerId);
  toastTimerId = setTimeout(() => {
    toast.classList.remove("is-visible", "is-urgent");
    toastTimerId = null;
  }, urgent ? 7000 : 3500);
}

function revealElementForUrgentAction(el) {
  if (!el) return;
  let parent = el.parentElement;
  while (parent) {
    if (parent.tagName === "DETAILS" && !parent.open) parent.open = true;
    if (parent.hasAttribute("hidden")) parent.removeAttribute("hidden");
    parent = parent.parentElement;
  }
  el.focus({ preventScroll: true });
}

function formatDownloadTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function formatReportHeaderTimestamp(date = new Date()) {
  return date.toISOString().replace("T", " ").slice(0, 19);
}

function formatDelayLabel(totalSec) {
  const safe = Math.max(0, Number(totalSec) || 0);
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return mins > 0 ? `${mins}分${secs}秒` : `${secs}秒`;
}

function formatClockMin(totalMin) {
  const m = ((Math.floor(totalMin) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

function addDutyEvent(text) {
  dutyState.events.unshift(`${formatClockMin(dutyState.clockMin)} ${text}`);
  dutyState.events = dutyState.events.slice(0, 6);
}

function setPhase(phase) {
  dutyState.phase = phase;
  const labels = {
    pre_roll_call: "出勤点呼",
    driving: "乗務中",
    post_roll_call: "退勤点呼",
    off_duty: "退勤済"
  };
  document.getElementById("dutyPhaseBadge").textContent = labels[phase] || phase;
  document.getElementById("panelPreRollCall").classList.toggle("is-hidden", phase !== "pre_roll_call");
  document.getElementById("panelDriving").classList.toggle("is-hidden", phase !== "driving");
  document.getElementById("panelPostRollCall").classList.toggle("is-hidden", phase !== "post_roll_call");
  document.getElementById("panelOffDuty").classList.toggle("is-hidden", phase !== "off_duty");
}

/* --- リアル地図（Leaflet + OSRM道路ルートキャッシュ） --- */
function initRouteMap() {
  if (typeof L === "undefined") {
    if (mapRouteStatus) mapRouteStatus.textContent = "経路読込: Leaflet未読込（通信環境を確認）";
    return;
  }
  if (!mapInstance) {
    mapInstance = L.map("routeMap").setView([33.3189, 130.5177], 13);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors"
    }).addTo(mapInstance);
  }
  setTimeout(() => mapInstance.invalidateSize(), 150);
}

async function fetchRoadGeometry(shift) {
  const cacheKey = `${ROUTE_GEOMETRY_CACHE_PREFIX}${shift.id}`;
  try {
    const cached = localStorage.getItem(cacheKey);
    if (cached) {
      const coords = JSON.parse(cached);
      if (Array.isArray(coords) && coords.length > 1) {
        if (mapRouteStatus) mapRouteStatus.textContent = `経路読込: 保存済道路ルート（${coords.length}点）`;
        return coords;
      }
    }
  } catch (e) {}

  const waypoints = shift.stops.map((s) => `${s.lng},${s.lat}`).join(";");
  const url = `https://router.project-osrm.org/route/v1/driving/${waypoints}?overview=full&geometries=geojson`;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const coords = data?.routes?.[0]?.geometry?.coordinates?.map(([lng, lat]) => [lat, lng]);
    if (Array.isArray(coords) && coords.length > 1) {
      try { localStorage.setItem(cacheKey, JSON.stringify(coords)); } catch (e) {}
      if (mapRouteStatus) mapRouteStatus.textContent = `経路読込: 道路ルート取得済（${coords.length}点）`;
      return coords;
    }
  } catch (e) {}

  if (mapRouteStatus) mapRouteStatus.textContent = "経路読込: 直線フォールバック表示（通信制限・オフライン時）";
  return shift.stops.map((s) => [s.lat, s.lng]);
}

async function renderShiftOnMap(shift) {
  initRouteMap();
  if (!mapInstance) return;

  if (routePolyline) mapInstance.removeLayer(routePolyline);
  if (busMarker) mapInstance.removeLayer(busMarker);
  stopMarkers.forEach((m) => mapInstance.removeLayer(m));
  stopMarkers = [];

  const coords = await fetchRoadGeometry(shift);
  routePolyline = L.polyline(coords, { color: "#38bdf8", weight: 5, opacity: 0.9 }).addTo(mapInstance);

  shift.stops.forEach((s, i) => {
    const marker = L.circleMarker([s.lat, s.lng], {
      radius: 6,
      color: "#f8fafc",
      fillColor: i === shift.stops.length - 1 ? "#f97316" : "#0ea5e9",
      fillOpacity: 1,
      weight: 2
    })
      .bindPopup(`${i + 1}. ${s.name}（${s.routeCode}番 / 定刻 ${formatClockMin(s.scheduledMin)}）`)
      .addTo(mapInstance);
    stopMarkers.push(marker);
  });

  const first = shift.stops[0];
  busMarker = L.circleMarker([first.lat, first.lng], {
    radius: 9,
    color: "#fef08a",
    fillColor: "#eab308",
    fillOpacity: 1,
    weight: 3
  })
    .bindTooltip(`西鉄バス ${dutyState.busNumber}号車`, { direction: "top" })
    .addTo(mapInstance);

  mapInstance.fitBounds(routePolyline.getBounds(), { padding: [24, 24] });
}

function moveBusMarkerToCurrentStop() {
  if (!busMarker || !mapInstance) return;
  const shift = getCurrentShift();
  const stop = shift.stops[Math.min(dutyState.stopIndex, shift.stops.length - 1)];
  busMarker.setLatLng([stop.lat, stop.lng]);
  mapInstance.panTo([stop.lat, stop.lng], { animate: true });
}

function renderDrivingHud() {
  const shift = getCurrentShift();
  const stop = shift.stops[Math.min(dutyState.stopIndex, shift.stops.length - 1)];
  const violations = dutyState.redLights + dutyState.speedViolations + dutyState.doorStartViolations;

  document.getElementById("hudRoute").textContent = `${stop.routeCode}番 → ${shift.stops[shift.stops.length - 1].name}`;
  document.getElementById("hudClock").textContent = `${formatClockMin(dutyState.clockMin)} / ${formatClockMin(stop.scheduledMin)}`;
  document.getElementById("hudSpeed").textContent = `${dutyState.speed} km/h / ${stop.speedLimit}`;
  document.getElementById("hudSignal").textContent = `${dutyState.signal === "red" ? "赤信号" : "青信号"}・違反${violations}`;
  document.getElementById("hudStopProgress").textContent = `停留所 ${dutyState.stopIndex + 1} / ${shift.stops.length}`;
  document.getElementById("hudNextStop").textContent = stop.name;

  const midEl = document.getElementById("doorMidBadge");
  const frontEl = document.getElementById("doorFrontBadge");
  midEl.textContent = `中ドア: ${dutyState.midDoorOpen ? "開" : "閉"}`;
  frontEl.textContent = `前ドア: ${dutyState.frontDoorOpen ? "開" : "閉"}`;
  midEl.classList.toggle("is-open", dutyState.midDoorOpen);
  frontEl.classList.toggle("is-open", dutyState.frontDoorOpen);

  document.getElementById("ruleEventList").innerHTML = dutyState.events.map((e) => `<li>${e}</li>`).join("");
  moveBusMarkerToCurrentStop();
}

function getCurrentDelaySec() {
  const shift = getCurrentShift();
  const lastStop = shift.stops[shift.stops.length - 1];
  return Math.max(0, (dutyState.clockMin - lastStop.scheduledMin) * 60);
}

/* --- 既存ストレージ・復元系（維持） --- */
function normalizeReportEntry(item, idx = 0) {
  if (!item || typeof item !== "object") return null;
  const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : `report_${idx + 1}`;
  const depot = typeof item.depot === "string" && item.depot.trim() ? item.depot.trim() : "久留米営業所";
  const redLights = Math.max(0, Number(item.redLights) || 0);
  const delaySec = Math.max(0, Number(item.delaySec) || 0);
  const status = item.status === "review" ? "review" : "clean";
  return { ...item, id, depot, redLights, delaySec, status };
}

function getDailyReportsTotals(reports) {
  const list = Array.isArray(reports) ? reports : [];
  let totalRedLights = 0, totalDelaySec = 0, cleanCount = 0, reviewCount = 0;
  for (const r of list) {
    totalRedLights += Math.max(0, Number(r.redLights) || 0);
    totalDelaySec += Math.max(0, Number(r.delaySec) || 0);
    if (r.status === "review") reviewCount += 1;
    else cleanCount += 1;
  }
  return { count: list.length, totalRedLights, totalDelaySec, totalDelayLabel: formatDelayLabel(totalDelaySec), cleanCount, reviewCount };
}

function loadDailyReports() {
  try {
    const raw = localStorage.getItem(REPORT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : parsed && parsed.reports;
    return Array.isArray(list) ? list.map((item, idx) => normalizeReportEntry(item, idx)).filter(Boolean) : [];
  } catch (e) {
    return [];
  }
}

function updateReportStorageButtonState() {
  const needsUrgentBackup = Boolean(lastReportStorageError);
  if (btnExportJson) {
    btnExportJson.textContent = needsUrgentBackup ? "JSONバックアップ!" : "JSONバックアップ";
    btnExportJson.classList.toggle("needs-urgent-dl", needsUrgentBackup);
    btnExportJson.setAttribute("aria-live", needsUrgentBackup ? "assertive" : "polite");
  }
  if (reportStorageMeta) {
    reportStorageMeta.textContent = needsUrgentBackup
      ? `本体保存: 失敗（${lastReportStorageError} / 要JSONバックアップ）`
      : "本体保存: 正常";
    reportStorageMeta.classList.toggle("needs-urgent-dl", needsUrgentBackup);
  }
}

function saveDailyReportsToStorage(reports) {
  const list = Array.isArray(reports) ? reports : [];
  let persisted = false, errorMessage = "";
  try {
    localStorage.setItem(REPORT_STORAGE_KEY, JSON.stringify(list));
    persisted = true;
    lastReportStorageError = "";
  } catch (e) {
    errorMessage = e?.name || "StorageError";
    lastReportStorageError = errorMessage;
  }
  updateReportStorageButtonState();
  if (!persisted) {
    revealElementForUrgentAction(btnExportJson);
    showToast(`自動保存失敗（${errorMessage}）。「JSONバックアップ!」から保存してください。`, { urgent: true });
  }
  return { ok: persisted, persisted, reason: errorMessage };
}

function sanitizeReportScopeSegment(scopeDepot) {
  if (!scopeDepot || scopeDepot === "ALL") return "all_depots";
  return String(scopeDepot).replace(/[\\/:*?"<>|\s]+/g, "_");
}

function buildReportExportFilename(kind, scopeDepot, extension) {
  return `nishitetsu_daily_reports_${kind}_${sanitizeReportScopeSegment(scopeDepot)}_${formatDownloadTimestamp()}.${extension}`;
}

function downloadTextFile(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.setAttribute("download", filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return filename;
  } catch (e) {
    URL.revokeObjectURL(url);
    return null;
  }
}

function buildReportExportPayload(reports, kind, options = {}) {
  const list = Array.isArray(reports) ? reports : [];
  const totals = getDailyReportsTotals(list);
  return {
    app: "nishitetsu_bus_sim",
    version: 1,
    kind,
    [options.timestampField || "exportedAt"]: options.timestampValue || formatReportHeaderTimestamp(),
    scopeDepot: options.scopeDepot || selectedReportDepot || "ALL",
    storageLimit: REPORT_STORAGE_LIMIT,
    totals,
    ...(options.restoreMode ? { restoreMode: options.restoreMode } : {}),
    reports: list
  };
}

function validateReportArchivePayload(parsed) {
  if (Array.isArray(parsed)) return { ok: true, kind: "raw_array", scopeDepot: "ALL", reports: parsed, warnings: [] };
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.reports)) {
    return { ok: false, reason: "reports 配列が見つかりません。" };
  }
  const warnings = [];
  if (parsed.kind && !SUPPORTED_REPORT_ARCHIVE_KINDS.has(parsed.kind)) warnings.push(`未確認の種別: ${parsed.kind}`);
  return { ok: true, kind: parsed.kind || "unknown", scopeDepot: parsed.scopeDepot || "ALL", reports: parsed.reports, warnings };
}

function loadLastOverflowArchive() {
  if (lastOverflowArchive && lastOverflowArchive.reports?.length) return lastOverflowArchive;
  try {
    const raw = localStorage.getItem(REPORT_OVERFLOW_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const check = validateReportArchivePayload(parsed);
    if (!check.ok || !check.reports.length) return null;
    lastOverflowArchive = { ...parsed, scopeDepot: check.scopeDepot, reports: check.reports };
    return lastOverflowArchive;
  } catch (e) {
    return null;
  }
}

function clearLastOverflowArchive() {
  lastOverflowArchive = null;
  lastOverflowStorageError = "";
  try { localStorage.removeItem(REPORT_OVERFLOW_STORAGE_KEY); } catch (e) {}
  updateOverflowButtonState();
}

function saveLastOverflowArchive(payload) {
  const check = validateReportArchivePayload(payload);
  if (!check.ok || !check.reports.length) return { ok: false, persisted: false, payload: null };
  const normalized = buildReportExportPayload(check.reports, "overflow_archive", {
    restoreMode: payload.restoreMode || "overflow_merge",
    scopeDepot: payload.scopeDepot || check.scopeDepot,
    timestampField: "archivedAt",
    timestampValue: payload.archivedAt || formatReportHeaderTimestamp()
  });
  lastOverflowArchive = normalized;
  let persisted = false, errorMessage = "";
  try {
    localStorage.setItem(REPORT_OVERFLOW_STORAGE_KEY, JSON.stringify(normalized));
    persisted = true;
    lastOverflowStorageError = "";
  } catch (e) {
    errorMessage = e?.name || "StorageError";
    lastOverflowStorageError = errorMessage;
  }
  updateOverflowButtonState();
  if (!persisted) {
    revealElementForUrgentAction(btnRedownloadOverflow);
    showToast(`退避保存失敗（${errorMessage}）。「退避DL (${normalized.reports.length})!」から保存してください。`, { urgent: true });
  }
  return { ok: true, persisted, reason: errorMessage, payload: normalized };
}

function updateOverflowButtonState() {
  const archive = loadLastOverflowArchive();
  const count = archive?.reports?.length || 0;
  const urgent = count > 0 && Boolean(lastOverflowStorageError);
  if (btnRedownloadOverflow) {
    btnRedownloadOverflow.disabled = count === 0;
    btnRedownloadOverflow.textContent = urgent ? `退避DL (${count})!` : `退避DL (${count})`;
    btnRedownloadOverflow.classList.toggle("needs-urgent-dl", urgent);
  }
  if (btnRestoreOverflow) btnRestoreOverflow.disabled = count === 0;
  if (reportOverflowMeta) {
    reportOverflowMeta.textContent = count > 0
      ? `退避ログ: ${count}件（保存: ${archive.archivedAt || "日時不明"}${urgent ? " / 要DL" : ""}）`
      : "退避ログ: なし";
    reportOverflowMeta.classList.toggle("needs-urgent-dl", urgent);
  }
}

function archiveAndMaybeDownloadTruncatedReports(truncatedReports, mode, targetDepot) {
  if (!truncatedReports?.length) return { notice: "" };
  const rawPayload = buildReportExportPayload(truncatedReports, "overflow_archive", {
    restoreMode: mode,
    scopeDepot: targetDepot || "ALL",
    timestampField: "archivedAt"
  });
  const saveResult = saveLastOverflowArchive(rawPayload);
  const dlNow = window.confirm(`上限（${REPORT_STORAGE_LIMIT}件）を超えた ${truncatedReports.length}件 を退避しました。JSONを今すぐダウンロードしますか？`);
  if (!dlNow) return { notice: ` / 退避保持のみ（${truncatedReports.length}件）` };
  const file = downloadTextFile(
    JSON.stringify(saveResult.payload || rawPayload, null, 2),
    buildReportExportFilename("overflow", targetDepot || "ALL", "json"),
    "application/json;charset=utf-8;"
  );
  if (file) { lastOverflowStorageError = ""; updateOverflowButtonState(); return { notice: ` / 退避DL済 ${file}` }; }
  return { notice: " / 退避DL要確認" };
}

function mergeDailyReports(existingReports, rawList) {
  const map = new Map();
  (existingReports || []).forEach((item, idx) => {
    const norm = normalizeReportEntry(item, idx);
    if (norm) map.set(norm.id, norm);
  });
  let added = 0, updated = 0;
  rawList.forEach((item, idx) => {
    const norm = normalizeReportEntry(item, idx);
    if (!norm) return;
    if (map.has(norm.id)) { map.set(norm.id, { ...map.get(norm.id), ...norm }); updated += 1; }
    else { map.set(norm.id, norm); added += 1; }
  });
  const all = Array.from(map.values());
  return {
    merged: all.slice(0, REPORT_STORAGE_LIMIT),
    added,
    updated,
    truncatedCount: Math.max(0, all.length - REPORT_STORAGE_LIMIT),
    truncatedReports: all.slice(REPORT_STORAGE_LIMIT)
  };
}

function renderDailyReports() {
  const el = document.getElementById("dailyReportList");
  if (!el) return;
  const reports = loadDailyReports();
  const latest = reports[0];
  const latestText = latest
    ? ` / 最新: ${latest.shiftId || ""} ${latest.routeLabel || ""}（赤信号${latest.redLights}・遅延${formatDelayLabel(latest.delaySec)}）`
    : "";
  el.textContent = `保存中: ${reports.length}件（上限 ${REPORT_STORAGE_LIMIT}件）${latestText}`;
}

function finalizeDutyAndSaveReport(runSummary = {}) {
  const existing = loadDailyReports();
  const { merged, added, updated, truncatedCount, truncatedReports } = mergeDailyReports(existing, [runSummary]);
  const saveResult = saveDailyReportsToStorage(merged);
  const overflowNotice = truncatedCount > 0
    ? archiveAndMaybeDownloadTruncatedReports(truncatedReports, "merge", runSummary.depot).notice
    : "";
  renderDailyReports();
  updateReportStorageButtonState();
  updateOverflowButtonState();
  showToast(`乗務日報を保存（新規${added}・更新${updated}${overflowNotice}）`, { urgent: !saveResult.persisted });
}

/* --- 点呼・運転操作 --- */
document.getElementById("btnStartDuty")?.addEventListener("click", () => {
  const alc = document.getElementById("alcCheckSelect").value;
  if (alc !== "0.00") return showToast("アルコール検知が0.00ではないため乗務開始できません。", { urgent: true });
  const area = AREAS[areaSelect.value];
  const shiftId = shiftSelect.value;
  if (!area || !shiftId || !area.shifts[shiftId]) {
    return showToast("選択したエリアの路線データは順次追加予定です。今は久留米エリアを選んでください。");
  }
  const shift = area.shifts[shiftId];
  dutyState = {
    phase: "driving",
    areaId: areaSelect.value,
    shiftId,
    busNumber: document.getElementById("busNumberInput").value.trim() || "9412",
    preAlc: alc,
    health: document.getElementById("healthCheckSelect").value,
    stopIndex: 0,
    clockMin: shift.startMin,
    speed: 0,
    midDoorOpen: false,
    frontDoorOpen: false,
    signal: "green",
    redLights: 0,
    speedViolations: 0,
    doorStartViolations: 0,
    passengersBoarded: 0,
    passengersAlighted: 0,
    events: [`出勤点呼OK（${shift.depot} / ${shift.routeLabel}）`]
  };
  setPhase("driving");
  renderDrivingHud();
  renderShiftOnMap(shift);
  showToast("点呼完了。地図上の道路ルートに沿って運行を開始してください。");
});

document.getElementById("btnAccel")?.addEventListener("click", () => {
  if (dutyState.midDoorOpen || dutyState.frontDoorOpen) {
    dutyState.doorStartViolations += 1;
    addDutyEvent("【違反】ドア開のまま発車操作！");
    showToast("ドアが開いています！先に閉めてください。", { urgent: true });
    renderDrivingHud();
    return;
  }
  const shift = getCurrentShift();
  const stop = shift.stops[Math.min(dutyState.stopIndex, shift.stops.length - 1)];
  dutyState.speed = Math.min(70, dutyState.speed + 10);
  dutyState.clockMin += 1;
  if (dutyState.signal === "red" && dutyState.speed > 0) {
    dutyState.redLights += 1;
    addDutyEvent("【違反】赤信号通過を検知！");
    showToast("赤信号違反が記録されました。", { urgent: true });
  } else if (dutyState.speed > stop.speedLimit) {
    dutyState.speedViolations += 1;
    addDutyEvent(`【注意】速度超過（${dutyState.speed} > ${stop.speedLimit}km/h）`);
  }
  renderDrivingHud();
});

document.getElementById("btnBrake")?.addEventListener("click", () => {
  dutyState.speed = Math.max(0, dutyState.speed - 15);
  renderDrivingHud();
});

document.getElementById("btnToggleSignal")?.addEventListener("click", () => {
  dutyState.signal = dutyState.signal === "green" ? "red" : "green";
  addDutyEvent(`信号が${dutyState.signal === "red" ? "赤" : "青"}に変化`);
  renderDrivingHud();
});

document.getElementById("btnToggleMidDoor")?.addEventListener("click", () => {
  if (dutyState.speed > 0) return showToast("走行中は中ドアを開けられません。");
  dutyState.midDoorOpen = !dutyState.midDoorOpen;
  if (dutyState.midDoorOpen) {
    const boarded = Math.floor(Math.random() * 4) + 1;
    dutyState.passengersBoarded += boarded;
    addDutyEvent(`中ドア開：整理券・IC乗車 ${boarded}名`);
  } else addDutyEvent("中ドア閉");
  renderDrivingHud();
});

document.getElementById("btnToggleFrontDoor")?.addEventListener("click", () => {
  if (dutyState.speed > 0) return showToast("走行中は前ドアを開けられません。");
  dutyState.frontDoorOpen = !dutyState.frontDoorOpen;
  if (dutyState.frontDoorOpen) {
    const alighted = Math.min(dutyState.passengersBoarded, Math.floor(Math.random() * 3) + 1);
    dutyState.passengersAlighted += alighted;
    addDutyEvent(`前ドア開：運賃精算・降車 ${alighted}名`);
  } else addDutyEvent("前ドア閉");
  renderDrivingHud();
});

document.getElementById("btnStopAtBusStop")?.addEventListener("click", () => {
  if (dutyState.speed > 5) return showToast("減速してからバス停に停車してください。");
  if (dutyState.midDoorOpen || dutyState.frontDoorOpen) return showToast("ドアを閉めてから次の停留所へ進んでください。");
  const shift = getCurrentShift();
  dutyState.speed = 0;
  dutyState.clockMin += 2;
  if (dutyState.stopIndex < shift.stops.length - 1) {
    dutyState.stopIndex += 1;
    const nextStop = shift.stops[dutyState.stopIndex];
    addDutyEvent(`${nextStop.name} に到着（${nextStop.routeCode}番）`);
    showToast(`${nextStop.name} に到着`);
  } else {
    showToast("終点に到着しました。「仕業終了・退勤点呼へ」を押してください。");
  }
  renderDrivingHud();
});

document.getElementById("btnGoPostRollCall")?.addEventListener("click", () => {
  if (dutyState.midDoorOpen || dutyState.frontDoorOpen) return showToast("前後ドアを閉めてから退勤点呼へ進んでください。");
  const shift = getCurrentShift();
  const delaySec = getCurrentDelaySec();
  const violations = dutyState.redLights + dutyState.speedViolations + dutyState.doorStartViolations;
  document.getElementById("postSummaryBox").innerHTML = [
    `営業所: ${shift.depot} / シフト: ${shift.id} / 車両: ${dutyState.busNumber}号車`,
    `乗降: 乗車${dutyState.passengersBoarded}名 / 降車${dutyState.passengersAlighted}名`,
    `遅延: ${formatDelayLabel(delaySec)} / 赤信号: ${dutyState.redLights}回 / ルール違反計: ${violations}件`
  ].join("<br>");
  setPhase("post_roll_call");
});

document.getElementById("btnBackToDriving")?.addEventListener("click", () => setPhase("driving"));

document.getElementById("btnFinishDuty")?.addEventListener("click", () => {
  const shift = getCurrentShift();
  const delaySec = getCurrentDelaySec();
  const violations = dutyState.redLights + dutyState.speedViolations + dutyState.doorStartViolations;
  const postAlc = document.getElementById("postAlcSelect").value;
  const postCheck = document.getElementById("postCheckSelect").value;
  const report = {
    id: `duty_${formatDownloadTimestamp()}`,
    depot: shift.depot,
    shiftId: shift.id,
    busNumber: dutyState.busNumber,
    routeLabel: shift.routeLabel,
    redLights: dutyState.redLights,
    delaySec,
    violations,
    preAlc: dutyState.preAlc,
    postAlc,
    postCheck,
    status: dutyState.redLights > 0 || violations > 0 || postAlc !== "0.00" || postCheck !== "done" ? "review" : "clean"
  };
  finalizeDutyAndSaveReport(report);
  document.getElementById("offDutyMessage").textContent =
    `${shift.id} の退勤点呼完了。判定: ${report.status === "review" ? "要確認" : "無事故・正常"}。`;
  setPhase("off_duty");
});

document.getElementById("btnNextShift")?.addEventListener("click", () => setPhase("pre_roll_call"));

/* --- バックアップ・復元ボタン --- */
btnExportJson?.addEventListener("click", () => {
  const payload = buildReportExportPayload(loadDailyReports(), "backup", { scopeDepot: selectedReportDepot });
  const file = downloadTextFile(JSON.stringify(payload, null, 2), buildReportExportFilename("backup", selectedReportDepot, "json"), "application/json;charset=utf-8;");
  if (file) { lastReportStorageError = ""; updateReportStorageButtonState(); showToast(`${file} を書き出しました。`); }
});

btnExportCsv?.addEventListener("click", () => {
  const reports = loadDailyReports();
  const lines = ["id,depot,shiftId,routeLabel,redLights,delaySec,status", ...reports.map((r) => `${r.id},${r.depot},${r.shiftId || ""},${r.routeLabel || ""},${r.redLights},${r.delaySec},${r.status}`)];
  const file = downloadTextFile(`\uFEFF${lines.join("\n")}`, buildReportExportFilename("log", selectedReportDepot, "csv"), "text/csv;charset=utf-8;");
  if (file) showToast(`${file} を書き出しました。`);
});

btnRestoreJsonMerge?.addEventListener("click", () => { pendingJsonRestoreMode = "merge"; inputRestoreJson?.click(); });
btnRestoreJsonReplace?.addEventListener("click", () => { pendingJsonRestoreMode = "replace"; inputRestoreJson?.click(); });

inputRestoreJson?.addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result || ""));
      const check = validateReportArchivePayload(parsed);
      if (!check.ok) return showToast("JSON形式が正しくありません。");
      const base = pendingJsonRestoreMode === "replace" ? [] : loadDailyReports();
      const { merged, truncatedCount, truncatedReports } = mergeDailyReports(base, check.reports);
      saveDailyReportsToStorage(merged);
      if (truncatedCount > 0) archiveAndMaybeDownloadTruncatedReports(truncatedReports, pendingJsonRestoreMode, check.scopeDepot);
      renderDailyReports();
      updateOverflowButtonState();
      showToast(`JSON復元完了（${merged.length}件）`);
    } catch (e) {
      showToast("JSONの読み込みに失敗しました。");
    }
  };
  reader.readAsText(file, "utf-8");
  event.target.value = "";
});

btnRedownloadOverflow?.addEventListener("click", () => {
  const archive = loadLastOverflowArchive();
  if (!archive?.reports?.length) return showToast("退避ログがありません。");
  const file = downloadTextFile(JSON.stringify(archive, null, 2), buildReportExportFilename("overflow", archive.scopeDepot, "json"), "application/json;charset=utf-8;");
  if (file) { lastOverflowStorageError = ""; updateOverflowButtonState(); showToast(`${file} を再DLしました。`); }
});

btnRestoreOverflow?.addEventListener("click", () => {
  const archive = loadLastOverflowArchive();
  if (!archive?.reports?.length) return showToast("退避ログがありません。");
  const { merged, truncatedCount, truncatedReports } = mergeDailyReports(loadDailyReports(), archive.reports);
  saveDailyReportsToStorage(merged);
  if (truncatedCount > 0) archiveAndMaybeDownloadTruncatedReports(truncatedReports, "overflow_merge", archive.scopeDepot);
  else clearLastOverflowArchive();
  renderDailyReports();
  updateOverflowButtonState();
  showToast("退避ログを復元しました。");
});

populateAreaAndShiftSelects();
setPhase("pre_roll_call");
renderDailyReports();
updateReportStorageButtonState();
updateOverflowButtonState();
