/* GempaNusa — utilitas bersama halaman web (tanpa dependensi). */
(function (global) {
  'use strict';

  var CONFIG = {
    dataBase: 'data/',
    staleHours: 6,
    // Unduhan dataset (docs/keputusan.md, keputusan 2026-12-07). Ubah ke
    // false untuk menutup unduhan tanpa menghapus halaman riwayat.
    downloadsEnabled: true,
    attribution: 'Sumber data: BMKG (Badan Meteorologi, Klimatologi, dan Geofisika), ' +
      'https://data.bmkg.go.id/ — diolah GempaNusa. Bukan sistem peringatan dini.',
    bmkgUrl: 'https://www.bmkg.go.id/',
    depthClasses: [
      { key: 'dangkal', label: 'Dangkal (< 70 km)', min: 0, max: 70, color: '#B83A4B', text: '#FFFFFF' },
      { key: 'menengah', label: 'Menengah (70–300 km)', min: 70, max: 300, color: '#EDAE49', text: '#1E2328' },
      { key: 'dalam', label: 'Dalam (> 300 km)', min: 300, max: Infinity, color: '#00798C', text: '#FFFFFF' }
    ]
  };

  var WIB = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  });

  function formatWib(iso) {
    if (!iso) return '–';
    var d = new Date(iso);
    return isNaN(d) ? iso : WIB.format(d).replace(/\./g, ':') + ' WIB';
  }

  function relative(iso, now) {
    var d = new Date(iso);
    if (isNaN(d)) return 'tidak diketahui';
    var mins = Math.round(((now || new Date()) - d) / 60000);
    if (mins < 1) return 'baru saja';
    if (mins < 60) return mins + ' menit lalu';
    var h = Math.floor(mins / 60);
    if (h < 48) return h + ' jam ' + (mins % 60) + ' menit lalu';
    return Math.floor(h / 24) + ' hari lalu';
  }

  function depthClass(depthKm) {
    for (var i = 0; i < CONFIG.depthClasses.length; i++) {
      var c = CONFIG.depthClasses[i];
      if (depthKm >= c.min && depthKm < c.max) return c;
    }
    return CONFIG.depthClasses[CONFIG.depthClasses.length - 1];
  }

  function tsunamiText(flag) {
    if (flag === true) return 'Berpotensi tsunami (menurut BMKG) — ikuti arahan resmi BMKG';
    if (flag === false) return 'Tidak berpotensi tsunami (menurut BMKG)';
    return 'Tidak disebutkan';
  }

  function fetchJson(url) {
    return fetch(url, { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' untuk ' + url);
      return r.json();
    });
  }

  function fetchText(url) {
    return fetch(url, { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' untuk ' + url);
      return r.text();
    });
  }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') node.textContent = attrs[k];
      else if (k === 'class') node.className = attrs[k];
      else node.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) {
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }

  /** Muat status.json, isi label pembaruan dan banner data basi. */
  function loadStatus() {
    var updated = document.getElementById('updated');
    var banner = document.getElementById('stale-banner');
    return fetchJson(CONFIG.dataBase + 'status.json').then(function (st) {
      var last = st.last_success_at;
      if (updated) {
        updated.textContent = last ? 'Pembaruan tercatat: ' + relative(last) : 'Belum ada pembaruan sukses';
        if (last) updated.title = formatWib(last) + ' (dicatat paling lambat tiap 2 jam)';
      }
      var ageH = last ? (Date.now() - new Date(last)) / 3600000 : Infinity;
      if (banner && (ageH > CONFIG.staleHours || st.status === 'failed')) {
        banner.textContent = last
          ? 'Perhatian: data belum diperbarui sejak ' + formatWib(last) + '. Informasi di bawah mungkin bukan yang terbaru.'
          : 'Perhatian: data belum tersedia.';
        banner.hidden = false;
      }
      var footerDate = document.getElementById('footer-updated');
      if (footerDate && last) footerDate.textContent = formatWib(last);
      return st;
    }).catch(function (err) {
      if (banner) {
        banner.textContent = 'Perhatian: status data tidak bisa dibaca (' + err.message + '). Data mungkin tidak terbaru.';
        banner.hidden = false;
      }
      if (updated) updated.textContent = 'Status tidak tersedia';
      return null;
    });
  }

  /** Parser CSV RFC 4180 sederhana (kutip ganda, koma, newline dalam kutip). */
  function parseCsv(text) {
    var rows = [], row = [], field = '', i = 0, q = false;
    while (i < text.length) {
      var ch = text[i];
      if (q) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          q = false; i++; continue;
        }
        field += ch; i++; continue;
      }
      if (ch === '"') { q = true; i++; continue; }
      if (ch === ',') { row.push(field); field = ''; i++; continue; }
      if (ch === '\r') { i++; continue; }
      if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
      field += ch; i++;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    if (!rows.length) return { header: [], records: [] };
    var header = rows[0];
    var records = rows.slice(1).filter(function (r) { return r.length > 1 || r[0] !== ''; }).map(function (r) {
      var o = {};
      header.forEach(function (h, j) { o[h] = r[j] === undefined ? '' : r[j]; });
      return o;
    });
    return { header: header, records: records };
  }

  function csvEscape(v) {
    var s = v === null || v === undefined ? '' : String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCsv(header, records) {
    var lines = [header.map(csvEscape).join(',')];
    records.forEach(function (r) { lines.push(header.map(function (h) { return csvEscape(r[h]); }).join(',')); });
    return lines.join('\n') + '\n';
  }

  function download(filename, text, mime) {
    var blob = new Blob([text], { type: mime });
    var a = el('a', { href: URL.createObjectURL(blob), download: filename });
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }

  var api = {
    CONFIG: CONFIG, formatWib: formatWib, relative: relative, depthClass: depthClass,
    tsunamiText: tsunamiText, fetchJson: fetchJson, fetchText: fetchText, el: el,
    loadStatus: loadStatus, parseCsv: parseCsv, toCsv: toCsv, csvEscape: csvEscape, download: download
  };
  global.GN = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
