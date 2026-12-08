# GempaNusa

Pemantau gempa near-real-time dan laporan seismik bulanan Indonesia, dibangun dari data resmi BMKG.

> **Bukan sistem peringatan dini.** Data di sini bisa terlambat dan tidak lengkap. Untuk informasi resmi gunakan [BMKG](https://www.bmkg.go.id/) atau aplikasi InfoBMKG.

**Sumber data: BMKG** (Badan Meteorologi, Klimatologi, dan Geofisika).

## Status

| Fase | Isi | Status |
|---|---|---|
| 0. Fondasi | struktur repo, `.gitignore`, lisensi, log keputusan | selesai (PR #1) |
| 1. Pipeline | ingest BMKG → `data/` tiap 30 menit, validasi, dedup, tes | selesai (PR #1) |
| 2. Pengawas | Apps Script: email bila data basi, cadangan ke Google Drive, dan Google Sheet cermin hanya-baca untuk memeriksa data (`watchdog/`) | kode siap, perlu dipasang manual |
| 3. Web | peta MapLibre, riwayat & unduh (`web/`), deploy GitHub Pages | kode siap, perlu aktifkan Pages |
| 5. Laporan | laporan bulanan HTML otomatis + pembanding USGS (`report/`) | kode siap; laporan pertama butuh 1 bulan data |

## Arsitektur

```
BMKG (autogempa, gempaterkini, gempadirasakan)
        │  tiap 30 menit
        ▼
GitHub Actions: ingest.yml  ── satu-satunya penulis ──►  data/events/YYYY-MM.csv
  fetch → parse & validasi → gabung antar-feed → upsert     data/latest.geojson
  → validasi skema → tulis bila berubah → commit            data/status.json
        │ gagal
        ▼
   Issue GitHub (satu per insiden, ditutup otomatis saat pulih)

Apps Script (akun Google pemilik, hanya membaca repo)
  ├─ tiap 30 menit: status.json basi > 6 jam → email
  ├─ tiap hari: salin data/ → My Drive/WorkSpace/Gempa_NearTime/data/
  └─ tiap 2 jam: data/events/*.csv → Google Sheet "GempaNusa - data gempa (salinan)"
```

Repo adalah satu-satunya sumber kebenaran. Google Sheet di Drive hanya cermin untuk memeriksa dan memfilter data dengan mudah; perubahan di Sheet tidak masuk ke data.

Prinsip: satu penulis data, gagal secara terlihat (exit non-zero + Issue + `status.json`), idempoten (run ulang tanpa data baru tidak membuat commit), tanpa kredensial di repo. Alasan tiap keputusan ada di [`docs/keputusan.md`](docs/keputusan.md).

## Jadwal dan saklar darurat

Setelah merge ke `main`, ingest berjalan tiap 30 menit dan laporan tiap tanggal 1. Untuk menghentikan keduanya tanpa mengubah kode: Settings → Secrets and variables → Actions → tab **Variables** → `INGEST_ENABLED` = `false`. Hapus variabel itu (atau isi `true`) untuk menyalakan lagi. Run manual dari tab Actions selalu bisa. Saklar yang sama juga menghentikan run yang dipicu pengawas Apps Script (pemicu cadangan saat jadwal GitHub terlewat; lihat `watchdog/README.md`).

Izin tulis untuk commit `data/` sudah dideklarasikan di workflow (`permissions: contents: write`), jadi pengaturan izin repo tidak perlu diubah.

## Web (GitHub Pages)

`web/` berisi situs statis tanpa build step: peta 30 hari terakhir (`index.html`), riwayat dengan filter (`riwayat.html`), dan indeks laporan (`laporan/`). Workflow `pages.yml` merakit `web/` + `data/` dan mendeploy-nya; `ingest.yml` memanggilnya setiap kali data berubah.

Aktifkan sekali: Settings → Pages → Build and deployment → Source: **GitHub Actions**. Situs akan ada di `https://epankalk24.github.io/gempanusa/`.

Pratinjau lokal: `bash scripts/build_site.sh && python -m http.server -d _site 8000`, lalu buka <http://localhost:8000>.

Peta dasar dari OpenFreeMap (gratis, tanpa kunci API); bila tidak tersedia, titik gempa tetap tampil di atas latar polos. MapLibre GL JS 5.24.1 disertakan di `web/vendor/` agar situs tidak bergantung pada CDN.

## Laporan bulanan

`monthly_report.yml` berjalan tanggal 1 pukul 01.00 UTC (08.00 WIB) dan membuat `web/laporan/YYYY-MM/index.html` untuk bulan sebelumnya: ringkasan, statistik magnitudo/kedalaman (USGS M ≥ 4,5), sebaran wilayah dan daftar gempa dirasakan (BMKG), peta, kejadian menonjol, perbandingan dengan bulan sebelumnya, serta sumber dan batasan data. Bila pipeline BMKG mati lebih dari 24 jam dalam bulan itu, laporan memberi catatan cakupan. Bila USGS tidak dapat diakses, laporan tidak ditulis dan Issue dibuka.

Jalankan lokal: `python -m report.build_report --month 2026-12` (tanpa `GITHUB_TOKEN`, cakupan pipeline ditandai "tidak dapat diverifikasi"). Salinan katalog USGS per bulan disimpan di `data/usgs/` agar laporan bisa direproduksi.

## Data

Lihat [`data/README.md`](data/README.md) untuk kamus kolom, cakupan, dan batasan. Ringkasnya: waktu disimpan dalam UTC (ISO 8601), koordinat EPSG:4326, kedalaman dalam km. Feed BMKG hanya berisi 15 gempa terbaru M ≥ 5,0 dan 15 gempa terbaru yang dirasakan, jadi dataset ini **bukan katalog lengkap**.

## Menjalankan secara lokal

Butuh Python 3.12+.

```bash
git clone https://github.com/epankalk24/gempanusa.git
cd gempanusa
python -m venv .venv
# Windows: .venv\Scripts\activate   |   Linux/macOS: source .venv/bin/activate
pip install -r requirements-dev.txt

python -m pytest -q                              # tes, tanpa jaringan
python -m pipeline.run --data-dir ./data_lokal   # ambil data BMKG sungguhan ke folder lain
```

Pakai `--data-dir` saat mencoba lokal agar tidak bentrok dengan `data/` yang di-commit oleh Actions. Kode keluar 0 berarti sukses (termasuk kegagalan sebagian yang belum melewati 6 jam), 1 berarti gagal.

## Struktur

```
.github/workflows/  ingest.yml (cron 30 menit) · pages.yml · monthly_report.yml · tests.yml
pipeline/           config · fetch · transform · schema · store · status · run
tests/              tes unit dan end-to-end dengan fixture BMKG asli
data/               keluaran pipeline (jangan diedit manual)
watchdog/           Apps Script: pengawas data basi + cadangan Google Drive
report/             build_report.py, sources.py (USGS, riwayat run), stats.py, templates/
web/                situs statis (peta, riwayat, laporan) + vendor MapLibre
scripts/            build_site.sh (rakit situs ke _site/)
docs/               log keputusan
```

## Lisensi

Kode: MIT (lihat `LICENSE`). Data: milik BMKG; wajib mencantumkan BMKG sebagai sumber data saat memakai atau menampilkan ulang (dasar dan risiko tersisa: `docs/keputusan.md`, keputusan 2026-12-07). Lisensi MIT tidak berlaku untuk data.
