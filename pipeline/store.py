"""Penyimpanan dataset: baca partisi, upsert, tulis CSV/GeoJSON/status.

Prinsip:
- Idempoten: menjalankan ulang dengan input yang sama menghasilkan byte
  file yang sama, sehingga git tidak melihat perubahan dan tidak ada commit.
- Atomik per file: tulis ke file sementara lalu os.replace.
- Tidak ada penulisan sebelum validasi skema seluruh dataset lolos.
"""

from __future__ import annotations

import io
import json
import logging
import os
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pandas as pd

from pipeline.config import FEED_PRIORITY, MatchConfig, RegionConfig
from pipeline.schema import COLUMNS, DTYPES, empty_frame
from pipeline.transform import (
    MAG_TYPE_BMKG,
    SOURCE_BMKG,
    ParsedEvent,
    feed_rank,
    format_utc,
    in_region,
    is_same_event,
    make_event_id,
    parse_utc,
)

log = logging.getLogger(__name__)

PARTITION_GLOB = "????-??.csv"
# Kolom yang perubahannya dianggap "revisi" (memicu last_updated_at).
CONTENT_COLUMNS = [
    "origin_time_utc", "latitude", "longitude", "depth_km", "magnitude",
    "region_text", "felt_text", "tsunami_flag", "source_feeds", "in_indonesia",
]


# ---------------------------------------------------------------------------
# Baca
# ---------------------------------------------------------------------------

def read_partition(path: Path) -> pd.DataFrame:
    """Baca satu partisi bulanan dengan dtype skema."""
    df = pd.read_csv(
        path,
        dtype={c: t for c, t in DTYPES.items() if t not in {"boolean"}},
        keep_default_na=False,
        na_values={"region_text": [""], "felt_text": [""], "tsunami_flag": [""]},
    )
    missing = [c for c in COLUMNS if c not in df.columns]
    if missing:
        raise ValueError(f"{path.name}: kolom hilang {missing}")
    for col in ("tsunami_flag", "in_indonesia"):
        df[col] = df[col].map({"True": True, "False": False, True: True, False: False}).astype("boolean")
    return df[COLUMNS].astype(DTYPES)


def load_events(events_dir: Path) -> pd.DataFrame:
    """Gabungkan semua partisi; DataFrame kosong bila belum ada data."""
    files = sorted(events_dir.glob(PARTITION_GLOB))
    if not files:
        return empty_frame()
    frames = [read_partition(p) for p in files]
    return pd.concat(frames, ignore_index=True)[COLUMNS].astype(DTYPES)


# ---------------------------------------------------------------------------
# Upsert
# ---------------------------------------------------------------------------

@dataclass
class UpsertResult:
    df: pd.DataFrame
    new_ids: list[str] = field(default_factory=list)
    updated_ids: list[str] = field(default_factory=list)


def _feeds_str(feeds: set[str]) -> str:
    return ";".join(sorted(feeds, key=feed_rank))


def _best_rank(feeds_str: str) -> int:
    return min((feed_rank(f) for f in feeds_str.split(";") if f), default=len(FEED_PRIORITY))


def _find_match(existing: list[dict[str, Any]], ev: ParsedEvent, event_id: str,
                cfg: MatchConfig) -> int | None:
    """Indeks baris lama yang sama dengan `ev`: ID persis dulu, lalu toleransi."""
    for i, row in enumerate(existing):
        if row["event_id"] == event_id:
            return i
    best: tuple[float, int] | None = None
    for i, row in enumerate(existing):
        t_old = parse_utc(row["origin_time_utc"])
        if is_same_event(ev.origin_time, ev.latitude, ev.longitude,
                         t_old, row["latitude"], row["longitude"], cfg):
            dt = abs((ev.origin_time - t_old).total_seconds())
            if best is None or dt < best[0]:
                best = (dt, i)
    return None if best is None else best[1]


