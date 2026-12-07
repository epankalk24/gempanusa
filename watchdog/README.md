# Pengawas dan cadangan (Google Apps Script)

`Code.gs` berjalan di akun Google pemilik proyek. Ia **tidak menulis ke repo** dan tidak memerlukan kredensial apa pun di GitHub.

| Fungsi | Jadwal | Yang dilakukan |
|---|---|---|
| `checkStaleness` | tiap 30 menit | Baca `data/status.json` dari GitHub. Email bila `last_success_at` > 6 jam, status `failed`, atau status.json tidak terbaca. Maks. 1 email per 6 jam, lalu 1 email "pulih". |
| `backupToDrive` | tiap hari ±02.00 WIB | Salin `data/` ke `My Drive/WorkSpace/Gempa_NearTime/data/`. CSV yang barisnya menyusut tidak menimpa cadangan lama; versi baru disimpan di sampingnya dan email dikirim. Riwayat versi Drive menyimpan isi sebelumnya. |

## Pasang (±10 menit, sekali)

Pasang **setelah** PR di-merge dan ingest sudah sekali sukses (ada `data/status.json` di `main`), kalau tidak pengawas akan mengirim email "status.json tidak bisa dibaca".

1. Buka <https://script.google.com> → **New project**, beri nama `GempaNusa Watchdog`.
2. Salin isi `watchdog/Code.gs` ke `Code.gs` di editor.
3. Project Settings → centang **Show "appsscript.json" manifest file in editor**, lalu salin isi `watchdog/appsscript.json`.
4. (Opsional) Project Settings → Script Properties: `ALERT_EMAIL` bila email bukan ke akun pemilik. Kunci lain dan nilai default ada di `DEFAULTS` di `Code.gs`.
5. Pilih fungsi `installTriggers` → **Run** → setujui izin. Lalu jalankan `checkStaleness` dan `backupToDrive` sekali secara manual dan periksa log (Executions).

Alternatif tanpa salin-tempel: `npm i -g @google/clasp`, `clasp login`, `clasp create --type standalone --rootDir watchdog`, `clasp push`. File `.clasprc.json` (token login) sudah ada di `.gitignore`; jangan pernah di-commit.

## Izin yang diminta dan alasannya

- `script.external_request`: mengambil file dari `raw.githubusercontent.com`.
- `script.send_mail`: email peringatan.
- `script.scriptapp`: memasang trigger.
- `drive`: membaca/menulis folder cadangan. Apps Script tidak bisa membatasi izin ke satu folder yang dibuat pengguna; `drive.file` hanya melihat file yang dibuat skrip, sehingga folder `WorkSpace/Gempa_NearTime` yang sudah ada tidak terlihat. Kodenya hanya menyentuh `DRIVE_PATH`.
- `userinfo.email`: alamat email pemilik sebagai penerima default.

## Uji

Logika murni (penilaian status, throttle email, guard penyusutan CSV) diuji dengan `node --test watchdog/tests/watchdog.test.js` dan berjalan di CI. Bagian yang memanggil layanan Google (UrlFetchApp, DriveApp, MailApp) hanya bisa diuji di Apps Script.
