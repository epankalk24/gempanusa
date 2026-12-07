/* GempaNusa — halaman peta (index.html). Bergantung pada maplibregl dan GN (common.js). */
(function () {
  'use strict';

  var GN = window.GN, C = GN.CONFIG;
  // Kotak wilayah Indonesia (EPSG:4326, urutan [lon, lat]).
  var INDONESIA_BOUNDS = [[94.5, -11.5], [141.5, 6.5]];
  var NARROW = window.matchMedia ? window.matchMedia('(max-width: 899px)') : { matches: false };
  var REDUCED_MOTION = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var FALLBACK_STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';
  var RECENT_HOURS = 24;          // gempa lebih baru dari ini diberi cincin berdenyut
  var PULSE_PERIOD_MS = 2000;     // satu siklus denyut
  var PULSE_FRAME_MS = 50;        // ±20 fps cukup halus dan hemat baterai
  // Ukuran simbol per magnitudo (radius px) — dipakai di peta dan legenda.
  var SIZE_STOPS = [[3, 4], [4, 6], [5, 9], [6, 13], [7, 18], [8, 24]];
  var LIST_LIMIT = 300;

  var allFeatures = [];
  var selectedId = null;
  var map;
  var pulseRunning = false;
  var recentVisible = 0;

  function radiusFor(mag) {
    if (mag <= SIZE_STOPS[0][0]) return SIZE_STOPS[0][1];
    for (var i = 1; i < SIZE_STOPS.length; i++) {
      var a = SIZE_STOPS[i - 1], b = SIZE_STOPS[i];
      if (mag <= b[0]) return a[1] + (b[1] - a[1]) * (mag - a[0]) / (b[0] - a[0]);
    }
    return SIZE_STOPS[SIZE_STOPS.length - 1][1];
  }

  function fmtMag(m) { return Number(m).toFixed(1).replace('.', ','); }

  function styleUrl(dark) { return 'https://tiles.openfreemap.org/styles/' + (dark ? 'dark' : 'positron'); }

  function blankStyle(dark) {
    return {
      version: 8, sources: {},
      layers: [{ id: 'bg', type: 'background', paint: { 'background-color': dark ? '#1A2027' : '#E9EEF2' } }]
    };
  }

  /** Batas waktu 'baru' sebagai string ISO UTC tanpa milidetik (sama format dengan data). */
  function recentCutoffIso() {
    return new Date(Date.now() - RECENT_HOURS * 3600000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  function isRecent(p) { return String(p.origin_time_utc) >= recentCutoffIso(); }

  function loadStyle() {
    var dark = GN.isDark();
    return GN.fetchJson(styleUrl(dark))
      .catch(function () { return GN.fetchJson(FALLBACK_STYLE_URL); })
      .catch(function () {
        console.warn('Peta dasar tidak tersedia; memakai latar polos.');
        return blankStyle(dark);
      });
  }

  /** Ruang yang tertutup panel melayang (desktop), agar titik tidak tersembunyi di baliknya. */
  function mapPadding() {
    return NARROW.matches ? 8 : { top: 20, bottom: 20, left: 400, right: 20 };
  }

  function cssVar(name, fallback) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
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
    var expr = mapFilterExpr(f);
    if (map && map.getLayer('events')) map.setFilter('events', expr);
    if (map && map.getLayer('recent-pulse')) map.setFilter('recent-pulse', ['all', ['>=', ['get', 'origin_time_utc'], recentCutoffIso()], expr]);
    var visible = allFeatures.filter(function (ft) { return matches(ft.properties, f); });
    recentVisible = visible.filter(function (ft) { return isRecent(ft.properties); }).length;
    renderList(visible);
  }

  // --- UI ---------------------------------------------------------------------

  function buildControls() {
    var group = document.getElementById('f-depth');
    var legendDepth = document.getElementById('legend-depth');
    C.depthClasses.forEach(function (c) {
      var input = GN.el('input', { type: 'checkbox', value: c.key, checked: 'checked' });
      group.appendChild(GN.el('label', { class: 'chip chip-toggle' }, [
        input, GN.el('span', { class: 'dot', style: 'background:' + c.color, 'aria-hidden': 'true' }), c.label.split(' (')[0]
      ]));
      var parts = c.label.match(/^(.*) \((.*)\)$/) || [null, c.label, ''];
      legendDepth.appendChild(GN.el('div', { class: 'legend-row' }, [
        GN.el('span', { class: 'dot', style: 'background:' + c.color, 'aria-hidden': 'true' }),
        parts[1] + ' ', GN.el('span', { class: 'muted', text: parts[2] })
      ]));
    });
    var legendSize = document.getElementById('legend-size');
    [4, 5, 6, 7].forEach(function (m) {
      var d = Math.round(radiusFor(m) * 2);
      legendSize.appendChild(GN.el('span', { class: 'legend-size' }, [
        GN.el('span', { class: 'ring', style: 'width:' + d + 'px;height:' + d + 'px', 'aria-hidden': 'true' }),
        String(m)
      ]));
    });
    document.getElementById('filters').addEventListener('change', applyFilter);
    // Di layar sempit legenda dilipat agar tidak menutupi peta.
    // Di layar laptop kecil legenda terbuka menutupi Indonesia timur, jadi ikut dilipat.
    if (NARROW.matches || window.innerWidth < 1280) document.getElementById('legend').removeAttribute('open');
  }

  function magBadge(p, extraClass) {
    var c = GN.depthClass(p.depth_km);
    return GN.el('span', {
      class: 'mag-badge' + (extraClass ? ' ' + extraClass : ''),
      style: 'background:' + c.color + ';color:' + c.text,
      text: fmtMag(p.magnitude)
    });
  }

  function renderLatest() {
    var box = document.getElementById('latest');
    box.textContent = '';
    var head = GN.el('div', { class: 'card-row' }, [GN.el('p', { class: 'card-kicker', text: 'Gempa terbaru' })]);
    box.appendChild(head);
    var ft = allFeatures[0];
    if (!ft) {
      box.appendChild(GN.el('p', { class: 'muted', text: 'Belum ada data gempa.' }));
      return;
    }
    var p = ft.properties, c = GN.depthClass(p.depth_km), place = GN.placeName(p.region_text);
    head.appendChild(GN.el('span', { class: 'muted small', text: GN.relative(p.origin_time_utc) }));
    var btn = GN.el('button', { type: 'button', class: 'latest-main' }, [
      magBadge(p, 'mag-lg'),
      GN.el('span', {}, [
        GN.el('span', { class: 'latest-title', text: place.title }),
        GN.el('span', { class: 'muted small', text: (place.sub ? place.sub + ' · ' : '') + GN.formatWibShort(p.origin_time_utc) })
      ])
    ]);
    btn.setAttribute('aria-label', 'Tampilkan di peta: M ' + fmtMag(p.magnitude) + ', ' + place.title + ', ' + GN.formatWibShort(p.origin_time_utc));
    btn.addEventListener('click', function () { select(ft, true); });
    box.appendChild(btn);
    box.appendChild(GN.el('p', { class: 'latest-facts small' }, [
      GN.el('span', {}, [GN.el('span', { class: 'muted', text: 'Kedalaman ' }), p.depth_km + ' km (' + c.label.split(' (')[0].toLowerCase() + ')']),
      GN.el('span', {}, [GN.el('span', { class: 'muted', text: 'Dirasakan ' }), p.felt_text || 'tidak ada laporan di feed'])
    ]));
  }

  function renderList(features) {
    var ul = document.getElementById('event-list');
    ul.textContent = '';
    document.getElementById('count').textContent = '(' + features.length + ')';
    if (!features.length) {
      ul.appendChild(GN.el('li', { class: 'muted empty', text: 'Tidak ada gempa yang cocok dengan filter.' }));
      return;
    }
    var lastDay = null, now = new Date();
    features.slice(0, LIST_LIMIT).forEach(function (ft) {
      var p = ft.properties, place = GN.placeName(p.region_text);
      var day = GN.dayLabel(p.origin_time_utc, now);
      if (day !== lastDay) {
        ul.appendChild(GN.el('li', { class: 'day-head', text: day }));
        lastDay = day;
      }
      var btn = GN.el('button', { type: 'button', class: 'event-btn', 'data-id': p.event_id }, [
        magBadge(p),
        GN.el('span', { class: 'event-text' }, [
          GN.el('span', { class: 'event-title' }, isRecent(p)
            ? [place.title, GN.el('span', { class: 'tag-new', text: '24 jam' })] : [place.title]),
          GN.el('span', { class: 'event-meta', text: GN.formatWibShort(p.origin_time_utc) + ' · ' + p.depth_km + ' km' + (p.felt_text ? ' · dirasakan' : '') })
        ])
      ]);
      btn.setAttribute('aria-label', 'M ' + fmtMag(p.magnitude) + ', ' + place.title + ', ' + GN.formatWibShort(p.origin_time_utc) + ', kedalaman ' + p.depth_km + ' km');
      btn.setAttribute('aria-pressed', p.event_id === selectedId ? 'true' : 'false');
      btn.addEventListener('click', function () { select(ft, true); });
      ul.appendChild(GN.el('li', {}, [btn]));
    });
    if (features.length > LIST_LIMIT) {
      ul.appendChild(GN.el('li', { class: 'muted empty', text: 'Menampilkan ' + LIST_LIMIT + ' terbaru. Lihat semua di halaman Riwayat.' }));
    }
  }

  function setSelected(id) {
    selectedId = id;
    Array.prototype.forEach.call(document.querySelectorAll('.event-btn'), function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-id') === id ? 'true' : 'false');
    });
    if (map && map.getLayer('selected')) map.setFilter('selected', ['==', ['get', 'event_id'], id || '']);
  }

  function closeDetail() {
    document.getElementById('detail').hidden = true;
    document.getElementById('latest').hidden = false;
    setSelected(null);
  }

  function select(ft, fly) {
    var p = ft.properties, c = GN.depthClass(p.depth_km), place = GN.placeName(p.region_text);
    var box = document.getElementById('detail');
    box.textContent = '';
    var lon = ft.geometry.coordinates[0], lat = ft.geometry.coordinates[1];
    var rows = [
      ['Waktu', GN.formatWib(p.origin_time_utc) + ' (' + String(p.origin_time_utc).replace('T', ' ').replace('Z', ' UTC') + ')'],
      ['Magnitudo', 'M ' + fmtMag(p.magnitude)],
      ['Kedalaman', p.depth_km + ' km — ' + c.label.split(' (')[0].toLowerCase()],
      ['Lokasi', p.region_text || 'Tidak disebutkan'],
      ['Koordinat', Number(lat).toFixed(2) + ', ' + Number(lon).toFixed(2) + ' (lintang, bujur)'],
      ['Dirasakan', p.felt_text || 'Tidak ada laporan di feed'],
      ['Tsunami', GN.tsunamiText(p.tsunami_flag)],
      ['Sumber', 'BMKG (' + String(p.source_feeds).split(';').join(', ') + ')']
    ];
    var close = GN.el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Tutup detail', text: '×' });
    close.addEventListener('click', closeDetail);
    box.appendChild(GN.el('div', { class: 'card-row' }, [GN.el('p', { class: 'card-kicker', text: 'Detail gempa' }), close]));
    box.appendChild(GN.el('div', { class: 'latest-main static' }, [
      magBadge(p, 'mag-lg'),
      GN.el('span', {}, [
        GN.el('span', { class: 'latest-title', text: place.title }),
        GN.el('span', { class: 'muted small', text: place.sub || '' })
      ])
    ]));
    var dl = GN.el('dl');
    rows.forEach(function (r) { dl.appendChild(GN.el('dt', { text: r[0] })); dl.appendChild(GN.el('dd', { text: r[1] })); });
    box.appendChild(dl);
    box.appendChild(GN.el('p', { class: 'small', style: 'margin:.5rem 0 0' }, [
      'Informasi resmi: ', GN.el('a', { href: C.bmkgUrl, rel: 'noopener', text: 'BMKG' })
    ]));
    box.hidden = false;
    document.getElementById('latest').hidden = true;
    setSelected(p.event_id);
    if (fly && map) map.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 6), padding: mapPadding() });
    if (fly && NARROW.matches) document.querySelector('.map-wrap').scrollIntoView({ block: 'start', behavior: 'smooth' });
    if (!fly && NARROW.matches) box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  // --- Init -------------------------------------------------------------------

  function radiusExpr(extra) {
    var e = ['interpolate', ['linear'], ['get', 'magnitude']];
    SIZE_STOPS.forEach(function (s) { e.push(s[0], s[1] + (extra || 0)); });
    return e;
  }

  /** Animasi denyut: lingkaran membesar dan memudar di bawah simbol gempa 24 jam terakhir. */
  function startPulse() {
    if (pulseRunning || REDUCED_MOTION) return;
    pulseRunning = true;
    var last = 0;
    function frame(now) {
      if (!map) { pulseRunning = false; return; }
      // Tidak menggambar ulang bila tidak ada gempa 24 jam yang tampil (hemat baterai).
      if (recentVisible > 0 && now - last >= PULSE_FRAME_MS && map.getLayer('recent-pulse')) {
        last = now;
        var t = (now % PULSE_PERIOD_MS) / PULSE_PERIOD_MS;
        // Hanya properti bernilai tetap (bukan ekspresi data) yang dianimasikan.
        // Mengubah 'circle-radius' berbasis magnitudo tiap frame memaksa MapLibre
        // menata ulang sumber data terus-menerus, dan peta dasar tidak pernah tampil.
        map.setPaintProperty('recent-pulse', 'circle-stroke-width', 1 + t * 10);
        map.setPaintProperty('recent-pulse', 'circle-stroke-opacity', 0.85 * (1 - t));
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  function addLayer(data) {
    if (map.getSource('events')) return;
    map.addSource('events', { type: 'geojson', data: data });
    // Cincin "baru" (24 jam). Tanpa animasi bila pengguna memilih kurangi gerakan.
    map.addLayer({
      id: 'recent-pulse', type: 'circle', source: 'events',
      filter: ['>=', ['get', 'origin_time_utc'], recentCutoffIso()],
      paint: {
        'circle-radius': radiusExpr(2),
        'circle-color': 'rgba(0,0,0,0)',
        'circle-stroke-width': 2,
        'circle-stroke-color': cssVar('--accent', '#30638E'),
        'circle-stroke-opacity': 0.9
      }
    }); // dipasang sebelum 'events' sehingga berada di bawah simbol
    var colorExpr = ['step', ['get', 'depth_km'],
      C.depthClasses[0].color, 70, C.depthClasses[1].color, 300, C.depthClasses[2].color];
    map.addLayer({
      id: 'events', type: 'circle', source: 'events',
      paint: {
        'circle-color': colorExpr,
        'circle-radius': radiusExpr(0),
        'circle-opacity': 0.85,
        'circle-stroke-width': 1,
        'circle-stroke-color': cssVar('--marker-stroke', '#1E2328')
      },
      layout: { 'circle-sort-key': ['get', 'magnitude'] }
    });
    // Cincin sorotan untuk gempa yang dipilih (bukan warna data baru: memakai warna aksen UI).
    map.addLayer({
      id: 'selected', type: 'circle', source: 'events',
      filter: ['==', ['get', 'event_id'], selectedId || ''],
      paint: {
        'circle-radius': radiusExpr(6),
        'circle-color': 'rgba(0,0,0,0)',
        'circle-stroke-width': 2.5,
        'circle-stroke-color': cssVar('--accent', '#30638E')
      }
    });
    if (handlersBound) { applyFilter(); startPulse(); return; }
    handlersBound = true;
    map.on('click', 'events', function (e) {
      if (!e.features || !e.features[0]) return;
      var id = e.features[0].properties.event_id;
      var ft = allFeatures.filter(function (f) { return f.properties.event_id === id; })[0] || e.features[0];
      select(ft, false);
    });
    map.on('mouseenter', 'events', function () { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'events', function () { map.getCanvas().style.cursor = ''; });
    applyFilter();
    startPulse();
  }

  var handlersBound = false;

  /** Ganti peta dasar saat tema berubah; lapisan gempa dipasang ulang di 'style.load'. */
  function onThemeChange() {
    if (!map) return;
    loadStyle().then(function (style) { map.setStyle(style, { diff: false }); });
  }

  function hideLoading(text) {
    var el = document.getElementById('map-loading');
    if (!el) return;
    if (text) { el.textContent = text; return; }
    el.hidden = true;
  }

  function init() {
    buildControls();
    GN.loadStatus();
    var dataP = GN.fetchJson(C.dataBase + 'latest.geojson').then(function (geo) {
      allFeatures = (geo.features || []).slice().sort(function (a, b) {
        return a.properties.origin_time_utc < b.properties.origin_time_utc ? 1 : -1;
      });
      renderLatest();
      applyFilter();
      return geo;
    }).catch(function (err) {
      var ul = document.getElementById('event-list');
      ul.textContent = '';
      ul.appendChild(GN.el('li', { class: 'muted empty', text: 'Data gempa tidak bisa dimuat: ' + err.message }));
      var latest = document.getElementById('latest');
      latest.textContent = '';
      latest.appendChild(GN.el('p', { class: 'muted', text: 'Data gempa tidak bisa dimuat.' }));
      return null;
    });

    if (typeof maplibregl === 'undefined') { hideLoading('Peta tidak bisa dimuat. Daftar gempa tetap tersedia.'); return; }
    loadStyle().then(function (style) {
      map = new maplibregl.Map({
        container: 'map', style: style, bounds: INDONESIA_BOUNDS,
        fitBoundsOptions: { padding: mapPadding() },
        attributionControl: { compact: true }
      });
      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
      // 'load' (bukan 'idle'): animasi denyut membuat peta tidak pernah benar-benar diam.
      map.once('load', function () { hideLoading(); });
      map.on('error', function (e) { console.warn('Peta:', e && e.error ? e.error.message : e); });
      // 'style.load' terpanggil saat awal dan setiap kali tema/peta dasar diganti.
      map.on('style.load', function () {
        dataP.then(function (geo) { if (geo) addLayer(geo); });
      });
      document.addEventListener('gn-themechange', onThemeChange);
      window.__gnMap = map; // untuk pengujian
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
