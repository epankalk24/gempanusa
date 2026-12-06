# Log Keputusan GempaNusa

Format: tanggal · keputusan · alasan · dampak. Keputusan terbaru di atas. Rencana lengkap ada di PRD GempaNusa v2.0.

## Terbuka (belum diputuskan)

| # | Pertanyaan | Memblokir | Catatan |
|---|---|---|---|
| T1 | **Ketentuan data BMKG: apakah boleh mengambil feed otomatis dan menerbitkan ulang datanya sebagai dataset publik?** | Ya: jadwal ingest dimatikan (gerbang `INGEST_ENABLED`) sampai diputuskan | Lihat rincian di bawah. |

| T2 | Lisensi kode: MIT dipakai sebagai default di PR fondasi | Tidak | Alternatif: Apache-2.0 (ada klausul paten). Ganti `LICENSE` bila tidak setuju. Lisensi kode tidak berlaku untuk data BMKG. |
| T3 | Alamat email penerima pengawas | Tidak (Fase 2) | Default: akun Google pemilik skrip. |
| T4 | Domain kustom atau `*.github.io` | Tidak | |
| T5 | Logo BMKG di situs | Tidak | Ketentuan BMKG 9.1 menyebut penggunaan logo sesuai ketentuan logo BMKG. Situs saat ini memakai atribusi teks + tautan, tanpa logo, agar tidak terkesan situs resmi BMKG. Pastikan saat meminta izin (T1). |

### Rincian T1 (dibaca 6 Des 2026, belum nasihat hukum)

Dua sumber resmi BMKG tidak sepenuhnya sejalan:

