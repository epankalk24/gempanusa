/**
 * GempaNusa — Pengawas data basi + cadangan ke Google Drive (Google Apps Script).
 *
 * Skrip ini TIDAK menulis ke repo. Ia hanya:
 *   1. checkStaleness(): tiap 30 menit membaca data/status.json dari GitHub
 *      dan mengirim email bila data basi > STALE_HOURS (maks. 1 email per
 *      ALERT_INTERVAL_HOURS), serta email "pulih" sekali setelah normal.
 *   2. backupToDrive(): tiap hari mengunduh file data/ dari GitHub (repo publik,
 *      tanpa token) dan menyalinnya ke My Drive/WorkSpace/Gempa_NearTime/data.
 *      File CSV tidak akan ditimpa bila jumlah barisnya MENYUSUT (dataset
 *      seharusnya hanya bertambah) — mencegah data rusak menimpa cadangan.
 *
 * Konfigurasi lewat Script Properties (Project Settings > Script Properties);
 * semua opsional, nilai default ada di DEFAULTS. Tidak ada kredensial di sini.
 */

var DEFAULTS = {
  REPO: 'epankalk24/gempanusa',
  BRANCH: 'main',
  STALE_HOURS: '6',
  ALERT_INTERVAL_HOURS: '6',
  DRIVE_PATH: 'WorkSpace/Gempa_NearTime',
  BACKUP_START_MONTH: '2026-12',
  ALERT_EMAIL: '' // kosong = email pemilik skrip
};

var STATIC_FILES = ['data/status.json', 'data/latest.geojson', 'data/README.md'];

// ---------------------------------------------------------------------------
// Konfigurasi
// ---------------------------------------------------------------------------

function getConfig_() {
  var props = PropertiesService.getScriptProperties().getProperties();
  var cfg = {};
  Object.keys(DEFAULTS).forEach(function (k) {
    cfg[k] = (props[k] !== undefined && props[k] !== '') ? props[k] : DEFAULTS[k];
  });
  cfg.STALE_HOURS = Number(cfg.STALE_HOURS);
  cfg.ALERT_INTERVAL_HOURS = Number(cfg.ALERT_INTERVAL_HOURS);
  return cfg;
}

function rawUrl_(cfg, path) {
  return 'https://raw.githubusercontent.com/' + cfg.REPO + '/' + cfg.BRANCH + '/' + path;
}

function alertEmail_(cfg) {
  return cfg.ALERT_EMAIL || Session.getEffectiveUser().getEmail();
}

// ---------------------------------------------------------------------------
// Logika murni (tanpa layanan Google) — diuji di watchdog/tests/
// ---------------------------------------------------------------------------

/**
 * Nilai kesehatan dari isi status.json.
 * @param {?Object} status  objek status.json, atau null bila gagal diambil
 * @param {?string} fetchError  pesan error pengambilan
 * @param {Date} now
 * @param {number} staleHours
 * @return {{healthy: boolean, reason: string, ageHours: ?number}}
 */
function evaluateStatus(status, fetchError, now, staleHours) {
  if (!status) {
    return { healthy: false, reason: 'status.json tidak bisa dibaca: ' + (fetchError || 'tidak diketahui'), ageHours: null };
  }
  if (!status.last_success_at) {
    return { healthy: false, reason: 'pipeline belum pernah sukses (last_success_at kosong)', ageHours: null };
  }
  var last = new Date(status.last_success_at);
  if (isNaN(last.getTime())) {
    return { healthy: false, reason: 'last_success_at tidak valid: ' + status.last_success_at, ageHours: null };
  }
  var ageHours = (now.getTime() - last.getTime()) / 3600000;
  if (ageHours > staleHours) {
    return { healthy: false, reason: 'data basi: sukses terakhir ' + ageHours.toFixed(1) + ' jam lalu (' + status.last_success_at + ')', ageHours: ageHours };
  }
  if (status.status === 'failed') {
    return { healthy: false, reason: 'run terakhir gagal: ' + (status.message || '-'), ageHours: ageHours };
  }
  return { healthy: true, reason: 'ok (status=' + status.status + ', ' + ageHours.toFixed(1) + ' jam lalu)', ageHours: ageHours };
}

