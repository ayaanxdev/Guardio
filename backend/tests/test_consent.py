"""Tests for deterministic ConsentGuard privacy enforcement and audit logging."""

import sys
from pathlib import Path

import pytest
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from consent_guard import ConsentGuard
from models import AuditLog, ConsentRule, Memory, Reminder


@pytest.fixture()
def session():
    """Provide an isolated in-memory SQLite session for each test."""
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    with Session(engine) as db_session:
        yield db_session


def test_forbid_priya_allows_rahul_and_logs_audit(session: Session) -> None:
    """Priya is blocked from health records while Rahul is allowed, with both audited."""
    session.add(
        Memory(category="health", content="Morning BP was 128/82 mmHg.")
    )
    session.add(
        Memory(category="health", content="Took metformin after breakfast.")
    )
    session.add(
        Memory(category="general", content="Enjoys evening chai at 5 PM.")
    )
    session.add(
        ConsentRule(blocked_person="Priya", topic="health", effect="forbid")
    )
    session.commit()

    guard = ConsentGuard(session)

    priya_result = guard.get_memories(actor="Priya", topic="health")
    assert priya_result == {"status": "private", "records": []}

    rahul_result = guard.get_memories(actor="Rahul", topic="health")
    assert rahul_result["status"] == "ok"
    assert len(rahul_result["records"]) == 2
    assert {r["content"] for r in rahul_result["records"]} == {
        "Morning BP was 128/82 mmHg.",
        "Took metformin after breakfast.",
    }

    logs = session.exec(select(AuditLog).order_by(AuditLog.id)).all()
    assert len(logs) == 2

    priya_log, rahul_log = logs
    assert priya_log.actor == "Priya"
    assert priya_log.topic == "health"
    assert priya_log.allowed is False
    assert "ConsentRule" in priya_log.reason

    assert rahul_log.actor == "Rahul"
    assert rahul_log.topic == "health"
    assert rahul_log.allowed is True


def test_case_insensitive_consent_and_reminder_blocking(session: Session) -> None:
    """Consent matching is case-insensitive and also blocks reminders when restricted."""
    session.add(
        Reminder(text="Take evening BP tablet", after_wake_minutes=30, status="pending")
    )
    session.add(
        ConsentRule(blocked_person="Priya", topic="reminders", effect="forbid")
    )
    session.commit()

    guard = ConsentGuard(session)

    blocked = guard.get_reminders(actor="  priya ", topic="REMINDERS")
    assert blocked == {"status": "private", "records": []}

    allowed = guard.get_reminders(actor="Rahul", topic="reminders")
    assert allowed["status"] == "ok"
    assert len(allowed["records"]) == 1
    assert allowed["records"][0]["text"] == "Take evening BP tablet"
