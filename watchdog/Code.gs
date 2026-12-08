/**
 * GempaNusa — Pengawas data basi + cadangan ke Google Drive (Google Apps Script).
 *
 * Skrip ini TIDAK menulis ke repo. Ia hanya:
 *   1. checkStaleness(): tiap 30 menit membaca data/status.json dari GitHub
 *      dan mengirim email bila data basi > STALE_HOURS (maks. 1 email per
 *      ALERT_INTERVAL_HOURS), serta email "pulih" sekali setelah normal.
 *      Bila Script Property GITHUB_TOKEN dipasang, sebelum itu ia juga menjadi
 *      PEMICU CADANGAN: bila workflow ingest tidak berjalan selama
 *      KICK_AFTER_MINUTES (jadwal cron GitHub terlambat/terlewat), skrip
 *      memicu run lewat workflow_dispatch. Penulisan data tetap oleh Actions.
 *   2. backupToDrive(): tiap hari mengunduh file data/ dari GitHub (repo publik,
 *      tanpa token) dan menyalinnya ke My Drive/WorkSpace/Gempa_NearTime/data.
 *      File CSV tidak akan ditimpa bila jumlah barisnya MENYUSUT (dataset
 *      seharusnya hanya bertambah) — mencegah data rusak menimpa cadangan.
 *   3. mirrorToSheet(): tiap 2 jam menyalin semua data/events/*.csv ke satu
 *      Google Sheet "salinan" di DRIVE_PATH agar mudah diperiksa dan difilter.
 *      Satu arah saja: Sheet ditimpa penuh dari repo, tidak pernah dibaca
 *      balik. Tab "catatan" milik pengguna tidak pernah disentuh.
 *
 * Konfigurasi lewat Script Properties (Project Settings > Script Properties);
 * semua opsional, nilai default ada di DEFAULTS. Tidak ada kredensial di kode:
 * token GitHub (GITHUB_TOKEN, fine-grained, hanya repo ini, izin Actions
 * read/write) disimpan di Script Properties dan tidak pernah dicetak ke log.
 */

var DEFAULTS = {
  REPO: 'epankalk24/gempanusa',
  BRANCH: 'main',
  STALE_HOURS: '6',
  ALERT_INTERVAL_HOURS: '6',
  DRIVE_PATH: 'WorkSpace/Gempa_NearTime',
  BACKUP_START_MONTH: '2026-12',
  ALERT_EMAIL: '', // kosong = email pemilik skrip
  MIRROR_SHEET_NAME: 'GempaNusa - data gempa (salinan)',
  // Pemicu cadangan (aktif hanya bila Script Property GITHUB_TOKEN ada).
  WORKFLOW_FILE: 'ingest.yml',
  KICK_AFTER_MINUTES: '50',         // > 1 slot cron 30 menit + toleransi terlambat
  KICK_MIN_INTERVAL_MINUTES: '25'   // jangan memicu lebih sering dari ini
};

// Status run GitHub Actions yang berarti run masih berjalan/menunggu.
var RUN_ACTIVE_STATUSES = ['queued', 'in_progress', 'waiting', 'requested', 'pending'];

// Tab di Sheet cermin. DATA dan INFO ditimpa tiap sinkron; NOTES milik pengguna.
var MIRROR_TABS = { DATA: 'data', INFO: 'info', NOTES: 'catatan' };
var MIRROR_NUMERIC = ['latitude', 'longitude', 'depth_km', 'magnitude'];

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
  cfg.KICK_AFTER_MINUTES = Number(cfg.KICK_AFTER_MINUTES);
  cfg.KICK_MIN_INTERVAL_MINUTES = Number(cfg.KICK_MIN_INTERVAL_MINUTES);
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