def _same(a: Any, b: Any) -> bool:
    a_na, b_na = a is None or a is pd.NA, b is None or b is pd.NA
    if a_na or b_na:
        return a_na and b_na
    if isinstance(a, float) or isinstance(b, float):
        return float(a) == float(b)
    return a == b


def _na_to_none(v: Any) -> Any:
    return None if v is pd.NA or (isinstance(v, float) and pd.isna(v)) else v


def upsert(existing_df: pd.DataFrame, events: list[ParsedEvent], now: datetime,
           match_cfg: MatchConfig, region_cfg: RegionConfig) -> UpsertResult:
    """Sisipkan event baru dan perbarui event lama (revisi).

    Aturan pembaruan baris lama:
    - event_id TIDAK pernah berubah (ditetapkan saat pertama terlihat).
    - waktu, koordinat, kedalaman, magnitudo: nilai run terbaru (revisi BMKG).
    - region_text: hanya diganti oleh feed berprioritas sama/lebih tinggi.
    - felt_text, tsunami_flag: nilai kosong tidak menghapus nilai lama.
    - source_feeds: gabungan (union).
    - last_updated_at hanya berubah bila ada kolom konten yang berubah.
    """
    now_s = format_utc(now)
    rows: list[dict[str, Any]] = [
        {k: _na_to_none(v) for k, v in r.items()} for r in existing_df.to_dict("records")
    ]
    result = UpsertResult(df=existing_df)

    for ev in events:
        event_id = make_event_id(ev.origin_time, ev.latitude, ev.longitude)
        idx = _find_match(rows, ev, event_id, match_cfg)
        if idx is None:
            rows.append({
                "event_id": event_id,
                "origin_time_utc": ev.origin_time_utc,
                "latitude": ev.latitude,
                "longitude": ev.longitude,
                "depth_km": ev.depth_km,
                "magnitude": ev.magnitude,
                "mag_type": MAG_TYPE_BMKG,
                "region_text": ev.region_text,
                "felt_text": ev.felt_text,
                "tsunami_flag": ev.tsunami_flag,
                "source": SOURCE_BMKG,
                "source_feeds": _feeds_str(ev.feeds),
                "first_seen_at": now_s,
                "last_updated_at": now_s,
                "in_indonesia": in_region(ev.latitude, ev.longitude, region_cfg),
            })
            result.new_ids.append(event_id)
            continue

        old = rows[idx]
        new = dict(old)
        new.update({
            "origin_time_utc": ev.origin_time_utc,
            "latitude": ev.latitude,
            "longitude": ev.longitude,
            "depth_km": ev.depth_km,
            "magnitude": ev.magnitude,
            "in_indonesia": in_region(ev.latitude, ev.longitude, region_cfg),
        })
        old_feeds = set(filter(None, (old["source_feeds"] or "").split(";")))
        if ev.region_text and (old["region_text"] is None
                               or ev.region_rank <= _best_rank(old["source_feeds"] or "")):
            new["region_text"] = ev.region_text
        if ev.felt_text is not None:
            new["felt_text"] = ev.felt_text
        if ev.tsunami_flag is not None:
            new["tsunami_flag"] = ev.tsunami_flag
        new["source_feeds"] = _feeds_str(old_feeds | ev.feeds)

        if any(not _same(old[c], new[c]) for c in CONTENT_COLUMNS):
            new["last_updated_at"] = now_s
            rows[idx] = new
            result.updated_ids.append(old["event_id"])

    df = pd.DataFrame(rows, columns=COLUMNS) if rows else empty_frame()
    df = df.astype(DTYPES)
    result.df = df.sort_values(["origin_time_utc", "event_id"], kind="stable").reset_index(drop=True)
    return result


# ---------------------------------------------------------------------------
# Serialisasi deterministik
# ---------------------------------------------------------------------------

