# Fixture tes

Dipotong dari respons asli feed BMKG (`data.bmkg.go.id/DataMKG/TEWS/*.json`) yang diambil 6 Desember 2026 (UTC): 1 record `autogempa`, 2 record pertama `gempaterkini` dan `gempadirasakan`. Nilai field tidak diubah. Dipakai agar tes tidak bergantung pada jaringan.

`usgs_sample.json`: respons asli USGS FDSN (`format=geojson`, M ≥ 4,5, kotak Indonesia, November 2026, `limit=2`). Fitur pertama utuh; properti fitur kedua dipangkas ke field yang dipakai.
