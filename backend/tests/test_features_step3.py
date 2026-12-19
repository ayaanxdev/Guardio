"""Offline tests for Step 3 v1.0 features."""

import sys
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest
from fastapi import HTTPException
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import consent_guard as consent_guard_module
import llm_router as llm_router_module
import main as main_module
import notifications as notifications_module
import scheduler as scheduler_module
from models import AuditLog, ConsentRule, Escalation, Memory, init_db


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


def _make_demo_router() -> llm_router_module.LLMRouter:
    router = llm_router_module.LLMRouter()
    router.gemini_api_key = ""
    router.api_key = ""
    return router


def test_zero_key_demo_mode_end_to_end(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DEMO_MODE", "true")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("NVIDIA_API_KEY", raising=False)

    router = _make_demo_router()
    assert router.is_offline_demo_active() is True

    health = main_module.health_check(router=router)
    assert health["demo_mode"] is True
    assert health["offline_demo_active"] is True

    with _make_memory_session() as session:
        # 1. Privacy rule intent
        priv_res = main_module.parent_turn(
            body=main_module.ParentTurnRequest(
                message="Priya ko meri health ke baare mein mat batana",
                source="tablet",
            ),
            session=session,
            router=router,
        )
        assert priv_res["provider_used"] == "demo"
        assert priv_res["model_used"] == "offline_demo_responder"
        assert any(a["tool"] == "set_privacy_rule" for a in priv_res["actions"])

        # 2. Reminder intent
        rem_res = main_module.parent_turn(
            body=main_module.ParentTurnRequest(
                message="Subah 8 baje BP tablet remind kar dena",
                source="tablet",
            ),
            session=session,
            router=router,
        )
        assert rem_res["provider_used"] == "demo"
        assert any(a["tool"] == "create_reminder" for a in rem_res["actions"])

        # 3. Health note intent
        note_res = main_module.parent_turn(
            body=main_module.ParentTurnRequest(
                message="Aaj thodi thakaan lag rahi hai",
                source="tablet",
            ),
            session=session,
            router=router,
        )
        assert any(a["tool"] == "log_health_note" for a in note_res["actions"])

        # 4. Wellbeing okay intent
        ok_res = main_module.parent_turn(
            body=main_module.ParentTurnRequest(
                message="Main bilkul theek hoon",
                source="tablet",
            ),
            session=session,
            router=router,
        )
        assert any(a["tool"] == "confirm_wellbeing" for a in ok_res["actions"])

        # 5. Family Q&A: Rahul allowed with verified [Record #id] citations; Priya blocked
        rahul_qa = main_module.family_ask(
            body=main_module.FamilyAskRequest(
                asker="Rahul",
                topic="health",
                question="How is Amma today?",
            ),
            session=session,
            router=router,
        )
        assert rahul_qa["status"] == "ok"
        assert rahul_qa["provider_used"] == "demo"
        assert rahul_qa["model_used"] == "offline_demo_responder"
        assert len(rahul_qa["cited_record_ids"]) >= 1
        assert f"[Record #{rahul_qa['cited_record_ids'][0]}]" in rahul_qa["answer"]

        priya_qa = main_module.family_ask(
            body=main_module.FamilyAskRequest(
                asker="Priya",
                topic="health",
                question="How is Amma today?",
            ),
            session=session,
            router=router,
        )
        assert priya_qa["status"] == "private"
        assert priya_qa["cited_record_ids"] == []
        assert "thakaan" not in priya_qa["answer"].lower()

        # 6. Medicine scan demo output + dosage extraction
        class FakeImageUpload:
            content_type = "image/jpeg"

            async def read(self) -> bytes:
                return b"\xff\xd8\xff\xe0DEMO"

        scan_res = _run_coro_sync(
            main_module.parent_medicine_scan(
                file=FakeImageUpload(),  # type: ignore[arg-type]
                question="Yeh kya hai?",
                log_note=False,
                session=session,
                router=router,
            )
        )
        assert scan_res["provider_used"] == "demo"
        assert scan_res["model_used"] == "offline_demo_responder"
        assert "Amlodipine" in scan_res["answer"]
        assert scan_res["detected_dosages"] == ["5 mg", "500 mg"]
        assert scan_res["medical_disclaimer"] == main_module._VISION_DISCLAIMER

        # 7. Incident judge demo output
        judged = router.judge_incident("fall", [])
        assert judged["status"] == "ok"
        assert judged["severity"] == "high"
        assert judged["check_in_prompt"]
        assert "Demo Mode" in judged["family_summary"]

        # 8. Transcribe audio refuses rather than fabricating a transcript
        with pytest.raises(llm_router_module.LLMUnavailableError) as stt_exc:
            router.transcribe_audio("UklGRg==", language_mode="auto")
        assert "GEMINI_API_KEY" in str(stt_exc.value)


def test_consent_guard_v2_expiry_migration_and_revoke() -> None:
    # Verify legacy table without expires_at migrates cleanly
    legacy_engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    with legacy_engine.begin() as conn:
        conn.exec_driver_sql(
            "CREATE TABLE consentrule ("
            "id INTEGER PRIMARY KEY, "
            "blocked_person VARCHAR NOT NULL, "
            "topic VARCHAR NOT NULL, "
            "effect VARCHAR NOT NULL, "
            "created_at TIMESTAMP NOT NULL)"
        )
    init_db(legacy_engine)
    with legacy_engine.begin() as conn:
        cols = {
            row[1]
            for row in conn.exec_driver_sql("PRAGMA table_info(consentrule)").fetchall()
        }
    assert "expires_at" in cols

    with Session(legacy_engine) as session:
        session.add(Memory(category="health", content="BP 122/80 mmHg"))
        # Aware UTC expired rule via ORM
        expired_aware = datetime.now(timezone.utc) - timedelta(minutes=5)
        expired_rule = ConsentRule(
            blocked_person="Priya",
            topic="health",
            effect="forbid",
            expires_at=expired_aware,
        )
        session.add(expired_rule)
        session.commit()

    # Also verify a naive timestamp written directly in SQLite is safely normalized
    expired_naive_str = (
        datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(minutes=10)
    ).strftime("%Y-%m-%d %H:%M:%S.%f")
    created_naive_str = datetime.now(timezone.utc).replace(tzinfo=None).strftime(
        "%Y-%m-%d %H:%M:%S.%f"
    )
    with legacy_engine.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO consentrule (blocked_person, topic, effect, created_at, expires_at) "
            "VALUES (?, ?, ?, ?, ?)",
            ("Priya", "health", "forbid", created_naive_str, expired_naive_str),
        )

    with Session(legacy_engine) as session:
        guard = consent_guard_module.ConsentGuard(session)
        assert guard.is_allowed("Priya", "health") is True
        assert guard.get_memories("Priya", "health")["status"] == "ok"

        # Active future rule blocks access and appears with expires_at in parent_state
        future_exp = datetime.now(timezone.utc) + timedelta(hours=2)
        active_rule = ConsentRule(
            blocked_person="Priya",
            topic="health",
            effect="forbid",
            expires_at=future_exp,
        )
        session.add(active_rule)
        session.commit()
        session.refresh(active_rule)
        assert active_rule.id is not None

        assert guard.is_allowed("Priya", "health") is False
        state = main_module.parent_state(session=session)
        serialized = next(r for r in state["privacy_rules"] if r["id"] == active_rule.id)
        assert serialized["expires_at"] is not None

        # Revoke via DELETE endpoint
        deleted = main_module.delete_privacy_rule(rule_id=active_rule.id, session=session)
        assert deleted == {"status": "deleted", "rule_id": active_rule.id}
        assert guard.is_allowed("Priya", "health") is True

        revoke_logs = session.exec(
            select(AuditLog).where(AuditLog.action == "revoke_privacy_rule")
        ).all()
        assert len(revoke_logs) == 1
        assert revoke_logs[0].actor == "Amma"
        assert revoke_logs[0].allowed is True
        assert revoke_logs[0].topic == "health"

        # Deleting a non-existent rule -> 404
        with pytest.raises(HTTPException) as not_found:
            main_module.delete_privacy_rule(rule_id=99999, session=session)
        assert not_found.value.status_code == 404


