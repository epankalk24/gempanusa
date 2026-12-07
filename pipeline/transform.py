"""Parsing record mentah BMKG menjadi event ternormalisasi.

Konvensi yang dipakai di seluruh pipeline:
- Waktu: UTC, string ISO 8601 presisi detik dengan akhiran "Z".
- Koordinat: EPSG:4326, derajat desimal, latitude (+ = LU) dan longitude (+ = BT).
- Kedalaman: kilometer. Magnitudo: nilai BMKG apa adanya; feed tidak
  menyebut tipe magnitudo sehingga mag_type ditulis "M" (tidak dispesifikasi).
"""

from __future__ import annotations

import hashlib
import math
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from pipeline.config import FEED_PRIORITY, MatchConfig, RegionConfig

SOURCE_BMKG = "BMKG"
MAG_TYPE_BMKG = "M"

# Rentang masuk akal untuk sanity check (bukan batas fisis mutlak).
MAG_MIN, MAG_MAX = 0.0, 10.0
DEPTH_MIN_KM, DEPTH_MAX_KM = 0.0, 800.0
COORD_CROSSCHECK_TOL_DEG = 0.011

_NUM_RE = re.compile(r"-?\d+(?:[.,]\d+)?")
_HEMI_RE = re.compile(r"^\s*(\d+(?:[.,]\d+)?)\s*(LU|LS|BT|BB)\s*$", re.IGNORECASE)


class RecordError(ValueError):
    """Satu record tidak bisa diparse/divalidasi; record ini ditolak."""


@dataclass
class ParsedEvent:
    """Event hasil parsing satu atau beberapa feed dalam satu run."""

    origin_time: datetime  # tz-aware UTC, presisi detik
    latitude: float
    longitude: float
    depth_km: float
    magnitude: float
    region_text: str | None
    felt_text: str | None
    tsunami_flag: bool | None
    feeds: set[str] = field(default_factory=set)
    # rank feed (indeks FEED_PRIORITY) yang menyumbang region_text
    region_rank: int = len(FEED_PRIORITY)

    @property
    def origin_time_utc(self) -> str:
        return format_utc(self.origin_time)


# ---------------------------------------------------------------------------
# Utilitas
# ---------------------------------------------------------------------------

def format_utc(dt: datetime) -> str:
    """Format datetime tz-aware ke 'YYYY-MM-DDTHH:MM:SSZ' (UTC)."""
    if dt.tzinfo is None:
        raise ValueError("datetime harus tz-aware")
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_utc(text: str) -> datetime:
    """Kebalikan format_utc; juga menerima offset eksplisit (+00:00, +07:00)."""
    dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        raise ValueError(f"waktu tanpa zona waktu: {text!r}")
    return dt.astimezone(timezone.utc)


def feed_rank(feed: str) -> int:
    """Rank prioritas feed; makin kecil makin diutamakan."""
    return FEED_PRIORITY.index(feed) if feed in FEED_PRIORITY else len(FEED_PRIORITY)


def round_half_up(value: float, ndigits: int = 1) -> Decimal:
    """Pembulatan deterministik (bukan banker's rounding) berbasis representasi string."""
    quantum = Decimal(1).scaleb(-ndigits)
    return Decimal(repr(value)).quantize(quantum, rounding=ROUND_HALF_UP)


