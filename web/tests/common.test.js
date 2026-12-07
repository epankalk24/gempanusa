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

test('placeName merapikan dua format teks wilayah BMKG (tampilan saja)', () => {
  assert.deepEqual(GN.placeName('Pusat gempa berada di laut 47 km utara Ruteng, Manggarai'),
    { title: 'Ruteng, Manggarai', sub: 'laut, 47 km utara' });
  assert.deepEqual(GN.placeName('Pusat gempa berada di 77 km Selatan Bone Bolango'),
    { title: 'Bone Bolango', sub: '77 km selatan' });
  assert.deepEqual(GN.placeName('Pusat gempa berada di laut 21 km Barat Daya PulauNumfor'),
    { title: 'Pulau Numfor', sub: 'laut, 21 km barat daya' });
  assert.deepEqual(GN.placeName('74 km BaratLaut ROTENDAO-NTT'), { title: 'Rotendao, NTT', sub: '74 km barat laut' });
  assert.deepEqual(GN.placeName('199 km BaratLaut TAHUNA-KEP.SANGIHE-SULUT'),
    { title: 'Tahuna, Kep.Sangihe, SULUT', sub: '199 km barat laut' });
});

test('placeName: teks kosong atau format tak dikenal tidak dibuang', () => {
  assert.equal(GN.placeName('').title, 'Lokasi tidak disebutkan');
  assert.equal(GN.placeName(null).title, 'Lokasi tidak disebutkan');
  assert.deepEqual(GN.placeName('Laut Banda'), { title: 'Laut Banda', sub: '' });
});

test('dayLabel memakai hari WIB, bukan hari UTC', () => {
  const now = new Date('2026-12-07T18:00:00Z'); // 8 Des 01.00 WIB
  assert.equal(GN.dayLabel('2026-12-07T17:30:00Z', now), 'Hari ini');   // 8 Des 00.30 WIB
  assert.equal(GN.dayLabel('2026-12-07T16:59:00Z', now), 'Kemarin');    // 7 Des 23.59 WIB
  assert.match(GN.dayLabel('2026-12-05T10:00:00Z', now), /5 Des 2026/);
});

test('formatWibShort = UTC+7, format ringkas', () => {
  assert.equal(GN.formatWibShort('2026-12-07T14:51:13Z'), '7 Des, 21.51 WIB');
});
