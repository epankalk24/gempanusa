"""Skema dataset event (PRD R2) dan validasinya dengan pandera.

Validasi dijalankan pada SELURUH dataset hasil upsert sebelum satu file pun
ditulis. Jika gagal, run berhenti dengan exit non-zero dan file lama utuh.
"""

from __future__ import annotations

import pandas as pd
import pandera.pandas as pa

# Urutan kolom = urutan di CSV.
COLUMNS: list[str] = [
    "event_id",
    "origin_time_utc",
    "latitude",
    "longitude",
    "depth_km",
    "magnitude",
    "mag_type",
    "region_text",
    "felt_text",
    "tsunami_flag",
    "source",
    "source_feeds",
    "first_seen_at",
    "last_updated_at",
    "in_indonesia",
]

# dtype pandas eksplisit; dipakai saat membangun DataFrame dan membaca CSV.
DTYPES: dict[str, str] = {
    "event_id": "string",
    "origin_time_utc": "string",
    "latitude": "float64",
    "longitude": "float64",
    "depth_km": "float64",
    "magnitude": "float64",
    "mag_type": "string",
    "region_text": "string",
    "felt_text": "string",
    "tsunami_flag": "boolean",
    "source": "string",
    "source_feeds": "string",
    "first_seen_at": "string",
    "last_updated_at": "string",
    "in_indonesia": "boolean",
}

UTC_TS_REGEX = r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$"
EVENT_ID_REGEX = r"^bmkg-[0-9a-f]{16}$"
FEEDS_REGEX = r"^(autogempa|gempaterkini|gempadirasakan)(;(autogempa|gempaterkini|gempadirasakan))*$"


def _ts(nullable: bool = False) -> pa.Column:
    return pa.Column("string", pa.Check.str_matches(UTC_TS_REGEX), nullable=nullable)


EVENT_SCHEMA = pa.DataFrameSchema(
    columns={
        "event_id": pa.Column("string", pa.Check.str_matches(EVENT_ID_REGEX), unique=True),
        "origin_time_utc": _ts(),
        "latitude": pa.Column("float64", pa.Check.in_range(-90, 90)),
        "longitude": pa.Column("float64", pa.Check.in_range(-180, 180)),
        "depth_km": pa.Column("float64", pa.Check.in_range(0, 800)),
        "magnitude": pa.Column("float64", pa.Check.in_range(0, 10)),
        "mag_type": pa.Column("string", pa.Check.isin(["M"])),
        "region_text": pa.Column("string", nullable=True),
        "felt_text": pa.Column("string", nullable=True),
        "tsunami_flag": pa.Column("boolean", nullable=True),
        "source": pa.Column("string", pa.Check.isin(["BMKG"])),
        "source_feeds": pa.Column("string", pa.Check.str_matches(FEEDS_REGEX)),
        "first_seen_at": _ts(),
        "last_updated_at": _ts(),
        "in_indonesia": pa.Column("boolean"),
    },
    checks=[
        # ISO-8601 UTC dengan format tetap bisa dibandingkan sebagai string.
        pa.Check(lambda df: df["last_updated_at"] >= df["first_seen_at"],
                 error="last_updated_at < first_seen_at"),
    ],
    strict=True,
    ordered=True,
    coerce=False,
)


def empty_frame() -> pd.DataFrame:
    """DataFrame kosong dengan kolom dan dtype skema."""
    return pd.DataFrame({c: pd.Series(dtype=DTYPES[c]) for c in COLUMNS})


def validate(df: pd.DataFrame) -> pd.DataFrame:
    """Validasi penuh (lazy: semua pelanggaran dilaporkan sekaligus).

    Melempar pandera.errors.SchemaErrors bila ada pelanggaran.
    """
    return EVENT_SCHEMA.validate(df, lazy=True)
