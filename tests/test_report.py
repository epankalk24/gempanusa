"""Tes laporan bulanan: sumber USGS, statistik, cakupan, dan render end-to-end."""

import json
import shutil
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from pipeline.config import BMKG_FEEDS, PathConfig, PipelineConfig
from pipeline.run import run
from report import build_report, stats
from report.sources import Month, SourceError, parse_usgs_geojson
from tests.conftest import FakeResponse, FakeSession, load_fixture, ok_routes

REPO = Path(__file__).resolve().parent.parent


class RoutingSession:
    """Session palsu berdasarkan awalan URL (USGS / GitHub API / BMKG)."""

    def __init__(self, usgs=None, github=None, bmkg=None):
        self.usgs, self.github, self.bmkg = usgs, github, bmkg or {}
        self.calls = []

    def get(self, url, params=None, headers=None, timeout=None):
        self.calls.append((url, params))
        if "earthquake.usgs.gov" in url:
            if isinstance(self.usgs, Exception):
                raise self.usgs
            return self.usgs
        if "api.github.com" in url:
            return self.github
        return FakeSession(self.bmkg).get(url)


def test_month_arithmetic():
    m = Month.parse("2026-12")
    assert m.next() == Month(2027, 1) and m.prev() == Month(2026, 11)
    assert m.end == datetime(2027, 1, 1, tzinfo=timezone.utc)
    with pytest.raises(ValueError):
        Month.parse("2026-13")


def test_parse_usgs_sample():
    rows = parse_usgs_geojson(load_fixture("usgs_sample"))
    assert [r["usgs_id"] for r in rows] == ["us6000ue9f", "us6000uebr"]  # urut waktu
    r = rows[1]
    assert r["origin_time_utc"] == "2026-11-29T15:19:02Z"
    assert (r["latitude"], r["longitude"], r["depth_km"]) == (0.1226, 123.8897, 168.059)
    assert r["mag_type"] == "mb" and r["tsunami_flag"] is False


def test_parse_usgs_rejects_unknown_shape():
    with pytest.raises(SourceError):
        parse_usgs_geojson({"type": "Feature"})


def test_bins_and_province():
    b = stats.bin_counts([4.5, 4.9, 5.0, 6.2, 7.1], stats.MAG_BINS)
    assert [x["n"] for x in b] == [2, 1, 1, 1]
    assert stats.province_code("35 km TimurLaut MBAY-NAGEKEO-NTT") == "NTT"
    assert stats.province_code("89 km TimurLaut BANGKALAN-JATIM") == "JATIM"
    assert stats.province_code("Pusat gempa berada di laut 65 km utara Ruteng-Manggarai") is None


def test_coverage_detects_long_gap():
    start = datetime(2026, 11, 1, tzinfo=timezone.utc)
    end = datetime(2026, 12, 1, tzinfo=timezone.utc)
    runs = [start + timedelta(minutes=30 * i) for i in range(1, 48 * 30)]
    ok = stats.coverage(runs, start, end, end)
    assert ok["complete"] is True and ok["max_gap_h"] < 1.5
    holed = [t for t in runs if not (datetime(2026, 11, 10, tzinfo=timezone.utc) <= t < datetime(2026, 11, 12, tzinfo=timezone.utc))]
    bad = stats.coverage(holed, start, end, end)
    assert bad["complete"] is False and bad["max_gap_h"] > 24
    assert stats.coverage(None, start, end, end)["known"] is False


def _site(tmp_path):
    out = tmp_path / "laporan"
    out.mkdir()
    shutil.copy(REPO / "web" / "laporan" / "index.html", out / "index.html")
    return out


def _seed_bmkg(data_dir):
    cfg = PipelineConfig(paths=PathConfig(data_dir=data_dir))
    run(cfg, now=datetime(2026, 12, 6, 18, tzinfo=timezone.utc), session=FakeSession(ok_routes()), sleep=lambda s: None)


def test_build_report_end_to_end(tmp_path, monkeypatch):
    monkeypatch.delenv("GITHUB_TOKEN", raising=False)
    data_dir = tmp_path / "data"
    _seed_bmkg(data_dir)
    out = _site(tmp_path)
    sess = RoutingSession(usgs=FakeResponse(200, load_fixture("usgs_sample")))
    now = datetime(2027, 1, 1, 1, tzinfo=timezone.utc)
    code = build_report.main(["--month", "2026-12", "--data-dir", str(data_dir), "--out-dir", str(out)],
                             now=now, session=sess)
    assert code == 0
    html = (out / "2026-12" / "index.html").read_text(encoding="utf-8")
    assert "Laporan Gempa Indonesia — Desember 2026" in html
    assert "III Kab. Badung, II Kota Denpasar" in html          # gempa dirasakan BMKG
    assert "bukan katalog lengkap" in html
    assert "tidak dapat diverifikasi" in html                    # tanpa token -> cakupan tidak diketahui
    assert "Bukan sistem peringatan dini" in html
    # cache USGS bulan lalu tersimpan untuk reproduksibilitas
    assert (data_dir / "usgs" / "2026-12.csv").exists() and (data_dir / "usgs" / "2026-11.csv").exists()
    # data peta tertanam valid JSON
    blob = html.split('<script id="report-data" type="application/json">')[1].split("</script>")[0]
    geo = json.loads(blob)
    assert {f["properties"]["src"] for f in geo["features"]} == {"USGS", "BMKG"}
    index = (out / "index.html").read_text(encoding="utf-8")
    assert '<a href="2026-12/">Desember 2026</a>' in index


def test_usgs_failure_writes_nothing(tmp_path, monkeypatch):
    monkeypatch.delenv("GITHUB_TOKEN", raising=False)
    import requests
    data_dir = tmp_path / "data"
    _seed_bmkg(data_dir)
    out = _site(tmp_path)
    before = (out / "index.html").read_text(encoding="utf-8")
    sess = RoutingSession(usgs=requests.ConnectionError("down"))
    code = build_report.main(["--month", "2026-12", "--data-dir", str(data_dir), "--out-dir", str(out)],
                             now=datetime(2027, 1, 1, 1, tzinfo=timezone.utc), session=sess)
    assert code == 1
    assert not (out / "2026-12").exists()
    assert (out / "index.html").read_text(encoding="utf-8") == before


def test_coverage_from_github_api(tmp_path, monkeypatch):
    monkeypatch.setenv("GITHUB_TOKEN", "dummy")
    data_dir = tmp_path / "data"
    _seed_bmkg(data_dir)
    out = _site(tmp_path)
    runs = [{"updated_at": "2026-12-%02dT%02d:10:00Z" % (d, h)} for d in range(1, 32) for h in range(24)]
    sess = RoutingSession(usgs=FakeResponse(200, {"type": "FeatureCollection", "features": []}),
                          github=FakeResponse(200, {"workflow_runs": runs[:99]}))
    code = build_report.main(["--month", "2026-12", "--data-dir", str(data_dir), "--out-dir", str(out)],
                             now=datetime(2027, 1, 1, 1, tzinfo=timezone.utc), session=sess)
    assert code == 0
    html = (out / "2026-12" / "index.html").read_text(encoding="utf-8")
    assert "Data BMKG bulan ini tidak lengkap" in html  # hanya ~4 hari run -> jeda panjang
    assert "USGS tidak mencatat gempa" in html


def test_future_month_rejected(tmp_path):
    code = build_report.main(["--month", "2027-02", "--data-dir", str(tmp_path), "--out-dir", str(tmp_path)],
                             now=datetime(2027, 1, 1, tzinfo=timezone.utc))
    assert code == 1
