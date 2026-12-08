# Pengawas dan cadangan (Google Apps Script)

`Code.gs` berjalan di akun Google pemilik proyek. Ia **tidak menulis ke repo**. Satu-satunya kredensial (opsional, tapi disarankan) adalah token GitHub untuk **pemicu cadangan**, disimpan di Script Properties, bukan di kode atau repo.

| Fungsi | Jadwal | Yang dilakukan |
|---|---|---|
| `checkStaleness` | tiap 30 menit | **Pemicu cadangan** (bila `GITHUB_TOKEN` dipasang): bila workflow ingest tidak berjalan > 50 menit, picu satu run lewat `workflow_dispatch`. Lalu baca `data/status.json` dari GitHub. Email bila `last_success_at` > 6 jam, status `failed`, atau status.json tidak terbaca. Maks. 1 email per 6 jam, lalu 1 email "pulih". |
| `backupToDrive` | tiap hari ±02.00 WIB | Salin `data/` ke `My Drive/WorkSpace/Gempa_NearTime/data/`. CSV yang barisnya menyusut tidak menimpa cadangan lama; versi baru disimpan di sampingnya dan email dikirim. Riwayat versi Drive menyimpan isi sebelumnya. |
| `mirrorToSheet` | tiap 2 jam | Gabungkan semua `data/events/*.csv` ke Google Sheet **`GempaNusa - data gempa (salinan)`** di `WorkSpace/Gempa_NearTime`, terbaru di atas, dengan kolom tambahan `waktu_wib`. Hanya satu arah (repo → Sheet). Bila jumlah event menyusut atau satu bulan gagal diunduh, Sheet lama dibiarkan dan email dikirim (maks. 1 per 6 jam). |

## Sheet cermin: cara memakainya

- Tab **data**: salinan dataset, sudah ada filter di baris judul. Silakan filter, urutkan lewat tampilan filter, atau buat grafik. **Jangan mengedit isinya**: setiap 2 jam tab ini ditimpa penuh dari repo, dan perubahan di Sheet tidak pernah masuk ke data asli. Tab ini diproteksi "peringatan saja": Sheets akan bertanya dulu bila Anda mencoba mengedit. (Pemilik file tidak bisa dikunci total oleh proteksi Google Sheets, jadi peringatan adalah batas paling kuat yang tersedia.)
- Tab **info**: waktu sinkron terakhir, jumlah event, status pipeline, atribusi BMKG.
- Tab **catatan**: milik Anda. Tidak pernah disentuh skrip; cocok untuk menandai event dengan `event_id`.
- Sumber kebenaran tetap `data/events/*.csv` di repo. Untuk analisis yang dikutip, pakai CSV dari repo atau tombol unduh di situs.
- Sheet ini privat di Drive Anda. Bila dibagikan, cantumkan "Sumber data: BMKG" (sudah tertulis di tab info).

## Pasang (±10 menit, sekali)

Pasang **setelah** PR di-merge dan ingest sudah sekali sukses (ada `data/status.json` di `main`), kalau tidak pengawas akan mengirim email "status.json tidak bisa dibaca".

1. Buka <https://script.google.com> → **New project**, beri nama `GempaNusa Watchdog`.
2. Salin isi `watchdog/Code.gs` ke `Code.gs` di editor.
3. Project Settings → centang **Show "appsscript.json" manifest file in editor**, lalu salin isi `watchdog/appsscript.json`.
4. (Opsional) Project Settings → Script Properties: `ALERT_EMAIL` bila email bukan ke akun pemilik. Kunci lain dan nilai default ada di `DEFAULTS` di `Code.gs`.
5. Pilih fungsi `installTriggers` → **Run** → setujui izin. Lalu jalankan `checkStaleness`, `backupToDrive`, dan `mirrorToSheet` sekali secara manual dan periksa log (Executions). `mirrorToSheet` membuat Sheet cermin sendiri saat pertama dijalankan; tautannya tercetak di log.

Sudah memasang versi lama? Tempel ulang `Code.gs` (dan `appsscript.json`), lalu jalankan `installTriggers` lagi. Versi dengan pemicu cadangan tidak membutuhkan izin Google baru; cukup tambahkan `GITHUB_TOKEN` (lihat bagian "Pemicu cadangan").

