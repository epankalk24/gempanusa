"""Tes end-to-end pipeline.run dengan respons BMKG tiruan (tanpa jaringan)."""

import copy
import json
from datetime import datetime, timedelta, timezone

import pandas as pd

from pipeline.run import EXIT_FAIL, EXIT_OK, run
from pipeline.store import load_events
from tests.conftest import FakeResponse, FakeSession, load_fixture, ok_routes

T0 = datetime(2026, 12, 6, 18, 0, 0, tzinfo=timezone.utc)


def _snapshot(data_dir):
    return {p.relative_to(data_dir).as_posix(): p.read_bytes()
            for p in sorted(data_dir.rglob("*")) if p.is_file()}


def _status(cfg):
    return json.loads(cfg.paths.status_json.read_text(encoding="utf-8"))


def test_first_run_writes_dataset(cfg, no_sleep):
    code = run(cfg, now=T0, session=FakeSession(ok_routes()), sleep=no_sleep)
    assert code == EXIT_OK
    df = load_events(cfg.paths.events_dir)
    # autogempa(1) + gempaterkini(2) + gempadirasakan(2) dengan 1 event sama = 4
    assert len(df) == 4
    assert df["event_id"].is_unique
    assert sorted(p.name for p in cfg.paths.events_dir.iterdir()) == ["2026-12.csv"]
    bangkalan = df[df["latitude"] == -6.25].iloc[0]
    assert bangkalan["source_feeds"] == "gempaterkini;gempadirasakan"
    assert bangkalan["felt_text"] == "III Kab. Badung, II Kota Denpasar"
    manifest = json.loads(cfg.paths.manifest_json.read_text(encoding="utf-8"))
    assert manifest == {"partitions": [{"file": "events/2026-12.csv", "month": "2026-12", "n_events": 4}]}
    st = _status(cfg)
    assert st["status"] == "ok" and st["last_success_at"] == "2026-12-06T18:00:00Z"
    assert st["counts"]["events_total"] == 4


def test_geojson_is_lon_lat(cfg, no_sleep):
    run(cfg, now=T0, session=FakeSession(ok_routes()), sleep=no_sleep)
    geo = json.loads(cfg.paths.latest_geojson.read_text(encoding="utf-8"))
    rote = next(f for f in geo["features"] if f["properties"]["magnitude"] == 5.3)
    assert rote["geometry"]["coordinates"] == [122.57, -10.36]
    # terbaru di atas
    times = [f["properties"]["origin_time_utc"] for f in geo["features"]]
    assert times == sorted(times, reverse=True)


def test_rerun_is_idempotent_no_file_changes(cfg, no_sleep):
    run(cfg, now=T0, session=FakeSession(ok_routes()), sleep=no_sleep)
    before = _snapshot(cfg.paths.data_dir)
    code = run(cfg, now=T0 + timedelta(minutes=30), session=FakeSession(ok_routes()), sleep=no_sleep)
    assert code == EXIT_OK
    assert _snapshot(cfg.paths.data_dir) == before  # tidak ada commit


def test_heartbeat_rewrites_status_after_interval(cfg, no_sleep):
    run(cfg, now=T0, session=FakeSession(ok_routes()), sleep=no_sleep)
    run(cfg, now=T0 + timedelta(hours=2, minutes=1), session=FakeSession(ok_routes()), sleep=no_sleep)
    assert _status(cfg)["last_run_at"] == "2026-12-06T20:01:00Z"


def test_magnitude_revision_updates_row_not_duplicate(cfg, no_sleep):
    run(cfg, now=T0, session=FakeSession(ok_routes()), sleep=no_sleep)
    revised = copy.deepcopy(load_fixture("autogempa"))
    revised["Infogempa"]["gempa"]["Magnitude"] = "5.4"
    later = T0 + timedelta(minutes=30)
    run(cfg, now=later, session=FakeSession(ok_routes(autogempa=FakeResponse(200, revised))), sleep=no_sleep)
    df = load_events(cfg.paths.events_dir)
    assert len(df) == 4
    rote = df[df["latitude"] == -10.36].iloc[0]
    assert rote["magnitude"] == 5.4
    assert rote["first_seen_at"] == "2026-12-06T18:00:00Z"
    assert rote["last_updated_at"] == "2026-12-06T18:30:00Z"