@pytest.mark.parametrize(
    "utterance,expected",
    [
        # Kannada native & Romanized
        ("ನಾನು ಬಿದ್ದೆ, ಸಹಾಯ ಮಾಡಿ", True),
        ("nanage tale suttu bartide, novu", True),
        ("elalu aguttilla, bidde", True),
        ("ನೋವು ಇಲ್ಲ, ಚೆನ್ನಾಗಿದ್ದೇನೆ", False),
        ("novu illa, chennagiddene", False),
        ("biddilla, I am good", False),
        # Tamil native & Romanized
        ("நான் விழுந்து விட்டேன், உதவி", True),
        ("vizhundhen, vali romba iruku", True),
        ("ezhundhirukka mudiyala, udhavi", True),
        ("வலி இல்லை, நல்லா இருக்கேன்", False),
        ("vali illai, nalla irukken", False),
        # Telugu native & Romanized
        ("నేను పడిపోయాను, సహాయం కావాలి", True),
        ("padipoyanu, noppi, tala tirugutundi", True),
        ("levalekapotunnanu, sahayam", True),
        ("నొప్పి లేదు, బాగున్నాను", False),
        ("noppi ledu, bagunnanu", False),
    ],
)
def test_south_indian_sos_fast_path(utterance: str, expected: bool) -> None:
    assert main_module._is_sos_emergency(utterance) is expected


