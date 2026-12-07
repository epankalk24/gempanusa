from datetime import datetime, timezone

import pytest

from pipeline.config import MatchConfig, RegionConfig
from pipeline.transform import (
    RecordError,
    in_region,
    make_event_id,
    merge_run_events,
    parse_depth_km,
    parse_feed,
    parse_hemisphere,
    parse_record,
    parse_tsunami,
)
from tests.conftest import load_fixture


def _rec(**kw):
    base = {
        "DateTime": "2026-12-06T06:03:18+00:00",
        "Coordinates": "-6.25,113.07",
        "Lintang": "6.25 LS",
        "Bujur": "113.07 BT",
        "Magnitude": "5.1",
        "Kedalaman": "595 km",
        "Wilayah": "89 km TimurLaut BANGKALAN-JATIM",
        "Potensi": "Tidak berpotensi tsunami",
    }
    base.update(kw)
    return base


def test_parse_record_units_time_and_sign():
    ev = parse_record(_rec(), "gempaterkini")
    assert ev.origin_time == datetime(2026, 12, 6, 6, 3, 18, tzinfo=timezone.utc)
    assert ev.origin_time_utc == "2026-12-06T06:03:18Z"
    assert (ev.latitude, ev.longitude) == (-6.25, 113.07)
    assert ev.depth_km == 595.0 and ev.magnitude == 5.1
    assert ev.tsunami_flag is False
    assert ev.felt_text is None


def test_non_utc_offset_converted_to_utc():
    ev = parse_record(_rec(DateTime="2026-12-06T13:03:18+07:00"), "gempaterkini")
    assert ev.origin_time_utc == "2026-12-06T06:03:18Z"


@pytest.mark.parametrize("bad", [
    {"DateTime": "2026-12-06T06:03:18"},              # tanpa zona waktu
    {"DateTime": ""},
    {"Coordinates": "abc,113"},
    {"Coordinates": "-6.25;113.07"},
    {"Coordinates": "-96.0,113.07", "Lintang": None},   # di luar rentang
    {"Coordinates": "6.25,113.07"},                     # tanda salah vs '6.25 LS'
    {"Bujur": "113.07 BB"},                            # belahan bujur salah
    {"Magnitude": "lima"},
    {"Magnitude": "12"},
    {"Kedalaman": "10 m"},
    {"Kedalaman": "-5 km"},
])
def test_invalid_records_rejected(bad):
    with pytest.raises(RecordError):
        parse_record(_rec(**bad), "gempaterkini")


def test_hemisphere_parsing():
    assert parse_hemisphere("10.36 LS") == -10.36
    assert parse_hemisphere("2.1 LU") == 2.1
    assert parse_hemisphere("122.57 BT") == 122.57
    assert parse_hemisphere(None) is None


def test_depth_and_tsunami_text():
    assert parse_depth_km("28 km") == 28.0
    assert parse_tsunami("Tidak berpotensi tsunami") is False
    assert parse_tsunami("Berpotensi tsunami") is True
    assert parse_tsunami("Gempa ini dirasakan untuk diteruskan pada masyarakat") is None
    assert parse_tsunami(None) is None


def test_event_id_ignores_magnitude_and_is_deterministic():
    t = datetime(2026, 12, 6, 6, 3, 18, tzinfo=timezone.utc)
    a = make_event_id(t, -6.25, 113.07)
    assert a == make_event_id(t, -6.25, 113.07)
    assert a.startswith("bmkg-") and len(a) == 21
    # 0,1 derajat dibulatkan half-up: -6.25 -> -6.3 (bukan banker's)
    assert make_event_id(t, -6.25, 113.07) == make_event_id(t, -6.26, 113.08)


def test_parse_feed_counts_rejected_without_raising():
    records = [_rec(), _rec(Coordinates="x,y")]
    report = parse_feed(records, "gempaterkini")
    assert len(report.events) == 1
    assert len(report.rejected) == 1 and "gempaterkini[1]" in report.rejected[0]


def test_merge_same_event_from_two_feeds():
    ev_terkini = parse_feed(load_fixture("gempaterkini")["Infogempa"]["gempa"], "gempaterkini").events
    ev_rasa = parse_feed(load_fixture("gempadirasakan")["Infogempa"]["gempa"], "gempadirasakan").events
    merged = merge_run_events(ev_terkini + ev_rasa, MatchConfig())
    assert len(merged) == 3  # 2 + 2 dengan 1 event sama
    bangkalan = next(m for m in merged if m.latitude == -6.25)
    assert bangkalan.feeds == {"gempaterkini", "gempadirasakan"}
    # region dari feed berprioritas lebih tinggi, felt dari gempadirasakan
    assert bangkalan.region_text == "89 km TimurLaut BANGKALAN-JATIM"
    assert bangkalan.felt_text == "III Kab. Badung, II Kota Denpasar"
    assert bangkalan.tsunami_flag is False


def test_merge_respects_tolerance():
    a = parse_record(_rec(), "gempaterkini")
    b = parse_record(_rec(DateTime="2026-12-06T06:03:40+00:00"), "gempadirasakan")  # +22 s
    assert len(merge_run_events([a, b], MatchConfig())) == 2


def test_region_bbox():
    cfg = RegionConfig()
    assert in_region(-6.25, 113.07, cfg)
    assert not in_region(14.6, 121.0, cfg)  # Manila