def test_small_location_revision_keeps_event_id(cfg, no_sleep):
    run(cfg, now=T0, session=FakeSession(ok_routes()), sleep=no_sleep)
    id_before = load_events(cfg.paths.events_dir).query("latitude == -10.36")["event_id"].item()
    revised = copy.deepcopy(load_fixture("autogempa"))
    g = revised["Infogempa"]["gempa"]
    g.update({"Coordinates": "-10.41,122.61", "Lintang": "10.41 LS", "Bujur": "122.61 BT",
              "DateTime": "2026-12-06T17:34:01+00:00"})
    run(cfg, now=T0 + timedelta(minutes=30),
        session=FakeSession(ok_routes(autogempa=FakeResponse(200, revised))), sleep=no_sleep)
    df = load_events(cfg.paths.events_dir)
    assert len(df) == 4
    assert df.query("event_id == @id_before")["latitude"].item() == -10.41


def test_felt_text_not_erased_when_feed_rolls_off(cfg, no_sleep):
    run(cfg, now=T0, session=FakeSession(ok_routes()), sleep=no_sleep)
    only_terkini = ok_routes(gempadirasakan=FakeResponse(200, {"Infogempa": {"gempa": [
        load_fixture("gempadirasakan")["Infogempa"]["gempa"][1]]}}))
    run(cfg, now=T0 + timedelta(minutes=30), session=FakeSession(only_terkini), sleep=no_sleep)
    df = load_events(cfg.paths.events_dir)
    assert df.query("latitude == -6.25")["felt_text"].item() == "III Kab. Badung, II Kota Denpasar"


def test_partial_failure_saves_data_and_alerts_after_6h(cfg, no_sleep):
    routes = lambda: ok_routes(gempadirasakan=FakeResponse(500))  # noqa: E731
    code = run(cfg, now=T0, session=FakeSession(routes()), sleep=no_sleep)
    assert code == EXIT_OK
    st = _status(cfg)
    assert st["status"] == "partial"
    assert st["feeds"]["gempadirasakan"]["failing_since"] == "2026-12-06T18:00:00Z"
    assert len(load_events(cfg.paths.events_dir)) == 3
    # masih gagal > 6 jam kemudian -> run gagal agar terlihat
    code = run(cfg, now=T0 + timedelta(hours=6, minutes=30), session=FakeSession(routes()), sleep=no_sleep)
    assert code == EXIT_FAIL
    assert _status(cfg)["feeds"]["gempadirasakan"]["failing_since"] == "2026-12-06T18:00:00Z"


def test_all_feeds_fail_exit_nonzero_and_no_data(cfg, no_sleep):
    routes = {url: [FakeResponse(503)] for url in ok_routes()}
    code = run(cfg, now=T0, session=FakeSession(routes), sleep=no_sleep)
    assert code == EXIT_FAIL
    assert not cfg.paths.events_dir.exists() or not any(cfg.paths.events_dir.iterdir())
    st = _status(cfg)
    assert st["status"] == "failed" and st["last_success_at"] is None


def test_all_records_invalid_marks_feed_failed(cfg, no_sleep):
    broken = {"Infogempa": {"gempa": [{"DateTime": "kemarin", "Coordinates": "?"}]}}
    routes = {url: [FakeResponse(200, broken)] for url in ok_routes()}
    code = run(cfg, now=T0, session=FakeSession(routes), sleep=no_sleep)
    assert code == EXIT_FAIL
    assert _status(cfg)["feeds"]["gempaterkini"]["error"] == "semua record ditolak saat parsing"


def test_schema_violation_writes_no_data(cfg, no_sleep):
    run(cfg, now=T0, session=FakeSession(ok_routes()), sleep=no_sleep)
    part = cfg.paths.events_dir / "2026-12.csv"
    df = pd.read_csv(part, dtype=str, keep_default_na=False)
    pd.concat([df, df.iloc[[0]]]).to_csv(part, index=False, lineterminator="\n")  # event_id ganda
    corrupted = part.read_bytes()
    geo_before = cfg.paths.latest_geojson.read_bytes()
    code = run(cfg, now=T0 + timedelta(minutes=30), session=FakeSession(ok_routes()), sleep=no_sleep)
    assert code == EXIT_FAIL
    assert part.read_bytes() == corrupted
    assert cfg.paths.latest_geojson.read_bytes() == geo_before
    assert _status(cfg)["status"] == "failed"
