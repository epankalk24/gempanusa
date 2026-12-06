import requests

from pipeline.config import FetchConfig
from pipeline.fetch import extract_records, fetch_feed
from tests.conftest import FakeResponse, FakeSession, load_fixture

URL = "https://example.invalid/feed.json"
CFG = FetchConfig(timeout_s=1, max_attempts=3, backoff_base_s=0)


def test_single_dict_is_wrapped_in_list():
    recs = extract_records(load_fixture("autogempa"))
    assert isinstance(recs, list) and len(recs) == 1


def test_empty_feed_is_failure():
    sess = FakeSession({URL: [FakeResponse(200, {"Infogempa": {"gempa": []}})]})
    res = fetch_feed("x", URL, CFG, sess, sleep=lambda s: None)
    assert not res.ok and "kosong" in res.error
    assert len(sess.calls) == 1  # format error tidak di-retry


def test_retry_then_success():
    sess = FakeSession({URL: [requests.Timeout(), FakeResponse(503), FakeResponse(200, load_fixture("gempaterkini"))]})
    res = fetch_feed("x", URL, CFG, sess, sleep=lambda s: None)
    assert res.ok and res.attempts == 3 and len(res.records) == 2


def test_404_not_retried():
    sess = FakeSession({URL: [FakeResponse(404)]})
    res = fetch_feed("x", URL, CFG, sess, sleep=lambda s: None)
    assert not res.ok and res.http_status == 404 and len(sess.calls) == 1


def test_invalid_json_is_failure():
    sess = FakeSession({URL: [FakeResponse(200, text="<html>maintenance</html>")]})
    res = fetch_feed("x", URL, CFG, sess, sleep=lambda s: None)
    assert not res.ok and res.error.startswith("format")


def test_schema_change_is_failure():
    sess = FakeSession({URL: [FakeResponse(200, {"InfoGempa": {"gempa": []}})]})
    res = fetch_feed("x", URL, CFG, sess, sleep=lambda s: None)
    assert not res.ok and "Infogempa" in res.error