/**
 * Putuskan apakah pengawas perlu memicu workflow ingest (pemicu cadangan).
 * Dipicu hanya bila run TERAKHIR (jenis apa pun: jadwal, manual, pengawas)
 * dibuat lebih dari kickAfterMin menit lalu dan tidak sedang berjalan, dan
 * pemicuan terakhir sudah lebih dari minIntervalMin menit lalu. Bila cron
 * GitHub berjalan normal, fungsi ini tidak pernah memicu apa pun.
 * @param {?{status: string, created_at: string}} latestRun  null = belum ada run
 * @param {Date} now
 * @param {number} kickAfterMin
 * @param {?string} lastKickAt  ISO waktu pemicuan terakhir oleh pengawas
 * @param {number} minIntervalMin
 * @return {{kick: boolean, reason: string}}
 */
function decideKick(latestRun, now, kickAfterMin, lastKickAt, minIntervalMin) {
  if (lastKickAt) {
    var sinceKick = (now.getTime() - new Date(lastKickAt).getTime()) / 60000;
    if (sinceKick >= 0 && sinceKick < minIntervalMin) {
      return { kick: false, reason: 'baru memicu ' + Math.round(sinceKick) + ' menit lalu' };
    }
  }
  if (!latestRun) return { kick: true, reason: 'belum ada run ingest sama sekali' };
  var created = new Date(latestRun.created_at);
  if (isNaN(created.getTime())) {
    return { kick: false, reason: 'created_at run tidak valid: ' + latestRun.created_at };
  }
  var ageMin = (now.getTime() - created.getTime()) / 60000;
  if (RUN_ACTIVE_STATUSES.indexOf(latestRun.status) >= 0) {
    return { kick: false, reason: 'run sedang ' + latestRun.status + ' (dibuat ' + Math.round(ageMin) + ' menit lalu)' };
  }
  if (ageMin < kickAfterMin) {
    return { kick: false, reason: 'run terakhir ' + Math.round(ageMin) + ' menit lalu (normal)' };
  }
  return { kick: true, reason: 'tidak ada run selama ' + Math.round(ageMin) + ' menit (jadwal GitHub terlewat)' };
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

/**
 * Parser CSV RFC 4180 (kutip ganda, koma dan newline di dalam kutip).
 * @param {string} text
 * @return {string[][]} baris, termasuk header; baris kosong dibuang
 */
function parseCsv(text) {
  var rows = [], row = [], field = '', q = false, s = String(text || '');
  for (var i = 0; i < s.length; i++) {
    var ch = s[i];
    if (q) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else { q = false; }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') { q = true; }
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\r') { /* abaikan */ }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else { field += ch; }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter(function (r) { return r.length > 1 || r[0] !== ''; });
}

/** '2026-12-06T06:03:18Z' -> '2026-12-06 13:03:18' (WIB = UTC+7). Kosong bila tidak valid. */
function utcToWib(iso) {
  var d = new Date(iso);
  if (!iso || isNaN(d.getTime())) return '';
  return new Date(d.getTime() + 7 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Gabungkan isi CSV bulanan menjadi satu tabel untuk Sheet cermin.
 * Header harus sama di semua file (kalau tidak, lempar error: jangan menulis
 * tabel campuran). Kolom waktu_wib ditambahkan di depan, angka diubah ke Number,
 * baris diurutkan terbaru dulu. event_id ganda (seharusnya tidak ada) memakai
 * baris yang muncul terakhir.
 * @param {string[]} csvTexts
 * @return {{header: string[], rows: Array<Array<(string|number)>>}}
 */
function buildMirrorTable(csvTexts) {
  var header = null, byId = {}, order = [];
  csvTexts.forEach(function (text, n) {
    var rows = parseCsv(text);
    if (!rows.length) return;
    var h = rows[0];
    if (header === null) header = h;
    else if (h.join(',') !== header.join(',')) {
      throw new Error('header CSV berbeda pada file ke-' + (n + 1) + ': ' + h.join(','));
    }
    rows.slice(1).forEach(function (r) {
      if (r.length !== header.length) {
        throw new Error('jumlah kolom tidak cocok (' + r.length + ' vs ' + header.length + '): ' + r.join(','));
      }
      if (!(r[0] in byId)) order.push(r[0]);
      byId[r[0]] = r;
    });
  });
  if (header === null) return { header: [], rows: [] };

  var iTime = header.indexOf('origin_time_utc');
  if (iTime < 0) throw new Error('kolom origin_time_utc tidak ada');
  var numericIdx = MIRROR_NUMERIC.map(function (c) { return header.indexOf(c); })
    .filter(function (i) { return i >= 0; });

  var rows = order.map(function (id) {
    var r = byId[id].slice();
    numericIdx.forEach(function (i) {
      var v = r[i] === '' ? '' : Number(r[i]);
      r[i] = (v === '' || isNaN(v)) ? r[i] : v;
    });
    return [utcToWib(r[iTime])].concat(r);
  });
  // ISO UTC dengan format tetap bisa dibandingkan sebagai string.
  rows.sort(function (a, b) {
    var ta = a[iTime + 1], tb = b[iTime + 1];
    return ta < tb ? 1 : (ta > tb ? -1 : 0);
  });
  return { header: ['waktu_wib'].concat(header), rows: rows };
}

/** Penjaga Sheet cermin: jangan timpa bila jumlah event menyusut. */
function decideMirror(oldCount, newCount) {
  if (newCount < oldCount) {
    return { write: false, reason: 'jumlah event menyusut ' + oldCount + ' -> ' + newCount + ' (Sheet lama dipertahankan)' };
  }
  return { write: true, reason: oldCount === newCount ? 'jumlah sama (' + newCount + ')' : oldCount + ' -> ' + newCount + ' event' };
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

function githubApi_(token, method, path, payload) {
  var opts = {
    method: method,
    muteHttpExceptions: true,
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    }
  };
  if (payload) {
    opts.contentType = 'application/json';
    opts.payload = JSON.stringify(payload);
  }
  var resp = UrlFetchApp.fetch('https://api.github.com' + path, opts);
  return { code: resp.getResponseCode(), text: resp.getContentText('UTF-8') };
}

/**
 * Pemicu cadangan: picu workflow ingest bila jadwal GitHub terlewat.
 * @return {{note: string, problem: ?string}}  problem diisi bila token/API bermasalah
 */
function kickIngestIfIdle_(cfg, props, now) {
  var token = props.getProperty('GITHUB_TOKEN');
  if (!token) return { note: 'pemicu cadangan nonaktif (GITHUB_TOKEN belum dipasang)', problem: null };

  var wf = '/repos/' + cfg.REPO + '/actions/workflows/' + cfg.WORKFLOW_FILE;
  var r = githubApi_(token, 'get', wf + '/runs?per_page=1&branch=' + encodeURIComponent(cfg.BRANCH));
  if (r.code !== 200) {
    return { note: 'gagal membaca daftar run', problem: 'GitHub API HTTP ' + r.code + ' saat membaca run ingest' +
      (r.code === 401 || r.code === 403 ? ' (token kedaluwarsa, dicabut, atau izinnya kurang)' : '') };
  }
  var runs = JSON.parse(r.text).workflow_runs || [];
  var d = decideKick(runs.length ? runs[0] : null, now, cfg.KICK_AFTER_MINUTES,
                     props.getProperty('LAST_KICK_AT'), cfg.KICK_MIN_INTERVAL_MINUTES);
  if (!d.kick) return { note: 'tidak memicu: ' + d.reason, problem: null };

  var k = githubApi_(token, 'post', wf + '/dispatches', { ref: cfg.BRANCH, inputs: { source: 'watchdog' } });
  if (k.code !== 204) {
    return { note: 'gagal memicu', problem: 'workflow_dispatch ditolak HTTP ' + k.code + ': ' + k.text.slice(0, 200) };
  }
  props.setProperty('LAST_KICK_AT', now.toISOString());
  var countKey = 'KICK_COUNT_' + now.toISOString().slice(0, 7);
  props.setProperty(countKey, String(Number(props.getProperty(countKey) || 0) + 1));
  return { note: 'MEMICU ingest: ' + d.reason, problem: null };
}

function checkStaleness() {
  var cfg = getConfig_();
  var props = PropertiesService.getScriptProperties();
  var now = new Date();

  // 1) Pemicu cadangan dulu, supaya jadwal yang terlewat segera ditutup.
  var kick;
  try {
    kick = kickIngestIfIdle_(cfg, props, now);
  } catch (e) {
    kick = { note: 'error pemicu', problem: String(e.message || e) };
  }
  console.log('kickIngestIfIdle: ' + kick.note + (kick.problem ? ' · MASALAH: ' + kick.problem : ''));
  var kickAction = decideAlert(!kick.problem, props.getProperty('LAST_KICK_ALERT_AT'), now, cfg.ALERT_INTERVAL_HOURS);
  if (kickAction === 'alert') {
    MailApp.sendEmail(alertEmail_(cfg), '[GempaNusa] Pemicu cadangan ingest bermasalah',
      'Pengawas tidak bisa memeriksa/memicu workflow ingest:\n\n' + kick.problem +
      '\n\nBila token kedaluwarsa: buat token baru (lihat watchdog/README.md) lalu ganti Script Property GITHUB_TOKEN.' +
      '\nJadwal GitHub tetap berjalan; email "data basi" tetap dikirim bila data tidak diperbarui.');
    props.setProperty('LAST_KICK_ALERT_AT', now.toISOString());
  } else if (kickAction === 'recovered') {
    props.deleteProperty('LAST_KICK_ALERT_AT');
  }

  // 2) Penilaian data basi.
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
      '\nPemicu cadangan: ' + kick.note + (kick.problem ? ' (' + kick.problem + ')' : '') +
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
// Sheet cermin (hanya-baca) di Google Drive
// ---------------------------------------------------------------------------

/** Buka Sheet cermin; buat di DRIVE_PATH bila belum ada. ID disimpan di Script Properties. */
function getMirrorSpreadsheet_(cfg) {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('MIRROR_SHEET_ID');
  if (id) {
    try {
      var file = DriveApp.getFileById(id);
      if (!file.isTrashed()) return SpreadsheetApp.openById(id);
    } catch (e) {
      console.log('MIRROR_SHEET_ID tidak bisa dibuka (' + e.message + '), mencari/membuat ulang');
    }
  }
  var folder = getOrCreateFolderPath_(DriveApp.getRootFolder(), cfg.DRIVE_PATH);
  var it = folder.getFilesByName(cfg.MIRROR_SHEET_NAME);
  while (it.hasNext()) {
    var f = it.next();
    if (f.getMimeType() === MimeType.GOOGLE_SHEETS && !f.isTrashed()) {
      props.setProperty('MIRROR_SHEET_ID', f.getId());
      return SpreadsheetApp.openById(f.getId());
    }
  }
  var ss = SpreadsheetApp.create(cfg.MIRROR_SHEET_NAME);
  DriveApp.getFileById(ss.getId()).moveTo(folder);
  props.setProperty('MIRROR_SHEET_ID', ss.getId());
  console.log('Sheet cermin dibuat: ' + ss.getUrl());
  return ss;
}

function getOrCreateTab_(ss, name) {
  return ss.getSheetByName(name) || ss.insertSheet(name);
}

/** Proteksi "peringatan saja": pemilik tetap bisa mengedit, tapi diperingatkan dulu. */
function protectWarnOnly_(sheet, description) {
  var existing = sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET);
  var p = existing.length ? existing[0] : sheet.protect();
  p.setDescription(description).setWarningOnly(true);
}

function writeMirrorData_(sheet, table) {
  var nCols = table.header.length;
  var values = [table.header].concat(table.rows);
  sheet.clear();
  // Format kolom diatur SEBELUM menulis agar teks (event_id, waktu) tidak
  // ditafsirkan Sheets sebagai angka/tanggal. Kolom angka tetap angka.
  var formats = table.header.map(function (h) {
    return MIRROR_NUMERIC.indexOf(h) >= 0 ? (h === 'magnitude' ? '0.0' : '0.0##') : '@';
  });
  var formatRows = values.map(function () { return formats; });
  var range = sheet.getRange(1, 1, values.length, nCols);
  range.setNumberFormats(formatRows);
  range.setValues(values);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, nCols).setFontWeight('bold');
  if (sheet.getFilter()) sheet.getFilter().remove();
  range.createFilter();
  // Rapikan baris/kolom kosong sisa sinkron sebelumnya.
  var maxRows = sheet.getMaxRows(), maxCols = sheet.getMaxColumns();
  if (maxRows > values.length + 1) sheet.deleteRows(values.length + 2, maxRows - values.length - 1);
  if (maxCols > nCols) sheet.deleteColumns(nCols + 1, maxCols - nCols);
}

/** Ringkasan pemicu cadangan untuk tab info: waktu terakhir + jumlah bulan ini. */
function kickInfo_(now) {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('GITHUB_TOKEN')) return 'nonaktif (GITHUB_TOKEN belum dipasang)';
  var last = props.getProperty('LAST_KICK_AT');
  var n = props.getProperty('KICK_COUNT_' + now.toISOString().slice(0, 7)) || '0';
  return (last ? utcToWib(last) : 'belum pernah') + ' · ' + n + ' kali bulan ini';
}

function writeMirrorInfo_(sheet, cfg, now, table, months, statusJson) {
  var rows = [
    ['GempaNusa: salinan data gempa (hanya-baca)', ''],
    ['PERHATIAN', 'Tab "data" dan "info" ditimpa otomatis dari repo GitHub. Edit di sini akan hilang dan tidak mengubah data asli. Pakai tab "catatan" untuk catatan pribadi.'],
    ['Sumber data', 'BMKG (Badan Meteorologi, Klimatologi, dan Geofisika), https://data.bmkg.go.id/ (diolah GempaNusa)'],
    ['Bukan sistem peringatan dini', 'Untuk informasi resmi gunakan https://www.bmkg.go.id/ atau aplikasi InfoBMKG.'],
    ['Sumber salinan', 'https://github.com/' + cfg.REPO + '/tree/' + cfg.BRANCH + '/data/events'],
    ['Sinkron terakhir (WIB)', utcToWib(now.toISOString())],
    ['Jumlah event', table.rows.length],
    ['Bulan yang disalin', months.join(', ') || '-'],
    ['Pipeline sukses terakhir (WIB)', statusJson && statusJson.last_success_at ? utcToWib(statusJson.last_success_at) : 'tidak diketahui'],
    ['Status pipeline', statusJson ? String(statusJson.status) : 'tidak diketahui'],
    ['Pemicu cadangan terakhir (WIB)', kickInfo_(now)],
    ['Kamus kolom', 'https://github.com/' + cfg.REPO + '/blob/' + cfg.BRANCH + '/data/README.md'],
    ['Catatan cakupan', 'Feed BMKG hanya memuat 15 gempa terbaru M >= 5,0 dan 15 gempa dirasakan terbaru: ini bukan katalog lengkap.']
  ];
  sheet.clear();
  sheet.getRange(1, 1, rows.length, 2).setNumberFormat('@').setValues(rows.map(function (r) { return [String(r[0]), String(r[1])]; }));
  sheet.getRange(1, 1, rows.length, 1).setFontWeight('bold');
  sheet.setColumnWidth(1, 240);
  sheet.setColumnWidth(2, 640);
}

/** Salin semua data/events/*.csv ke Sheet cermin. Satu arah, repo -> Sheet. */
function mirrorToSheet() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    console.log('mirrorToSheet: run lain masih berjalan, dilewati');
    return;
  }
  var cfg = getConfig_();
  var props = PropertiesService.getScriptProperties();
  var now = new Date();
  var problem = null;
  try {
    var texts = [], months = [];
    monthRange(cfg.BACKUP_START_MONTH, now).forEach(function (ym) {
      try {
        texts.push(fetchText_(rawUrl_(cfg, 'data/events/' + ym + '.csv')));
        months.push(ym);
      } catch (e) {
        if (e.httpCode === 404) return; // bulan tanpa data
        throw e; // jangan menulis tabel yang kurang satu bulan
      }
    });
    var statusJson = null;
    try { statusJson = JSON.parse(fetchText_(rawUrl_(cfg, 'data/status.json'))); } catch (e) { /* info saja */ }

    var table = buildMirrorTable(texts);
    var ss = getMirrorSpreadsheet_(cfg);
    var dataTab = getOrCreateTab_(ss, MIRROR_TABS.DATA);
    var infoTab = getOrCreateTab_(ss, MIRROR_TABS.INFO);
    if (!ss.getSheetByName(MIRROR_TABS.NOTES)) {
      ss.insertSheet(MIRROR_TABS.NOTES).getRange(1, 1, 1, 3)
        .setValues([['event_id', 'catatan', 'tanggal']]).setFontWeight('bold');
    }
    var oldCount = Math.max(0, dataTab.getLastRow() - 1);
    var d = decideMirror(oldCount, table.rows.length);
    if (!d.write) throw new Error(d.reason); // tidak menulis apa pun
    if (table.rows.length) writeMirrorData_(dataTab, table);
    writeMirrorInfo_(infoTab, cfg, now, table, months, statusJson);
    protectWarnOnly_(dataTab, 'Salinan otomatis dari repo: edit akan ditimpa');
    protectWarnOnly_(infoTab, 'Ditulis otomatis oleh pengawas GempaNusa');
    // Sheet bawaan "Sheet1" dari SpreadsheetApp.create tidak dipakai.
    ['Sheet1', 'Lembar1'].forEach(function (n) {
      var sh = ss.getSheetByName(n);
      if (sh && ss.getSheets().length > 1) ss.deleteSheet(sh);
    });
    console.log('mirrorToSheet: ' + d.reason + ' · ' + ss.getUrl());
    props.setProperty('LAST_MIRROR_AT', now.toISOString());
  } catch (e) {
    problem = String(e.message || e);
  } finally {
    lock.releaseLock();
  }

  // Email masalah dengan throttle yang sama dengan pengawas (maks. 1 per interval).
  var action = decideAlert(!problem, props.getProperty('LAST_MIRROR_ALERT_AT'), now, cfg.ALERT_INTERVAL_HOURS);
  if (action === 'alert') {
    MailApp.sendEmail(alertEmail_(cfg), '[GempaNusa] Sinkron Sheet cermin gagal',
      'Sheet cermin tidak diperbarui:\n\n' + problem +
      '\n\nData utama di repo tidak terpengaruh. Email berikutnya paling cepat ' + cfg.ALERT_INTERVAL_HOURS + ' jam lagi bila masalah berlanjut.');
    props.setProperty('LAST_MIRROR_ALERT_AT', now.toISOString());
  } else if (action === 'recovered') {
    props.deleteProperty('LAST_MIRROR_ALERT_AT');
  }
  if (problem) console.log('mirrorToSheet: masalah: ' + problem);
}