/**
 * Putuskan email apa yang dikirim.
 * @param {boolean} healthy
 * @param {?string} lastAlertAt  ISO waktu email peringatan terakhir (null bila tidak sedang insiden)
 * @param {Date} now
 * @param {number} intervalHours
 * @return {string} 'alert' | 'recovered' | 'none'
 */
function decideAlert(healthy, lastAlertAt, now, intervalHours) {
  if (healthy) {
    return lastAlertAt ? 'recovered' : 'none';
  }
  if (!lastAlertAt) return 'alert';
  var since = (now.getTime() - new Date(lastAlertAt).getTime()) / 3600000;
  return since >= intervalHours ? 'alert' : 'none';
}

/** Jumlah baris data CSV (tanpa header), mengabaikan baris kosong di akhir. */
function countCsvRows(text) {
  if (!text) return 0;
  // Field teks BMKG dikutip bila mengandung koma; newline di dalam field tidak
  // diharapkan (pipeline merapikan spasi), jadi hitung baris non-kosong.
  var lines = String(text).split('\n').filter(function (l) { return l.length > 0; });
  return Math.max(0, lines.length - 1);
}

/** Daftar bulan 'YYYY-MM' dari start sampai bulan `now` (UTC), inklusif. */
function monthRange(start, now) {
  var parts = start.split('-');
  var y = Number(parts[0]), m = Number(parts[1]);
  var endY = now.getUTCFullYear(), endM = now.getUTCMonth() + 1;
  var out = [];
  while (y < endY || (y === endY && m <= endM)) {
    out.push(y + '-' + (m < 10 ? '0' + m : String(m)));
    m += 1;
    if (m > 12) { m = 1; y += 1; }
    if (out.length > 1200) break; // pengaman
  }
  return out;
}

/** Putuskan apakah cadangan lama boleh ditimpa isi baru. */
function decideOverwrite(path, oldText, newText) {
  if (oldText === null) return { write: true, reason: 'file baru' };
  if (oldText === newText) return { write: false, reason: 'tidak berubah' };
  if (/\.csv$/.test(path)) {
    var oldRows = countCsvRows(oldText), newRows = countCsvRows(newText);
    if (newRows < oldRows) {
      return { write: false, shrink: true, reason: 'baris menyusut ' + oldRows + ' -> ' + newRows };
    }
  }
  return { write: true, reason: 'diperbarui' };
}

// ---------------------------------------------------------------------------
// Pengawas
// ---------------------------------------------------------------------------

function fetchText_(url) {
  var resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
  var code = resp.getResponseCode();
  if (code !== 200) {
    var err = new Error('HTTP ' + code + ' untuk ' + url);
    err.httpCode = code;
    throw err;
  }
  return resp.getContentText('UTF-8');
}

function checkStaleness() {
  var cfg = getConfig_();
  var props = PropertiesService.getScriptProperties();
  var now = new Date();
  var status = null, fetchError = null;
  try {
    status = JSON.parse(fetchText_(rawUrl_(cfg, 'data/status.json')));
  } catch (e) {
    fetchError = String(e.message || e);
  }
  var verdict = evaluateStatus(status, fetchError, now, cfg.STALE_HOURS);
  var lastAlertAt = props.getProperty('LAST_ALERT_AT');
  var action = decideAlert(verdict.healthy, lastAlertAt, now, cfg.ALERT_INTERVAL_HOURS);
  console.log('checkStaleness: ' + verdict.reason + ' -> ' + action);

  var actionsUrl = 'https://github.com/' + cfg.REPO + '/actions/workflows/ingest.yml';
  if (action === 'alert') {
    MailApp.sendEmail(alertEmail_(cfg), '[GempaNusa] Data gempa tidak diperbarui',
      'Pengawas GempaNusa mendeteksi masalah:\n\n' + verdict.reason +
      '\n\nPeriksa workflow: ' + actionsUrl +
      '\nStatus: ' + rawUrl_(cfg, 'data/status.json') +
      '\n\nEmail berikutnya paling cepat ' + cfg.ALERT_INTERVAL_HOURS + ' jam lagi bila masalah berlanjut.');
    props.setProperty('LAST_ALERT_AT', now.toISOString());
  } else if (action === 'recovered') {
    MailApp.sendEmail(alertEmail_(cfg), '[GempaNusa] Data pulih',
      'Pipeline kembali normal: ' + verdict.reason + '\n' + actionsUrl);
    props.deleteProperty('LAST_ALERT_AT');
  }
}

