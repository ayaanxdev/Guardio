"""Fast offline pytest suite for Phase 4B watch transcript and immediate escalation."""

import sys
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main as main_module
from models import Escalation, WatchTurn


class FakeWatchLLMRouter:
    """Deterministic fake LLM router simulating tool calls for watch turns."""

    def parent_chat_turn(
        self, message: str, history: list[dict[str, str]] | None = None
    ) -> dict[str, Any]:
        lower = message.lower()
        if "hip hurts" in lower or "can't get up" in lower or "dard" in lower:
            return {
                "status": "ok",
                "reply": "I am right here, Amma. Help is on the way, I have alerted Rahul right now.",
                "tool_calls": [
                    {
                        "name": "trigger_family_escalation",
                        "arguments": {
                            "reason": "Amma fell and reported hip pain; unable to get up.",
                            "severity": "high",
                        },
                    }
                ],
            }
        if "theek hoon" in lower or "i am okay" in lower:
            return {
                "status": "ok",
                "reply": "Bahut accha Amma, apna khayal rakhiyega.",
                "tool_calls": [
                    {
                        "name": "confirm_wellbeing",
                        "arguments": {"status": "okay", "note": "Amma feels fine."},
                    }
                ],
            }
        return {
            "status": "ok",
            "reply": "Ji Amma, maine note kar liya hai.",
            "tool_calls": [],
        }

    def judge_incident(
        self, incident_type: str, recent_memories: list[dict[str, Any]]
    ) -> dict[str, Any]:
        return {
            "status": "ok",
            "severity": "high",
            "check_in_prompt": "Are you okay? Can you get up?",
            "family_summary": f"Watch reported {incident_type}.",
        }


@pytest.fixture()
def db_session(monkeypatch: pytest.MonkeyPatch):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    monkeypatch.setenv("DEVICE_API_KEY", "test-device-secret")
    with Session(engine) as session:
        yield session


def test_watch_transcript_and_immediate_sos_escalation(db_session: Session) -> None:
    """Verify watch turns persist to transcript, appear in family status, and escalate immediately."""
    router = FakeWatchLLMRouter()

    prompt_resp = main_module.add_watch_transcript_turn(
        main_module.WatchTurnCreateRequest(
            speaker="Guardio",
            text="Are you okay? Can you get up?",
            source="watch_sos",
        ),
        session=db_session,
    )
    assert prompt_resp["status"] == "ok"

    fall_resp = main_module.device_event(
        main_module.DeviceEventRequest(event="fall"),
        x_device_key="test-device-secret",
        session=db_session,
        router=router,  # type: ignore[arg-type]
    )
    assert fall_resp["escalation"]["status"] == "checking_parent"

    turn_resp = main_module.parent_turn(
        main_module.ParentTurnRequest(
            message="I fell and my hip hurts, I can't get up",
            history=[],
            source="watch_sos",
        ),
        session=db_session,
        router=router,  # type: ignore[arg-type]
    )
    assert "Family Escalated" in turn_resp["tool_badges"]

    status_data = main_module.family_status(session=db_session)
    assert status_data["mode"] == "alert"
    assert status_data["escalation"]["status"] == "waiting_contact"
    assert status_data["escalation"]["current_contact"] == "Rahul"
    assert len(status_data["watch_transcript"]) == 3

    tr_data = main_module.watch_transcript(session=db_session)
    turns = tr_data["turns"]
    assert [t["speaker"] for t in turns] == ["Guardio", "Amma", "Guardio"]
    assert turns[2]["tool_badges"] == ["Family Escalated"]

    # Tablet turns should not clutter the watch transcript
    main_module.parent_turn(
        main_module.ParentTurnRequest(
            message="Haan main theek hoon",
            history=[],
            source="tablet",
        ),
        session=db_session,
        router=router,  # type: ignore[arg-type]
    )
    stored_turns = db_session.exec(select(WatchTurn)).all()
    assert len(stored_turns) == 3
    escalations = db_session.exec(select(Escalation)).all()
    assert len(escalations) == 1


def test_needs_help_and_safety_net_escalation(db_session: Session) -> None:
    """Confirming needs_help or reporting distress without tool call escalates immediately."""
    result = main_module._execute_parent_tool(
        db_session,
        "confirm_wellbeing",
        {"status": "needs_help", "note": "Amma feels dizzy and needs help."},
    )
    assert result["escalated"] is True
    assert result["notified_contact"] == "Rahul"

    # Reset and test deterministic distress safety net when LLM returns no tool_calls
    class SilentToolRouter:
        def parent_chat_turn(
            self, message: str, history: list[dict[str, str]] | None = None
        ) -> dict[str, Any]:
            return {
                "status": "ok",
                "reply": "I am alerting Rahul right now, Amma.",
                "tool_calls": [],
            }

    db_session.exec(main_module.delete(Escalation))
    db_session.commit()

    turn_resp = main_module.parent_turn(
        main_module.ParentTurnRequest(
            message="I fell down and I can't get up",
            history=[],
            source="watch_sos",
        ),
        session=db_session,
        router=SilentToolRouter(),  # type: ignore[arg-type]
    )
    assert "Family Escalated" in turn_resp["tool_badges"]
    status_data = main_module.family_status(session=db_session)
    assert status_data["mode"] == "alert"
    assert status_data["escalation"]["status"] == "waiting_contact"
