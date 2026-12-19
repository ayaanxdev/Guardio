"""Offline tests for TelemetryEvent logging and /api/eval/* endpoints."""

import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main as main_module
from models import ConsentRule, Memory, TelemetryEvent


@pytest.fixture()
def memory_session():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        yield session


def test_telemetry_logging_and_eval_summary(
    memory_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify telemetry rows persist across instrumented endpoints and aggregate in eval_summary."""
    memory_session.add(Memory(category="health", content="BP was 124/78 mmHg."))
    memory_session.add(ConsentRule(blocked_person="Priya", topic="health", effect="forbid"))
    memory_session.commit()

    class StubRouter:
        gemini_api_key = "fake-gemini-key"
        gemini_fast_model = "gemini-3.5-flash-lite"
        gemini_qa_model = "gemini-3.5-flash-lite"
        gemini_vision_model = "gemini-3.5-flash-lite"

        def parent_chat_turn(self, **_kwargs: Any) -> dict[str, Any]:
            return {
                "status": "ok",
                "reply": "Ji Amma, note kar liya.",
                "tool_calls": [],
                "provider_used": "gemini",
                "model_used": "gemini-3.5-flash-lite",
            }

        def family_evidence_qa(
            self, asker: str, question: str, guard_result: dict[str, Any], provider: str | None = None
        ) -> dict[str, Any]:
            if guard_result["status"] == "private":
                return {
                    "status": "private",
                    "answer": f"Sorry {asker}, private.",
                    "cited_record_ids": [],
                    "provider_used": "consent_guard",
                    "model_used": "deterministic",
                    "latency_ms": 1.0,
                }
            recs = guard_result["records"]
            return {
                "status": "ok",
                "answer": f"BP 124/78 [Record #{recs[0]['id']}]",
                "cited_record_ids": [recs[0]["id"]],
                "provider_used": "gemini",
                "model_used": "gemini-3.5-flash-lite",
                "latency_ms": 24.0,
            }

        def transcribe_audio(self, **_kwargs: Any) -> dict[str, Any]:
            return {"transcript": "Hello Amma", "detected_language": "en", "latency_ms": 35}

    router = StubRouter()

    # 1. SOS fast-path telemetry
    main_module.parent_turn(
        body=main_module.ParentTurnRequest(message="I fell down", source="watch_sos"),
        session=memory_session,
        router=router,  # type: ignore[arg-type]
    )
    # 2. Normal LLM turn telemetry
    main_module.parent_turn(
        body=main_module.ParentTurnRequest(message="Good morning", source="watch"),
        session=memory_session,
        router=router,  # type: ignore[arg-type]
    )
    # 3. Family Q&A (1 allowed, 1 blocked)
    main_module.family_ask(
        body=main_module.FamilyAskRequest(asker="Rahul", topic="health", question="BP?"),
        session=memory_session,
        router=router,  # type: ignore[arg-type]
    )
    main_module.family_ask(
        body=main_module.FamilyAskRequest(asker="Priya", topic="health", question="BP?"),
        session=memory_session,
        router=router,  # type: ignore[arg-type]
    )

    events = memory_session.exec(select(TelemetryEvent)).all()
    pipelines = [e.pipeline for e in events]
    assert "sos_fast_path" in pipelines
    assert "voice_turn" in pipelines
    assert pipelines.count("family_qa") == 2

    # Ensure log_telemetry safely ignores non-Session objects and DB errors
    main_module.log_telemetry(None, "tts_speak", "edge_tts", "hi-IN-SwaraNeural", 10)

    summary = main_module.eval_summary(session=memory_session)
    assert summary["telemetry"]["total_events"] == 4
    assert summary["audit_stats"]["total_checks"] == 2
    assert summary["audit_stats"]["allowed_count"] == 1
    assert summary["audit_stats"]["blocked_count"] == 1
    assert summary["audit_stats"]["block_rate_pct"] == 50.0
    assert summary["eval_report"]["passed_cases"] == summary["eval_report"]["total_cases"]
    assert summary["eval_report"]["total_cases"] == 23


def test_eval_run_suite_endpoint() -> None:
    """Verify POST /api/eval/run-suite runs offline suites and returns passing report."""
    report = main_module.eval_run_suite()
    assert report["total_cases"] == 23
    assert report["passed_cases"] == 23
    assert report["failed_cases"] == 0
    assert len(report["suites"]) == 3
