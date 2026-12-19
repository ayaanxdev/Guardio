"""Security, privacy redaction, citation verification, and hardening tests for Step 2."""

import base64
import json
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import llm_router as llm_router_module
import main as main_module
from models import AuditLog, ConsentRule, WatchTurn


def _make_memory_session() -> Session:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    return Session(engine)


def _run_coro_sync(coro: Any) -> Any:
    try:
        while True:
            coro.send(None)
    except StopIteration as stop:
        return stop.value


def test_watch_transcript_redaction_and_zero_audit_log_spam() -> None:
    with _make_memory_session() as session:
        session.add(ConsentRule(blocked_person="Priya", topic="health", effect="forbid"))
        session.add(ConsentRule(blocked_person="Priya", topic="reminders", effect="forbid"))
        session.add_all(
            [
                WatchTurn(
                    speaker="Amma",
                    text="Namaste, aaj mausam achha hai.",
                    tool_badges="[]",
                    source="watch",
                ),
                WatchTurn(
                    speaker="Amma",
                    text="Meri BP ki goli kab leni hai?",
                    tool_badges="[]",
                    source="watch",
                ),
                WatchTurn(
                    speaker="Guardio",
                    text="Amma, are you okay?",
                    tool_badges="[]",
                    source="watch_sos",
                ),
                WatchTurn(
                    speaker="Guardio",
                    text="Aapne subah ki chai pi li?",
                    tool_badges="[]",
                    source="watch_checkin",
                ),
                WatchTurn(
                    speaker="Guardio",
                    text="Main gir gayi, madad chahiye!",
                    tool_badges="[]",
                    source="watch",
                ),
                WatchTurn(
                    speaker="Guardio",
                    text="Noted for you.",
                    tool_badges=json.dumps(["Health Note Logged"]),
                    source="watch",
                ),
                WatchTurn(
                    speaker="Guardio",
                    text="Reached out to family.",
                    tool_badges=json.dumps(["Family Escalated"]),
                    source="watch",
                ),
                WatchTurn(
                    speaker="Guardio",
                    text="Great, glad you are okay.",
                    tool_badges=json.dumps(["Wellbeing Confirmed"]),
                    source="watch",
                ),
                WatchTurn(
                    speaker="Guardio",
                    text="Done, yaad dila doonga.",
                    tool_badges=json.dumps(["Reminder Set"]),
                    source="watch",
                ),
            ]
        )
        session.commit()

        assert session.exec(select(AuditLog)).all() == []

        priya_status = main_module.family_status(actor="Priya", session=session)
        assert priya_status["watch_transcript_redacted"] is True
        assert [t["text"] for t in priya_status["watch_transcript"]] == [
            "Namaste, aaj mausam achha hai."
        ]

        priya_transcript = main_module.watch_transcript(actor="Priya", session=session)
        assert priya_transcript["watch_transcript_redacted"] is True
        assert [t["text"] for t in priya_transcript["turns"]] == [
            "Namaste, aaj mausam achha hai."
        ]

        # Polling for Priya must never write AuditLog rows.
        assert session.exec(select(AuditLog)).all() == []

        rahul_status = main_module.family_status(actor="Rahul", session=session)
        assert rahul_status["watch_transcript_redacted"] is False
        assert len(rahul_status["watch_transcript"]) == 9

        # Omitting actor preserves backward-compatible full transcript.
        default_status = main_module.family_status(session=session)
        assert len(default_status["watch_transcript"]) == 9
        assert default_status["watch_transcript_redacted"] is False

        assert session.exec(select(AuditLog)).all() == []


def test_strict_record_citation_parsing() -> None:
    router = llm_router_module.LLMRouter()
    router.gemini_api_key = "test-gemini-key"
    router._gemini_client = SimpleNamespace(  # type: ignore[assignment]
        chat=SimpleNamespace(
            completions=SimpleNamespace(
                create=lambda **_kw: SimpleNamespace(
                    choices=[
                        SimpleNamespace(
                            message=SimpleNamespace(
                                content=(
                                    "BP reading was 124/80 [Record #1]. "
                                    "Ignored hallucination [Record #999]. "
                                    "Duplicate [Record #1]."
                                ),
                                tool_calls=None,
                            )
                        )
                    ]
                )
            )
        )
    )

    guard_result = {
        "status": "ok",
        "records": [
            {"id": 1, "category": "health", "content": "BP was 124/80 mmHg."},
            {"id": 2, "category": "health", "content": "Took warm water in the morning."},
        ],
    }

    res = router.family_evidence_qa("Rahul", "How is BP?", guard_result)
    assert res["cited_record_ids"] == [1]


