/* GempaNusa — halaman peta (index.html). Bergantung pada maplibregl dan GN (common.js). */
(function () {
  'use strict';

  var GN = window.GN, C = GN.CONFIG;
  var INDONESIA_BOUNDS = [[94.5, -11.5], [141.5, 6.5]];
  var DARK = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  var STYLE_URL = 'https://tiles.openfreemap.org/styles/' + (DARK ? 'dark' : 'positron');
  var FALLBACK_STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';
  var BLANK_STYLE = {
    version: 8, sources: {},
    layers: [{ id: 'bg', type: 'background', paint: { 'background-color': DARK ? '#1C2127' : '#E9EEF2' } }]
  };
  // Ukuran simbol per magnitudo (px) — dipakai di peta dan legenda.
  var SIZE_STOPS = [[3, 4], [4, 6], [5, 9], [6, 13], [7, 18], [8, 24]];

  var allFeatures = [];
  var map;

  function radiusFor(mag) {
    if (mag <= SIZE_STOPS[0][0]) return SIZE_STOPS[0][1];
    for (var i = 1; i < SIZE_STOPS.length; i++) {
      var a = SIZE_STOPS[i - 1], b = SIZE_STOPS[i];
      if (mag <= b[0]) return a[1] + (b[1] - a[1]) * (mag - a[0]) / (b[0] - a[0]);
    }
    return SIZE_STOPS[SIZE_STOPS.length - 1][1];
  }

  function loadStyle() {
    return GN.fetchJson(STYLE_URL)
      .catch(function () { return GN.fetchJson(FALLBACK_STYLE_URL); })
      .catch(function () {
        console.warn('Peta dasar tidak tersedia; memakai latar polos.');
        return BLANK_STYLE;
      });
  }

  // --- Filter -----------------------------------------------------------------

  function currentFilter() {
    var depthKeys = Array.prototype.slice.call(document.querySelectorAll('#f-depth input:checked'))
      .map(function (i) { return i.value; });
    return {
      minMag: Number(document.getElementById('f-mag').value),
      depthKeys: depthKeys,
      feltOnly: document.getElementById('f-felt').checked,
      indoOnly: document.getElementById('f-indo').checked
    };
  }

  function matches(p, f) {
    if (p.magnitude < f.minMag) return false;
    if (f.depthKeys.indexOf(GN.depthClass(p.depth_km).key) === -1) return false;
    if (f.feltOnly && !p.felt_text) return false;
    if (f.indoOnly && p.in_indonesia !== true) return false;
    return true;
  }

  function mapFilterExpr(f) {
    var depthAny = ['any'].concat(f.depthKeys.map(function (k) {
      var c = C.depthClasses.filter(function (d) { return d.key === k; })[0];
      var cond = ['all', ['>=', ['get', 'depth_km'], c.min]];
      if (isFinite(c.max)) cond.push(['<', ['get', 'depth_km'], c.max]);
      return cond;
    }));
    var expr = ['all', ['>=', ['get', 'magnitude'], f.minMag], depthAny];
    if (f.feltOnly) expr.push(['!=', ['coalesce', ['get', 'felt_text'], ''], '']);
    if (f.indoOnly) expr.push(['==', ['get', 'in_indonesia'], true]);
    return expr;
  }

  function applyFilter() {
    var f = currentFilter();
    if (map && map.getLayer('events')) map.setFilter('events', mapFilterExpr(f));
    renderList(allFeatures.filter(function (ft) { return matches(ft.properties, f); }));
  }

  // --- UI ---------------------------------------------------------------------

  function buildControls() {
    var fs = document.getElementById('f-depth');
    var legendDepth = document.getElementById('legend-depth');
    C.depthClasses.forEach(function (c) {
      var input = GN.el('input', { type: 'checkbox', value: c.key, checked: 'checked' });
      fs.appendChild(GN.el('label', {}, [input, c.label]));
      legendDepth.appendChild(GN.el('div', { class: 'legend-row' }, [
        GN.el('span', { class: 'swatch', style: 'width:14px;height:14px;background:' + c.color }), c.label
      ]));
    });
    var legendSize = document.getElementById('legend-size');
    [4, 5, 6, 7].forEach(function (m) {
      var d = Math.round(radiusFor(m) * 2);
      legendSize.appendChild(GN.el('div', { class: 'legend-row' }, [
        GN.el('span', { class: 'swatch', style: 'width:' + d + 'px;height:' + d + 'px;background:transparent' }),
        'M ' + m.toFixed(1).replace('.', ',')
      ]));
    });
    document.getElementById('filters').addEventListener('change', applyFilter);
  }

  function fmtMag(m) { return Number(m).toFixed(1).replace('.', ','); }

  function renderList(features) {
    var ul = document.getElementById('event-list');
    ul.textContent = '';
    document.getElementById('count').textContent = '(' + features.length + ')';
    if (!features.length) {
      ul.appendChild(GN.el('li', { class: 'muted', text: 'Tidak ada gempa yang cocok dengan filter.' }));
      return;
    }
    features.slice(0, 300).forEach(function (ft) {
      var p = ft.properties, c = GN.depthClass(p.depth_km);
      var btn = GN.el('button', { type: 'button', class: 'event-btn' }, [
        GN.el('span', { class: 'mag-badge', style: 'background:' + c.color + ';color:' + c.text, text: fmtMag(p.magnitude) }),
        GN.el('span', {}, [
          GN.el('span', { text: p.region_text || 'Lokasi tidak disebutkan' }),
          GN.el('br'),
          GN.el('span', { class: 'event-meta', text: GN.formatWib(p.origin_time_utc) + ' · ' + p.depth_km + ' km' + (p.felt_text ? ' · dirasakan' : '') })
        ])
      ]);
      btn.setAttribute('aria-label', 'M ' + fmtMag(p.magnitude) + ', ' + (p.region_text || '') + ', ' + GN.formatWib(p.origin_time_utc));
      btn.addEventListener('click', function () { select(ft, true); });
      ul.appendChild(GN.el('li', {}, [btn]));
    });
  }

  function select(ft, fly) {
    var p = ft.properties, c = GN.depthClass(p.depth_km);
    var box = document.getElementById('detail');
    box.textContent = '';
    var rows = [
      ['Waktu', GN.formatWib(p.origin_time_utc) + ' (' + p.origin_time_utc.replace('T', ' ').replace('Z', ' UTC') + ')'],
      ['Magnitudo', 'M ' + fmtMag(p.magnitude)],
      ['Kedalaman', p.depth_km + ' km — ' + c.label.split(' (')[0].toLowerCase()],
      ['Koordinat', ft.geometry.coordinates[1].toFixed(2) + ', ' + ft.geometry.coordinates[0].toFixed(2) + ' (lat, lon)'],
      ['Dirasakan', p.felt_text || 'Tidak ada laporan di feed'],
      ['Tsunami', GN.tsunamiText(p.tsunami_flag)],
      ['Sumber', 'BMKG (' + String(p.source_feeds).split(';').join(', ') + ')']
    ];
    var dl = GN.el('dl');
    rows.forEach(function (r) { dl.appendChild(GN.el('dt', { text: r[0] })); dl.appendChild(GN.el('dd', { text: r[1] })); });
    box.appendChild(GN.el('h2', { text: p.region_text || 'Gempa' }));
    box.appendChild(dl);
    box.appendChild(GN.el('p', { style: 'margin:.5rem 0 0;font-size:.85rem' }, [
      'Informasi resmi: ', GN.el('a', { href: C.bmkgUrl, rel: 'noopener', text: 'BMKG' })
    ]));
    box.hidden = false;
    if (fly && map) map.flyTo({ center: ft.geometry.coordinates, zoom: Math.max(map.getZoom(), 6) });
  }

  // --- Init -------------------------------------------------------------------

  function addLayer(data) {
    map.addSource('events', { type: 'geojson', data: data });
    var colorExpr = ['step', ['get', 'depth_km'],
      C.depthClasses[0].color, 70, C.depthClasses[1].color, 300, C.depthClasses[2].color];
    var radiusExpr = ['interpolate', ['linear'], ['get', 'magnitude']];
    SIZE_STOPS.forEach(function (s) { radiusExpr.push(s[0], s[1]); });
    map.addLayer({
      id: 'events', type: 'circle', source: 'events',
      paint: {
        'circle-color': colorExpr,
        'circle-radius': radiusExpr,
        'circle-opacity': 0.85,
        'circle-stroke-width': 1,
        'circle-stroke-color': getComputedStyle(document.documentElement).getPropertyValue('--marker-stroke').trim() || '#1E2328'
      },
      layout: { 'circle-sort-key': ['get', 'magnitude'] }
    });
    map.on('click', 'events', function (e) { if (e.features && e.features[0]) select(e.features[0], false); });
    map.on('mouseenter', 'events', function () { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'events', function () { map.getCanvas().style.cursor = ''; });
    applyFilter();
  }

  function init() {
    buildControls();
    GN.loadStatus();
    var dataP = GN.fetchJson(C.dataBase + 'latest.geojson').then(function (geo) {
      allFeatures = (geo.features || []).slice().sort(function (a, b) {
        return a.properties.origin_time_utc < b.properties.origin_time_utc ? 1 : -1;
      });
      applyFilter();
      return geo;
    }).catch(function (err) {
      var ul = document.getElementById('event-list');
      ul.textContent = '';
      ul.appendChild(GN.el('li', { class: 'muted', text: 'Data gempa tidak bisa dimuat: ' + err.message }));
      return null;
    });

    if (typeof maplibregl === 'undefined') return;
    loadStyle().then(function (style) {
      map = new maplibregl.Map({
        container: 'map', style: style, bounds: INDONESIA_BOUNDS,
        fitBoundsOptions: { padding: 20 }, attributionControl: { compact: true }
      });
      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
      map.on('load', function () {
        dataP.then(function (geo) { if (geo) addLayer(geo); });
      });
      window.__gnMap = map; // untuk pengujian
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
