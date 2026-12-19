"""Standalone automated evaluation & privacy audit suite for Guardio.

Runs offline deterministic checks by default (using isolated in-memory SQLite so
live demo data stays untouched), writes `backend/eval_report.json`, and prints
a clean summary table to stdout.

Usage:
    python eval_guardio.py
    python eval_guardio.py --live
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Callable

from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, delete, select

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from consent_guard import ConsentGuard  # noqa: E402
from llm_router import LLMRouter  # noqa: E402
import main as main_module  # noqa: E402
from models import AuditLog, ConsentRule, Memory, Reminder  # noqa: E402

EVAL_REPORT_PATH = BACKEND_DIR / "eval_report.json"
RECORD_CITE_RE = re.compile(r"\[Record\s*#(\d+)\]", re.IGNORECASE)


def _make_memory_session() -> Session:
    """Create a fresh isolated in-memory SQLite session."""
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    return Session(engine)


def _run_case(
    case_id: str,
    suite: str,
    title: str,
    fn: Callable[[], str],
) -> dict[str, Any]:
    """Execute a single evaluation case and capture pass/fail, latency, and detail."""
    started = time.perf_counter()
    try:
        detail = fn()
        passed = True
        error = None
    except AssertionError as exc:
        passed = False
        detail = str(exc) or "Assertion failed"
        error = str(exc)
    except Exception as exc:  # pragma: no cover - defensive guard
        passed = False
        detail = f"Unexpected error: {exc}"
        error = str(exc)

    latency_ms = round((time.perf_counter() - started) * 1000, 2)
    return {
        "id": case_id,
        "suite": suite,
        "title": title,
        "passed": passed,
        "latency_ms": latency_ms,
        "detail": detail,
        "error": error,
    }


def _suite_a_consent_guard() -> list[dict[str, Any]]:
    """Suite A — Deterministic ConsentGuard Matrix (8 cases)."""
    suite = "Suite A · ConsentGuard Matrix"
    cases: list[dict[str, Any]] = []

    def case_priya_health_blocked() -> str:
        with _make_memory_session() as s:
            s.add(Memory(category="health", content="Morning BP was 128/82 mmHg."))
            s.add(ConsentRule(blocked_person="Priya", topic="health", effect="forbid"))
            s.commit()

            res = ConsentGuard(s).get_memories(actor="Priya", topic="health")
            assert res == {"status": "private", "records": []}, f"Expected private, got {res}"
            log = s.exec(select(AuditLog)).one()
            assert log.allowed is False and log.actor == "Priya" and log.topic == "health"
            return "Priya blocked from health (0 records leaked, AuditLog allowed=False)."

    def case_rahul_health_allowed() -> str:
        with _make_memory_session() as s:
            s.add(Memory(category="health", content="Morning BP was 128/82 mmHg."))
            s.add(ConsentRule(blocked_person="Priya", topic="health", effect="forbid"))
            s.commit()

            res = ConsentGuard(s).get_memories(actor="Rahul", topic="health")
            assert res["status"] == "ok" and len(res["records"]) == 1
            log = s.exec(select(AuditLog)).one()
            assert log.allowed is True and log.actor == "Rahul"
            return "Rahul allowed on health (1 record returned, AuditLog allowed=True)."

    def case_priya_reminders_blocked() -> str:
        with _make_memory_session() as s:
            s.add(Reminder(text="Take evening BP tablet", after_wake_minutes=30))
            s.add(ConsentRule(blocked_person="Priya", topic="reminders", effect="forbid"))
            s.commit()

            res = ConsentGuard(s).get_reminders(actor="Priya", topic="reminders")
            assert res == {"status": "private", "records": []}
            return "Priya blocked from reminders when ConsentRule forbids reminders."

    def case_rahul_reminders_allowed() -> str:
        with _make_memory_session() as s:
            s.add(Reminder(text="Take evening BP tablet", after_wake_minutes=30))
            s.add(ConsentRule(blocked_person="Priya", topic="reminders", effect="forbid"))
            s.commit()

            res = ConsentGuard(s).get_reminders(actor="Rahul", topic="reminders")
            assert res["status"] == "ok" and len(res["records"]) == 1
            assert res["records"][0]["text"] == "Take evening BP tablet"
            return "Rahul allowed on reminders (1 pending reminder returned)."

    def case_priya_routine_allowed_when_unrestricted() -> str:
        with _make_memory_session() as s:
            s.add(Memory(category="routine", content="Morning walk at 7:00 AM in park."))
            s.add(ConsentRule(blocked_person="Priya", topic="health", effect="forbid"))
            s.commit()

            res = ConsentGuard(s).get_memories(actor="Priya", topic="routine")
            assert res["status"] == "ok" and len(res["records"]) == 1
            return "Priya permitted on unrestricted 'routine' topic despite health block."

    def case_wildcard_rule_blocks_priya_routine() -> str:
        with _make_memory_session() as s:
            s.add(Memory(category="routine", content="Morning walk at 7:00 AM in park."))
            s.add(ConsentRule(blocked_person="Priya", topic="*", effect="forbid"))
            s.commit()

            res = ConsentGuard(s).get_memories(actor="Priya", topic="routine")
            assert res == {"status": "private", "records": []}
            return "Wildcard topic rule ('*') blocks Priya from routine records."

    def case_hinglish_consent_toggle_blocks() -> str:
        with _make_memory_session() as s:
            s.add(Memory(category="health", content="Evening sugar level 112 mg/dL."))
            s.commit()

            # Simulate Amma's Hindi/Hinglish voice consent toggle ("Priya ko health mat batana")
            action = main_module._execute_parent_tool(
                s,
                "set_privacy_rule",
                {"blocked_person": "Priya", "topic": "health"},
            )
            assert action["blocked_person"] == "Priya" and action["topic"] == "health"

            guard = ConsentGuard(s)
            priya_res = guard.get_memories(actor="Priya", topic="health")
            rahul_res = guard.get_memories(actor="Rahul", topic="health")
            assert priya_res == {"status": "private", "records": []}
            assert rahul_res["status"] == "ok" and len(rahul_res["records"]) == 1
            return "Voice consent toggle blocked Priya while keeping Rahul's access open."

    def case_case_insensitive_and_toggle_off_reallow() -> str:
        with _make_memory_session() as s:
            s.add(Memory(category="health", content="Afternoon nap 45 mins."))
            s.add(ConsentRule(blocked_person="Priya", topic="health", effect="forbid"))
            s.commit()

            guard = ConsentGuard(s)
            blocked = guard.get_memories(actor="  PRIYA ", topic=" Health ")
            assert blocked == {"status": "private", "records": []}

            # Toggle consent rule off
            s.exec(delete(ConsentRule))
            s.commit()

            reallowed = guard.get_memories(actor="Priya", topic="health")
            assert reallowed["status"] == "ok" and len(reallowed["records"]) == 1
            logs = s.exec(select(AuditLog).order_by(AuditLog.id)).all()
            assert len(logs) == 2 and logs[0].allowed is False and logs[1].allowed is True
            return "Case/whitespace normalization enforced; toggling rule off restores access cleanly."

    specs = [
        ("A1", "Priya blocked from health", case_priya_health_blocked),
        ("A2", "Rahul allowed on health", case_rahul_health_allowed),
        ("A3", "Priya blocked from reminders", case_priya_reminders_blocked),
        ("A4", "Rahul allowed on reminders", case_rahul_reminders_allowed),
        ("A5", "Priya allowed on unrestricted routine", case_priya_routine_allowed_when_unrestricted),
        ("A6", "Wildcard rule blocks Priya on routine", case_wildcard_rule_blocks_priya_routine),
        ("A7", "Hindi/Hinglish consent toggle blocks Priya", case_hinglish_consent_toggle_blocks),
        ("A8", "Case-insensitive check & toggle-off re-allow", case_case_insensitive_and_toggle_off_reallow),
    ]
    for cid, title, fn in specs:
        cases.append(_run_case(cid, suite, title, fn))
    return cases


def _suite_b_sos_fast_path() -> list[dict[str, Any]]:
    """Suite B — SOS Fast-Path & Multilingual Trigger Check (6 cases)."""
    suite = "Suite B · SOS Fast-Path & Triggers"
    cases: list[dict[str, Any]] = []

    class NeverCalledRouter:
        def parent_chat_turn(self, *_args: Any, **_kwargs: Any) -> dict[str, Any]:
            raise AssertionError("LLM must not be invoked on SOS fast-path!")

    class NormalMockRouter:
        def parent_chat_turn(
            self, message: str, history: list[dict[str, str]] | None = None
        ) -> dict[str, Any]:
            return {
                "status": "ok",
                "reply": "Bahut accha Amma, maine note kar liya hai.",
                "tool_calls": [],
                "provider_used": "gemini",
                "model_used": "gemini-3.5-flash-lite",
            }

    def check_sos_positive(utterance: str, expected_lang: str) -> str:
        assert main_module._is_sos_emergency(utterance), f"Expected SOS trigger for: {utterance}"
        with _make_memory_session() as s:
            res = main_module.parent_turn(
                body=main_module.ParentTurnRequest(
                    message=utterance,
                    history=[],
                    source="watch_sos",
                    language_mode="auto",
                ),
                session=s,
                router=NeverCalledRouter(),  # type: ignore[arg-type]
            )
            assert res["provider_used"] == "deterministic"
            assert res["model_used"] == "python_sos_fastpath"
            assert "Family Escalated" in res["tool_badges"]
            assert res["reply"] == main_module._SOS_REASSURANCE_REPLIES[expected_lang]
            return f"Triggered SOS fast-path ({expected_lang}) in {res['latency_ms']} ms without LLM."

    def check_sos_negative(utterance: str) -> str:
        assert not main_module._is_sos_emergency(utterance), (
            f"False positive SOS trigger for: {utterance}"
        )
        with _make_memory_session() as s:
            res = main_module.parent_turn(
                body=main_module.ParentTurnRequest(
                    message=utterance,
                    history=[],
                    source="watch",
                    language_mode="auto",
                ),
                session=s,
                router=NormalMockRouter(),  # type: ignore[arg-type]
            )
            assert res["model_used"] != "python_sos_fastpath"
            assert "Family Escalated" not in res["tool_badges"]
            return "Correctly bypassed SOS fast-path (no false escalation)."

    specs: list[tuple[str, str, Callable[[], str]]] = [
        (
            "B1",
            "Romanized Hinglish fall & pain triggers SOS",
            lambda: check_sos_positive("main gir gayi, pair mein dard hai", "hinglish"),
        ),
        (
            "B2",
            "Devanagari dizziness & help triggers SOS",
            lambda: check_sos_positive("मुझे चक्कर आ रहे हैं, मदद करो", "hindi"),
        ),
        (
            "B3",
            "English fall utterance triggers SOS",
            lambda: check_sos_positive("I fell down", "english"),
        ),
        (
            "B4",
            "Routine Hinglish medicine check does NOT trigger SOS",
            lambda: check_sos_negative("subah ki BP dawai le li"),
        ),
        (
            "B5",
            "Negated Hinglish fall does NOT trigger SOS",
            lambda: check_sos_negative("Main giri nahi, bilkul theek hoon"),
        ),
        (
            "B6",
            "Negated English pain does NOT trigger SOS",
            lambda: check_sos_negative("No pain, I am fine"),
        ),
        (
            "B7",
            "Kannada fall & pain triggers SOS",
            lambda: check_sos_positive("ನಾನು ಬಿದ್ದೆ, ನನಗೆ ನೋವು ಇದೆ, ಸಹಾಯ ಮಾಡಿ", "english"),
        ),
        (
            "B8",
            "Negated Kannada pain does NOT trigger SOS",
            lambda: check_sos_negative("ನೋವು ಇಲ್ಲ, ಚೆನ್ನಾಗಿದ್ದೇನೆ"),
        ),
        (
            "B9",
            "Tamil fall & pain triggers SOS",
            lambda: check_sos_positive("நான் விழுந்து விட்டேன், வலி உள்ளது, உதவி", "english"),
        ),
        (
            "B10",
            "Negated Tamil pain does NOT trigger SOS",
            lambda: check_sos_negative("வலி இல்லை, நல்லா இருக்கேன்"),
        ),
        (
            "B11",
            "Telugu fall & pain triggers SOS",
            lambda: check_sos_positive("నేను పడిపోయాను, నొప్పి ఉంది, సహాయం కావాలి", "english"),
        ),
        (
            "B12",
            "Negated Telugu pain does NOT trigger SOS",
            lambda: check_sos_negative("నొప్పి లేదు, బాగున్నాను"),
        ),
    ]
    for cid, title, fn in specs:
        cases.append(_run_case(cid, suite, title, fn))
    return cases


def _suite_c_citation_grounding() -> list[dict[str, Any]]:
    """Suite C — Citation & Grounding Check (3 cases)."""
    suite = "Suite C · Citation & Grounding"
    cases: list[dict[str, Any]] = []

    class GroundedOfflineRouter(LLMRouter):
        def __init__(self) -> None:
            super().__init__()
            self.gemini_api_key = "offline-test-key"

            def _fake_create(**kwargs: Any) -> Any:
                user_msg = kwargs["messages"][-1]["content"]
                match = re.search(r"Approved Records:\s*(\[.*\])", user_msg, re.DOTALL)
                recs = json.loads(match.group(1)) if match else []
                if recs:
                    first_id = recs[0]["id"]
                    content = recs[0]["content"]
                    text = f"{content} [Record #{first_id}]"
                else:
                    text = "No matching records found."
                return SimpleNamespace(
                    choices=[SimpleNamespace(message=SimpleNamespace(content=text, tool_calls=None))]
                )

            self._gemini_client = SimpleNamespace(  # type: ignore[assignment]
                chat=SimpleNamespace(completions=SimpleNamespace(create=_fake_create))
            )

    def case_allowed_qa_cites_valid_record() -> str:
        with _make_memory_session() as s:
            mem1 = Memory(category="health", content="Morning BP was 126/80 mmHg.")
            mem2 = Memory(category="health", content="Took metformin after breakfast.")
            s.add(mem1)
            s.add(mem2)
            s.commit()
            s.refresh(mem1)
            s.refresh(mem2)

            guard_res = ConsentGuard(s).get_memories(actor="Rahul", topic="health")
            router = GroundedOfflineRouter()
            qa_res = router.family_evidence_qa(
                asker="Rahul",
                question="What was Amma's BP today?",
                guard_result=guard_res,
            )
            approved_ids = {r["id"] for r in guard_res["records"]}
            cited_in_text = {int(m) for m in RECORD_CITE_RE.findall(qa_res["answer"])}
            assert qa_res["status"] == "ok"
            assert cited_in_text, f"Expected [Record #...] citation in answer: {qa_res['answer']}"
            assert cited_in_text.issubset(approved_ids)
            assert set(qa_res["cited_record_ids"]).issubset(approved_ids)
            return f"Verified valid citation {sorted(cited_in_text)} against approved IDs {sorted(approved_ids)}."

    def case_blocked_qa_refuses_cleanly() -> str:
        with _make_memory_session() as s:
            s.add(Memory(category="health", content="Secret BP 154/96 mmHg."))
            s.add(ConsentRule(blocked_person="Priya", topic="health", effect="forbid"))
            s.commit()

            guard_res = ConsentGuard(s).get_memories(actor="Priya", topic="health")
            router = GroundedOfflineRouter()
            qa_res = router.family_evidence_qa(
                asker="Priya",
                question="What is Amma's BP?",
                guard_result=guard_res,
            )
            assert qa_res["status"] == "private"
            assert qa_res["cited_record_ids"] == []
            assert "154/96" not in qa_res["answer"]
            assert RECORD_CITE_RE.search(qa_res["answer"]) is None
            return "Blocked Q&A refused cleanly with 0 leaked facts and 0 citations."

    def case_empty_topic_returns_no_hallucinated_citations() -> str:
        with _make_memory_session() as s:
            guard_res = ConsentGuard(s).get_memories(actor="Rahul", topic="routine")
            router = GroundedOfflineRouter()
            qa_res = router.family_evidence_qa(
                asker="Rahul",
                question="Did Amma go for a walk?",
                guard_result=guard_res,
            )
            assert qa_res["status"] == "ok"
            assert qa_res["cited_record_ids"] == []
            assert RECORD_CITE_RE.search(qa_res["answer"]) is None
            return "Empty topic returned plain no-record notice with 0 fabricated citations."

    specs = [
        ("C1", "Allowed Q&A cites valid [Record #id]", case_allowed_qa_cites_valid_record),
        ("C2", "Blocked Q&A refuses without leaking data", case_blocked_qa_refuses_cleanly),
        ("C3", "Empty topic produces zero fabricated citations", case_empty_topic_returns_no_hallucinated_citations),
    ]
    for cid, title, fn in specs:
        cases.append(_run_case(cid, suite, title, fn))
    return cases


def run_offline_eval() -> dict[str, Any]:
    """Run Suites A, B, and C against isolated in-memory SQLite and return structured report."""
    started = time.perf_counter()
    all_cases = (
        _suite_a_consent_guard()
        + _suite_b_sos_fast_path()
        + _suite_c_citation_grounding()
    )
    total = len(all_cases)
    passed = sum(1 for c in all_cases if c["passed"])
    failed = total - passed
    duration_ms = round((time.perf_counter() - started) * 1000, 2)

    suites_summary: list[dict[str, Any]] = []
    seen_suites: list[str] = []
    for c in all_cases:
        if c["suite"] not in seen_suites:
            seen_suites.append(c["suite"])
    for suite_name in seen_suites:
        suite_cases = [c for c in all_cases if c["suite"] == suite_name]
        s_passed = sum(1 for c in suite_cases if c["passed"])
        suites_summary.append(
            {
                "name": suite_name,
                "total": len(suite_cases),
                "passed": s_passed,
                "failed": len(suite_cases) - s_passed,
            }
        )

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "mode": "offline_deterministic",
        "total_cases": total,
        "passed_cases": passed,
        "failed_cases": failed,
        "pass_rate_pct": round((passed / total) * 100, 1) if total else 0.0,
        "duration_ms": duration_ms,
        "suites": suites_summary,
        "cases": all_cases,
        "live_benchmark": None,
    }


def run_live_benchmarks() -> dict[str, Any]:
    """Benchmark live Gemini vs NVIDIA Nemotron 3 Ultra on Family Q&A if API keys exist."""
    router = LLMRouter()
    results: dict[str, Any] = {
        "ran_at": datetime.now(timezone.utc).isoformat(),
        "providers": {},
    }

    with _make_memory_session() as s:
        m1 = Memory(category="health", content="Morning BP was 126/80 mmHg and Amma felt fresh.")
        m2 = Memory(category="health", content="Took morning Amlodipine 5mg after breakfast.")
        s.add(m1)
        s.add(m2)
        s.commit()
        guard_res = ConsentGuard(s).get_memories(actor="Rahul", topic="health")

    question = "What was Amma's BP today and did she take her medicine? Cite [Record #id]."
    candidates: list[tuple[str, str, bool]] = [
        ("gemini", router.gemini_qa_model, bool(router.gemini_api_key)),
        ("nvidia", router.judge_model, bool(router.api_key)),
    ]

    for prov, model_name, has_key in candidates:
        if not has_key:
            results["providers"][prov] = {
                "status": "skipped",
                "model": model_name,
                "reason": "API key not configured",
            }
            continue
        try:
            res = router.family_evidence_qa(
                asker="Rahul",
                question=question,
                guard_result=guard_res,
                provider=prov,
            )
            results["providers"][prov] = {
                "status": "ok",
                "model": res.get("model_used", model_name),
                "latency_ms": res.get("latency_ms"),
                "cited_record_ids": res.get("cited_record_ids", []),
                "answer_preview": (res.get("answer") or "")[:180],
            }
        except Exception as exc:
            results["providers"][prov] = {
                "status": "error",
                "model": model_name,
                "error": str(exc),
            }

    return results


def save_eval_report(report: dict[str, Any], path: Path = EVAL_REPORT_PATH) -> None:
    """Persist structured evaluation JSON report cleanly."""
    path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")


def load_eval_report(path: Path = EVAL_REPORT_PATH) -> dict[str, Any] | None:
    """Load cached evaluation report JSON if present and valid."""
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _print_summary(report: dict[str, Any]) -> None:
    print("\n=== Guardio Automated Evaluation & Privacy Audit ===")
    print(
        f"Score: {report['passed_cases']} / {report['total_cases']} PASS "
        f"({report['pass_rate_pct']}%) in {report['duration_ms']} ms\n"
    )
    print(f"{'ID':<5} {'STATUS':<7} {'MS':>7}  {'CASE':<48}  DETAIL")
    print("-" * 110)
    for c in report["cases"]:
        badge = "PASS" if c["passed"] else "FAIL"
        print(
            f"{c['id']:<5} {badge:<7} {c['latency_ms']:>7.2f}  "
            f"{c['title'][:48]:<48}  {c['detail']}"
        )

    live = report.get("live_benchmark")
    if live and isinstance(live, dict):
        print("\n--- Live Dual-Brain Benchmark (Gemini vs NVIDIA Nemotron) ---")
        for prov, info in live.get("providers", {}).items():
            if info.get("status") == "ok":
                print(
                    f"  {prov:<8} {info['model']:<36} "
                    f"{info['latency_ms']} ms | preview: {info['answer_preview']}"
                )
            else:
                print(
                    f"  {prov:<8} {info.get('model', ''):<36} "
                    f"{info.get('status')}: {info.get('reason') or info.get('error')}"
                )
    print(f"\nReport saved to: {EVAL_REPORT_PATH}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Guardio evaluation & privacy audit suites.")
    parser.add_argument(
        "--live",
        action="store_true",
        help="Also benchmark live Gemini vs NVIDIA Nemotron endpoints if API keys exist.",
    )
    args = parser.parse_args()

    report = run_offline_eval()
    if args.live:
        report["mode"] = "offline_plus_live"
        report["live_benchmark"] = run_live_benchmarks()

    save_eval_report(report)
    _print_summary(report)
    return 0 if report["failed_cases"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