def frame_to_csv(df: pd.DataFrame) -> str:
    """CSV deterministik: urutan kolom tetap, LF, boolean 'True'/'False', NA kosong."""
    out = df[COLUMNS].copy()
    for col in ("tsunami_flag", "in_indonesia"):
        out[col] = out[col].map(lambda v: "" if v is pd.NA else ("True" if v else "False"))
    buf = io.StringIO()
    out.to_csv(buf, index=False, lineterminator="\n", na_rep="")
    return buf.getvalue()


def partition_key(origin_time_utc: str) -> str:
    """'2026-12-06T06:03:18Z' -> '2026-12' (partisi bulanan berbasis UTC)."""
    return origin_time_utc[:7]


def build_partitions(df: pd.DataFrame) -> dict[str, str]:
    """Nama file partisi -> isi CSV."""
    if df.empty:
        return {}
    keys = df["origin_time_utc"].map(partition_key)
    return {f"{k}.csv": frame_to_csv(part) for k, part in df.groupby(keys, sort=True)}


def build_latest_geojson(df: pd.DataFrame, now: datetime, window_days: int) -> dict[str, Any]:
    """FeatureCollection RFC 7946 event `window_days` terakhir (urutan koordinat lon, lat)."""
    cutoff = format_utc(now - timedelta(days=window_days))
    recent = df[df["origin_time_utc"] >= cutoff].sort_values(
        ["origin_time_utc", "event_id"], ascending=[False, True])
    features = []
    for row in recent.to_dict("records"):
        props = {k: _na_to_none(v) for k, v in row.items() if k not in {"latitude", "longitude"}}
        features.append({
            "type": "Feature",
            "id": row["event_id"],
            "geometry": {"type": "Point", "coordinates": [row["longitude"], row["latitude"]]},
            "properties": props,
        })
    return {"type": "FeatureCollection", "features": features}


def dumps_json(obj: Any) -> str:
    """JSON deterministik (kunci terurut, UTF-8, diakhiri newline)."""
    return json.dumps(obj, ensure_ascii=False, indent=1, sort_keys=True) + "\n"


# ---------------------------------------------------------------------------
# Tulis
# ---------------------------------------------------------------------------

def write_if_changed(path: Path, content: str) -> bool:
    """Tulis atomik hanya bila isi berbeda. True bila file berubah."""
    if path.exists() and path.read_text(encoding="utf-8") == content:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(content)
    os.replace(tmp, path)
    return True


def build_manifest(df: pd.DataFrame) -> dict[str, Any]:
    """Daftar partisi untuk web (situs statis tidak bisa membaca isi folder)."""
    if df.empty:
        return {"partitions": []}
    keys = df["origin_time_utc"].map(partition_key)
    counts = keys.value_counts().sort_index()
    return {"partitions": [
        {"file": f"events/{k}.csv", "month": k, "n_events": int(n)} for k, n in counts.items()
    ]}


def write_dataset(df: pd.DataFrame, events_dir: Path, latest_path: Path,
                  now: datetime, window_days: int,
                  manifest_path: Path | None = None) -> list[Path]:
    """Tulis partisi CSV + latest.geojson + manifest; kembalikan daftar file yang berubah.

    Partisi yang tidak lagi punya event (mis. event pindah bulan karena
    revisi waktu) dihapus agar tidak ada baris ganda antar-partisi.
    """
    changed: list[Path] = []
    partitions = build_partitions(df)
    for name, content in partitions.items():
        p = events_dir / name
        if write_if_changed(p, content):
            changed.append(p)
    for stale in sorted(events_dir.glob(PARTITION_GLOB)):
        if stale.name not in partitions:
            log.warning("[STORE] Menghapus partisi kosong %s", stale.name)
            stale.unlink()
            changed.append(stale)
    geo = build_latest_geojson(df, now, window_days)
    if write_if_changed(latest_path, dumps_json(geo)):
        changed.append(latest_path)
    if manifest_path is not None and write_if_changed(manifest_path, dumps_json(build_manifest(df))):
        changed.append(manifest_path)
    return changed
