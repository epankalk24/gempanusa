// Tes utilitas web (node --test). common.js mengekspor via module.exports bila ada.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const GN = require(path.join(__dirname, '..', 'js', 'common.js'));

test('parseCsv menangani kutip, koma, dan kutip ganda di dalam field', () => {
  const text = 'a,b,c\n1,"Kab. Badung, Bali","kata ""kutip"""\n2,,x\n';
  const { header, records } = GN.parseCsv(text);
  assert.deepEqual(header, ['a', 'b', 'c']);
  assert.equal(records.length, 2);
  assert.equal(records[0].b, 'Kab. Badung, Bali');
  assert.equal(records[0].c, 'kata "kutip"');
  assert.equal(records[1].b, '');
});

test('toCsv lalu parseCsv kembali identik', () => {
  const header = ['event_id', 'felt_text'];
  const rows = [{ event_id: 'bmkg-1', felt_text: 'III Kab. Badung, II Kota Denpasar' }, { event_id: 'bmkg-2', felt_text: '' }];
  const back = GN.parseCsv(GN.toCsv(header, rows));
  assert.deepEqual(back.records, rows);
});

test('kelas kedalaman', () => {
  assert.equal(GN.depthClass(10).key, 'dangkal');
  assert.equal(GN.depthClass(70).key, 'menengah');
  assert.equal(GN.depthClass(299.9).key, 'menengah');
  assert.equal(GN.depthClass(595).key, 'dalam');
});

test('teks tsunami tidak menyamakan "tidak diketahui" dengan "tidak berpotensi"', () => {
  assert.match(GN.tsunamiText(null), /Tidak disebutkan/);
  assert.match(GN.tsunamiText(false), /Tidak berpotensi/);
});

test('format WIB = UTC+7', () => {
  assert.match(GN.formatWib('2026-12-06T17:33:58Z'), /07 Des 2026.*00:33:58 WIB/);
});