def make_event_id(origin_time: datetime, lat: float, lon: float) -> str:
    """ID stabil: hash waktu UTC (detik) + lat/lon dibulatkan 0,1 derajat.

    Magnitudo sengaja TIDAK dimasukkan agar revisi magnitudo tidak
    menciptakan event baru (masalah v1).
    """
    key = f"{format_utc(origin_time)}|{round_half_up(lat)}|{round_half_up(lon)}"
    return "bmkg-" + hashlib.sha1(key.encode("utf-8")).hexdigest()[:16]


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Jarak lingkaran besar (km) pada bola R = 6371 km."""
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def is_same_event(
    t1: datetime, lat1: float, lon1: float,
    t2: datetime, lat2: float, lon2: float,
    cfg: MatchConfig,
) -> bool:
    """True bila dua kejadian berada dalam toleransi waktu DAN jarak."""
    if abs((t1 - t2).total_seconds()) > cfg.time_tolerance_s:
        return False
    return haversine_km(lat1, lon1, lat2, lon2) <= cfg.distance_tolerance_km


def in_region(lat: float, lon: float, cfg: RegionConfig) -> bool:
    """Uji kotak batas kasar Indonesia (lihat RegionConfig)."""
    return cfg.lat_min <= lat <= cfg.lat_max and cfg.lon_min <= lon <= cfg.lon_max


def _to_float(text: str) -> float:
    return float(text.strip().replace(",", "."))


def _clean_text(value: Any) -> str | None:
    """String kosong, '-', atau None menjadi None; spasi berlebih dirapikan."""
    if value is None:
        return None
    text = " ".join(str(value).split())
    return None if text in {"", "-"} else text


# ---------------------------------------------------------------------------
# Parser field BMKG
# ---------------------------------------------------------------------------

def parse_datetime(raw: Any) -> datetime:
    """Field DateTime BMKG, mis. '2026-12-06T17:33:58+00:00' -> datetime UTC."""
    if not isinstance(raw, str) or not raw.strip():
        raise RecordError("DateTime kosong")
    try:
        dt = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
    except ValueError as exc:
        raise RecordError(f"DateTime tidak valid: {raw!r}") from exc
    if dt.tzinfo is None:
        # Tanpa offset kita tidak tahu ini UTC atau WIB: tolak, jangan menebak.
        raise RecordError(f"DateTime tanpa zona waktu: {raw!r}")
    return dt.astimezone(timezone.utc).replace(microsecond=0)


def parse_hemisphere(raw: Any) -> float | None:
    """'10.36 LS' -> -10.36; '113.07 BT' -> 113.07. None bila tidak ada."""
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        return None
    m = _HEMI_RE.match(str(raw))
    if not m:
        raise RecordError(f"format Lintang/Bujur tidak dikenal: {raw!r}")
    value = _to_float(m.group(1))
    return -value if m.group(2).upper() in {"LS", "BB"} else value


def parse_coordinates(record: dict[str, Any]) -> tuple[float, float]:
    """Ambil (lat, lon) dari 'Coordinates' ('lat,lon') lalu cek silang ke Lintang/Bujur."""
    raw = record.get("Coordinates")
    if not isinstance(raw, str) or raw.count(",") != 1:
        raise RecordError(f"Coordinates tidak valid: {raw!r}")
    lat_s, lon_s = raw.split(",")
    try:
        lat, lon = float(lat_s), float(lon_s)
    except ValueError as exc:
        raise RecordError(f"Coordinates bukan angka: {raw!r}") from exc
    if not (math.isfinite(lat) and math.isfinite(lon)):
        raise RecordError(f"Coordinates tidak hingga: {raw!r}")
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise RecordError(f"Coordinates di luar rentang: {raw!r}")

    lat_h = parse_hemisphere(record.get("Lintang"))
    lon_h = parse_hemisphere(record.get("Bujur"))
    if lat_h is not None and abs(lat_h - lat) > COORD_CROSSCHECK_TOL_DEG:
        raise RecordError(f"Lintang {record.get('Lintang')!r} tidak cocok dengan Coordinates {raw!r}")
    if lon_h is not None and abs(lon_h - lon) > COORD_CROSSCHECK_TOL_DEG:
        raise RecordError(f"Bujur {record.get('Bujur')!r} tidak cocok dengan Coordinates {raw!r}")
    return lat, lon


def parse_magnitude(raw: Any) -> float:
    """'5.3' -> 5.3 dengan sanity check rentang."""
    try:
        mag = _to_float(str(raw))
    except ValueError as exc:
        raise RecordError(f"Magnitude tidak valid: {raw!r}") from exc
    if not (MAG_MIN <= mag <= MAG_MAX):
        raise RecordError(f"Magnitude di luar rentang: {raw!r}")
    return mag


def parse_depth_km(raw: Any) -> float:
    """'28 km' -> 28.0. Satuan selain km ditolak."""
    if not isinstance(raw, str):
        raise RecordError(f"Kedalaman tidak valid: {raw!r}")
    text = raw.strip().lower()
    m = _NUM_RE.search(text)
    unit = text[m.end():].strip() if m else ""
    if not m or unit not in {"km", ""}:
        raise RecordError(f"Kedalaman tidak valid: {raw!r}")
    depth = _to_float(m.group(0))
    if not (DEPTH_MIN_KM <= depth <= DEPTH_MAX_KM):
        raise RecordError(f"Kedalaman di luar rentang: {raw!r}")
    return depth


def parse_tsunami(raw: Any) -> bool | None:
    """Tafsir teks 'Potensi'.

    'Tidak berpotensi tsunami' -> False; '... berpotensi tsunami' -> True;
    teks lain (mis. 'Gempa ini dirasakan untuk diteruskan pada masyarakat')
    atau kosong -> None (tidak diketahui), BUKAN False.
    """
    text = _clean_text(raw)
    if text is None:
        return None
    low = text.lower()
    if "tidak berpotensi tsunami" in low:
        return False
    if "berpotensi tsunami" in low:
        return True
    return None


def parse_record(record: dict[str, Any], feed: str) -> ParsedEvent:
    """Parse satu record BMKG. Melempar RecordError bila field wajib rusak."""
    origin = parse_datetime(record.get("DateTime"))
    lat, lon = parse_coordinates(record)
    region = _clean_text(record.get("Wilayah"))
    return ParsedEvent(
        origin_time=origin,
        latitude=lat,
        longitude=lon,
        depth_km=parse_depth_km(record.get("Kedalaman")),
        magnitude=parse_magnitude(record.get("Magnitude")),
        region_text=region,
        felt_text=_clean_text(record.get("Dirasakan")),
        tsunami_flag=parse_tsunami(record.get("Potensi")),
        feeds={feed},
        region_rank=feed_rank(feed) if region else len(FEED_PRIORITY),
    )


@dataclass
class ParseReport:
    """Ringkasan parsing satu feed."""

    events: list[ParsedEvent]
    rejected: list[str]


def parse_feed(records: list[dict[str, Any]], feed: str) -> ParseReport:
    """Parse semua record satu feed; record rusak dicatat, tidak ditelan diam-diam."""
    events: list[ParsedEvent] = []
    rejected: list[str] = []
    for i, rec in enumerate(records):
        try:
            events.append(parse_record(rec, feed))
        except RecordError as exc:
            rejected.append(f"{feed}[{i}]: {exc}")
    return ParseReport(events, rejected)


# ---------------------------------------------------------------------------
# Penggabungan antar-feed dalam satu run
# ---------------------------------------------------------------------------

def _merge_into(base: ParsedEvent, other: ParsedEvent) -> None:
    """Gabungkan `other` ke `base` in-place memakai prioritas feed.

    Parameter numerik dan waktu diambil dari feed berprioritas tertinggi;
    teks dirasakan dan status tsunami diisi dari feed mana pun yang punya.
    """
    base_best = min(feed_rank(f) for f in base.feeds)
    other_best = min(feed_rank(f) for f in other.feeds)
    if other_best < base_best:
        base.origin_time = other.origin_time
        base.latitude, base.longitude = other.latitude, other.longitude
        base.depth_km, base.magnitude = other.depth_km, other.magnitude
    if other.region_text and other.region_rank < base.region_rank:
        base.region_text, base.region_rank = other.region_text, other.region_rank
    if base.felt_text is None:
        base.felt_text = other.felt_text
    if other.tsunami_flag is not None and (base.tsunami_flag is None or other_best < base_best):
        base.tsunami_flag = other.tsunami_flag
    base.feeds |= other.feeds


def merge_run_events(events: list[ParsedEvent], cfg: MatchConfig) -> list[ParsedEvent]:
    """Satukan event yang sama dari beberapa feed dalam satu run.

    Diproses urut prioritas feed sehingga event dasar berasal dari feed
    terbaik. Kompleksitas O(n^2) wajar karena n <= ~31 per run.
    """
    ordered = sorted(events, key=lambda e: min(feed_rank(f) for f in e.feeds))
    merged: list[ParsedEvent] = []
    for ev in ordered:
        for m in merged:
            if is_same_event(ev.origin_time, ev.latitude, ev.longitude,
                             m.origin_time, m.latitude, m.longitude, cfg):
                _merge_into(m, ev)
                break
        else:
            merged.append(ParsedEvent(**{**ev.__dict__, "feeds": set(ev.feeds)}))
    return merged
