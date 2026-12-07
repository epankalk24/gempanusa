"""Konfigurasi pipeline GempaNusa.

Semua angka "ajaib" (endpoint, toleransi, batas wilayah, path) dikumpulkan di
sini agar mudah ditinjau dan diubah tanpa menyentuh logika.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent

# --- Sumber data BMKG -------------------------------------------------------
# Feed publik BMKG (data.bmkg.go.id). Ketiganya BUKAN katalog lengkap:
#   autogempa      : 1 kejadian terbaru (otomatis, dapat direvisi)
#   gempaterkini   : 15 kejadian terbaru M >= 5,0
#   gempadirasakan : 15 kejadian terbaru yang dirasakan
BMKG_BASE_URL = "https://data.bmkg.go.id/DataMKG/TEWS"
BMKG_FEEDS: dict[str, str] = {
    "autogempa": f"{BMKG_BASE_URL}/autogempa.json",
    "gempaterkini": f"{BMKG_BASE_URL}/gempaterkini.json",
    "gempadirasakan": f"{BMKG_BASE_URL}/gempadirasakan.json",
}

# Urutan prioritas saat dua feed memberi nilai berbeda untuk event yang sama.
# autogempa paling baru (memuat revisi), lalu gempaterkini, lalu gempadirasakan.
FEED_PRIORITY: tuple[str, ...] = ("autogempa", "gempaterkini", "gempadirasakan")

# Identitas klien yang jujur (bukan menyamar sebagai browser).
USER_AGENT = "GempaNusa/0.1 (+https://github.com/epankalk24/gempanusa)"


@dataclass(frozen=True)
class FetchConfig:
    """Parameter HTTP: timeout per permintaan dan retry dengan backoff."""

    timeout_s: float = 20.0
    max_attempts: int = 3
    backoff_base_s: float = 2.0  # jeda 2 s, 4 s di antara percobaan
    # BMKG membatasi 60 permintaan/menit/IP. Runner GitHub memakai IP bersama,
    # jadi HTTP 429 mungkin terjadi walau kita hanya 3 permintaan per run:
    # tunggu sesuai Retry-After (bila ada), minimal sekian detik, maks 60 s.
    rate_limit_wait_s: float = 30.0


@dataclass(frozen=True)
class MatchConfig:
    """Toleransi pencocokan event yang sama antar-feed / antar-revisi.

    event_id dihitung dari waktu (detik) + lat/lon dibulatkan 0,1 derajat
    (PRD R2). Pembulatan punya masalah batas (3,149 -> 3,1 sedangkan
    3,151 -> 3,2), dan revisi BMKG bisa menggeser waktu/lokasi sedikit.
    Karena itu, sebelum membuat ID baru, event dicocokkan dulu ke event lama
    dengan toleransi di bawah; jika cocok, ID lama dipakai.
    """

    time_tolerance_s: float = 10.0
    distance_tolerance_km: float = 30.0


@dataclass(frozen=True)
class RegionConfig:
    """Kotak batas kasar Indonesia (EPSG:4326, derajat desimal).

    Ini pendekatan. Kotak ini juga mencakup sebagian Malaysia, Brunei,
    Timor-Leste, Papua Nugini bagian barat, dan Filipina selatan. Event di
    luar kotak tetap disimpan dengan in_indonesia=False (tidak dibuang).
    Filter poligon + buffer laut direncanakan di P1.
    """

    lat_min: float = -11.5
    lat_max: float = 6.5
    lon_min: float = 94.5
    lon_max: float = 141.5


@dataclass(frozen=True)
class StatusConfig:
    """Aturan pembaruan status.json.

    heartbeat_hours: status.json ditulis ulang paling lambat tiap N jam walau
    data tidak berubah, agar pengawas (ambang 6 jam) tidak salah alarm dan
    repo tetap "aktif" bagi cron GitHub. Dengan nilai 2, commit rutin hanya
    ~12 per hari, bukan 48.

    feed_fail_alert_hours: jika satu feed gagal terus lebih dari N jam,
    run dianggap gagal (exit non-zero) supaya kegagalan sebagian tidak
    tersembunyi.
    """

    heartbeat_hours: float = 2.0
    feed_fail_alert_hours: float = 6.0


@dataclass(frozen=True)
class PathConfig:
    """Lokasi file keluaran, relatif terhadap akar repo."""

    data_dir: Path = REPO_ROOT / "data"

    @property
    def events_dir(self) -> Path:
        return self.data_dir / "events"

    @property
    def latest_geojson(self) -> Path:
        return self.data_dir / "latest.geojson"

    @property
    def manifest_json(self) -> Path:
        return self.data_dir / "manifest.json"

    @property
    def status_json(self) -> Path:
        return self.data_dir / "status.json"


LATEST_WINDOW_DAYS = 30


@dataclass(frozen=True)
class PipelineConfig:
    """Gabungan semua konfigurasi; dibuat sekali di run.py."""

    fetch: FetchConfig = field(default_factory=FetchConfig)
    match: MatchConfig = field(default_factory=MatchConfig)
    region: RegionConfig = field(default_factory=RegionConfig)
    status: StatusConfig = field(default_factory=StatusConfig)
    paths: PathConfig = field(default_factory=PathConfig)
    latest_window_days: int = LATEST_WINDOW_DAYS
