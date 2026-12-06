"""Statistik deskriptif laporan bulanan (fungsi murni, mudah diuji)."""

from __future__ import annotations

import re
import statistics
from collections import Counter
from datetime import datetime, timedelta
from typing import Any, Iterable

MAG_BINS = [(4.5, 5.0, "4,5–4,9"), (5.0, 6.0, "5,0–5,9"), (6.0, 7.0, "6,0–6,9"), (7.0, 99.0, "≥ 7,0")]
DEPTH_CLASSES = [(0, 70, "Dangkal (< 70 km)"), (70, 300, "Menengah (70–300 km)"), (300, 10_000, "Dalam (> 300 km)")]
COVERAGE_GAP_HOURS = 1.5      # jeda antar-run sukses yang dianggap "lubang"
INCOMPLETE_GAP_HOURS = 24.0   # PRD R7: pipeline mati > 24 jam = bulan tidak lengkap

# Kode provinsi di akhir teks wilayah BMKG, mis. "35 km TimurLaut MBAY-NAGEKEO-NTT".
_PROV_RE = re.compile(r"-([A-Z][A-Z.]{1,9}(?:\s?[A-Z]{1,6})?)\s*$")


def bin_counts(values: Iterable[float], bins: list[tuple[float, float, str]]) -> list[dict[str, Any]]:
    """Hitung per kelas [lo, hi). Nilai di luar semua kelas diabaikan."""
    vals = list(values)
    out = []
    for lo, hi, label in bins:
        out.append({"label": label, "n": sum(1 for v in vals if lo <= v < hi)})
    total = sum(b["n"] for b in out)
    for b in out:
        b["pct"] = (100.0 * b["n"] / total) if total else 0.0
    return out


def describe_mags(mags: list[float]) -> dict[str, Any]:
    if not mags:
        return {"n": 0, "min": None, "median": None, "max": None}
    return {"n": len(mags), "min": min(mags), "median": statistics.median(mags), "max": max(mags)}


def province_code(region_text: str | None) -> str | None:
    """Ambil kode provinsi BMKG dari teks wilayah; None bila format lain."""
    if not region_text:
        return None
    m = _PROV_RE.search(region_text.strip())
    return m.group(1) if m else None


def province_counts(region_texts: Iterable[str | None]) -> list[dict[str, Any]]:
    counts = Counter(province_code(t) or "Tidak teridentifikasi" for t in region_texts)
    return [{"label": k, "n": n} for k, n in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))]


def coverage(success_times: list[datetime] | None, start: datetime, end: datetime,
             now: datetime) -> dict[str, Any]:
    """Cakupan pipeline dari waktu run sukses: jeda terpanjang dan jam tanpa run.

    Hanya menilai rentang [start, min(end, now)). Return 'known': False bila
    riwayat run tidak tersedia.
    """
    if success_times is None:
        return {"known": False, "complete": None, "max_gap_h": None, "gap_hours": None, "gaps": [], "n_runs": None}
    stop = min(end, now)
    points = [start] + [t for t in success_times if start <= t < stop] + [stop]
    gaps = []
    for a, b in zip(points, points[1:]):
        h = (b - a).total_seconds() / 3600
        if h > COVERAGE_GAP_HOURS:
            gaps.append({"from": a, "to": b, "hours": h})
    max_gap = max((g["hours"] for g in gaps), default=0.0)
    return {
        "known": True,
        "n_runs": len(points) - 2,
        "max_gap_h": max_gap,
        "gap_hours": sum(g["hours"] for g in gaps),
        "gaps": sorted(gaps, key=lambda g: -g["hours"])[:5],
        "complete": max_gap <= INCOMPLETE_GAP_HOURS,
    }


def pct_change(cur: int, prev: int) -> float | None:
    return None if prev == 0 else 100.0 * (cur - prev) / prev


def in_month(rows: list[dict[str, Any]], start: datetime, end: datetime, key: str = "origin_time_utc") -> list[dict[str, Any]]:
    s, e = start.strftime("%Y-%m-%dT%H:%M:%SZ"), end.strftime("%Y-%m-%dT%H:%M:%SZ")
    return [r for r in rows if s <= r[key] < e]


def to_wib(iso_utc: str) -> str:
    dt = datetime.strptime(iso_utc, "%Y-%m-%dT%H:%M:%SZ") + timedelta(hours=7)
    return dt.strftime("%d-%m-%Y %H:%M:%S") + " WIB"
