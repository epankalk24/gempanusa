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