Alternatif tanpa salin-tempel: `npm i -g @google/clasp`, `clasp login`, `clasp create --type standalone --rootDir watchdog`, `clasp push`. File `.clasprc.json` (token login) sudah ada di `.gitignore`; jangan pernah di-commit.

## Pemicu cadangan (token GitHub)

**Kenapa perlu:** jadwal `cron` GitHub Actions hanya "usaha terbaik". Saat GitHub ramai, run terjadwal bisa terlambat berjam-jam atau tidak dijalankan sama sekali, tanpa run gagal yang terlihat. Pada 7–8 Des 2026 jadwal 30 menit hanya menghasilkan 1 run dalam ±19 jam. Kode ingest tidak salah; pemicunya yang tidak datang.

**Cara kerja:** tiap 30 menit `checkStaleness` bertanya ke GitHub kapan run ingest terakhir dibuat. Bila lebih dari `KICK_AFTER_MINUTES` (default 50) dan tidak ada run yang sedang berjalan, ia memicu satu run dengan `source=watchdog` (maks. sekali per 25 menit). Bila cron GitHub normal, pengawas tidak memicu apa pun. Run tetap dijalankan dan ditulis oleh Actions; Apps Script tidak menyentuh data.

**Pasang (±5 menit, sekali):**

1. GitHub → foto profil → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**.
2. Isi: nama `GempaNusa watchdog`; **Expiration** sesuai keinginan (mis. 1 tahun, catat tanggalnya); **Repository access** → *Only select repositories* → `gempanusa` saja; **Repository permissions** → **Actions: Read and write**. Izin lain biarkan *No access* (Metadata: Read otomatis ikut).
3. Salin token (hanya tampil sekali). Di Apps Script: Project Settings → Script Properties → **Add script property** → nama `GITHUB_TOKEN`, nilai = token. Simpan.
4. Jalankan `checkStaleness` sekali dari editor. Di log (Executions) harus muncul `kickIngestIfIdle: tidak memicu: run terakhir … menit lalu (normal)` atau `MEMICU ingest: …`.

**Cek kerjanya:** di tab Actions, run yang dipicu pengawas bernama **"Ingest BMKG (dipicu pengawas)"**. Tab `info` di Sheet cermin menampilkan waktu pemicuan terakhir dan jumlahnya bulan ini.

**Bila token kedaluwarsa/dicabut:** pengawas mengirim email "[GempaNusa] Pemicu cadangan ingest bermasalah" (maks. 1 per 6 jam). Buat token baru dengan langkah yang sama dan ganti nilai `GITHUB_TOKEN`. Selama itu jadwal GitHub tetap jalan seperti biasa.

**Keamanan:** token hanya bisa membaca/memicu Actions di repo `gempanusa`; tidak bisa mengubah kode atau data. Jangan menempelkannya di kode, chat, atau commit. Saklar darurat `INGEST_ENABLED = false` juga menghentikan run dari pengawas (run tampil sebagai *skipped*). Untuk mematikan hanya pemicu cadangan, hapus Script Property `GITHUB_TOKEN`.

## Izin yang diminta dan alasannya

- `script.external_request`: mengambil file dari `raw.githubusercontent.com` dan memanggil `api.github.com` (pemicu cadangan).
- `script.send_mail`: email peringatan.
- `script.scriptapp`: memasang trigger.
- `spreadsheets`: membuat dan menulis Sheet cermin.
- `drive`: membaca/menulis folder cadangan. Apps Script tidak bisa membatasi izin ke satu folder yang dibuat pengguna; `drive.file` hanya melihat file yang dibuat skrip, sehingga folder `WorkSpace/Gempa_NearTime` yang sudah ada tidak terlihat. Kodenya hanya menyentuh `DRIVE_PATH`.
- `userinfo.email`: alamat email pemilik sebagai penerima default.

## Uji

Logika murni (penilaian status, throttle email, guard penyusutan CSV, parser CSV dan penyusunan tabel Sheet cermin) diuji dengan `node --test watchdog/tests/watchdog.test.js` dan berjalan di CI. Bagian yang memanggil layanan Google (UrlFetchApp, DriveApp, SpreadsheetApp, MailApp) hanya bisa diuji di Apps Script.
