const REPORT_STORAGE_LIMIT = 100;
const REPORT_STORAGE_KEY = "nishitetsu_daily_reports_v1";
const REPORT_OVERFLOW_STORAGE_KEY = "nishitetsu_daily_reports_overflow_v1";
const SUPPORTED_REPORT_ARCHIVE_KINDS = new Set([
  "backup",
  "overflow_archive"
]);

let selectedReportDepot = "ALL";
let lastOverflowArchive = null;
let lastOverflowStorageError = "";
let lastReportStorageError = "";
let pendingJsonRestoreMode = "merge";
let toastTimerId = null;
let urgentToastUntil = 0;

const btnExportJson = document.getElementById("btnExportJson");
const btnExportCsv = document.getElementById("btnExportCsv");
const btnRestoreJsonMerge = document.getElementById("btnRestoreJsonMerge");
const btnRestoreJsonReplace = document.getElementById("btnRestoreJsonReplace");
const inputRestoreJson = document.getElementById("inputRestoreJson");
const btnRedownloadOverflow = document.getElementById("btnRedownloadOverflow");
const btnRestoreOverflow = document.getElementById("btnRestoreOverflow");
const reportStorageMeta = document.getElementById("reportStorageMeta");
const reportOverflowMeta = document.getElementById("reportOverflowMeta");

function showToast(message, options = {}) {
  const toast = document.getElementById("toast");
  if (!toast) return;

  const urgent = Boolean(options.urgent);
  const now = Date.now();
  if (!urgent && now < urgentToastUntil) {
    return;
  }

  toast.textContent = message;
  toast.classList.add("is-visible");
  toast.classList.toggle("is-urgent", urgent);

  if (urgent) {
    urgentToastUntil = now + 7000;
  }

  if (toastTimerId) {
    clearTimeout(toastTimerId);
  }
  const duration = urgent ? 7000 : 3500;
  toastTimerId = setTimeout(() => {
    toast.classList.remove("is-visible", "is-urgent");
    toastTimerId = null;
  }, duration);
}

