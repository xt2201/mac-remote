"""Regression tests for realtime Vietnamese typing serialization, normalization, and UTF-16."""

from __future__ import annotations

import logging
import os
import threading
import time
import unicodedata
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

os.environ["MACREMOTE_DRY_RUN"] = "1"

import daemon.input_ctrl as input_ctrl
from daemon.config import PROTOCOL_VERSION, Settings
from daemon.input_ctrl import KEYCODES, NativeInputBackend
from daemon.server import create_app

TEST_TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef"


def _make_mock_native_backend() -> NativeInputBackend:
    backend = NativeInputBackend.__new__(NativeInputBackend)
    backend._Quartz = SimpleNamespace()
    backend._AppKit = SimpleNamespace()
    backend._source = None
    backend._type_lock = threading.RLock()
    backend._paste_lock = threading.Lock()
    backend._is_locked = lambda: False
    return backend


def test_type_text_serialization_lock_prevents_interleaving():
    backend = _make_mock_native_backend()
    log: list[tuple[str, str]] = []
    first_in_bs = threading.Event()

    def fake_keycode(kc: int, flags: int = 0) -> None:
        if kc == KEYCODES["backspace"]:
            log.append(("bs", str(kc)))
            if not first_in_bs.is_set():
                first_in_bs.set()
                time.sleep(0.03)
        else:
            log.append(("kc", f"{kc}:{flags}"))

    def fake_unicode(text: str, flags: int = 0) -> None:
        log.append(("text", text))

    backend._post_keycode = fake_keycode
    backend._post_unicode = fake_unicode

    t1 = threading.Thread(
        target=backend.type_text,
        kwargs={"value": "tiếp", "direct": True, "backspaces": 3, "enter": False},
    )
    t2 = threading.Thread(
        target=backend.type_text,
        kwargs={"value": "tục", "direct": True, "backspaces": 2, "enter": True},
    )
    t1.start()
    assert first_in_bs.wait(timeout=1.0)
    t2.start()
    t1.join(timeout=2.0)
    t2.join(timeout=2.0)

    # First call must finish all its backspaces + text before second call begins.
    text_indices = [idx for idx, (kind, _) in enumerate(log) if kind == "text"]
    assert len(text_indices) == 2
    first_end = text_indices[0]
    first_seq = log[: first_end + 1]
    second_seq = log[first_end + 1 :]
    assert first_seq == [
        ("bs", "51"),
        ("bs", "51"),
        ("bs", "51"),
        ("text", "tiếp"),
    ]
    assert second_seq == [
        ("bs", "51"),
        ("bs", "51"),
        ("text", "tục"),
        ("kc", "36:0"),
    ]


def test_type_text_and_key_share_type_lock():
    backend = _make_mock_native_backend()
    log: list[str] = []
    started = threading.Event()

    def fake_keycode(kc: int, flags: int = 0) -> None:
        if kc == KEYCODES["backspace"]:
            log.append("bs")
            if not started.is_set():
                started.set()
                time.sleep(0.03)
        elif kc == KEYCODES["return"]:
            log.append("return")

    backend._post_keycode = fake_keycode
    backend._post_unicode = lambda text, flags=0: log.append(f"text:{text}")

    t1 = threading.Thread(
        target=backend.type_text,
        kwargs={"value": "đồng", "direct": True, "backspaces": 2},
    )
    t2 = threading.Thread(target=backend.key, args=("return",))
    t1.start()
    assert started.wait(timeout=1.0)
    t2.start()
    t1.join(timeout=2.0)
    t2.join(timeout=2.0)

    assert log == ["bs", "bs", "text:đồng", "return"]


def test_type_text_backspaces_before_nfc_unicode_and_settle_delays(monkeypatch: pytest.MonkeyPatch):
    backend = _make_mock_native_backend()
    timeline: list[tuple[str, object]] = []
    sleeps: list[float] = []

    def fake_sleep(sec: float) -> None:
        sleeps.append(sec)
        timeline.append(("sleep", sec))

    monkeypatch.setattr(input_ctrl.time, "sleep", fake_sleep)
    backend._post_keycode = lambda kc, flags=0: timeline.append(("kc", kc))
    backend._post_unicode = lambda text, flags=0: timeline.append(("text", text))

    # NFD representation of "tiếp"
    nfd_tiep = unicodedata.normalize("NFD", "tiếp")
    assert len(nfd_tiep) > len("tiếp")

    backend.type_text(nfd_tiep, enter=True, direct=True, backspaces=3)

    assert timeline == [
        ("kc", KEYCODES["backspace"]),
        ("sleep", 0.008),
        ("kc", KEYCODES["backspace"]),
        ("sleep", 0.008),
        ("kc", KEYCODES["backspace"]),
        ("sleep", 0.012),
        ("text", "tiếp"),
        ("sleep", 0.02),
        ("kc", KEYCODES["return"]),
    ]
    assert sleeps == [0.008, 0.008, 0.012, 0.02]


