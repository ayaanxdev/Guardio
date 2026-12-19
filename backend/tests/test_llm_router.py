"""Mocked unit tests for tiered Gemini + NVIDIA routing in LLMRouter."""

import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import llm_router as llm_router_module
import main as main_module
from models import Memory


class FakeCompletions:
    def __init__(self, handler) -> None:
        self._handler = handler

    def create(self, **kwargs: Any) -> Any:
        return self._handler(**kwargs)


class FakeOpenAIClient:
    def __init__(self, handler) -> None:
        self.chat = SimpleNamespace(completions=FakeCompletions(handler))


def _make_response(content: str) -> Any:
    return SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content=content, tool_calls=None))]
    )


def test_parent_turn_uses_gemini_primary_and_falls_back_to_nvidia(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-key")
    monkeypatch.setenv("NVIDIA_API_KEY", "test-nvidia-key")
    monkeypatch.delenv("GEMINI_FAST_MODEL", raising=False)

    gemini_calls: list[dict[str, Any]] = []
    nvidia_calls: list[dict[str, Any]] = []

    router = llm_router_module.LLMRouter()
    router.gemini_api_key = "test-gemini-key"
    router.api_key = "test-nvidia-key"

    def gemini_ok(**kwargs: Any) -> Any:
        gemini_calls.append(kwargs)
        return _make_response("जी अम्मा, मैंने note कर लिया है।")

    def nvidia_ok(**kwargs: Any) -> Any:
        nvidia_calls.append(kwargs)
        return _make_response("जी अम्मा, NVIDIA fallback से note कर लिया है।")

    router._gemini_client = FakeOpenAIClient(gemini_ok)  # type: ignore[assignment]
    router._client = FakeOpenAIClient(nvidia_ok)  # type: ignore[assignment]

    res = router.parent_chat_turn("Kal subah walk yaad dila dena", language_mode="hinglish")
    assert res["provider_used"] == "gemini"
    assert res["model_used"] == "gemini-3.5-flash-lite"
    assert isinstance(res["latency_ms"], float)
    assert len(gemini_calls) == 1
    assert gemini_calls[0]["max_tokens"] == 110
    assert gemini_calls[0]["reasoning_effort"] == "minimal"
    assert "extra_body" not in gemini_calls[0]
    assert len(nvidia_calls) == 0

    # Simulate Gemini outage -> automatic fallback to NVIDIA
    def gemini_fail(**_kwargs: Any) -> Any:
        raise llm_router_module.LLMUnavailableError("Gemini 503 overloaded")

    router._gemini_client = FakeOpenAIClient(gemini_fail)  # type: ignore[assignment]
    fallback_res = router.parent_chat_turn("Paani peena yaad dila dena", language_mode="hinglish")
    assert fallback_res["provider_used"] == "nvidia"
    assert fallback_res["model_used"] == "nvidia/nemotron-3.5-lightning-30b-a3b"
    assert len(nvidia_calls) == 1
    assert nvidia_calls[0]["max_tokens"] == 110
    assert nvidia_calls[0]["extra_body"] == {
        "chat_template_kwargs": {"enable_thinking": False}
    }


def test_missing_gemini_key_routes_directly_to_nvidia(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.setenv("NVIDIA_API_KEY", "test-nvidia-key")

    nvidia_calls: list[dict[str, Any]] = []
    router = llm_router_module.LLMRouter()
    router.gemini_api_key = ""
    router.api_key = "test-nvidia-key"
    router._client = FakeOpenAIClient(  # type: ignore[assignment]
        lambda **kw: (nvidia_calls.append(kw), _make_response("Yes Amma, noted."))[1]
    )

    res = router.parent_chat_turn("Remind me at 5 PM", language_mode="auto")
    assert res["provider_used"] == "nvidia"
    assert res["model_used"] == "nvidia/nemotron-3.5-lightning-30b-a3b"
    assert len(nvidia_calls) == 1


def test_vision_uses_gemini_fast_model_and_falls_back_to_nvidia(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(llm_router_module, "load_dotenv", lambda **_kw: False)
    monkeypatch.delenv("GEMINI_VISION_MODEL", raising=False)
    monkeypatch.delenv("GEMINI_FAST_MODEL", raising=False)
    gemini_calls: list[dict[str, Any]] = []
    nvidia_calls: list[dict[str, Any]] = []

    router = llm_router_module.LLMRouter()
    router.gemini_api_key = "test-gemini-key"
    router.api_key = "test-nvidia-key"

    router._gemini_client = FakeOpenAIClient(  # type: ignore[assignment]
        lambda **kw: (
            gemini_calls.append(kw),
            _make_response("Yeh BP ki goli hai. Doctor se confirm karein."),
        )[1]
    )
    router._client = FakeOpenAIClient(  # type: ignore[assignment]
        lambda **kw: (
            nvidia_calls.append(kw),
            _make_response("Fallback medicine info. Doctor se poochhein."),
        )[1]
    )

    res = router.scan_medicine_strip("AQID", "image/jpeg", "Yeh kya hai?")
    assert res["provider_used"] == "gemini"
    assert res["model_used"] == "gemini-3.5-flash-lite"
    assert gemini_calls[0]["max_tokens"] == 750
    assert gemini_calls[0]["reasoning_effort"] == "minimal"
    assert gemini_calls[0]["messages"][1]["content"][1]["image_url"]["url"] == "data:image/jpeg;base64,AQID"
    assert len(nvidia_calls) == 0

    # Explicit hydrogen vision model uses max_tokens=1024 and reasoning_effort="low"
    res_h = router.scan_medicine_strip(
        "AQID", "image/jpeg", "Yeh kya hai?", model="gemini-4-hydrogen"
    )
    assert res_h["model_used"] == "gemini-4-hydrogen"
    assert gemini_calls[1]["reasoning_effort"] == "low"
    assert gemini_calls[1]["max_tokens"] == 1024

    # Empty content retries once without reasoning_effort, then falls back to NVIDIA if still empty
    empty_calls: list[dict[str, Any]] = []
    router._gemini_client = FakeOpenAIClient(  # type: ignore[assignment]
        lambda **kw: (empty_calls.append(kw), _make_response("   "))[1]
    )
    fb_empty = router.scan_medicine_strip("AQID", "image/png", "Kab leni hai?")
    assert len(empty_calls) == 2
    assert empty_calls[0]["reasoning_effort"] == "minimal"
    assert "reasoning_effort" not in empty_calls[1]
    assert fb_empty["provider_used"] == "nvidia"
    assert fb_empty["model_used"] == router.vision_model
    assert "Fallback medicine info" in fb_empty["answer"]

    def gemini_err(**_kw: Any) -> Any:
        raise llm_router_module.LLMUnavailableError("Gemini vision error")

    router._gemini_client = FakeOpenAIClient(gemini_err)  # type: ignore[assignment]
    fb = router.scan_medicine_strip("AQID", "image/png", "Kab leni hai?")
    assert fb["provider_used"] == "nvidia"
    assert fb["model_used"] == router.vision_model
    assert fb["latency_ms"] >= 0
    assert len(nvidia_calls) == 2


def test_family_evidence_qa_defaults_gemini_and_supports_nvidia_with_no_thinking() -> None:
    gemini_calls: list[dict[str, Any]] = []
    nvidia_calls: list[dict[str, Any]] = []

    router = llm_router_module.LLMRouter()
    router.gemini_api_key = "test-gemini-key"
    router.api_key = "test-nvidia-key"
    router._gemini_client = FakeOpenAIClient(  # type: ignore[assignment]
        lambda **kw: (gemini_calls.append(kw), _make_response("Gemini QA [Record #1]"))[1]
    )

    def nvidia_handler(**kw: Any) -> Any:
        nvidia_calls.append(kw)
        if "extra_body" in kw:
            raise llm_router_module.LLMUnavailableError(
                "400 unsupported extra_body chat_template_kwargs"
            )
        return _make_response("Nvidia QA [Record #1]")

    router._client = FakeOpenAIClient(nvidia_handler)  # type: ignore[assignment]

    guard_ok = {
        "status": "ok",
        "records": [{"id": 1, "category": "health", "content": "BP was 126/80"}],
    }

    default_res = router.family_evidence_qa("Rahul", "BP kaisa tha?", guard_ok)
    assert default_res["provider_used"] == "gemini"
    assert default_res["model_used"] == router.gemini_qa_model
    assert default_res["cited_record_ids"] == [1]
    assert "[Record #id]" in gemini_calls[0]["messages"][0]["content"]
    assert gemini_calls[0]["reasoning_effort"] == "minimal"
    assert gemini_calls[0]["max_tokens"] == 180
    assert len(gemini_calls) == 1
    assert len(nvidia_calls) == 0

    nvidia_res = router.family_evidence_qa(
        "Rahul", "BP kaisa tha?", guard_ok, provider="nvidia"
    )
    assert nvidia_res["provider_used"] == "nvidia"
    assert nvidia_res["model_used"] == router.judge_model
    assert nvidia_res["cited_record_ids"] == [1]
    assert len(nvidia_calls) == 2
    assert nvidia_calls[0]["max_tokens"] == 180
    assert nvidia_calls[0]["extra_body"] == {
        "chat_template_kwargs": {"enable_thinking": False}
    }
    assert "extra_body" not in nvidia_calls[1]
    assert nvidia_calls[1]["max_tokens"] == 180


def test_endpoints_emit_additive_routing_metadata() -> None:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)

    router = llm_router_module.LLMRouter()
    router.gemini_api_key = "test-gemini-key"
    router._gemini_client = FakeOpenAIClient(  # type: ignore[assignment]
        lambda **_kw: _make_response("Gemini answer [Record #1]")
    )

    with Session(engine) as session:
        session.add(Memory(category="health", content="Morning BP was 122/78."))
        session.commit()

        sos_res = main_module.parent_turn(
            body=main_module.ParentTurnRequest(message="Main gir gayi", source="watch"),
            session=session,
            router=router,
        )
        assert sos_res["provider_used"] == "deterministic"
        assert sos_res["model_used"] == "python_sos_fastpath"
        assert sos_res["latency_ms"] >= 0

        qa_res = main_module.family_ask(
            body=main_module.FamilyAskRequest(
                asker="Rahul",
                topic="health",
                question="What was BP?",
                provider="gemini",
            ),
            session=session,
            router=router,
        )
        assert qa_res["status"] == "ok"
        assert qa_res["cited_record_ids"] == [1]
        assert qa_res["provider_used"] == "gemini"
        assert qa_res["model_used"] == router.gemini_qa_model
        assert qa_res["latency_ms"] >= 0


def test_family_evidence_qa_strips_fabricated_and_uncited_records() -> None:
    router = llm_router_module.LLMRouter()
    router.gemini_api_key = "test-gemini-key"
    router._gemini_client = FakeOpenAIClient(  # type: ignore[assignment]
        lambda **_kw: _make_response(
            "Morning BP was 126/80 [Record #3]. Hallucinated note [Record #999] "
            "and repeated citation [Record #3] with valid [Record #1]."
        )
    )

    guard_ok = {
        "status": "ok",
        "records": [
            {"id": 1, "category": "health", "content": "Slept well."},
            {"id": 2, "category": "health", "content": "Uncited lunch note."},
            {"id": 3, "category": "health", "content": "Morning BP was 126/80."},
        ],
    }

    res = router.family_evidence_qa("Rahul", "How is BP?", guard_ok)
    assert res["status"] == "ok"
    assert res["cited_record_ids"] == [3, 1]


def test_vision_endpoint_requires_non_empty_explanation_before_disclaimer() -> None:
    from fastapi import HTTPException

    def _run_coro(coro):
        try:
            while True:
                coro.send(None)
        except StopIteration as stop:
            return stop.value

    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)

    class FakeImageUpload:
        content_type = "image/jpeg"

        async def read(self) -> bytes:
            return b"\xff\xd8\xff\xe0FAKEJPEG"

    router = llm_router_module.LLMRouter()
    router.gemini_api_key = "test-gemini-key"
    router.api_key = "test-nvidia-key"
    router._gemini_client = FakeOpenAIClient(  # type: ignore[assignment]
        lambda **_kw: _make_response("Yeh Metformin 500mg ki goli hai.")
    )

    with Session(engine) as session:
        res = _run_coro(
            main_module.parent_medicine_scan(
                file=FakeImageUpload(),  # type: ignore[arg-type]
                question="Yeh kya hai?",
                log_note=False,
                session=session,
                router=router,
            )
        )
        assert res["answer"].startswith("Yeh Metformin 500mg ki goli hai.")
        assert main_module._VISION_DISCLAIMER in res["answer"]

        # If all providers return empty text, endpoint must not return a standalone disclaimer
        router._gemini_client = FakeOpenAIClient(lambda **_kw: _make_response(""))  # type: ignore[assignment]
        router._client = FakeOpenAIClient(lambda **_kw: _make_response("   "))  # type: ignore[assignment]
        with pytest.raises(HTTPException) as exc_info:
            _run_coro(
                main_module.parent_medicine_scan(
                    file=FakeImageUpload(),  # type: ignore[arg-type]
                    question="Yeh kya hai?",
                    log_note=False,
                    session=session,
                    router=router,
                )
            )
        assert exc_info.value.status_code == 503
