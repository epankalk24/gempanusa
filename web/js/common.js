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

  var WIB_DAY = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric'
  });
  var WIB_DATE_KEY = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit'
  });
  var WIB_SHORT = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false
  });

  /** '7 Des, 21.51 WIB' — format ringkas untuk daftar dan kartu. */
  function formatWibShort(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return iso || '–';
    var parts = {};
    WIB_SHORT.formatToParts(d).forEach(function (p) { parts[p.type] = p.value; });
    return parts.day + ' ' + parts.month + ', ' + parts.hour + '.' + parts.minute + ' WIB';
  }

  /** Label kelompok hari (WIB): 'Hari ini', 'Kemarin', atau '5 Des 2026'. */
  function dayLabel(iso, now) {
    var d = new Date(iso);
    if (isNaN(d)) return 'Tanggal tidak diketahui';
    var key = WIB_DATE_KEY.format(d);
    var today = new Date(now || Date.now());
    if (key === WIB_DATE_KEY.format(today)) return 'Hari ini';
    if (key === WIB_DATE_KEY.format(new Date(today.getTime() - 86400000))) return 'Kemarin';
    return WIB_DAY.format(d);
  }

  var DIRECTION_RE = '(barat\\s*laut|barat\\s*daya|timur\\s*laut|tenggara|barat|timur|utara|selatan)';

  function titleSegment(seg) {
    seg = seg.trim().replace(/([a-z])([A-Z])/g, '$1 $2');
    if (seg !== seg.toUpperCase()) return seg; // sudah huruf campuran: biarkan
    return seg.toLowerCase().replace(/(^|[\s.(])([a-z])/g, function (m, a, b) { return a + b.toUpperCase(); });
  }

  function direction(s) {
    return s.toLowerCase().replace(/\s+/g, '').replace(/^(barat|timur)(laut|daya)$/, '$1 $2');
  }

  /**
   * Rapikan teks wilayah BMKG untuk tampilan saja (data asli tidak diubah).
   * Dua format feed: 'Pusat gempa berada di laut 47 km utara Ruteng, Manggarai'
   * (dirasakan) dan '74 km BaratLaut ROTENDAO-NTT' (M 5,0+).
   * Hasil: { title: 'Rotendao, NTT', sub: '74 km barat laut' }. Teks yang tidak
   * dikenali dikembalikan apa adanya sebagai title.
   */
  function placeName(text) {
    var s = String(text || '').trim();
    if (!s) return { title: 'Lokasi tidak disebutkan', sub: '' };
    var m = s.match(new RegExp('^Pusat gempa berada di (?:(laut|darat) )?(\\d+(?:[.,]\\d+)?) km ' + DIRECTION_RE + ' (.+)$', 'i'));
    var dist, dir, rest, where = '';
    if (m) { where = m[1] ? m[1].toLowerCase() + ', ' : ''; dist = m[2]; dir = m[3]; rest = m[4]; }
    else {
      m = s.match(new RegExp('^(\\d+(?:[.,]\\d+)?) km ' + DIRECTION_RE + ' (.+)$', 'i'));
      if (!m) return { title: s, sub: '' };
      dist = m[1]; dir = m[2]; rest = m[3];
    }
    var segs = rest.split('-').filter(function (x) { return x.trim(); });
    var names = segs.map(function (seg, i) {
      var t = seg.trim();
      // Segmen terakhir yang pendek dan kapital = singkatan provinsi (NTT, SULUT): biarkan.
      if (segs.length > 1 && i === segs.length - 1 && t === t.toUpperCase() && t.length <= 7) return t;
      return titleSegment(t);
    });
    return { title: names.join(', '), sub: where + dist + ' km ' + direction(dir) };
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
      var ageH0 = last ? (Date.now() - new Date(last)) / 3600000 : Infinity;
      if (updated) updated.setAttribute('data-state', (ageH0 > CONFIG.staleHours || st.status === 'failed') ? 'stale' : 'ok');
      var legendDate = document.getElementById('legend-updated');
      if (legendDate && last) legendDate.textContent = formatWib(last);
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
      if (updated) { updated.textContent = 'Status tidak tersedia'; updated.setAttribute('data-state', 'stale'); }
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

  // --- Tema terang/gelap ------------------------------------------------------
  // 'auto' mengikuti sistem; 'light'/'dark' disimpan di localStorage dan ditulis
  // sebagai atribut data-theme di <html> (skrip kecil di <head> memasangnya lebih
  // awal agar tidak berkedip).
  var THEME_KEY = 'gn-theme';
  var THEME_ORDER = ['auto', 'light', 'dark'];
  var THEME_LABEL = { auto: ['◐', 'Otomatis'], light: ['☀', 'Terang'], dark: ['☾', 'Gelap'] };

  function storedTheme() {
    try {
      var t = global.localStorage && global.localStorage.getItem(THEME_KEY);
      return t === 'light' || t === 'dark' ? t : 'auto';
    } catch (e) { return 'auto'; }
  }

  function isDark() {
    var t = document.documentElement.getAttribute('data-theme');
    if (t === 'dark') return true;
    if (t === 'light') return false;
    return !!(global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function renderThemeButton(btn, t) {
    btn.textContent = '';
    btn.appendChild(el('span', { class: 'ti', 'aria-hidden': 'true', text: THEME_LABEL[t][0] }));
    btn.appendChild(document.createTextNode(THEME_LABEL[t][1]));
    btn.setAttribute('aria-label', 'Tema tampilan: ' + THEME_LABEL[t][1] + '. Klik untuk mengganti.');
    btn.title = 'Tema: otomatis (ikut sistem), terang, atau gelap';
  }

  function setTheme(t) {
    var root = document.documentElement;
    if (t === 'auto') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', t);
    try {
      if (t === 'auto') global.localStorage.removeItem(THEME_KEY);
      else global.localStorage.setItem(THEME_KEY, t);
    } catch (e) { /* mode privat: tema tetap berlaku sampai halaman ditutup */ }
    var btn = document.getElementById('theme-toggle');
    if (btn) renderThemeButton(btn, t);
    document.dispatchEvent(new CustomEvent('gn-themechange', { detail: { theme: t, dark: isDark() } }));
  }

  function initThemeToggle() {
    var btn = document.getElementById('theme-toggle');
    var current = storedTheme();
    if (btn) {
      renderThemeButton(btn, current);
      btn.addEventListener('click', function () {
        current = THEME_ORDER[(THEME_ORDER.indexOf(current) + 1) % THEME_ORDER.length];
        setTheme(current);
      });
    }
    if (global.matchMedia) {
      var mq = global.matchMedia('(prefers-color-scheme: dark)');
      var onChange = function () {
        if (storedTheme() === 'auto') {
          document.dispatchEvent(new CustomEvent('gn-themechange', { detail: { theme: 'auto', dark: isDark() } }));
        }
      };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    }
  }

  if (typeof document !== 'undefined' && document.addEventListener) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initThemeToggle);
    else initThemeToggle();
  }

  var api = {
    CONFIG: CONFIG, formatWib: formatWib, formatWibShort: formatWibShort, dayLabel: dayLabel,
    placeName: placeName, relative: relative, depthClass: depthClass, isDark: isDark, setTheme: setTheme,
    tsunamiText: tsunamiText, fetchJson: fetchJson, fetchText: fetchText, el: el,
    loadStatus: loadStatus, parseCsv: parseCsv, toCsv: toCsv, csvEscape: csvEscape, download: download
  };
  global.GN = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
