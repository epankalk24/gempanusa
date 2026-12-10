# Log Keputusan GempaNusa

Format: tanggal · keputusan · alasan · dampak. Keputusan terbaru di atas. Rencana lengkap ada di PRD GempaNusa v2.0.

## Terbuka (belum diputuskan)

| # | Pertanyaan | Memblokir | Catatan |
|---|---|---|---|
| T2 | Lisensi kode: MIT dipakai sebagai default di PR fondasi | Tidak | Alternatif: Apache-2.0 (ada klausul paten). Ganti `LICENSE` bila tidak setuju. Lisensi kode tidak berlaku untuk data BMKG. |
| T3 | Alamat email penerima pengawas | Tidak (Fase 2) | Default: akun Google pemilik skrip. |
| T4 | Domain kustom atau `*.github.io` | Tidak | |
| T5 | Logo BMKG di situs | Tidak | Ketentuan BMKG 9.1 menyebut penggunaan logo sesuai ketentuan logo BMKG. Situs saat ini memakai atribusi teks + tautan, tanpa logo, agar tidak terkesan situs resmi BMKG. Bila suatu saat meminta konfirmasi ke BMKG, tanyakan sekalian. |

### Latar keputusan ketentuan data BMKG (dibaca 6–7 Des 2026, bukan nasihat hukum)

Dua sumber resmi BMKG tidak sepenuhnya sejalan:

