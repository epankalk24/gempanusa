"""Bangkitkan laporan bulanan HTML: ``python -m report.build_report [--month YYYY-MM]``.

Struktur laporan (instruksi proyek 5.5): ringkasan -> statistik -> peta ->
kejadian menonjol -> perbandingan periode -> keterbatasan data.

Sumber:
- USGS FDSN, M >= 4,5, kotak wilayah Indonesia: statistik frekuensi/kepadatan.
- Dataset BMKG GempaNusa (data/events): gempa dirasakan dan dampak.
Magnitudo kedua sumber tidak digabung.

Kode keluar 1 bila USGS gagal diambil (laporan tanpa pembanding tidak ditulis).
"""

from __future__ import annotations

import argparse
import json
import logging
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests
from jinja2 import Environment, FileSystemLoader, select_autoescape

from pipeline.config import REPO_ROOT, RegionConfig
from pipeline.store import load_events, write_if_changed
from pipeline.transform import format_utc
from report import stats
from report.sources import (
    USGS_MIN_MAG,
    Month,
    SourceError,
    fetch_ingest_success_times,
    fetch_usgs_month,
    usgs_from_csv,
    usgs_to_csv,
)

log = logging.getLogger("report")

TEMPLATES = Path(__file__).parent / "templates"
MONTHS_ID = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli",
             "Agustus", "September", "Oktober", "November", "Desember"]
INDEX_START, INDEX_END = "<!-- LAPORAN:DAFTAR -->", "<!-- /LAPORAN:DAFTAR -->"


def month_label(m: Month) -> str:
    return f"{MONTHS_ID[m.month - 1]} {m.year}"


def load_usgs(month: Month, cache_dir: Path, region: RegionConfig, now: datetime,
              session: requests.Session | None, refresh: bool) -> list[dict[str, Any]]:
    """USGS dari cache (data/usgs/YYYY-MM.csv) atau unduh lalu simpan.

    Bulan yang sudah lewat disimpan agar laporan bisa direproduksi; USGS
    bisa merevisi event setelahnya, jadi tanggal pengambilan dicatat di laporan.
    """
    path = cache_dir / f"{month.key}.csv"
    if path.exists() and not refresh:
        return usgs_from_csv(path)
    rows = fetch_usgs_month(month, region, session)
    if month.end <= now:
        write_if_changed(path, usgs_to_csv(rows))
    return rows


def fmt_num(x: float | None, nd: int = 1) -> str:
    return "–" if x is None else f"{x:.{nd}f}".replace(".", ",")


