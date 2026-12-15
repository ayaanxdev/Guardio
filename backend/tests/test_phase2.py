"""Fast offline pytest suite for Guardio Phase 2 endpoints and state machine."""

import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main as main_module
from models import AuditLog, ConsentRule, Memory, get_session


class FakeLLMRouter:
    """Deterministic offline stand-in for NVIDIA Nemotron calls."""

    def __init__(self) -> None:
        self.family_qa_calls: list[dict[str, Any]] = []

    def parent_chat_turn(
        self, message: str, history: list[dict[str, str]] | None = None
    ) -> dict[str, Any]:
        return {
            "status": "ok",
            "reply": "Ji Amma, main aapke saath hoon.",
            "tool_calls": [],
        }

    def family_evidence_qa(
        self, asker: str, question: str, guard_result: dict[str, Any]
    ) -> dict[str, Any]:
        self.family_qa_calls.append(
            {"asker": asker, "question": question, "guard_result": guard_result}
        )
        if guard_result.get("status") == "private":
            return {
                "status": "private",
                "answer": f"Sorry {asker}, this topic is kept private.",
                "cited_record_ids": [],
            }
        records = guard_result.get("records", [])
        return {
            "status": "ok",
            "answer": f"Based on records: {records[0]['content']}" if records else "No records.",
            "cited_record_ids": [r["id"] for r in records if r.get("id") is not None],
        }

    def judge_incident(
        self, incident_type: str, recent_memories: list[dict[str, Any]]
    ) -> dict[str, Any]:
        return {
            "status": "ok",
            "severity": "high" if incident_type == "fall" else "medium",
            "check_in_prompt": "Amma, aap gir toh nahi gayi? Kya aap theek hain?",
            "family_summary": f"Watch reported {incident_type}; checking in with Amma.",
        }

    def scan_medicine_strip(
        self, image_base64: str, mime_type: str, question: str | None = None
    ) -> dict[str, Any]:
        return {
            "status": "ok",
            "answer": "Yeh BP ki dawai lagti hai. Kripya doctor se dosage confirm karein.",
        }


@pytest.fixture()
def test_env(monkeypatch: pytest.MonkeyPatch):
    """Provide FastAPI TestClient wired to an in-memory SQLite DB and FakeLLMRouter."""
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    fake_router = FakeLLMRouter()

    monkeypatch.setenv("DEVICE_API_KEY", "test-device-secret")
    monkeypatch.setattr(main_module, "init_db", lambda: None)

    class _NoopScheduler:
        running = False

        def start(self) -> None:
            pass

        def shutdown(self, wait: bool = False) -> None:
            pass

    monkeypatch.setattr(main_module, "create_scheduler", lambda: _NoopScheduler())

    def override_session():
        with Session(engine) as session:
            yield session

    main_module.app.dependency_overrides[get_session] = override_session
    main_module.app.dependency_overrides[main_module.get_llm_router] = lambda: fake_router

    try:
        with TestClient(main_module.app) as client:
            yield client, engine, fake_router
    finally:
        main_module.app.dependency_overrides.clear()


def test_device_event_auth_and_escalation_lifecycle(test_env) -> None:
    """Verify X-Device-Key auth, fall check-in, fast-forward, decline, and accept."""
    client, _engine, _fake_router = test_env

    bad_resp = client.post(
        "/api/device/event",
        headers={"X-Device-Key": "wrong-key"},
        json={"event": "fall"},
    )
    assert bad_resp.status_code == 401

    fall_resp = client.post(
        "/api/device/event",
        headers={"X-Device-Key": "test-device-secret"},
        json={"event": "fall"},
    )
    assert fall_resp.status_code == 200
    esc = fall_resp.json()["escalation"]
    esc_id = esc["id"]
    assert esc["status"] == "checking_parent"
    assert esc["check_in_prompt"]

    ff_resp = client.post("/api/demo/fast-forward")
    assert ff_resp.status_code == 200
    advanced = ff_resp.json()["escalations"]
    assert len(advanced) == 1
    assert advanced[0]["status"] == "waiting_contact"
    assert advanced[0]["current_contact"] == "Rahul"

    decline_resp = client.post(
        f"/api/escalations/{esc_id}/respond",
        json={"responder": "Rahul", "action": "decline"},
    )
    assert decline_resp.status_code == 200
    declined_esc = decline_resp.json()["escalation"]
    assert declined_esc["status"] == "waiting_contact"
    assert declined_esc["current_contact"] == "Priya"

    accept_resp = client.post(
        f"/api/escalations/{esc_id}/respond",
        json={"responder": "Priya", "action": "accept"},
    )
    assert accept_resp.status_code == 200
    resolved_esc = accept_resp.json()["escalation"]
    assert resolved_esc["status"] == "resolved"
    assert resolved_esc["responder"] == "Priya"

    family_resp = client.get("/api/family/status")
    assert family_resp.status_code == 200
    assert family_resp.json()["mode"] == "quiet"


def test_family_ask_blocks_priya_without_leaking_records(test_env) -> None:
    """ConsentGuard blocks Priya on health, logs AuditLog, and passes zero records to LLM."""
    client, engine, fake_router = test_env

    with Session(engine) as session:
        session.add(Memory(category="health", content="BP was 138/88 mmHg."))
        session.add(ConsentRule(blocked_person="Priya", topic="health", effect="forbid"))
        session.commit()

    resp = client.post(
        "/api/family/ask",
        json={
            "asker": "Priya",
            "topic": "health",
            "question": "How is Amma's BP today?",
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "private"
    assert data["cited_record_ids"] == []
    assert "138/88" not in data["answer"]

    assert len(fake_router.family_qa_calls) == 1
    assert fake_router.family_qa_calls[0]["guard_result"] == {
        "status": "private",
        "records": [],
    }

    with Session(engine) as session:
        logs = session.exec(select(AuditLog)).all()
        assert len(logs) == 1
        assert logs[0].actor == "Priya"
        assert logs[0].topic == "health"
        assert logs[0].allowed is False
