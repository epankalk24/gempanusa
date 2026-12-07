"""Penyusunan data/status.json: kesehatan pipeline untuk web dan pengawas.

Isi status.json dibaca oleh:
- web (banner "data basi" bila last_success_at > 6 jam),
- pengawas Apps Script (email bila basi),
- operator (feed mana yang gagal dan sejak kapan).

Agar tidak membuat commit setiap 30 menit, status.json hanya ditulis ulang
bila (a) data berubah, (b) "tanda" status berubah (status keseluruhan atau
ok/gagal/error per feed), atau (c) heartbeat terakhir lebih tua dari
StatusConfig.heartbeat_hours.
"""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Any

from pipeline.fetch import FeedResult
from pipeline.transform import format_utc, parse_utc

SCHEMA_VERSION = 1
DISCLAIMER = ("Data turunan dari feed publik BMKG (bukan katalog lengkap). "
              "Bukan sistem peringatan dini; rujuk BMKG untuk informasi resmi.")


def load_status(path: Path) -> dict[str, Any]:
    """Status sebelumnya, atau {} bila belum ada / rusak (rusak dilaporkan di log run)."""
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except json.JSONDecodeError:
        return {}


def build_feed_status(prev: dict[str, Any], result: FeedResult, n_rejected: int,
                      now: datetime) -> dict[str, Any]:
    """Status satu feed, membawa failing_since/last_ok_at dari run sebelumnya."""
    now_s = format_utc(now)
    if result.ok:
        failing_since = None
        last_ok_at = now_s
    else:
        failing_since = prev.get("failing_since") or now_s
        last_ok_at = prev.get("last_ok_at")
    return {
        "ok": result.ok,
        "error": result.error,
        "http_status": result.http_status,
        "n_records": len(result.records),
        "n_rejected": n_rejected,
        "failing_since": failing_since,
        "last_ok_at": last_ok_at,
    }


def signature(status: dict[str, Any]) -> Any:
    """Bagian status yang perubahannya layak di-commit segera."""
    feeds = status.get("feeds", {})
    return (
        status.get("status"),
        tuple(sorted((k, v.get("ok"), v.get("error"), v.get("n_rejected"))
                     for k, v in feeds.items())),
        status.get("counts", {}).get("events_total"),
    )


def should_write(prev: dict[str, Any], new: dict[str, Any], data_changed: bool,
                 now: datetime, heartbeat_hours: float) -> bool:
    """Putuskan apakah status.json perlu ditulis ulang pada run ini."""
    if data_changed or not prev:
        return True
    if signature(prev) != signature(new):
        return True
    try:
        last = parse_utc(prev["last_run_at"])
    except (KeyError, ValueError, TypeError):
        return True
    return (now - last).total_seconds() >= heartbeat_hours * 3600


def overall_status(feeds: dict[str, dict[str, Any]], data_ok: bool) -> str:
    """ok = semua feed berhasil; partial = sebagian; failed = tidak ada / data tidak valid."""
    n_ok = sum(1 for f in feeds.values() if f["ok"])
    if not data_ok or n_ok == 0:
        return "failed"
    return "ok" if n_ok == len(feeds) else "partial"
