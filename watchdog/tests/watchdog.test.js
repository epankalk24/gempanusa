// Tes logika murni Code.gs dengan runner bawaan Node (node --test).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const w = require(path.join(__dirname, '..', 'Code.gs'));

const NOW = new Date('2026-12-07T12:00:00Z');

test('status sehat', () => {
  const v = w.evaluateStatus({ status: 'ok', last_success_at: '2026-12-07T10:00:00Z' }, null, NOW, 6);
  assert.equal(v.healthy, true);
});

test('partial tapi baru tetap sehat', () => {
  const v = w.evaluateStatus({ status: 'partial', last_success_at: '2026-12-07T11:00:00Z' }, null, NOW, 6);
  assert.equal(v.healthy, true);
});

test('basi lebih dari 6 jam', () => {
  const v = w.evaluateStatus({ status: 'ok', last_success_at: '2026-12-07T05:30:00Z' }, null, NOW, 6);
  assert.equal(v.healthy, false);
  assert.match(v.reason, /basi/);
});

test('gagal mengambil status.json tidak dianggap sehat', () => {
  const v = w.evaluateStatus(null, 'HTTP 404', NOW, 6);
  assert.equal(v.healthy, false);
  assert.match(v.reason, /404/);
});

test('belum pernah sukses', () => {
  assert.equal(w.evaluateStatus({ status: 'failed', last_success_at: null }, null, NOW, 6).healthy, false);
});

test('run terakhir gagal walau belum basi', () => {
  assert.equal(w.evaluateStatus({ status: 'failed', last_success_at: '2026-12-07T11:00:00Z' }, null, NOW, 6).healthy, false);
});

test('throttle email: maksimal satu per 6 jam, lalu email pulih', () => {
  assert.equal(w.decideAlert(false, null, NOW, 6), 'alert');
  assert.equal(w.decideAlert(false, '2026-12-07T08:00:00Z', NOW, 6), 'none');
  assert.equal(w.decideAlert(false, '2026-12-07T06:00:00Z', NOW, 6), 'alert');
  assert.equal(w.decideAlert(true, '2026-12-07T08:00:00Z', NOW, 6), 'recovered');
  assert.equal(w.decideAlert(true, null, NOW, 6), 'none');
});

test('hitung baris CSV', () => {
  assert.equal(w.countCsvRows('a,b\n1,2\n3,4\n'), 2);
  assert.equal(w.countCsvRows('a,b\n'), 0);
  assert.equal(w.countCsvRows(''), 0);
});

test('rentang bulan lintas tahun', () => {
  assert.deepEqual(w.monthRange('2026-11', new Date('2027-02-03T00:00:00Z')),
    ['2026-11', '2026-12', '2027-01', '2027-02']);
});

test('cadangan tidak ditimpa bila CSV menyusut', () => {
  const old = 'h\n1\n2\n3\n';
  assert.equal(w.decideOverwrite('data/events/2026-12.csv', old, 'h\n1\n').write, false);
  assert.equal(w.decideOverwrite('data/events/2026-12.csv', old, 'h\n1\n').shrink, true);
  assert.equal(w.decideOverwrite('data/events/2026-12.csv', old, 'h\n1\n2\n3\n4\n').write, true);
  assert.equal(w.decideOverwrite('data/events/2026-12.csv', old, old).write, false);
  assert.equal(w.decideOverwrite('data/status.json', null, '{}').write, true);
});

// --- Sheet cermin ------------------------------------------------------------

const HEADER = 'event_id,origin_time_utc,latitude,longitude,depth_km,magnitude,mag_type,region_text,' +
  'felt_text,tsunami_flag,source,source_feeds,first_seen_at,last_updated_at,in_indonesia';
const NOV = HEADER + '\n' +
  'bmkg-00000000000000aa,2026-11-30T20:15:00Z,-8.5,115.2,10.0,5.1,M,"Pusat gempa di laut 20 km BaratDaya Badung, Bali",' +
  '"III Kab. Badung, II Denpasar",False,BMKG,gempaterkini;gempadirasakan,2026-11-30T20:30:00Z,2026-11-30T20:30:00Z,True\n';
const DEC = HEADER + '\n' +
  'bmkg-00000000000000bb,2026-12-06T06:03:18Z,2.1,96.4,33.0,5.6,M,"Sebut ""lokasi"" uji",,,BMKG,autogempa,2026-12-06T06:07:00Z,2026-12-06T06:07:00Z,True\n' +
  'bmkg-00000000000000cc,2026-12-01T00:00:00Z,-3.0,130.0,120.0,4.9,M,Seram,,True,BMKG,gempadirasakan,2026-12-01T00:30:00Z,2026-12-01T00:30:00Z,True\n';