// ---------------------------------------------------------------------------
// Setup sekali jalan
// ---------------------------------------------------------------------------

/** Jalankan SEKALI dari editor: memasang trigger (idempoten). */
function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (tr) {
    var fn = tr.getHandlerFunction();
    if (fn === 'checkStaleness' || fn === 'backupToDrive' || fn === 'mirrorToSheet') ScriptApp.deleteTrigger(tr);
  });
  ScriptApp.newTrigger('checkStaleness').timeBased().everyMinutes(30).create();
  ScriptApp.newTrigger('backupToDrive').timeBased().everyDays(1).atHour(2).create();
  ScriptApp.newTrigger('mirrorToSheet').timeBased().everyHours(2).create();
  console.log('Trigger terpasang: checkStaleness tiap 30 menit, backupToDrive tiap hari ±02.00, ' +
              'mirrorToSheet tiap 2 jam (zona waktu skrip).');
}

// Ekspor untuk tes Node (diabaikan oleh Apps Script).
if (typeof module !== 'undefined') {
  module.exports = { evaluateStatus: evaluateStatus, decideAlert: decideAlert, countCsvRows: countCsvRows,
                     monthRange: monthRange, decideOverwrite: decideOverwrite, parseCsv: parseCsv,
                     utcToWib: utcToWib, buildMirrorTable: buildMirrorTable, decideMirror: decideMirror,
                     decideKick: decideKick };
}