- README resmi feed [infoBMKG/data-gempabumi](https://github.com/infoBMKG/data-gempabumi) menyediakan `autogempa`, `gempaterkini`, `gempadirasakan` untuk dipakai aplikasi, dengan syarat: *"Wajib untuk mencantumkan BMKG ... sebagai sumber data dan menampilkannya pada aplikasi atau sistem Anda."*
- [Ketentuan Penggunaan BMKG](https://www.bmkg.go.id/ketentuan-penggunaan) (diperbarui 8 Juli 2026):
  - 9.1: reproduksi dan distribusi konten diizinkan dengan atribusi "Sumber: BMKG", sitasi (judul, tanggal akses, tautan ke sumber asli), dan logo BMKG sesuai ketentuan logo.
  - 9.3: *"Pengemasan ulang, integrasi ke aplikasi pihak ketiga, atau penggunaan data untuk tujuan komersial wajib melalui izin tertulis resmi dari BMKG."*
  - 4.5: akses otomatis/mesin-ke-mesin harus melalui API resmi (API yang dimaksud tidak disebut namanya). 8.1 melarang skrip/robot untuk scraping antarmuka situs.
  - 3.2: akses untuk penggunaan pribadi dan non-komersial. 5: kerja sama API/integrasi lewat Biro Hukum, Hubungan Masyarakat, dan Kerja Sama BMKG.

Tafsir kerja (kemungkinan besar, belum pasti): `data.bmkg.go.id/DataMKG/TEWS` adalah jalur data terbuka yang memang disediakan BMKG untuk aplikasi, jadi pengambilan tiap 30 menit (3 permintaan) wajar dan bukan scraping antarmuka. Yang paling berisiko adalah **9.3**: menyimpan arsip CSV di repo publik dan menyediakan unduhan dataset bisa dianggap "pengemasan ulang".

## Keputusan

### 2026-12-08 · Pemicu cadangan ingest dari Apps Script (jadwal GitHub terlewat)
- **Masalah:** jadwal `cron` 30 menit hanya menghasilkan 1 run terjadwal antara merge (7 Des ±16.00 UTC) dan 8 Des 11.20 UTC; tidak ada run gagal, log run yang ada sukses, semua feed BMKG HTTP 200. Pengawas mengirim email "data basi" 6,4 jam. Akar masalah: event `schedule` GitHub bersifat usaha terbaik dan bisa ditunda/dibuang saat beban tinggi (dokumentasi GitHub; banyak laporan komunitas 2026).
- **Keputusan:** `checkStaleness` (Apps Script, tiap 30 menit) memicu `workflow_dispatch` dengan `source=watchdog` bila run ingest terakhir > 50 menit lalu dan tidak ada yang berjalan. Token: fine-grained PAT, hanya repo ini, izin Actions read/write, di Script Properties. Cron GitHub tetap dipertahankan.
- **Alasan:** Apps Script sudah terpasang dan terjadwal andal, jadi tidak ada layanan baru. Actions tetap satu-satunya penulis data (prinsip arsitektur v2 tidak berubah). Alternatif cron-job.org memerlukan token yang sama di layanan pihak ketiga.
- **Dampak:** basi maksimum turun dari tak terbatas menjadi ±1,5 jam selama Apps Script dan token hidup. Ada satu kredensial baru yang perlu diperbarui saat kedaluwarsa (email peringatan bila ditolak). `INGEST_ENABLED=false` juga menghentikan run pengawas. Run pengawas memakai menit Actions yang sama dengan run terjadwal yang tergantikan (repo publik: gratis).

### 2026-12-07 · Desain web v2: peta penuh + panel melayang (arah A)
- **Keputusan:** Refaldy memilih arah A dari tiga mockup (A peta penuh, B dasbor, C linimasa; lihat `docs/desain/`). Tambahan atas permintaan pemilik: tombol tema (otomatis/terang/gelap, disimpan di peramban) dan animasi denyut pada simbol gempa 24 jam terakhir. Arah B disimpan sebagai referensi tampilan laporan bulanan.
- **Alasan:** perubahan kode paling kecil yang memperbaiki masalah utama (daftar gempa terkubur di ponsel, panel samping penuh filter, tidak ada ringkasan gempa terbaru). Dasbor B tidak dipakai di halaman peta karena statistik dari feed yang bukan katalog lengkap mudah disalahartikan.
- **Tetap:** warna = kelas kedalaman, ukuran = magnitudo, palet data 3 warna, aksen UI satu warna. Cincin denyut memakai warna aksen, bukan warna data baru.
- **Dampak:** animasi membuat peta digambar ulang ±20 kali per detik selama ada gempa 24 jam yang tampil (dihentikan bila tidak ada, dan dimatikan bila pengguna memilih "kurangi gerakan" di sistemnya). Teks wilayah BMKG dirapikan hanya di tampilan; data asli tidak berubah. Ubah `RECENT_HOURS` di `web/js/map.js` untuk mengganti batas "baru".

### 2026-12-07 · Google Sheet sebagai cermin hanya-baca, repo tetap sumber utama (skenario C)
- **Keputusan:** Refaldy memilih skenario C dari perbandingan tiga skenario (A repo utama, B Google Sheet utama, C repo utama + Sheet cermin). `mirrorToSheet()` di Apps Script menyalin semua `data/events/*.csv` ke Google Sheet `GempaNusa - data gempa (salinan)` di `WorkSpace/Gempa_NearTime` tiap 2 jam.
- **Alasan:** pemilik lebih terbiasa memeriksa data di Drive. Menjadikan Sheet sebagai penyimpan utama (B) berarti menulis ulang pipeline di JavaScript dan membuka kemungkinan dua penulis data (edit manual, sort tak sengaja), masalah yang sama dengan v1. Dengan C, Sheet hanya jendela baca dan kesalahan di Sheet tidak menular ke data utama.
- **Aturan:** satu arah (repo → Sheet), tidak pernah dibaca balik. Tab `data`/`info` ditimpa penuh; tab `catatan` tidak disentuh. Sheet tidak ditimpa bila jumlah event menyusut atau ada bulan yang gagal diunduh. Proteksi "peringatan saja", karena pemilik file tidak bisa dikunci total oleh proteksi Sheets.
- **Dampak:** Sheet bisa tertinggal hingga ±2 jam dari repo. Izin skrip bertambah `spreadsheets`. Kuota Apps Script akun Gmail (runtime pemicu total sekitar 90 menit/hari menurut halaman kuota Google, belum diverifikasi dari teks asli) jauh di atas kebutuhan: 12 sinkron/hari, masing-masing beberapa detik untuk ukuran data ini (perkiraan, belum diukur di Apps Script).

### 2026-12-07 · Data BMKG dipakai dan diterbitkan ulang dengan atribusi (keputusan pemilik)
- **Keputusan:** Refaldy memutuskan BMKG mengizinkan pemakaian data feed gempa selama sumbernya dicantumkan, berdasarkan halaman data gempabumi di data.bmkg.go.id ("Wajib untuk mencantumkan BMKG ... sebagai sumber data dan menampilkannya pada aplikasi/sistem Anda"; batas akses 60 permintaan per menit per IP). Jadwal ingest dan laporan aktif secara default setelah merge; unduhan dataset dibuka.
- **Penilaian yang dicatat (kemungkinan besar, belum pasti):** halaman data itu menjawab soal akses otomatis (pasal 4.5/8.1 Ketentuan Penggunaan): feed ini memang disediakan untuk mesin, dengan batas akses yang jelas. Halaman itu tidak menyebut penerbitan ulang arsip/dataset, sedangkan pasal 9.3 Ketentuan Penggunaan (8 Juli 2026) meminta izin tertulis untuk "pengemasan ulang". Tampilan di web dengan atribusi hampir pasti sesuai; arsip CSV publik dan unduhan masih berada di area abu-abu dengan risiko rendah–sedang untuk proyek non-komersial.
- **Mitigasi:** atribusi "Sumber data: BMKG" di setiap halaman, laporan, README, dan file unduhan; saklar darurat `INGEST_ENABLED = false` (variabel repo) menghentikan jadwal; `downloadsEnabled` di `web/js/common.js` menutup unduhan. Opsional dan tidak memblokir: kirim email konfirmasi ke BMKG (Biro Hukum, Humas dan Kerja Sama).
- **Risiko yang tersisa:** data yang sudah di-commit tetap ada di riwayat git walau file dihapus kemudian; menariknya total butuh penulisan ulang riwayat atau menjadikan repo privat.
- **Teknis:** 3 permintaan per 30 menit jauh di bawah 60/menit/IP, tetapi runner GitHub memakai IP bersama, jadi HTTP 429 tetap mungkin. Fetch menghormati `Retry-After` dan menunggu minimal 30 detik pada 429.

### 2026-12-06 · Laporan bulanan: periode UTC, USGS untuk frekuensi, tanpa nilai-b
- **Keputusan:** periode laporan = bulan kalender UTC (sama dengan partisi data); waktu ditampilkan dalam WIB. Statistik frekuensi/kedalaman dari USGS M ≥ 4,5 dalam kotak wilayah yang sama; BMKG hanya untuk gempa dirasakan dan sebaran kode wilayah. Nilai-b dan Mc tidak dihitung.
- **Alasan:** feed BMKG bukan katalog lengkap (lihat data/README.md). Satu bulan data terlalu sedikit untuk estimasi nilai-b yang stabil.
- **Dampak:** gempa pada 00.00–06.59 WIB tanggal 1 masuk laporan bulan sebelumnya. Cakupan pipeline dihitung dari riwayat run ingest yang sukses (GitHub API); jeda > 24 jam memberi catatan "tidak lengkap".

### 2026-12-06 · Simbol peta: warna = kelas kedalaman, ukuran = magnitudo
- **Keputusan:** menyimpang sedikit dari PRD R5 ("warna dan ukuran berdasarkan magnitudo"). Warna menyatakan kelas kedalaman (dangkal < 70 km `#B83A4B`, menengah 70–300 km `#EDAE49`, dalam > 300 km `#00798C`), ukuran menyatakan magnitudo.
- **Alasan:** konvensi peta seismisitas (mis. USGS); dua variabel lebih informatif dari satu variabel yang dikodekan dua kali. Syarat PRD "legenda tidak hanya bergantung pada warna" tetap terpenuhi: magnitudo dibaca dari ukuran, kedalaman juga tertulis di daftar dan panel detail.
- **Dampak:** bila ingin kembali ke PRD, ubah `circle-color` di `web/js/map.js`.

### 2026-12-06 · Unduhan dataset di web ditahan (digantikan 2026-12-07)
- Tombol unduh sempat nonaktif sampai ketentuan BMKG diputuskan; dibuka setelah keputusan 2026-12-07 di atas.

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