def test_type_text_nfc_normalization_for_clipboard_paste(monkeypatch: pytest.MonkeyPatch):
    backend = _make_mock_native_backend()
    pasted: list[str] = []
    events: list[str] = []

    class FakePasteboard:
        def clearContents(self) -> None:
            events.append("clear")

        def setString_forType_(self, value: str, ptype: str) -> None:
            pasted.append(value)

    backend._AppKit = SimpleNamespace(
        NSPasteboard=SimpleNamespace(generalPasteboard=lambda: FakePasteboard()),
        NSPasteboardTypeString="public.utf8-plain-text",
    )
    backend._snapshot_pasteboard = lambda: []
    backend._restore_pasteboard = lambda snap: events.append("restore")
    backend._post_keycode = lambda kc, flags=0: events.append(f"kc:{kc}:{flags}")
    monkeypatch.setattr(input_ctrl.time, "sleep", lambda _s: None)

    nfd_phrase = unicodedata.normalize("NFD", "tiếp tục đồng thời")
    assert nfd_phrase != "tiếp tục đồng thời"

    backend.type_text(nfd_phrase, enter=False, direct=False, backspaces=1)
    assert pasted == ["tiếp tục đồng thời"]
    assert events[0] == f"kc:{KEYCODES['backspace']}:0"
    assert events[-1] == "restore"


def test_type_text_empty_value_with_backspaces_and_enter(monkeypatch: pytest.MonkeyPatch):
    backend = _make_mock_native_backend()
    timeline: list[tuple[str, object]] = []
    monkeypatch.setattr(input_ctrl.time, "sleep", lambda s: timeline.append(("sleep", s)))
    backend._post_keycode = lambda kc, flags=0: timeline.append(("kc", kc))
    backend._post_unicode = lambda text, flags=0: timeline.append(("text", text))

    backend.type_text("", enter=True, direct=True, backspaces=1)
    assert timeline == [
        ("kc", KEYCODES["backspace"]),
        ("sleep", 0.012),
        ("kc", KEYCODES["return"]),
    ]


def test_post_unicode_utf16_lengths_vietnamese_and_emoji_and_tap():
    backend = _make_mock_native_backend()
    recorded_unicode: list[tuple[bool, int, str]] = []
    posted: list[tuple[int, bool, str, int]] = []

    def fake_create(_source: object, _keycode: int, is_down: bool) -> dict[str, object]:
        return {"down": is_down, "ch": "", "flags": -1}

    def fake_set_unicode(ev: dict[str, object], utf16_len: int, text: str) -> None:
        ev["ch"] = text
        recorded_unicode.append((bool(ev["down"]), utf16_len, text))

    def fake_set_flags(ev: dict[str, object], flags: int) -> None:
        ev["flags"] = flags

    def fake_post(tap: int, ev: dict[str, object]) -> None:
        posted.append((tap, bool(ev["down"]), str(ev["ch"]), int(ev["flags"])))

    backend._Quartz = SimpleNamespace(
        kCGHIDEventTap=0,
        kCGAnnotatedSessionEventTap=2,
        CGEventCreateKeyboardEvent=fake_create,
        CGEventKeyboardSetUnicodeString=fake_set_unicode,
        CGEventSetFlags=fake_set_flags,
        CGEventPost=fake_post,
    )

    # 16 BMP chars + 1 surrogate-pair emoji (2 UTF-16 code units) => must split before emoji
    sample = "ăâđêôơưế12345678😀"
    backend._post_unicode(sample)

    assert recorded_unicode == [
        (True, 16, "ăâđêôơưế12345678"),
        (False, 16, "ăâđêôơưế12345678"),
        (True, 2, "😀"),
        (False, 2, "😀"),
    ]
    assert posted == [
        (2, True, "ăâđêôơưế12345678", 0),
        (2, False, "ăâđêôơưế12345678", 0),
        (2, True, "😀", 0),
        (2, False, "😀", 0),
    ]

    # When screen is locked, must fall back to kCGHIDEventTap (0) for loginwindow.
    posted.clear()
    backend._is_locked = lambda: True
    backend._post_unicode("ab")
    assert all(tap == 0 for tap, _, _, _ in posted)