function revealElementForUrgentAction(el) {
  if (!el) return;
  let parent = el.parentElement;
  while (parent) {
    if (parent.tagName === "DETAILS" && !parent.open) {
      parent.open = true;
    }
    if (parent.hasAttribute("hidden")) {
      parent.removeAttribute("hidden");
    }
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

function normalizeReportEntry(item, idx = 0) {
  if (!item || typeof item !== "object") return null;
  const id =
    typeof item.id === "string" && item.id.trim()
      ? item.id.trim()
      : `report_${idx + 1}`;
  const depot =
    typeof item.depot === "string" && item.depot.trim()
      ? item.depot.trim()
      : "未指定営業所";
  const redLights = Math.max(0, Number(item.redLights) || 0);
  const delaySec = Math.max(0, Number(item.delaySec) || 0);
  const status = item.status === "review" ? "review" : "clean";
  return { ...item, id, depot, redLights, delaySec, status };
}

function getDailyReportsTotals(reports) {
  const list = Array.isArray(reports) ? reports : [];
  let totalRedLights = 0;
  let totalDelaySec = 0;
  let cleanCount = 0;
  let reviewCount = 0;

  for (const r of list) {
    totalRedLights += Math.max(0, Number(r.redLights) || 0);
    totalDelaySec += Math.max(0, Number(r.delaySec) || 0);
    if (r.status === "review") reviewCount += 1;
    else cleanCount += 1;
  }

  return {
    count: list.length,
    totalRedLights,
    totalDelaySec,
    totalDelayLabel: formatDelayLabel(totalDelaySec),
    cleanCount,
    reviewCount
  };
}

function loadDailyReports() {
  try {
    const raw = localStorage.getItem(REPORT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : parsed && parsed.reports;
    if (!Array.isArray(list)) return [];
    return list.map((item, idx) => normalizeReportEntry(item, idx)).filter(Boolean);
  } catch (e) {
    return [];
  }
}

function updateReportStorageButtonState() {
  const needsUrgentBackup = Boolean(lastReportStorageError);

  if (btnExportJson) {
    btnExportJson.textContent = needsUrgentBackup
      ? "JSONバックアップ!"
      : "JSONバックアップ";
    btnExportJson.title = needsUrgentBackup
      ? `本体ログの自動保存失敗（${lastReportStorageError}）のため要バックアップ：JSONを保存`
      : "現在の乗務日報をJSONバックアップとして保存";
    btnExportJson.classList.toggle("needs-urgent-dl", needsUrgentBackup);
    btnExportJson.setAttribute(
      "aria-live",
      needsUrgentBackup ? "assertive" : "polite"
    );
  }

  if (reportStorageMeta) {
    if (needsUrgentBackup) {
      reportStorageMeta.textContent = `本体保存: 失敗（${lastReportStorageError} / 要JSONバックアップ）`;
      reportStorageMeta.classList.add("needs-urgent-dl");
    } else {
      reportStorageMeta.textContent = "本体保存: 正常";
      reportStorageMeta.classList.remove("needs-urgent-dl");
    }
  }
}

function saveDailyReportsToStorage(reports) {
  const list = Array.isArray(reports) ? reports : [];
  let persisted = false;
  let errorMessage = "";

  try {
    localStorage.setItem(REPORT_STORAGE_KEY, JSON.stringify(list));
    persisted = true;
    lastReportStorageError = "";
  } catch (e) {
    persisted = false;
    errorMessage = e && e.name ? e.name : "StorageError";
    lastReportStorageError = errorMessage;
  }

  updateReportStorageButtonState();

  if (!persisted) {
    revealElementForUrgentAction(btnExportJson);
    showToast(
      `乗務日報の自動保存に失敗しました（${errorMessage}）。再読込で消える前に「JSONバックアップ!」からJSON保存してください。`,
      { urgent: true }
    );
  }

  return { ok: persisted, persisted, reason: errorMessage };
}

function sanitizeReportScopeSegment(scopeDepot) {
  if (!scopeDepot || scopeDepot === "ALL") return "all_depots";
  return String(scopeDepot).replace(/[\\/:*?"<>|\s]+/g, "_");
}

function buildReportExportFilename(kind, scopeDepot, extension) {
  const safeDepot = sanitizeReportScopeSegment(scopeDepot);
  const timestamp = formatDownloadTimestamp();
  const safeExt = String(extension || "json").replace(/^\.+/, "");
  return `nishitetsu_daily_reports_${kind}_${safeDepot}_${timestamp}.${safeExt}`;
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

function buildReportPayloadMeta(reports, options = {}) {
  const list = Array.isArray(reports) ? reports : [];
  const totals = getDailyReportsTotals(list);
  const scopeDepot = options.scopeDepot || selectedReportDepot || "ALL";
  return {
    scopeDepot,
    storageLimit: REPORT_STORAGE_LIMIT,
    totals: {
      count: list.length,
      totalRedLights: totals.totalRedLights,
      totalDelaySec: totals.totalDelaySec,
      totalDelayLabel: totals.totalDelayLabel,
      cleanCount: totals.cleanCount,
      reviewCount: totals.reviewCount
    }
  };
}

function buildReportExportPayload(reports, kind, options = {}) {
  const list = Array.isArray(reports) ? reports : [];
  const meta = buildReportPayloadMeta(list, options);
  const timestampField = options.timestampField || "exportedAt";
  const timestampValue = options.timestampValue || formatReportHeaderTimestamp();

  const payload = {
    app: "nishitetsu_bus_sim",
    version: 1,
    kind,
    [timestampField]: timestampValue,
    ...meta
  };
  if (options.restoreMode) payload.restoreMode = options.restoreMode;
  payload.reports = list;
  return payload;
}

function buildOverflowArchivePayload(truncatedReports, mode, targetDepot) {
  return buildReportExportPayload(truncatedReports, "overflow_archive", {
    restoreMode: mode,
    scopeDepot: targetDepot || selectedReportDepot || "ALL",
    timestampField: "archivedAt",
    timestampValue: formatReportHeaderTimestamp()
  });
}

function triggerOverflowArchiveDownload(payload) {
  if (!payload || !Array.isArray(payload.reports) || payload.reports.length === 0) {
    return null;
  }
  const jsonText = JSON.stringify(payload, null, 2);
  const filename = buildReportExportFilename("overflow", payload.scopeDepot, "json");
  return downloadTextFile(jsonText, filename, "application/json;charset=utf-8;");
}

function exportDailyReportsJsonBackup(reports, scopeDepot = selectedReportDepot) {
  const list = Array.isArray(reports) ? reports : loadDailyReports();
  const payload = buildReportExportPayload(list, "backup", {
    scopeDepot: scopeDepot || "ALL",
    timestampField: "exportedAt",
    timestampValue: formatReportHeaderTimestamp()
  });
  const filename = buildReportExportFilename("backup", payload.scopeDepot, "json");
  return downloadTextFile(
    JSON.stringify(payload, null, 2),
    filename,
    "application/json;charset=utf-8;"
  );
}

function exportDailyReportsCsv(csvText, scopeDepot = selectedReportDepot) {
  const filename = buildReportExportFilename("log", scopeDepot, "csv");
  return downloadTextFile(`\uFEFF${csvText}`, filename, "text/csv;charset=utf-8;");
}

function validateReportArchivePayload(parsed) {
  if (Array.isArray(parsed)) {
    return {
      ok: true,
      kind: "raw_array",
      version: null,
      scopeDepot: "ALL",
      reports: parsed,
      warnings: []
    };
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, reason: "JSONのルートがオブジェクトまたは配列ではありません。" };
  }
  if (!Array.isArray(parsed.reports)) {
    return { ok: false, reason: "reports 配列が見つかりません。" };
  }

  const warnings = [];
  if (parsed.app && parsed.app !== "nishitetsu_bus_sim") {
    warnings.push(`想定外のapp識別子: ${parsed.app}`);
  }
  const version = Number.isFinite(Number(parsed.version))
    ? Number(parsed.version)
    : null;
  if (version !== null && version > 1) {
    warnings.push(`新しいスキーマ版（v${version}）のため一部項目を省略して読み込む場合があります`);
  }
  const kind = typeof parsed.kind === "string" ? parsed.kind : "unknown";
  if (parsed.kind && !SUPPORTED_REPORT_ARCHIVE_KINDS.has(parsed.kind)) {
    warnings.push(`未確認の種別（${parsed.kind}）として読み込みます`);
  }
  const scopeDepot =
    typeof parsed.scopeDepot === "string" && parsed.scopeDepot.trim()
      ? parsed.scopeDepot.trim()
      : "ALL";

  return { ok: true, kind, version, scopeDepot, reports: parsed.reports, warnings };
}

function loadLastOverflowArchive() {
  if (
    lastOverflowArchive &&
    Array.isArray(lastOverflowArchive.reports) &&
    lastOverflowArchive.reports.length > 0
  ) {
    return lastOverflowArchive;
  }
  try {
    const raw = localStorage.getItem(REPORT_OVERFLOW_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const check = validateReportArchivePayload(parsed);
    if (!check.ok || check.reports.length === 0) return null;

    const normalizedArchive = {
      ...parsed,
      kind: parsed.kind || "overflow_archive",
      scopeDepot: check.scopeDepot,
      reports: check.reports
    };
    lastOverflowArchive = normalizedArchive;
    return normalizedArchive;
  } catch (e) {
    return null;
  }
}

function clearLastOverflowArchive() {
  lastOverflowArchive = null;
  lastOverflowStorageError = "";
  try {
    localStorage.removeItem(REPORT_OVERFLOW_STORAGE_KEY);
  } catch (e) {}
  updateOverflowButtonState();
}

function saveLastOverflowArchive(payload) {
  const check = validateReportArchivePayload(payload);
  if (!check.ok || check.reports.length === 0) {
    return { ok: false, persisted: false, reason: "invalid_payload", payload: null };
  }
  const normalizedReports = check.reports
    .map((item, idx) => normalizeReportEntry(item, idx))
    .filter(Boolean);
  if (normalizedReports.length === 0) {
    return { ok: false, persisted: false, reason: "no_valid_reports", payload: null };
  }

  const baseMeta = buildReportPayloadMeta(normalizedReports, {
    scopeDepot:
      payload && typeof payload.scopeDepot === "string" && payload.scopeDepot.trim()
        ? payload.scopeDepot.trim()
        : check.scopeDepot
  });

  const normalizedPayload = {
    app: "nishitetsu_bus_sim",
    version: 1,
    kind: "overflow_archive",
    restoreMode:
      payload && typeof payload.restoreMode === "string"
        ? payload.restoreMode
        : "overflow_merge",
    archivedAt:
      payload && typeof payload.archivedAt === "string" && payload.archivedAt.trim()
        ? payload.archivedAt.trim()
        : formatReportHeaderTimestamp(),
    ...baseMeta,
    reports: normalizedReports
  };

  lastOverflowArchive = normalizedPayload;

  let persisted = false;
  let errorMessage = "";
  try {
    localStorage.setItem(
      REPORT_OVERFLOW_STORAGE_KEY,
      JSON.stringify(normalizedPayload)
    );
    persisted = true;
    lastOverflowStorageError = "";
  } catch (e) {
    persisted = false;
    errorMessage = e && e.name ? e.name : "StorageError";
    lastOverflowStorageError = errorMessage;
  }

  updateOverflowButtonState();

  if (!persisted) {
    revealElementForUrgentAction(btnRedownloadOverflow);
    showToast(
      `退避ログの自動保存に失敗しました（${errorMessage}）。再読込で消える前に「退避DL (${normalizedReports.length})!」からJSON保存してください。`,
      { urgent: true }
    );
  }

  return { ok: true, persisted, reason: errorMessage, payload: normalizedPayload };
}

function updateOverflowButtonState() {
  const archive = loadLastOverflowArchive();
  const count = archive && Array.isArray(archive.reports) ? archive.reports.length : 0;
  const needsUrgentDownload = count > 0 && Boolean(lastOverflowStorageError);

  if (btnRedownloadOverflow) {
    btnRedownloadOverflow.disabled = count === 0;
    btnRedownloadOverflow.textContent = needsUrgentDownload
      ? `退避DL (${count})!`
      : `退避DL (${count})`;
    btnRedownloadOverflow.title =
      count > 0
        ? needsUrgentDownload
          ? `自動保存失敗（${lastOverflowStorageError}）のため要DL：直近の退避ログ ${count}件を再ダウンロード`
          : `直近の退避ログ ${count}件（${archive.archivedAt || ""}）を再ダウンロード`
        : "退避された上限超過ログはありません";
    btnRedownloadOverflow.classList.toggle("needs-urgent-dl", needsUrgentDownload);
    btnRedownloadOverflow.setAttribute(
      "aria-live",
      needsUrgentDownload ? "assertive" : "polite"
    );
  }

  if (btnRestoreOverflow) {
    btnRestoreOverflow.disabled = count === 0;
    btnRestoreOverflow.title =
      count > 0
        ? `直近の退避ログ ${count}件を既存ログへマージ復元`
        : "復元できる退避ログはありません";
  }

  if (reportOverflowMeta) {
    if (count > 0) {
      const savedAt = archive.archivedAt || "日時不明";
      const scope =
        archive.scopeDepot && archive.scopeDepot !== "ALL"
          ? ` / ${archive.scopeDepot}`
          : "";
      const storageSuffix = needsUrgentDownload ? " / 自動保存失敗・要DL" : "";
      reportOverflowMeta.textContent = `退避ログ: ${count}件（保存: ${savedAt}${scope}${storageSuffix}）`;
      reportOverflowMeta.classList.add("has-archive");
      reportOverflowMeta.classList.toggle("needs-urgent-dl", needsUrgentDownload);
    } else {
      reportOverflowMeta.textContent = "退避ログ: なし";
      reportOverflowMeta.classList.remove("has-archive", "needs-urgent-dl");
    }
  }
}

function estimateOverflowCount(existingReports, incomingNormalized, mode) {
  if (mode === "replace") {
    const uniqueIds = new Set(incomingNormalized.map((r) => r.id));
    return Math.max(0, uniqueIds.size - REPORT_STORAGE_LIMIT);
  }
  const unionIds = new Set(
    (existingReports || [])
      .map((item, idx) => normalizeReportEntry(item, idx))
      .filter(Boolean)
      .map((r) => r.id)
  );
  incomingNormalized.forEach((r) => unionIds.add(r.id));
  return Math.max(0, unionIds.size - REPORT_STORAGE_LIMIT);
}

function buildOverflowArchiveNotice(truncatedCount, archiveResult, options = {}) {
  if (!truncatedCount || truncatedCount <= 0) return options.clearNotice || "";
  const { downloadedFile, skippedDownload } = archiveResult || {};
  if (downloadedFile) return ` / 退避保存・DL済 ${downloadedFile}`;
  if (skippedDownload) {
    return options.skippedNotice || ` / 退避保持のみ（DL省略 ${truncatedCount}件）`;
  }
  return ` / 退避保持済（DL要確認 ${truncatedCount}件）`;
}

function archiveAndMaybeDownloadTruncatedReports(
  truncatedReports,
  mode,
  targetDepot,
  options = {}
) {
  if (!Array.isArray(truncatedReports) || truncatedReports.length === 0) {
    return {
      payload: null,
      downloadedFile: null,
      skippedDownload: false,
      persisted: true,
      notice: options.clearNotice || ""
    };
  }

  const rawPayload = buildOverflowArchivePayload(truncatedReports, mode, targetDepot);
  const saveResult = saveLastOverflowArchive(rawPayload);
  const payload = saveResult.payload || rawPayload;

  const leadLine = saveResult.persisted
    ? options.leadLine ||
      `JSON復元の結果、保存上限（${REPORT_STORAGE_LIMIT}件）を超える ${truncatedReports.length}件 が退避されました。`
    : `保存領域への退避に失敗したため、上限超過 ${truncatedReports.length}件 は現在の画面メモリのみに保持されています。`;

  const fallbackLine = saveResult.persisted
    ? options.fallbackLine ||
      "（キャンセルしても直近の退避ログは保持され、「退避DL」から後から保存できます）"
    : "（今すぐJSONダウンロードしないと、ページ再読み込み時に失われます。「退避DL」ボタンも利用できます）";

  const downloadNow = window.confirm(
    [
      leadLine,
      "退避ログ（overflow）をJSONファイルとして今すぐ自動ダウンロードしますか？",
      fallbackLine
    ].join("\n")
  );

  if (!downloadNow) {
    const result = { payload, downloadedFile: null, skippedDownload: true };
    const baseNotice = buildOverflowArchiveNotice(truncatedReports.length, result, options);
    return {
      ...result,
      persisted: saveResult.persisted,
      notice: saveResult.persisted ? baseNotice : `${baseNotice} / 自動保存失敗（要退避DL）`
    };
  }

  const downloadedFile = triggerOverflowArchiveDownload(payload);
  if (downloadedFile) {
    lastOverflowStorageError = "";
    updateOverflowButtonState();
  }
  const result = { payload, downloadedFile, skippedDownload: false };
  return {
    ...result,
    persisted: saveResult.persisted,
    notice: buildOverflowArchiveNotice(truncatedReports.length, result, options)
  };
}

function replaceDailyReports(rawList) {
  const map = new Map();
  let duplicateSkipped = 0;
  let invalidSkipped = 0;

  rawList.forEach((item, idx) => {
    const norm = normalizeReportEntry(item, idx);
    if (!norm) return void (invalidSkipped += 1);
    if (map.has(norm.id)) return void (duplicateSkipped += 1);
    map.set(norm.id, norm);
  });

  const all = Array.from(map.values());
  const replaced = all.slice(0, REPORT_STORAGE_LIMIT);
  const truncatedReports = all.slice(REPORT_STORAGE_LIMIT);
  return {
    replaced,
    duplicateSkipped,
    invalidSkipped,
    truncatedCount: truncatedReports.length,
    truncatedReports
  };
}

function mergeDailyReports(existingReports, rawList) {
  const map = new Map();
  (existingReports || []).forEach((item, idx) => {
    const norm = normalizeReportEntry(item, idx);
    if (norm) map.set(norm.id, norm);
  });

  let added = 0;
  let updated = 0;
  let duplicateSkipped = 0;
  let invalidSkipped = 0;
  const seenIncoming = new Set();

  rawList.forEach((item, idx) => {
    const norm = normalizeReportEntry(item, idx);
    if (!norm) return void (invalidSkipped += 1);
    if (seenIncoming.has(norm.id)) return void (duplicateSkipped += 1);
    seenIncoming.add(norm.id);

    if (map.has(norm.id)) {
      map.set(norm.id, { ...map.get(norm.id), ...norm });
      updated += 1;
    } else {
      map.set(norm.id, norm);
      added += 1;
    }
  });

  const all = Array.from(map.values());
  const merged = all.slice(0, REPORT_STORAGE_LIMIT);
  const truncatedReports = all.slice(REPORT_STORAGE_LIMIT);
  return {
    merged,
    added,
    updated,
    duplicateSkipped,
    invalidSkipped,
    truncatedCount: truncatedReports.length,
    truncatedReports
  };
}

function resolveKurumeRouteLabel(routeCode, direction = "outbound") {
  const code = String(routeCode || "").trim();
  if (code === "35-3" || (code === "35" && direction === "inbound")) {
    return "35番→3番（西鉄久留米で切替）";
  }
  return code ? `${code}番` : "系統未指定";
}

function createDailyReportFromRun(runSummary = {}) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

  const redLights = Math.max(0, Number(runSummary.redLights) || 0);
  const delaySec = Math.max(0, Number(runSummary.delaySec) || 0);
  const depot =
    typeof runSummary.depot === "string" && runSummary.depot.trim()
      ? runSummary.depot.trim()
      : "久留米営業所";
  const routeCode = runSummary.routeCode || "35";
  const direction = runSummary.direction || "outbound";

  const entry = {
    id: runSummary.id || `run_${stamp}`,
    depot,
    routeCode,
    routeLabel: resolveKurumeRouteLabel(routeCode, direction),
    direction,
    redLights,
    delaySec,
    status: redLights > 0 || delaySec >= 180 ? "review" : "clean",
    finishedAt: formatReportHeaderTimestamp(now)
  };

  return normalizeReportEntry(entry, 0);
}

function finalizeDutyAndSaveReport(runSummary = {}) {
  const newReport = createDailyReportFromRun(runSummary);
  if (!newReport) {
    showToast("乗務日報の作成に失敗しました。");
    return null;
  }

  const existing = loadDailyReports();
  const {
    merged,
    added,
    updated,
    truncatedCount,
    truncatedReports
  } = mergeDailyReports(existing, [newReport]);

  const saveResult = saveDailyReportsToStorage(merged);
  const storageNotice = saveResult.persisted
    ? ""
    : ` / 本体保存失敗（要JSONバックアップ: ${saveResult.reason}）`;

  let overflowNotice = "";
  if (truncatedCount > 0) {
    const archived = archiveAndMaybeDownloadTruncatedReports(
      truncatedReports,
      "merge",
      newReport.depot,
      {
        leadLine: `乗務終了時の保存で上限（${REPORT_STORAGE_LIMIT}件）を超えた ${truncatedCount}件 が退避されました。`,
        fallbackLine: "（キャンセルしても「退避DL」から後から保存できます）"
      }
    );
    overflowNotice = archived.notice || "";
  }

  renderDailyReports();
  updateReportStorageButtonState();
  updateOverflowButtonState();

  showToast(
    `乗務日報を保存しました（${newReport.routeLabel} / 赤信号 ${newReport.redLights}回 / 遅延 ${formatDelayLabel(newReport.delaySec)} / 新規${added}・更新${updated}${overflowNotice}${storageNotice}）`,
    { urgent: !saveResult.persisted }
  );

  return newReport;
}

function resolveRestoredDepotFilter(archive, rawList) {
  if (archive && archive.scopeDepot && archive.scopeDepot !== "ALL") {
    return archive.scopeDepot;
  }
  const depots = new Set(rawList.map((r) => r.depot).filter(Boolean));
  return depots.size === 1 ? Array.from(depots)[0] : "";
}

function buildRestoredTotalsLabel(rawList) {
  const t = getDailyReportsTotals(rawList);
  return `赤信号 ${t.totalRedLights}回 / 遅延 ${t.totalDelayLabel}`;
}

function applyRestoredDepotFilter(targetDepot) {
  if (targetDepot) selectedReportDepot = targetDepot;
}

function renderDailyReports() {
  const listEl = document.getElementById("dailyReportList");
  if (!listEl) return;
  const reports = loadDailyReports();
  listEl.textContent = `保存中: ${reports.length}件（上限 ${REPORT_STORAGE_LIMIT}件）`;
}

function restoreDailyReportsFromFile(file, mode = "merge") {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    let parsed;
    try {
      parsed = JSON.parse(String(reader.result || ""));
    } catch (e) {
      showToast("JSONの解析に失敗しました。");
      return;
    }

    const archiveCheck = validateReportArchivePayload(parsed);
    if (!archiveCheck.ok) {
      showToast(`日報形式のJSONではないため復元できませんでした（${archiveCheck.reason}）。`);
      return;
    }

    const rawList = archiveCheck.reports;
    const invalidCount = rawList.filter((item, idx) => !normalizeReportEntry(item, idx)).length;
    const normalizedList = rawList
      .map((item, idx) => normalizeReportEntry(item, idx))
      .filter(Boolean);

    if (normalizedList.length === 0) {
      showToast("有効な乗務日報データが含まれていないため復元できませんでした。");
      return;
    }

    if (archiveCheck.warnings.length > 0) {
      showToast(`注意: ${archiveCheck.warnings.join(" / ")}`);
    }

    const existingReports = loadDailyReports();
    const existingCount = existingReports.length;
    const estimatedOverflow = estimateOverflowCount(existingReports, normalizedList, mode);
    const modeLabel = mode === "replace" ? "全件置き換え" : "既存とマージ";
    const totals = getDailyReportsTotals(normalizedList);
    const targetDepot = resolveRestoredDepotFilter(archiveCheck, normalizedList);
    const restoredTotalsLabel = buildRestoredTotalsLabel(normalizedList);

    const confirmLines = [
      `JSONファイルから乗務日報を復元しますか？（方式: ${modeLabel}）`,
      `・対象件数: ${normalizedList.length}件（元データ ${rawList.length}件${invalidCount > 0 ? ` / 不正・欠損 ${invalidCount}件` : ""}）`,
      `・営業所: ${targetDepot || "全営業所（または混在）"}`,
      `・赤信号進入合計: ${totals.totalRedLights}回`,
      `・累計遅延合計: ${totals.totalDelayLabel}`,
      `・内訳: 無事故 ${totals.cleanCount}件 / 要確認 ${totals.reviewCount}件`
    ];

    if (mode === "replace") {
      confirmLines.push(`・注意: 既存の乗務日報ログ（${existingCount}件）はすべて削除されます。`);
    } else {
      confirmLines.push(
        `・参考: 現在の保存件数は ${existingCount}件 です（同一IDは更新/除外）。`
      );
    }

    if (estimatedOverflow > 0) {
      confirmLines.push(
        `・退避見込み: 保存上限（${REPORT_STORAGE_LIMIT}件）を超える ${estimatedOverflow}件 は退避ログとして保持されます。`,
        "・案内: 退避が発生した際は、復元後に最新overflow JSONを自動ダウンロードするか選択できます（キャンセル時は退避保持のみ）。"
      );
    }

    if (!window.confirm(confirmLines.join("\n"))) {
      showToast(`JSONの${modeLabel}をキャンセルしました。`);
      return;
    }

    if (mode === "replace") {
      const {
        replaced,
        duplicateSkipped,
        invalidSkipped,
        truncatedCount,
        truncatedReports
      } = replaceDailyReports(rawList);

      const saveResult = saveDailyReportsToStorage(replaced);
      const storageNotice = saveResult.persisted
        ? ""
        : ` / 本体保存失敗（要JSONバックアップ: ${saveResult.reason}）`;

      const { notice: archiveNotice } = archiveAndMaybeDownloadTruncatedReports(
        truncatedReports,
        "replace",
        targetDepot
      );

      applyRestoredDepotFilter(targetDepot);
      renderDailyReports();
      updateOverflowButtonState();
      showToast(
        `JSON全件置き換え完了（${replaced.length}件 / 重複除外 ${duplicateSkipped}件 / 不正除外 ${invalidSkipped}件 / 上限除外 ${truncatedCount}件 / ${restoredTotalsLabel}${archiveNotice}${storageNotice}）${
          targetDepot ? ` → ${targetDepot}を表示` : ""
        }`,
        { urgent: !saveResult.persisted }
      );
      return;
    }

    const {
      merged,
      added,
      updated,
      duplicateSkipped,
      invalidSkipped,
      truncatedCount,
      truncatedReports
    } = mergeDailyReports(existingReports, rawList);

    const saveResult = saveDailyReportsToStorage(merged);
    const storageNotice = saveResult.persisted
      ? ""
      : ` / 本体保存失敗（要JSONバックアップ: ${saveResult.reason}）`;

    const { notice: archiveNotice } = archiveAndMaybeDownloadTruncatedReports(
      truncatedReports,
      "merge",
      targetDepot
    );

    applyRestoredDepotFilter(targetDepot);
    renderDailyReports();
    updateOverflowButtonState();
    showToast(
      `JSONマージ完了（新規 ${added}件 / 更新 ${updated}件 / 重複除外 ${duplicateSkipped}件 / 不正除外 ${invalidSkipped}件 / 上限除外 ${truncatedCount}件 / 合計 ${merged.length}件 / ${restoredTotalsLabel}${archiveNotice}${storageNotice}）${
        targetDepot ? ` → ${targetDepot}を表示` : ""
      }`,
      { urgent: !saveResult.persisted }
    );
  };
  reader.readAsText(file, "utf-8");
}

function restoreOverflowArchiveToReports() {
  const archive = loadLastOverflowArchive();
  const check = validateReportArchivePayload(archive);
  if (!check.ok || check.reports.length === 0) {
    clearLastOverflowArchive();
    showToast("復元できる有効な退避ログがありません。");
    return;
  }

  const rawList = check.reports;
  const normalizedList = rawList
    .map((item, idx) => normalizeReportEntry(item, idx))
    .filter(Boolean);

  if (normalizedList.length === 0) {
    clearLastOverflowArchive();
    showToast("有効な退避ログがないため復元できませんでした。退避状態をクリアしました。");
    return;
  }

  if (check.warnings.length > 0) {
    showToast(`注意: ${check.warnings.join(" / ")}`);
  }

  const existing = loadDailyReports();
  const estimatedOverflow = estimateOverflowCount(existing, normalizedList, "merge");
  const totals = getDailyReportsTotals(normalizedList);
  const savedAt = archive.archivedAt || "日時不明";
  const scopeLabel =
    check.scopeDepot && check.scopeDepot !== "ALL" ? check.scopeDepot : "全営業所";

  const confirmLines = [
    "直近の退避ログを既存ログへマージ復元しますか？",
    `・対象件数: ${normalizedList.length}件（元データ ${rawList.length}件）`,
    `・保存日時: ${savedAt}`,
    `・営業所: ${scopeLabel}`,
    `・赤信号進入合計: ${totals.totalRedLights}回`,
    `・累計遅延合計: ${totals.totalDelayLabel}`,
    `・内訳: 無事故 ${totals.cleanCount}件 / 要確認 ${totals.reviewCount}件`,
    `・参考: 現在の保存件数は ${existing.length}件 です（同一IDは更新/除外）`
  ];

  if (estimatedOverflow > 0) {
    confirmLines.push(
      `・再退避見込み: 保存上限（${REPORT_STORAGE_LIMIT}件）を超える ${estimatedOverflow}件 は退避ログとして更新されます。`,
      "・案内: 再退避が発生した際は、復元後に最新overflow JSONを自動ダウンロードするか選択できます（キャンセル時は退避更新のみ）。"
    );
  }

  if (!window.confirm(confirmLines.join("\n"))) {
    showToast("退避ログの復元をキャンセルしました。");
    return;
  }

  const {
    merged,
    added,
    updated,
    duplicateSkipped,
    invalidSkipped,
    truncatedCount,
    truncatedReports
  } = mergeDailyReports(existing, normalizedList);

  const saveResult = saveDailyReportsToStorage(merged);
  const storageNotice = saveResult.persisted
    ? ""
    : ` / 本体保存失敗（要JSONバックアップ: ${saveResult.reason}）`;

  const targetDepot = resolveRestoredDepotFilter(archive, normalizedList);
  const restoredTotalsLabel = buildRestoredTotalsLabel(normalizedList);

  let overflowNote = "";
  if (truncatedCount > 0) {
    const { notice } = archiveAndMaybeDownloadTruncatedReports(
      truncatedReports,
      "overflow_merge",
      targetDepot,
      {
        leadLine: `退避復元の結果、保存上限（${REPORT_STORAGE_LIMIT}件）を超える ${truncatedCount}件 が再退避されました。`,
        fallbackLine: "（キャンセルしても「退避DL」ボタンから後から再ダウンロードできます）",
        skippedNotice: ` / 上限超過 ${truncatedCount}件は退避更新のみ（DL省略）`
      }
    );
    overflowNote = notice;
  } else {
    clearLastOverflowArchive();
    overflowNote = " / 退避ログ消化済";
  }

  applyRestoredDepotFilter(targetDepot);
  renderDailyReports();
  updateOverflowButtonState();

  showToast(
    `退避マージ完了（新規 ${added}件 / 更新 ${updated}件 / 重複除外 ${duplicateSkipped}件 / 不正除外 ${invalidSkipped}件 / 合計 ${merged.length}件 / ${restoredTotalsLabel}${overflowNote}${storageNotice}）${
      targetDepot ? ` → ${targetDepot}を表示` : ""
    }`,
    { urgent: !saveResult.persisted }
  );
}

btnExportJson?.addEventListener("click", () => {
  const filename = exportDailyReportsJsonBackup(loadDailyReports(), selectedReportDepot);
  if (filename) {
    lastReportStorageError = "";
    updateReportStorageButtonState();
    showToast(`${filename} を書き出しました。`);
  } else {
    showToast("JSONバックアップに失敗しました。");
  }
});

btnExportCsv?.addEventListener("click", () => {
  const reports = loadDailyReports();
  const lines = [
    "id,depot,redLights,delaySec,status",
    ...reports.map((r) => `${r.id},${r.depot},${r.redLights},${r.delaySec},${r.status}`)
  ];
  const filename = exportDailyReportsCsv(lines.join("\n"), selectedReportDepot);
  showToast(filename ? `${filename} を書き出しました。` : "CSV出力に失敗しました。");
});

btnRestoreJsonMerge?.addEventListener("click", () => {
  pendingJsonRestoreMode = "merge";
  inputRestoreJson?.click();
});

btnRestoreJsonReplace?.addEventListener("click", () => {
  pendingJsonRestoreMode = "replace";
  inputRestoreJson?.click();
});

inputRestoreJson?.addEventListener("change", (event) => {
  const file = event.target.files && event.target.files[0];
  restoreDailyReportsFromFile(file, pendingJsonRestoreMode);
  event.target.value = "";
});

btnRedownloadOverflow?.addEventListener("click", () => {
  const archive = loadLastOverflowArchive();
  if (!archive || !Array.isArray(archive.reports) || archive.reports.length === 0) {
    showToast("再ダウンロードできる退避ログがありません。");
    updateOverflowButtonState();
    return;
  }
  const filename = triggerOverflowArchiveDownload(archive);
  if (filename) {
    lastOverflowStorageError = "";
    updateOverflowButtonState();
    showToast(`${filename}（${archive.reports.length}件）を再ダウンロードしました。`);
  } else {
    showToast("退避ログの再ダウンロードに失敗しました。");
  }
});

btnRestoreOverflow?.addEventListener("click", () => {
  restoreOverflowArchiveToReports();
});

renderDailyReports();
updateReportStorageButtonState();
updateOverflowButtonState();