def build_context(month: Month, data_dir: Path, usgs_cur: list[dict], usgs_prev: list[dict],
                  success_times: list[datetime] | None, now: datetime) -> dict[str, Any]:
    events = load_events(data_dir / "events")
    bmkg_all = [] if events.empty else events.astype(object).where(events.notna(), None).to_dict("records")
    bmkg = [r for r in stats.in_month(bmkg_all, month.start, month.end) if r["in_indonesia"]]
    felt = sorted([r for r in bmkg if r["felt_text"]], key=lambda r: r["origin_time_utc"])

    mags = [r["magnitude"] for r in usgs_cur]
    top = sorted(usgs_cur, key=lambda r: (-r["magnitude"], r["origin_time_utc"]))[:5]
    cov = stats.coverage(success_times, month.start, month.end, now)
    n_cur, n_prev = len(usgs_cur), len(usgs_prev)

    map_features = [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [r["longitude"], r["latitude"]]},
         "properties": {"src": "USGS", "mag": r["magnitude"], "depth": r["depth_km"],
                        "label": f"M{r['magnitude']:.1f} {r['mag_type']} · {r['place']}"}}
        for r in usgs_cur
    ] + [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [r["longitude"], r["latitude"]]},
         "properties": {"src": "BMKG", "mag": r["magnitude"], "depth": r["depth_km"],
                        "label": f"M{r['magnitude']:.1f} (BMKG, dirasakan) · {r['region_text'] or ''}"}}
        for r in felt
    ]

    return {
        "month": month, "label": month_label(month), "prev_label": month_label(month.prev()),
        "generated_at": format_utc(now),
        "period": f"{month.start:%Y-%m-%d} 00:00 – {month.end:%Y-%m-%d} 00:00 UTC",
        "usgs": {
            "n": n_cur, "n_prev": n_prev, "pct_change": stats.pct_change(n_cur, n_prev),
            "mag": stats.describe_mags(mags),
            "mag_bins": stats.bin_counts(mags, stats.MAG_BINS),
            "depth_bins": stats.bin_counts([r["depth_km"] for r in usgs_cur], stats.DEPTH_CLASSES),
            "mag_types": sorted({r["mag_type"] for r in usgs_cur if r["mag_type"]}),
            "top": top, "min_mag": USGS_MIN_MAG,
        },
        "bmkg": {
            "n": len(bmkg), "n_felt": len(felt), "felt": felt,
            "largest": max(bmkg, key=lambda r: r["magnitude"]) if bmkg else None,
            "provinces": stats.province_counts(r["region_text"] for r in bmkg),
            "depth_bins": stats.bin_counts([r["depth_km"] for r in bmkg], stats.DEPTH_CLASSES),
        },
        "coverage": cov,
        "map_geojson": json.dumps({"type": "FeatureCollection", "features": map_features},
                                  ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/"),
    }


def render(ctx: dict[str, Any]) -> str:
    env = Environment(loader=FileSystemLoader(TEMPLATES), autoescape=select_autoescape(["html", "j2"]),
                      trim_blocks=True, lstrip_blocks=True)
    env.filters["num"] = fmt_num
    env.filters["wib"] = stats.to_wib
    return env.get_template("report.html.j2").render(**ctx)


def update_index(index_path: Path, reports_dir: Path) -> bool:
    """Tulis ulang daftar laporan di laporan/index.html dari folder YYYY-MM yang ada."""
    html = index_path.read_text(encoding="utf-8")
    if INDEX_START not in html or INDEX_END not in html:
        raise ValueError(f"penanda daftar laporan tidak ditemukan di {index_path}")
    months = sorted((p.name for p in reports_dir.iterdir()
                     if p.is_dir() and re.fullmatch(r"\d{4}-\d{2}", p.name) and (p / "index.html").exists()),
                    reverse=True)
    if months:
        items = "\n".join(f'      <li><a href="{m}/">{month_label(Month.parse(m))}</a></li>' for m in months)
        block = f"{INDEX_START}\n    <ul>\n{items}\n    </ul>\n    {INDEX_END}"
    else:
        block = (f'{INDEX_START}\n    <p class="muted">Belum ada laporan. Laporan pertama terbit otomatis '
                 f'setelah pipeline berjalan satu bulan penuh.</p>\n    {INDEX_END}')
    new = re.sub(re.escape(INDEX_START) + r".*?" + re.escape(INDEX_END), lambda _m: block, html, flags=re.S)
    return write_if_changed(index_path, new)


def previous_month(now: datetime) -> Month:
    return Month(now.year, now.month).prev()


def main(argv: list[str] | None = None, now: datetime | None = None,
         session: requests.Session | None = None) -> int:
    ap = argparse.ArgumentParser(description="Bangkitkan laporan bulanan GempaNusa.")
    ap.add_argument("--month", help="YYYY-MM (default: bulan lalu, UTC)")
    ap.add_argument("--data-dir", type=Path, default=REPO_ROOT / "data")
    ap.add_argument("--out-dir", type=Path, default=REPO_ROOT / "web" / "laporan")
    ap.add_argument("--repo", default="epankalk24/gempanusa", help="owner/repo untuk riwayat run")
    ap.add_argument("--refresh-usgs", action="store_true", help="abaikan cache USGS")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", stream=sys.stdout)

    now = (now or datetime.now(timezone.utc)).replace(microsecond=0)
    month = Month.parse(args.month) if args.month else previous_month(now)
    if month.start > now:
        log.error("Bulan %s belum dimulai", month.key)
        return 1
    region = RegionConfig()
    cache = args.data_dir / "usgs"
    try:
        usgs_cur = load_usgs(month, cache, region, now, session, args.refresh_usgs)
        usgs_prev = load_usgs(month.prev(), cache, region, now, session, args.refresh_usgs)
    except SourceError as exc:
        log.error("Laporan %s tidak dibuat: %s", month.key, exc)
        return 1
    success_times = fetch_ingest_success_times(args.repo, month, session=session)
    ctx = build_context(month, args.data_dir, usgs_cur, usgs_prev, success_times, now)
    out = args.out_dir / month.key / "index.html"
    changed = write_if_changed(out, render(ctx))
    update_index(args.out_dir / "index.html", args.out_dir)
    log.info("Laporan %s %s (%d event USGS, %d dirasakan BMKG)", month.key,
             "ditulis" if changed else "tidak berubah", ctx["usgs"]["n"], ctx["bmkg"]["n_felt"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