test('parseCsv menangani kutip, koma, dan kutip ganda di dalam field', () => {
  const rows = w.parseCsv(DEC);
  assert.equal(rows.length, 3);
  assert.equal(rows[1][7], 'Sebut "lokasi" uji');
  assert.equal(rows[1].length, 15);
  assert.equal(w.parseCsv(NOV)[1][8], 'III Kab. Badung, II Denpasar');
  assert.deepEqual(w.parseCsv(''), []);
});

test('utcToWib menambah 7 jam dan bisa melewati tanggal', () => {
  assert.equal(w.utcToWib('2026-11-30T20:15:00Z'), '2026-12-01 03:15:00');
  assert.equal(w.utcToWib(''), '');
  assert.equal(w.utcToWib('bukan waktu'), '');
});

test('buildMirrorTable: gabung bulan, terbaru dulu, angka jadi Number, kolom WIB di depan', () => {
  const t = w.buildMirrorTable([NOV, DEC]);
  assert.equal(t.header[0], 'waktu_wib');
  assert.equal(t.header.length, 16);
  assert.deepEqual(t.rows.map(r => r[1]), ['bmkg-00000000000000bb', 'bmkg-00000000000000cc', 'bmkg-00000000000000aa']);
  const first = t.rows[0];
  assert.equal(first[0], '2026-12-06 13:03:18');
  assert.equal(first[t.header.indexOf('magnitude')], 5.6);
  assert.equal(typeof first[t.header.indexOf('latitude')], 'number');
  assert.equal(first[t.header.indexOf('event_id')], 'bmkg-00000000000000bb'); // tetap teks
  assert.equal(first[t.header.indexOf('tsunami_flag')], '');                 // kosong = tidak diketahui
});

test('buildMirrorTable: event_id ganda memakai baris terakhir, tabel kosong aman', () => {
  const dup = DEC.replace('5.6,M', '5.7,M');
  const t = w.buildMirrorTable([DEC, dup]);
  assert.equal(t.rows.length, 2);
  assert.equal(t.rows[0][t.header.indexOf('magnitude')], 5.7);
  assert.deepEqual(w.buildMirrorTable([]), { header: [], rows: [] });
});

test('buildMirrorTable menolak header yang berbeda antar-file', () => {
  assert.throws(() => w.buildMirrorTable([DEC, 'a,b\n1,2\n']), /header CSV berbeda/);
});

test('Sheet cermin tidak ditimpa bila jumlah event menyusut', () => {
  assert.equal(w.decideMirror(10, 9).write, false);
  assert.equal(w.decideMirror(10, 10).write, true);
  assert.equal(w.decideMirror(0, 3).write, true);
});

// --- Pemicu cadangan (decideKick) -------------------------------------------
const KNOW = new Date('2026-12-08T11:00:00Z');
const run = (status, createdAt) => ({ status, created_at: createdAt });

test('pemicu: run terakhir baru (cron normal) tidak memicu', () => {
  const d = w.decideKick(run('completed', '2026-12-08T10:37:30Z'), KNOW, 50, null, 25);
  assert.equal(d.kick, false);
  assert.match(d.reason, /normal/);
});

test('pemicu: tidak ada run > 50 menit memicu', () => {
  const d = w.decideKick(run('completed', '2026-12-08T04:57:15Z'), KNOW, 50, null, 25);
  assert.equal(d.kick, true);
  assert.match(d.reason, /terlewat/);
});

test('pemicu: run lama yang masih berjalan/antre tidak dipicu ulang', () => {
  for (const st of ['queued', 'in_progress', 'waiting', 'requested', 'pending']) {
    assert.equal(w.decideKick(run(st, '2026-12-08T09:00:00Z'), KNOW, 50, null, 25).kick, false, st);
  }
});

test('pemicu: throttle, tidak memicu lagi < 25 menit setelah pemicuan', () => {
  const d = w.decideKick(run('completed', '2026-12-08T04:57:15Z'), KNOW, 50, '2026-12-08T10:45:00Z', 25);
  assert.equal(d.kick, false);
  assert.match(d.reason, /baru memicu/);
  assert.equal(w.decideKick(run('completed', '2026-12-08T04:57:15Z'), KNOW, 50, '2026-12-08T10:30:00Z', 25).kick, true);
});

test('pemicu: run skipped/failed lama tetap dihitung sebagai run (tidak spam)', () => {
  assert.equal(w.decideKick(run('completed', '2026-12-08T10:40:00Z'), KNOW, 50, null, 25).kick, false);
});

test('pemicu: belum ada run sama sekali memicu; created_at rusak tidak memicu', () => {
  assert.equal(w.decideKick(null, KNOW, 50, null, 25).kick, true);
  assert.equal(w.decideKick(run('completed', 'bukan-tanggal'), KNOW, 50, null, 25).kick, false);
});