def test_post_keycode_always_clears_modifier_flags_when_zero():
    backend = _make_mock_native_backend()
    flag_calls: list[tuple[int, bool, int]] = []

    def fake_create(_source: object, keycode: int, is_down: bool) -> dict[str, object]:
        return {"kc": keycode, "down": is_down, "flags": 0x100000}

    def fake_set_flags(ev: dict[str, object], flags: int) -> None:
        ev["flags"] = flags
        flag_calls.append((int(ev["kc"]), bool(ev["down"]), flags))

    backend._Quartz = SimpleNamespace(
        kCGHIDEventTap=0,
        CGEventCreateKeyboardEvent=fake_create,
        CGEventSetFlags=fake_set_flags,
        CGEventPost=lambda _tap, _ev: None,
    )

    backend._post_keycode(KEYCODES["return"], 0)
    assert flag_calls == [
        (KEYCODES["return"], True, 0),
        (KEYCODES["return"], False, 0),
    ]


def test_ws_control_preserves_realtime_fields_and_never_logs_text(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
):
    sc_path = tmp_path / "shortcuts.json"
    sc_path.write_text('{"shortcuts": []}', encoding="utf-8")
    settings = Settings(
        host="127.0.0.1",
        port=8765,
        token=TEST_TOKEN,
        dry_run=True,
        shortcuts_path=sc_path,
    )
    app = create_app(settings)
    secret_nfc = "Mật khẩu gửi từ bàn phím iPhone"
    secret_nfd = unicodedata.normalize("NFD", secret_nfc)
    assert len(secret_nfd) > len(secret_nfc)

    caplog.set_level(logging.DEBUG)
    with TestClient(app) as client, client.websocket_connect("/ws") as ws:
        ws.send_json({"t": "auth", "token": TEST_TOKEN, "protocol": PROTOCOL_VERSION})
        assert ws.receive_json()["t"] == "auth_ok"

        ws.send_json(
            {
                "t": "text",
                "value": secret_nfd,
                "direct": True,
                "backspaces": 3,
                "enter": True,
            }
        )
        ws.send_json({"t": "key", "key": "return"})
        ws.send_json({"t": "text", "value": "", "backspaces": "bad", "enter": True})
        ws.send_json({"t": "ping", "c": 7})
        pong = ws.receive_json()
        assert pong["t"] == "pong" and pong["c"] == 7

    events = app.state.macremote.input_ctrl.backend.events
    assert events == [
        {
            "t": "text",
            "length": len(secret_nfc),
            "enter": True,
            "direct": True,
            "backspaces": 3,
        },
        {"t": "key", "key": "return", "mods": []},
        {"t": "text", "length": 0, "enter": True, "direct": False, "backspaces": 0},
    ]

    combined = "\n".join(rec.getMessage() for rec in caplog.records)
    assert secret_nfc not in combined
    assert secret_nfd not in combined
    assert TEST_TOKEN not in combined


def test_ws_control_serializes_concurrent_text_and_key(tmp_path: Path):
    sc_path = tmp_path / "shortcuts.json"
    sc_path.write_text('{"shortcuts": []}', encoding="utf-8")
    settings = Settings(
        host="127.0.0.1",
        port=8765,
        token=TEST_TOKEN,
        dry_run=True,
        shortcuts_path=sc_path,
    )
    app = create_app(settings)
    state = app.state.macremote
    assert isinstance(state.typing_lock, type(__import__("asyncio").Lock()))

    active = 0
    max_active = 0
    guard = threading.Lock()
    entered_text = threading.Event()
    ops: list[str] = []

    def slow_type_text(
        value: str, enter: bool = False, *, direct: bool = False, backspaces: int = 0
    ) -> None:
        nonlocal active, max_active
        with guard:
            active += 1
            max_active = max(max_active, active)
            ops.append(f"text_start:{backspaces}")
        entered_text.set()
        time.sleep(0.05)
        with guard:
            ops.append(f"text_end:{len(value)}")
            active -= 1

    def tracked_key(key: str, mods: list[str] | None = None) -> None:
        nonlocal active, max_active
        with guard:
            active += 1
            max_active = max(max_active, active)
            ops.append(f"key:{key}")
            active -= 1

    state.input_ctrl.type_text = slow_type_text
    state.input_ctrl.key = tracked_key

    with (
        TestClient(app) as client,
        client.websocket_connect("/ws") as ws1,
        client.websocket_connect("/ws") as ws2,
    ):
        for ws in (ws1, ws2):
            ws.send_json({"t": "auth", "token": TEST_TOKEN, "protocol": PROTOCOL_VERSION})
            assert ws.receive_json()["t"] == "auth_ok"

        ws1.send_json({"t": "text", "value": "tiếp", "direct": True, "backspaces": 2})
        ws1.send_json({"t": "ping", "c": 1})
        assert entered_text.wait(timeout=1.0)
        ws2.send_json({"t": "key", "key": "return"})
        ws2.send_json({"t": "ping", "c": 2})

        assert ws1.receive_json()["c"] == 1
        assert ws2.receive_json()["c"] == 2

    assert max_active == 1
    assert ops == ["text_start:2", "text_end:4", "key:return"]