- README resmi feed [infoBMKG/data-gempabumi](https://github.com/infoBMKG/data-gempabumi) menyediakan `autogempa`, `gempaterkini`, `gempadirasakan` untuk dipakai aplikasi, dengan syarat: *"Wajib untuk mencantumkan BMKG ... sebagai sumber data dan menampilkannya pada aplikasi atau sistem Anda."*
- [Ketentuan Penggunaan BMKG](https://www.bmkg.go.id/ketentuan-penggunaan) (diperbarui 8 Juli 2026):
  - 9.1: reproduksi dan distribusi konten diizinkan dengan atribusi "Sumber: BMKG", sitasi (judul, tanggal akses, tautan ke sumber asli), dan logo BMKG sesuai ketentuan logo.
  - 9.3: *"Pengemasan ulang, integrasi ke aplikasi pihak ketiga, atau penggunaan data untuk tujuan komersial wajib melalui izin tertulis resmi dari BMKG."*
  - 4.5: akses otomatis/mesin-ke-mesin harus melalui API resmi (API yang dimaksud tidak disebut namanya). 8.1 melarang skrip/robot untuk scraping antarmuka situs.
  - 3.2: akses untuk penggunaan pribadi dan non-komersial. 5: kerja sama API/integrasi lewat Biro Hukum, Hubungan Masyarakat, dan Kerja Sama BMKG.

Tafsir kerja (kemungkinan besar, belum pasti): `data.bmkg.go.id/DataMKG/TEWS` adalah jalur data terbuka yang memang disediakan BMKG untuk aplikasi, jadi pengambilan tiap 30 menit (3 permintaan) wajar dan bukan scraping antarmuka. Yang paling berisiko adalah **9.3**: menyimpan arsip CSV di repo publik dan menyediakan unduhan dataset bisa dianggap "pengemasan ulang".

Opsi:
1. **Minta izin tertulis BMKG** (rekomendasi) untuk proyek non-komersial ini, lalu aktifkan `INGEST_ENABLED`.
2. Jalan tanpa izin, tetapi hanya tampilan web dengan atribusi lengkap, tanpa halaman unduh dataset (R6 ditunda).
3. Jadikan repo privat (data tidak diterbitkan). Konsekuensi: menit Actions privat terbatas (cron 30 menit memakai sebagian besar kuota gratis bulanan) dan GitHub Pages gratis tidak tersedia untuk repo privat di akun Free.

## Keputusan

### 2026-12-06 · Laporan bulanan: periode UTC, USGS untuk frekuensi, tanpa nilai-b
- **Keputusan:** periode laporan = bulan kalender UTC (sama dengan partisi data); waktu ditampilkan dalam WIB. Statistik frekuensi/kedalaman dari USGS M ≥ 4,5 dalam kotak wilayah yang sama; BMKG hanya untuk gempa dirasakan dan sebaran kode wilayah. Nilai-b dan Mc tidak dihitung.
- **Alasan:** feed BMKG bukan katalog lengkap (lihat data/README.md). Satu bulan data terlalu sedikit untuk estimasi nilai-b yang stabil.
- **Dampak:** gempa pada 00.00–06.59 WIB tanggal 1 masuk laporan bulan sebelumnya. Cakupan pipeline dihitung dari riwayat run ingest yang sukses (GitHub API); jeda > 24 jam memberi catatan "tidak lengkap".

### 2026-12-06 · Simbol peta: warna = kelas kedalaman, ukuran = magnitudo
- **Keputusan:** menyimpang sedikit dari PRD R5 ("warna dan ukuran berdasarkan magnitudo"). Warna menyatakan kelas kedalaman (dangkal < 70 km `#B83A4B`, menengah 70–300 km `#EDAE49`, dalam > 300 km `#00798C`), ukuran menyatakan magnitudo.
- **Alasan:** konvensi peta seismisitas (mis. USGS); dua variabel lebih informatif dari satu variabel yang dikodekan dua kali. Syarat PRD "legenda tidak hanya bergantung pada warna" tetap terpenuhi: magnitudo dibaca dari ukuran, kedalaman juga tertulis di daftar dan panel detail.
- **Dampak:** bila ingin kembali ke PRD, ubah `circle-color` di `web/js/map.js`.

### 2026-12-06 · Unduhan dataset di web ditahan
- **Keputusan:** tombol unduh CSV/GeoJSON di halaman riwayat nonaktif (`downloadsEnabled: false` di `web/js/common.js`) sampai T1 diputuskan, sesuai PRD (T1 memblokir R6).

### 2026-12-06 · Situs dideploy lewat Actions, dipanggil dari ingest
- **Keputusan:** `pages.yml` (sumber Pages: GitHub Actions) merakit `web/` + `data/`. `ingest.yml` memanggilnya setelah commit data.
- **Alasan:** commit oleh `GITHUB_TOKEN` tidak memicu event `push`, sehingga tanpa pemanggilan eksplisit situs tidak pernah menampilkan data baru. Data disajikan dari domain yang sama (tanpa CORS, tanpa bergantung pada raw.githubusercontent.com).
- **Dampak:** satu deploy per perubahan data (umumnya beberapa kali per hari).

### 2026-12-06 · Cadangan data ke Google Drive lewat Apps Script (pull), bukan dari Actions
- **Keputusan:** salinan cadangan berkala dari repo ke `My Drive/WorkSpace/Gempa_NearTime` dibuat oleh Apps Script yang sama dengan pengawas. Skrip mengunduh file `data/` dari GitHub (publik, tanpa token) dan menyimpannya ke Drive. Repo tetap satu-satunya sumber kebenaran; Drive hanya salinan.
- **Alasan:** service account Google tidak punya kuota penyimpanan, sehingga upload ke My Drive akun pribadi ditolak (`storageQuotaExceeded`). Jalan lain dari Actions membutuhkan refresh token OAuth akun pribadi di GitHub secrets, kredensial yang lebih luas dan lebih berisiko. Apps Script berjalan sebagai akun pemilik, jadi tidak ada kredensial Google di GitHub.
- **Dampak:** tidak ada secret Google di repo/Actions. Cadangan bergantung pada Apps Script tetap aktif (dipantau dari sisi sebaliknya: pengawas juga mengirim email bila backup gagal).

### 2026-12-06 · Status ditulis dengan heartbeat 2 jam
- **Keputusan:** `status.json` ditulis saat data berubah, saat status berubah, atau paling lambat tiap 2 jam.
- **Alasan:** menulis tiap run = 48 commit/hari tanpa informasi baru. Heartbeat 2 jam tetap jauh di bawah ambang basi 6 jam dan menjaga repo aktif (aturan GitHub menonaktifkan cron pada repo publik tanpa aktivitas 60 hari).
- **Dampak:** `last_success_at` bisa tertinggal hingga ±2 jam dari run sukses sebenarnya.

### 2026-12-06 · Identitas event: hash saat pertama terlihat + pencocokan toleransi
- **Keputusan:** `event_id` = hash waktu UTC (detik) + lat/lon dibulatkan 0,1° (PRD R2), ditetapkan saat event pertama terlihat dan tidak berubah. Sebelum membuat ID baru, event dicocokkan ke event lama dengan toleransi ±10 detik dan ≤30 km.
- **Alasan:** pembulatan 0,1° punya masalah batas (−6,249 → −6,2 vs −6,251 → −6,3) dan revisi BMKG bisa menggeser waktu/lokasi sedikit; tanpa toleransi satu gempa bisa tercatat dua kali (masalah v1).
- **Dampak:** dua gempa berbeda yang terjadi dalam 10 detik dan 30 km akan digabung. Untuk feed M≥5 dan "dirasakan" ini sangat jarang, tetapi mungkin terjadi pada deret gempa susulan. Toleransi bisa diubah di `pipeline/config.py`.

### 2026-12-06 · Kegagalan sebagian feed menjadi gagal setelah 6 jam
- **Keputusan:** bila satu feed gagal tetapi feed lain berhasil, data tetap disimpan (status `partial`). Bila feed yang sama gagal terus > 6 jam, run keluar non-zero sehingga Issue dibuat.
- **Alasan:** PRD R1 meminta data yang berhasil tetap disimpan, tetapi kegagalan sebagian yang dibiarkan berhari-hari adalah kegagalan diam-diam.

### 2026-12-06 · Arsitektur v2 (dari PRD)
- GitHub Actions satu-satunya penulis data ke file CSV/GeoJSON di repo. Apps Script hanya mengawasi (dan mencadangkan). Web statis di GitHub Pages. Laporan bulanan HTML otomatis dengan katalog USGS sebagai pembanding statistik.
- Repo lama `gempa-realtime-indonesia` diarsipkan; kodenya hanya referensi.
