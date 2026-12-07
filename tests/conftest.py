"""Fixture bersama: respons BMKG tiruan tanpa jaringan."""

from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from pipeline.config import BMKG_FEEDS, PathConfig, PipelineConfig

FIXTURES = Path(__file__).parent / "fixtures"


def load_fixture(name: str) -> dict[str, Any]:
    return json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))


class FakeResponse:
    def __init__(self, status_code: int = 200, payload: Any = None, text: str | None = None,
                 headers: dict[str, str] | None = None):
        self.status_code = status_code
        self.headers = headers or {}
        self._payload = payload
        self._text = text

    def json(self) -> Any:
        if self._text is not None:
            return json.loads(self._text)
        return self._payload


class FakeSession:
    """Session palsu: peta URL -> daftar respons (dipakai berurutan) atau exception."""

    def __init__(self, routes: dict[str, list[Any]]):
        self.routes = {k: list(v) for k, v in routes.items()}
        self.calls: list[str] = []

    def get(self, url: str, headers=None, timeout=None):
        self.calls.append(url)
        queue = self.routes[url]
        item = queue.pop(0) if len(queue) > 1 else queue[0]
        if isinstance(item, Exception):
            raise item
        return item


def ok_routes(**overrides: Any) -> dict[str, list[Any]]:
    """Semua feed sukses dengan fixture; override per nama feed."""
    routes = {url: [FakeResponse(200, load_fixture(name))] for name, url in BMKG_FEEDS.items()}
    for name, items in overrides.items():
        routes[BMKG_FEEDS[name]] = items if isinstance(items, list) else [items]
    return routes


@pytest.fixture
def cfg(tmp_path: Path) -> PipelineConfig:
    return replace(PipelineConfig(), paths=PathConfig(data_dir=tmp_path / "data"))


@pytest.fixture
def no_sleep():
    return lambda _s: None
