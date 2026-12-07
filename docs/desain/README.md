# Desain web GempaNusa

Mockup dibuat 7 Des 2026 dari 27 gempa asli di `data/latest.geojson`. Peta dasar di mockup hanya garis pantai Natural Earth yang disederhanakan; situs memakai MapLibre + OpenFreeMap.

## Arah A: peta penuh + panel melayang (dipakai)

Dipilih Refaldy 7 Des 2026. Peta memenuhi layar; di desktop panel kiri melayang berisi kartu gempa terbaru, filter berbentuk chip, dan daftar per hari; di ponsel panel menjadi lembar bawah di bawah peta. Legenda menempel di pojok peta.

![Arah A desktop](arah-A-desktop.png)

## Arah B: dasbor ringkas (referensi untuk laporan bulanan, tidak dipakai di halaman peta)

Refaldy meminta arah B disimpan sebagai referensi tampilan **laporan bulanan**. Syarat bila dipakai di laporan:

- Angka frekuensi dan grafik sebaran (kedalaman, magnitudo) memakai **USGS M ≥ 4,5**, bukan feed BMKG, sesuai keputusan 2026-12-06 di `docs/keputusan.md`. Feed BMKG hanya memuat 15 gempa M ≥ 5 terbaru dan 15 gempa dirasakan per pengambilan, sehingga grafik dari feed itu menyesatkan (contoh di mockup: "M 3–4 hanya 4").
- BMKG dipakai untuk jumlah gempa dirasakan dan daftar kejadian menonjol.
- Setiap kartu angka menyebut sumber, periode, filter, dan n.
- Catatan cakupan dan keterbatasan data tetap tampil.

![Referensi dasbor desktop](referensi-laporan-dasbor-desktop.png)
![Referensi dasbor ponsel](referensi-laporan-dasbor-ponsel.png)

## Arah C: linimasa (tidak dipakai)

Dua idenya diambil ke arah A: kartu "gempa terbaru" dan pengelompokan daftar per hari.
