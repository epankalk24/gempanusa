"""Sumber data laporan: katalog USGS (FDSN) dan riwayat run ingest (GitHub API).

USGS dipakai untuk statistik frekuensi karena feed BMKG bukan katalog lengkap.
Magnitudo USGS (mb, Mww, ...) TIDAK digabung dengan magnitudo BMKG.
"""

from __future__ import annotations

import csv
import io
import logging
import os
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests

from pipeline.config import USER_AGENT, RegionConfig
from pipeline.transform import format_utc, parse_utc

log = logging.getLogger(__name__)

USGS_FDSN_URL = "https://earthquake.usgs.gov/fdsnws/event/1/query"
USGS_MIN_MAG = 4.5
USGS_COLUMNS = ["usgs_id", "origin_time_utc", "latitude", "longitude", "depth_km",
                "magnitude", "mag_type", "place", "review_status", "tsunami_flag", "url"]


class SourceError(RuntimeError):
    """Sumber data gagal diambil/divalidasi; laporan tidak dibuat."""


@dataclass(frozen=True)
class Month:
    year: int
    month: int

    @classmethod
    def parse(cls, text: str) -> "Month":
        y, m = text.split("-")
        mo = cls(int(y), int(m))
        if not 1 <= mo.month <= 12:
            raise ValueError(f"bulan tidak valid: {text}")
        return mo

    @property
    def key(self) -> str:
        return f"{self.year:04d}-{self.month:02d}"

    @property
    def start(self) -> datetime:
        return datetime(self.year, self.month, 1, tzinfo=timezone.utc)

    @property
    def end(self) -> datetime:
        """Awal bulan berikutnya (batas eksklusif)."""
        return self.next().start

    def next(self) -> "Month":
        return Month(self.year + (self.month == 12), 1 if self.month == 12 else self.month + 1)

    def prev(self) -> "Month":
        return Month(self.year - (self.month == 1), 12 if self.month == 1 else self.month - 1)


# ---------------------------------------------------------------------------
# USGS
# ---------------------------------------------------------------------------

def parse_usgs_geojson(payload: Any) -> list[dict[str, Any]]:
    """Normalisasi respons GeoJSON FDSN USGS. Melempar SourceError bila strukturnya asing."""
    if not isinstance(payload, dict) or payload.get("type") != "FeatureCollection":
        raise SourceError("respons USGS bukan FeatureCollection")
    feats = payload.get("features")
    if not isinstance(feats, list):
        raise SourceError("respons USGS tanpa 'features'")
    rows = []
    for f in feats:
        try:
            p = f["properties"]
            lon, lat, depth = f["geometry"]["coordinates"][:3]
            if p.get("type") not in (None, "earthquake"):
                continue  # ledakan tambang dsb.
            rows.append({
                "usgs_id": str(f["id"]),
                "origin_time_utc": format_utc(datetime.fromtimestamp(p["time"] / 1000, tz=timezone.utc)),
                "latitude": float(lat),
                "longitude": float(lon),
                "depth_km": float(depth),
                "magnitude": float(p["mag"]),
                "mag_type": str(p.get("magType") or ""),
                "place": str(p.get("place") or ""),
                "review_status": str(p.get("status") or ""),
                "tsunami_flag": bool(p.get("tsunami")),
                # Hanya tautan https (nilai ini dirender sebagai href di laporan).
                "url": str(p.get("url") or "") if str(p.get("url") or "").startswith("https://") else "",
            })
        except (KeyError, TypeError, ValueError) as exc:
            raise SourceError(f"fitur USGS tidak valid ({f.get('id')}): {exc}") from exc
    rows.sort(key=lambda r: (r["origin_time_utc"], r["usgs_id"]))
    return rows


def fetch_usgs_month(month: Month, region: RegionConfig, session: requests.Session | None = None,
                     timeout_s: float = 60.0) -> list[dict[str, Any]]:
    """Ambil katalog USGS M >= 4,5 dalam kotak wilayah untuk satu bulan UTC."""
    params = {
        "format": "geojson",
        "starttime": month.start.strftime("%Y-%m-%dT%H:%M:%S"),
        "endtime": month.end.strftime("%Y-%m-%dT%H:%M:%S"),
        "minmagnitude": USGS_MIN_MAG,
        "minlatitude": region.lat_min, "maxlatitude": region.lat_max,
        "minlongitude": region.lon_min, "maxlongitude": region.lon_max,
        "eventtype": "earthquake",
        "orderby": "time-asc",
    }
    http = session or requests.Session()
    try:
        resp = http.get(USGS_FDSN_URL, params=params, timeout=timeout_s,
                        headers={"User-Agent": USER_AGENT})
    except requests.RequestException as exc:
        raise SourceError(f"USGS tidak dapat diakses: {exc}") from exc
    if resp.status_code == 204:  # FDSN: tidak ada event
        return []
    if resp.status_code != 200:
        raise SourceError(f"USGS HTTP {resp.status_code}")
    try:
        payload = resp.json()
    except ValueError as exc:
        raise SourceError(f"USGS bukan JSON: {exc}") from exc
    return parse_usgs_geojson(payload)


def usgs_to_csv(rows: list[dict[str, Any]]) -> str:
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=USGS_COLUMNS, lineterminator="\n")
    w.writeheader()
    for r in rows:
        w.writerow({**r, "tsunami_flag": "True" if r["tsunami_flag"] else "False"})
    return buf.getvalue()


def usgs_from_csv(path: Path) -> list[dict[str, Any]]:
    with open(path, encoding="utf-8", newline="") as fh:
        rows = list(csv.DictReader(fh))
    for r in rows:
        for k in ("latitude", "longitude", "depth_km", "magnitude"):
            r[k] = float(r[k])
        r["tsunami_flag"] = r["tsunami_flag"] == "True"
    return rows


# ---------------------------------------------------------------------------
# Cakupan pipeline (riwayat run ingest sukses)
# ---------------------------------------------------------------------------

def fetch_ingest_success_times(repo: str, month: Month, token: str | None = None,
                               session: requests.Session | None = None) -> list[datetime] | None:
    """Waktu run ingest yang sukses dalam bulan itu, atau None bila tidak bisa diketahui."""
    token = token or os.environ.get("GITHUB_TOKEN")
    if not token:
        log.warning("GITHUB_TOKEN tidak ada; cakupan pipeline tidak dihitung")
        return None
    http = session or requests.Session()
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
               "User-Agent": USER_AGENT}
    last_day = (month.end.date().toordinal() - 1)
    created = f"{month.start.date().isoformat()}..{datetime.fromordinal(last_day).date().isoformat()}"
    times: list[datetime] = []
    for page in range(1, 40):
        resp = http.get(
            f"https://api.github.com/repos/{repo}/actions/workflows/ingest.yml/runs",
            params={"status": "success", "created": created, "per_page": 100, "page": page},
            headers=headers, timeout=30)
        if resp.status_code != 200:
            log.warning("GitHub API HTTP %s; cakupan tidak dihitung", resp.status_code)
            return None
        runs = resp.json().get("workflow_runs", [])
        times.extend(parse_utc(r["updated_at"]) for r in runs if r.get("updated_at"))
        if len(runs) < 100:
            break
    return sorted(times)
