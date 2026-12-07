# Dataset GempaNusa

File di folder ini **ditulis hanya oleh workflow `Ingest BMKG`** (`.github/workflows/ingest.yml`). Jangan mengedit manual; perubahan manual bisa ditimpa atau membuat validasi gagal.

| File | Isi |
|---|---|
| `events/YYYY-MM.csv` | Semua event yang pernah terlihat, dipartisi per bulan **UTC** waktu kejadian |
| `latest.geojson` | Event 30 hari terakhir (RFC 7946, koordinat `[lon, lat]`, EPSG:4326) |
| `status.json` | Kesehatan pipeline: status, waktu sukses terakhir, status per feed |
| `manifest.json` | Daftar partisi bulanan dan jumlah event (dipakai web) |
| `usgs/YYYY-MM.csv` | Salinan katalog USGS M ≥ 4,5 (kotak wilayah yang sama) yang dipakai laporan bulanan; ditulis oleh `monthly_report.yml`. Domain publik (USGS). |

## Sumber dan cakupan

Sumber: feed publik **BMKG** (Badan Meteorologi, Klimatologi, dan Geofisika), `data.bmkg.go.id/DataMKG/TEWS/`:

- `autogempa.json`: 1 gempa terbaru (parameter otomatis, bisa direvisi)
- `gempaterkini.json`: 15 gempa terbaru dengan M ≥ 5,0
- `gempadirasakan.json`: 15 gempa terbaru yang dirasakan

Karena itu dataset ini **bukan katalog gempa lengkap**. Gempa kecil yang tidak dirasakan hampir tidak ada, dan gempa yang keluar dari daftar 15 terbaru sebelum pipeline sempat berjalan akan terlewat. Jangan memakainya untuk analisis frekuensi, nilai-b, atau tren tanpa catatan ini. Statistik frekuensi di laporan bulanan memakai katalog USGS sebagai pembanding.

Atribusi wajib: "Sumber data: BMKG" setiap kali data ini dipakai atau ditampilkan ulang (lihat `docs/keputusan.md`). Akses feed dibatasi BMKG 60 permintaan per menit per IP; pipeline memakai 3 permintaan per 30 menit.

## Kamus kolom (`events/*.csv`)

| Kolom | Tipe | Keterangan |
|---|---|---|
| `event_id` | string | `bmkg-` + 16 hex. Hash waktu UTC (detik) + lat/lon dibulatkan 0,1° saat event **pertama kali terlihat**. Tidak berubah walau BMKG merevisi parameter. Magnitudo tidak termasuk. |
| `origin_time_utc` | string | Waktu kejadian, ISO 8601 UTC, `YYYY-MM-DDTHH:MM:SSZ`. WIB = UTC+7. |
| `latitude`, `longitude` | float | Derajat desimal, EPSG:4326. Lintang negatif = LS, bujur positif = BT. |
| `depth_km` | float | Kedalaman hiposenter, km. |
| `magnitude` | float | Magnitudo yang dipublikasikan BMKG. |
| `mag_type` | string | Selalu `M`: feed BMKG tidak menyebutkan tipe magnitudo (Mw, ML, dsb.). Jangan digabung dengan magnitudo USGS tanpa catatan. |
| `region_text` | string | Teks lokasi BMKG (format berbeda antar-feed; diutamakan `autogempa` > `gempaterkini` > `gempadirasakan`). |
| `felt_text` | string | Daerah dan skala MMI yang merasakan, mis. `III Kab. Badung`. Kosong bila tidak ada laporan. |
| `tsunami_flag` | bool | `False` bila BMKG menulis "Tidak berpotensi tsunami", `True` bila "berpotensi tsunami", kosong bila tidak diketahui. **Bukan peringatan tsunami.** |
| `source` | string | `BMKG`. |
| `source_feeds` | string | Feed yang pernah memuat event ini, dipisah `;`. |
| `first_seen_at` | string | Waktu UTC pipeline pertama kali melihat event. |
| `last_updated_at` | string | Waktu UTC terakhir ada revisi isi. |
| `in_indonesia` | bool | Di dalam kotak batas kasar Indonesia (lat −11,5…6,5; lon 94,5…141,5). Kotak ini juga mencakup sebagian negara tetangga. |

## `status.json`

| Field | Keterangan |
|---|---|
| `status` | `ok` (semua feed berhasil), `partial` (sebagian gagal), `failed` |
| `last_success_at` | Run terakhir yang berhasil menyimpan data |
| `last_run_at` | Run terakhir yang **menulis** status.json |
| `feeds.<nama>.failing_since` | Sejak kapan feed itu gagal terus |

`status.json` ditulis ulang saat data berubah, saat status berubah, atau paling lambat tiap 2 jam (heartbeat). Jadi `last_success_at` bisa tertinggal hingga ±2 jam dari run sukses sebenarnya, tetap jauh di bawah ambang data basi 6 jam.