// ---------------------------------------------------------------------------
// Cadangan ke Google Drive
// ---------------------------------------------------------------------------

function getOrCreateFolderPath_(root, path) {
  var folder = root;
  path.split('/').filter(String).forEach(function (name) {
    var it = folder.getFoldersByName(name);
    folder = it.hasNext() ? it.next() : folder.createFolder(name);
  });
  return folder;
}

function readDriveFile_(folder, name) {
  var it = folder.getFilesByName(name);
  if (!it.hasNext()) return { file: null, text: null };
  var file = it.next();
  return { file: file, text: file.getBlob().getDataAsString('UTF-8') };
}

function backupToDrive() {
  var cfg = getConfig_();
  var now = new Date();
  var base = getOrCreateFolderPath_(DriveApp.getRootFolder(), cfg.DRIVE_PATH);
  var dataFolder = getOrCreateFolderPath_(base, 'data');
  var eventsFolder = getOrCreateFolderPath_(dataFolder, 'events');

  var targets = STATIC_FILES.map(function (p) {
    return { path: p, folder: dataFolder, name: p.split('/').pop(), optional: p === 'data/README.md' };
  });
  monthRange(cfg.BACKUP_START_MONTH, now).forEach(function (ym) {
    targets.push({ path: 'data/events/' + ym + '.csv', folder: eventsFolder, name: ym + '.csv', optional: true });
  });

  var log = [], problems = [];
  targets.forEach(function (t) {
    var text;
    try {
      text = fetchText_(rawUrl_(cfg, t.path));
    } catch (e) {
      if (t.optional && e.httpCode === 404) return; // bulan tanpa data
      problems.push(t.path + ': ' + (e.message || e));
      return;
    }
    var existing = readDriveFile_(t.folder, t.name);
    var d = decideOverwrite(t.path, existing.text, text);
    if (d.shrink) {
      // Simpan versi baru di samping, jangan timpa cadangan lama.
      t.folder.createFile(t.name + '.menyusut-' + now.toISOString().slice(0, 10), text, MimeType.PLAIN_TEXT);
      problems.push(t.path + ': ' + d.reason + ' (cadangan lama dipertahankan)');
      return;
    }
    if (!d.write) return;
    if (existing.file) {
      existing.file.setContent(text);
    } else {
      t.folder.createFile(t.name, text, MimeType.PLAIN_TEXT);
    }
    log.push(t.path + ': ' + d.reason);
  });

  PropertiesService.getScriptProperties().setProperty('LAST_BACKUP_AT', now.toISOString());
  console.log('backupToDrive: ' + (log.length ? log.join('; ') : 'tidak ada perubahan'));
  if (problems.length) {
    MailApp.sendEmail(alertEmail_(cfg), '[GempaNusa] Masalah cadangan Google Drive',
      'Cadangan ke ' + cfg.DRIVE_PATH + ' selesai dengan masalah:\n\n- ' + problems.join('\n- '));
  }
}

// ---------------------------------------------------------------------------
// Setup sekali jalan
// ---------------------------------------------------------------------------

/** Jalankan SEKALI dari editor: memasang trigger (idempoten). */
function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (tr) {
    var fn = tr.getHandlerFunction();
    if (fn === 'checkStaleness' || fn === 'backupToDrive') ScriptApp.deleteTrigger(tr);
  });
  ScriptApp.newTrigger('checkStaleness').timeBased().everyMinutes(30).create();
  ScriptApp.newTrigger('backupToDrive').timeBased().everyDays(1).atHour(2).create();
  console.log('Trigger terpasang: checkStaleness tiap 30 menit, backupToDrive tiap hari ±02.00 (zona waktu skrip).');
}

// Ekspor untuk tes Node (diabaikan oleh Apps Script).
if (typeof module !== 'undefined') {
  module.exports = { evaluateStatus: evaluateStatus, decideAlert: decideAlert, countCsvRows: countCsvRows,
                     monthRange: monthRange, decideOverwrite: decideOverwrite };
}
