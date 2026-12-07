"""Pengambilan feed BMKG dengan timeout, retry, dan kegagalan yang terlihat.

Modul ini TIDAK menelan error: setiap feed menghasilkan FeedResult yang
menyatakan berhasil/gagal beserta alasannya, lalu run.py yang memutuskan
apakah run gagal (exit non-zero).
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field
from typing import Any, Callable

import requests

from pipeline.config import BMKG_FEEDS, USER_AGENT, FetchConfig

log = logging.getLogger(__name__)

# Status HTTP yang layak dicoba ulang (sementara). 4xx lain dianggap permanen.
RETRYABLE_STATUS = {429, 500, 502, 503, 504}


@dataclass
class FeedResult:
    """Hasil pengambilan satu feed."""

    name: str
    ok: bool
    records: list[dict[str, Any]] = field(default_factory=list)
    error: str | None = None
    http_status: int | None = None
    attempts: int = 0


class FeedFormatError(ValueError):
    """Struktur JSON feed tidak sesuai yang diharapkan (kemungkinan skema berubah)."""


def extract_records(payload: Any) -> list[dict[str, Any]]:
    """Ambil daftar record dari envelope BMKG ``{"Infogempa": {"gempa": ...}}``.

    BMKG mengembalikan dict tunggal (autogempa) atau list (feed lain).
    Melempar FeedFormatError bila struktur tidak dikenal atau kosong.
    """
    if not isinstance(payload, dict) or "Infogempa" not in payload:
        raise FeedFormatError("kunci 'Infogempa' tidak ditemukan")
    info = payload["Infogempa"]
    if not isinstance(info, dict) or "gempa" not in info:
        raise FeedFormatError("kunci 'Infogempa.gempa' tidak ditemukan")
    gempa = info["gempa"]
    if isinstance(gempa, dict):
        gempa = [gempa]
    if not isinstance(gempa, list):
        raise FeedFormatError(f"'Infogempa.gempa' bertipe {type(gempa).__name__}")
    if not gempa:
        raise FeedFormatError("feed kosong (0 record)")
    if not all(isinstance(item, dict) for item in gempa):
        raise FeedFormatError("ada record yang bukan objek JSON")
    return gempa


def _rate_limit_wait(resp: Any, cfg: FetchConfig) -> float:
    """Lama tunggu setelah HTTP 429: Retry-After (detik) bila ada, dibatasi [min, 60] s."""
    raw = (getattr(resp, "headers", None) or {}).get("Retry-After")
    try:
        wait = float(raw) if raw is not None else cfg.rate_limit_wait_s
    except ValueError:
        wait = cfg.rate_limit_wait_s
    return min(max(wait, cfg.rate_limit_wait_s), 60.0)


def fetch_feed(
    name: str,
    url: str,
    cfg: FetchConfig,
    session: requests.Session | None = None,
    sleep: Callable[[float], None] = time.sleep,
) -> FeedResult:
    """Ambil satu feed dengan retry + backoff eksponensial.

    Tidak pernah melempar exception jaringan; kegagalan dikembalikan sebagai
    FeedResult(ok=False, error=...).
    """
    http = session or requests.Session()
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    last_error = "tidak diketahui"
    last_status: int | None = None

    for attempt in range(1, cfg.max_attempts + 1):
        retryable = True
        wait_s: float | None = None
        try:
            resp = http.get(url, headers=headers, timeout=cfg.timeout_s)
            last_status = resp.status_code
            if resp.status_code != 200:
                retryable = resp.status_code in RETRYABLE_STATUS
                if resp.status_code == 429:
                    wait_s = _rate_limit_wait(resp, cfg)
                raise requests.HTTPError(f"HTTP {resp.status_code}")
            try:
                payload = resp.json()
            except ValueError as exc:
                raise FeedFormatError(f"bukan JSON valid: {exc}") from exc
            records = extract_records(payload)
            log.info("[FETCH] %s: %d record (percobaan %d)", name, len(records), attempt)
            return FeedResult(name, True, records, None, last_status, attempt)
        except FeedFormatError as exc:
            # Format salah tidak akan membaik dengan retry cepat.
            last_error = f"format: {exc}"
            retryable = False
        except requests.Timeout:
            last_error = f"timeout {cfg.timeout_s:.0f} s"
        except requests.RequestException as exc:
            last_error = str(exc)

        log.warning("[FETCH] %s gagal (percobaan %d/%d): %s",
                    name, attempt, cfg.max_attempts, last_error)
        if not retryable or attempt == cfg.max_attempts:
            break
        sleep(wait_s if wait_s is not None else cfg.backoff_base_s * (2 ** (attempt - 1)))

    return FeedResult(name, False, [], last_error, last_status, attempt)


def fetch_all(
    cfg: FetchConfig,
    feeds: dict[str, str] | None = None,
    session: requests.Session | None = None,
    sleep: Callable[[float], None] = time.sleep,
) -> dict[str, FeedResult]:
    """Ambil semua feed; hasil per feed, berhasil maupun gagal."""
    feeds = feeds or BMKG_FEEDS
    http = session or requests.Session()
    return {name: fetch_feed(name, url, cfg, http, sleep) for name, url in feeds.items()}