def test_telegram_notification_noop_and_payload(monkeypatch: pytest.MonkeyPatch) -> None:
    esc = Escalation(
        incident_type="fall",
        status="waiting_contact",
        severity="high",
        family_summary="Amma reported a fall on watch.",
    )

    monkeypatch.delenv("TELEGRAM_BOT_TOKEN", raising=False)
    monkeypatch.delenv("TELEGRAM_CHAT_ID", raising=False)
    assert notifications_module.notify_telegram_caregivers(esc, "Rahul") is False

    captured: dict[str, Any] = {}
    done = threading.Event()

    def fake_post(url: str, json: dict[str, Any], timeout: float) -> Any:
        captured["url"] = url
        captured["json"] = json
        captured["timeout"] = timeout
        done.set()
        return object()

    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "bot-token-123")
    monkeypatch.setenv("TELEGRAM_CHAT_ID", "chat-456")
    monkeypatch.setattr(notifications_module.httpx, "post", fake_post)

    assert notifications_module.notify_telegram_caregivers(esc, "Rahul") is True
    assert done.wait(timeout=2.0)
    assert captured["url"] == "https://api.telegram.org/botbot-token-123/sendMessage"
    assert captured["timeout"] == 5.0
    assert captured["json"]["chat_id"] == "chat-456"
    body = captured["json"]["text"]
    assert "Rahul" in body
    assert "fall" in body
    assert "high" in body
    assert "Amma reported a fall on watch." in body
    assert "Emergency: 112" in body

    # Verify scheduler transitions trigger notify_telegram_caregivers
    calls: list[str] = []
    monkeypatch.setattr(
        scheduler_module,
        "notify_telegram_caregivers",
        lambda _esc, target: (calls.append(target), True)[1],
    )
    with _make_memory_session() as session:
        due = datetime.now(timezone.utc) - timedelta(seconds=10)
        e = Escalation(
            incident_type="sos",
            status="checking_parent",
            current_contact_index=0,
            next_timeout_at=due,
            severity="high",
            family_summary="Check-in expired.",
        )
        session.add(e)
        session.commit()
        scheduler_module.advance_escalations(session)
        assert calls == ["Rahul"]

        session.refresh(e)
        assert e.id is not None
        scheduler_module.respond_to_escalation(session, e.id, "Rahul", "decline")
        assert calls == ["Rahul", "Priya"]


def test_extract_dosages_and_medicine_scan_metadata() -> None:
    sample = (
        "Take Amlodipine 5mg morning, Levothyroxine 0.5 mg, "
        "Syrup 500mg/5ml, Vitamin D 1000iu, Powder 10g, and 5 mg again. "
        "BP was 126/80 mmHg."
    )
    assert main_module._extract_dosages(sample) == [
        "5 mg",
        "0.5 mg",
        "500 mg/5 ml",
        "1000 IU",
        "10 g",
    ]
    assert main_module._extract_dosages("No dosage mentioned, BP 120/80 mmHg.") == []