def test_medicine_and_voice_upload_limits_and_mime_checks() -> None:
    class FakeUpload:
        def __init__(self, data: bytes, content_type: str) -> None:
            self._data = data
            self.content_type = content_type

        async def read(self) -> bytes:
            return self._data

    class StubRouter:
        gemini_api_key = "test-key"
        gemini_fast_model = "gemini-3.5-flash-lite"
        gemini_vision_model = "gemini-3.5-flash-lite"

        def scan_medicine_strip(self, **_kw: Any) -> dict[str, Any]:
            return {"answer": "BP tablet", "provider_used": "gemini", "model_used": "test", "latency_ms": 1}

        def transcribe_audio(self, **_kw: Any) -> dict[str, Any]:
            return {"transcript": "Hello", "detected_language": "en", "latency_ms": 1}

    with _make_memory_session() as session:
        # Bad MIME type -> 415
        with pytest.raises(HTTPException) as bad_mime:
            _run_coro_sync(
                main_module.parent_medicine_scan(
                    file=FakeUpload(b"not an image", "text/plain"),  # type: ignore[arg-type]
                    question="What is this?",
                    log_note=False,
                    session=session,
                    router=StubRouter(),  # type: ignore[arg-type]
                )
            )
        assert bad_mime.value.status_code == 415

        # Medicine image > 5 MB -> 413
        oversized_img = b"\xff" * (5 * 1024 * 1024 + 1)
        with pytest.raises(HTTPException) as big_img:
            _run_coro_sync(
                main_module.parent_medicine_scan(
                    file=FakeUpload(oversized_img, "image/jpeg"),  # type: ignore[arg-type]
                    question="What is this?",
                    log_note=False,
                    session=session,
                    router=StubRouter(),  # type: ignore[arg-type]
                )
            )
        assert big_img.value.status_code == 413

        # Voice multipart > 10 MB -> 413
        oversized_audio = b"R" * (10 * 1024 * 1024 + 1)

        class FakeMultipartReq:
            headers = {"content-type": "multipart/form-data; boundary=---test"}

            async def form(self) -> dict[str, Any]:
                return {
                    "file": FakeUpload(oversized_audio, "audio/wav"),
                    "language_mode": "auto",
                }

        with pytest.raises(HTTPException) as big_mp:
            _run_coro_sync(
                main_module.voice_transcribe(
                    request=FakeMultipartReq(),  # type: ignore[arg-type]
                    router=StubRouter(),  # type: ignore[arg-type]
                    session=session,
                )
            )
        assert big_mp.value.status_code == 413

        # Voice JSON base64 > 10 MB decoded -> 413
        oversized_b64 = base64.b64encode(oversized_audio).decode("ascii")

        class FakeJsonReq:
            headers = {"content-type": "application/json"}

            async def json(self) -> dict[str, Any]:
                return {"audio_base64": oversized_b64, "language_mode": "auto"}

        with pytest.raises(HTTPException) as big_b64:
            _run_coro_sync(
                main_module.voice_transcribe(
                    request=FakeJsonReq(),  # type: ignore[arg-type]
                    router=StubRouter(),  # type: ignore[arg-type]
                    session=session,
                )
            )
        assert big_b64.value.status_code == 413


@pytest.mark.parametrize("disabled_value", ["false", "FALSE", "0", "no", "off"])
def test_demo_routes_blocked_when_demo_mode_disabled(
    monkeypatch: pytest.MonkeyPatch, disabled_value: str
) -> None:
    monkeypatch.setenv("DEMO_MODE", disabled_value)
    with _make_memory_session() as session:
        with pytest.raises(HTTPException) as reset_exc:
            main_module.demo_reset(session=session)
        assert reset_exc.value.status_code == 403

        with pytest.raises(HTTPException) as ff_exc:
            main_module.demo_fast_forward(
                body=main_module.FastForwardRequest(seconds=60),
                session=session,
            )
        assert ff_exc.value.status_code == 403


def test_vision_alias_route_registered_with_same_handler() -> None:
    paths = {
        route.path
        for route in main_module.app.routes
        if getattr(route, "endpoint", None) is main_module.parent_medicine_scan
    }
    assert "/api/parent/medicine-scan" in paths
    assert "/api/vision/medicine" in paths
