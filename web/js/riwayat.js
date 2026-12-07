/* GempaNusa — halaman riwayat & unduh. Bergantung pada GN (common.js). */
(function () {
  'use strict';

  var GN = window.GN, C = GN.CONFIG;
  var header = [], records = [];
  var WIB_OFFSET_MS = 7 * 3600 * 1000;

  /** 'YYYY-MM-DD' (hari WIB) -> batas ISO UTC. endOfDay=true -> awal hari berikutnya. */
  function wibDayToUtcIso(day, endOfDay) {
    var t = Date.parse(day + 'T00:00:00Z') - WIB_OFFSET_MS + (endOfDay ? 86400000 : 0);
    return new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  function filtered() {
    var from = document.getElementById('f-from').value;
    var to = document.getElementById('f-to').value;
    var minMag = Number(document.getElementById('f-mag').value);
    var felt = document.getElementById('f-felt').checked;
    var fromIso = from ? wibDayToUtcIso(from, false) : null;
    var toIso = to ? wibDayToUtcIso(to, true) : null;
    return records.filter(function (r) {
      if (fromIso && r.origin_time_utc < fromIso) return false;
      if (toIso && r.origin_time_utc >= toIso) return false;
      if (Number(r.magnitude) < minMag) return false;
      if (felt && !r.felt_text) return false;
      return true;
    });
  }

  function render() {
    var rows = filtered();
    var tbody = document.getElementById('rows');
    tbody.textContent = '';
    rows.forEach(function (r) {
      var tr = GN.el('tr', {}, [
        GN.el('td', { text: GN.formatWib(r.origin_time_utc) }),
        GN.el('td', { class: 'num', text: Number(r.magnitude).toFixed(1) }),
        GN.el('td', { class: 'num', text: r.depth_km }),
        GN.el('td', { class: 'num', text: r.latitude }),
        GN.el('td', { class: 'num', text: r.longitude }),
        GN.el('td', { text: r.region_text || '–' }),
        GN.el('td', { text: r.felt_text || '–' })
      ]);
      tbody.appendChild(tr);
    });
    document.getElementById('summary').textContent =
      rows.length + ' dari ' + records.length + ' gempa (sumber: BMKG).';
    return rows;
  }

  function toGeoJson(rows) {
    return {
      type: 'FeatureCollection',
      // Anggota tambahan (foreign member) RFC 7946 untuk atribusi BMKG.
      attribution: C.attribution,
      accessed_at: new Date().toISOString(),
      features: rows.map(function (r) {
        var props = {};
        header.forEach(function (h) { if (h !== 'latitude' && h !== 'longitude') props[h] = r[h] === '' ? null : r[h]; });
        return { type: 'Feature', id: r.event_id,
                 geometry: { type: 'Point', coordinates: [Number(r.longitude), Number(r.latitude)] },
                 properties: props };
      })
    };
  }

  function setupDownloads() {
    var csvBtn = document.getElementById('dl-csv'), geoBtn = document.getElementById('dl-geojson');
    if (!C.downloadsEnabled) {
      csvBtn.disabled = true; geoBtn.disabled = true;
      document.getElementById('dl-note').hidden = false;
      return;
    }
    csvBtn.addEventListener('click', function () {
      GN.download('gempanusa-sumber-BMKG.csv', GN.toCsv(header, filtered()), 'text/csv;charset=utf-8');
    });
    geoBtn.addEventListener('click', function () {
      GN.download('gempanusa-sumber-BMKG.geojson', JSON.stringify(toGeoJson(filtered())), 'application/geo+json');
    });
  }

  function init() {
    GN.loadStatus();
    setupDownloads();
    document.getElementById('filters').addEventListener('change', render);
    GN.fetchJson(C.dataBase + 'manifest.json').then(function (m) {
      return Promise.all((m.partitions || []).map(function (p) { return GN.fetchText(C.dataBase + p.file); }));
    }).then(function (texts) {
      texts.forEach(function (t) {
        var parsed = GN.parseCsv(t);
        if (!header.length) header = parsed.header;
        records = records.concat(parsed.records);
      });
      records.sort(function (a, b) { return a.origin_time_utc < b.origin_time_utc ? 1 : -1; });
      render();
    }).catch(function (err) {
      document.getElementById('summary').textContent = 'Data tidak bisa dimuat: ' + err.message;
    });
  }

  window.GNRiwayat = { wibDayToUtcIso: wibDayToUtcIso };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
