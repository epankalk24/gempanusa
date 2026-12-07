"""Titik masuk pipeline ingest: ``python -m pipeline.run``.

Alur: fetch semua feed -> parse & validasi per record -> gabung antar-feed
-> upsert ke dataset lama -> validasi skema seluruh dataset -> tulis file
yang berubah -> tulis status.json bila perlu.

Kode keluar (dipakai GitHub Actions untuk membuat Issue):
  0  sukses, atau sebagian feed gagal tetapi belum lebih dari ambang alert
  1  semua feed gagal, skema dataset tidak valid, atau satu feed gagal
     terus lebih lama dari StatusConfig.feed_fail_alert_hours
"""

from __future__ import annotations

import argparse
import logging
import sys
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pandera.errors
import requests

from pipeline.config import PathConfig, PipelineConfig
from pipeline.fetch import FeedResult, fetch_all
from pipeline.schema import validate
from pipeline.status import (
    DISCLAIMER,
    SCHEMA_VERSION,
    build_feed_status,
    load_status,
    overall_status,
    should_write,
)
from pipeline.store import dumps_json, load_events, upsert, write_dataset, write_if_changed
from pipeline.transform import ParsedEvent, format_utc, merge_run_events, parse_feed, parse_utc

log = logging.getLogger("pipeline")

EXIT_OK = 0
EXIT_FAIL = 1


def run(cfg: PipelineConfig, now: datetime | None = None,
        session: requests.Session | None = None, sleep=None) -> int:
    """Jalankan satu siklus ingest. Mengembalikan kode keluar."""
    now = (now or datetime.now(timezone.utc)).replace(microsecond=0)
    paths = cfg.paths
    prev_status = load_status(paths.status_json)
    prev_feeds = prev_status.get("feeds", {})

    # 1. Fetch
    kwargs = {"session": session}
    if sleep is not None:
        kwargs["sleep"] = sleep
    results: dict[str, FeedResult] = fetch_all(cfg.fetch, **kwargs)

    # 2. Parse per feed. Feed yang semua record-nya ditolak dianggap gagal
    #    (kemungkinan besar format BMKG berubah).
    run_events: list[ParsedEvent] = []
    rejected_counts: dict[str, int] = {}
    for name, res in results.items():
        if not res.ok:
            rejected_counts[name] = 0
            continue
        report = parse_feed(res.records, name)
        rejected_counts[name] = len(report.rejected)
        for msg in report.rejected:
            log.warning("[PARSE] record ditolak: %s", msg)
        if not report.events:
            results[name] = replace(res, ok=False, error="semua record ditolak saat parsing")
            continue
        run_events.extend(report.events)

    feeds_status = {
        name: build_feed_status(prev_feeds.get(name, {}), res, rejected_counts[name], now)
        for name, res in results.items()
    }
    any_ok = any(r.ok for r in results.values())

    # 3. Gabung + upsert + validasi (sebelum menulis apa pun)
    data_ok = False
    changed: list[Path] = []
    message = ""
    events_total = prev_status.get("counts", {}).get("events_total")
    events_recent = prev_status.get("counts", {}).get("events_last_30d")
    if any_ok:
        merged = merge_run_events(run_events, cfg.match)
        try:
            existing = load_events(paths.events_dir)
            result = upsert(existing, merged, now, cfg.match, cfg.region)
            validate(result.df)
        except (pandera.errors.SchemaErrors, pandera.errors.SchemaError, ValueError) as exc:
            log.error("[SCHEMA] Validasi dataset gagal; tidak ada file data yang ditulis.\n%s", exc)
            message = f"validasi skema gagal: {str(exc)[:300]}"
        else:
            data_ok = True
            changed = write_dataset(result.df, paths.events_dir, paths.latest_geojson,
                                    now, cfg.latest_window_days, paths.manifest_json)
            events_total = int(len(result.df))
            cutoff = format_utc(now - timedelta(days=cfg.latest_window_days))
            events_recent = int((result.df["origin_time_utc"] >= cutoff).sum())
            log.info("[STORE] %d event baru, %d diperbarui, %d file berubah, total %d",
                     len(result.new_ids), len(result.updated_ids), len(changed), events_total)
    else:
        message = "semua feed BMKG gagal diambil"
        log.error("[FETCH] %s", message)

    # 4. Status
    status = overall_status(feeds_status, data_ok)
    stale_feeds = [
        name for name, f in feeds_status.items()
        if f["failing_since"] and
        (now - parse_utc(f["failing_since"])).total_seconds() > cfg.status.feed_fail_alert_hours * 3600
    ]
    if stale_feeds and not message:
        message = (f"feed gagal > {cfg.status.feed_fail_alert_hours:g} jam: "
                   + ", ".join(sorted(stale_feeds)))
    new_status = {
        "schema_version": SCHEMA_VERSION,
        "status": status,
        "message": message or None,
        "last_run_at": format_utc(now),
        "last_success_at": format_utc(now) if data_ok else prev_status.get("last_success_at"),
        "last_data_change_at": format_utc(now) if changed else prev_status.get("last_data_change_at"),
        "feeds": feeds_status,
        "counts": {"events_total": events_total, "events_last_30d": events_recent},
        "coverage_note": ("Gabungan feed BMKG autogempa (1 terbaru), gempaterkini (15 terbaru M>=5,0) "
                          "dan gempadirasakan (15 terbaru dirasakan). Bukan katalog lengkap."),
        "disclaimer": DISCLAIMER,
    }
    if should_write(prev_status, new_status, bool(changed), now, cfg.status.heartbeat_hours):
        write_if_changed(paths.status_json, dumps_json(new_status))
        log.info("[STATUS] status.json ditulis (status=%s)", status)
    else:
        log.info("[STATUS] status.json tidak perlu ditulis (belum waktunya heartbeat)")

    if status == "failed" or stale_feeds:
        log.error("[RUN] GAGAL: %s", message)
        return EXIT_FAIL
    if status == "partial":
        failed = [n for n, f in feeds_status.items() if not f["ok"]]
        log.warning("[RUN] Sebagian feed gagal: %s", ", ".join(failed))
    return EXIT_OK


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Ingest feed gempa BMKG ke data/.")
    parser.add_argument("--data-dir", type=Path, default=None,
                        help="Folder data keluaran (default: data/ di akar repo).")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s",
                        stream=sys.stdout)
    cfg = PipelineConfig()
    if args.data_dir is not None:
        cfg = replace(cfg, paths=PathConfig(data_dir=args.data_dir.resolve()))
    return run(cfg)


if __name__ == "__main__":
    sys.exit(main())
