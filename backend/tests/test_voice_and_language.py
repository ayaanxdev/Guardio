"""Offline pytest suite for neural TTS (/api/voice/speak) and strict per-turn language matching."""

import json
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import llm_router as llm_router_module
import main as main_module


def _run_coro_sync(coro):
    """Drive an async coroutine to completion without creating OS event-loop sockets."""
    try:
        while True:
            coro.send(None)
    except StopIteration as stop:
        return stop.value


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


def test_clean_text_for_tts_strips_markdown_and_emojis() -> None:
    raw = "## **Hello** _Amma_! Take `BP` tablet 💊❤️ at [8 AM](https://example.com) *"
    cleaned = main_module._clean_text_for_tts(raw)
    assert "*" not in cleaned
    assert "_" not in cleaned
    assert "#" not in cleaned
    assert "`" not in cleaned
    assert "💊" not in cleaned
    assert "❤️" not in cleaned
    assert cleaned == "Hello Amma! Take BP tablet at 8 AM"


def test_voice_speak_hindi_and_expressive_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, str, str]] = []

    class FakeCommunicate:
        def __init__(self, text: str, voice: str, rate: str = "+0%") -> None:
            self.text = text
            self.voice = voice
            self.rate = rate
            calls.append((text, voice, rate))

        async def stream(self):
            if self.voice == "en-IN-NeerjaExpressiveNeural":
                raise RuntimeError("Expressive voice unavailable")
            yield {"type": "audio", "data": b"ID3-FAKE-MP3-BYTES"}

    monkeypatch.setattr(main_module.edge_tts, "Communicate", FakeCommunicate)

    # Devanagari text -> hi-IN-SwaraNeural at rate="-8%"
    hi_resp = _run_coro_sync(
        main_module.voice_speak(
            main_module.VoiceSpeakRequest(
                text="**नमस्ते अम्मा** 🙏 आपने BP tablet ले ली?",
                language="auto",
            )
        )
    )
    assert hi_resp.status_code == 200
    assert hi_resp.media_type == "audio/mpeg"
    assert hi_resp.body == b"ID3-FAKE-MP3-BYTES"
    assert calls[-1] == ("नमस्ते अम्मा आपने BP tablet ले ली?", "hi-IN-SwaraNeural", "-8%")

    # English text -> tries en-IN-NeerjaExpressiveNeural then falls back to en-IN-NeerjaNeural
    calls.clear()
    en_resp = _run_coro_sync(
        main_module.voice_speak(
            main_module.VoiceSpeakRequest(
                text="Good morning Amma! 🌟",
                language="auto",
            )
        )
    )
    assert en_resp.status_code == 200
    assert en_resp.body == b"ID3-FAKE-MP3-BYTES"
    assert [voice for _, voice, _ in calls] == [
        "en-IN-NeerjaExpressiveNeural",
        "en-IN-NeerjaNeural",
    ]
    assert all(rate == "-8%" for _, _, rate in calls)

    # Empty after cleaning -> 400
    with pytest.raises(HTTPException) as exc_info:
        _run_coro_sync(
            main_module.voice_speak(
                main_module.VoiceSpeakRequest(text="*** ### 💊", language="auto")
            )
        )
    assert exc_info.value.status_code == 400


def test_resolve_reply_language_rules() -> None:
    assert llm_router_module.resolve_reply_language("Set a reminder", "hindi", "en") == "hindi"
    assert llm_router_module.resolve_reply_language("आज दवा लेनी है", "hinglish", "hi") == "hinglish"
    assert llm_router_module.resolve_reply_language("मेरा सिर दर्द है", "auto", None) == "hindi"
    assert llm_router_module.resolve_reply_language("Okay", "auto", "hi") == "hindi"
    assert (
        llm_router_module.resolve_reply_language("Aaj mujhe thoda dard hai", "auto", "en")
        == "hinglish"
    )
    assert (
        llm_router_module.resolve_reply_language("Set a reminder for 8 AM", "auto", "en")
        == "english"
    )


def test_parent_turn_injects_reply_language_rule_and_post_tool_followup(
    memory_session: Session,
) -> None:
    captured_chats: list[list[dict[str, Any]]] = []

    class RecordingRouter(llm_router_module.LLMRouter):
        def _chat(self, **kwargs: Any) -> Any:
            captured_chats.append(kwargs["messages"])
            if len(captured_chats) == 1:
                tool_call = SimpleNamespace(
                    id="call_1",
                    function=SimpleNamespace(
                        name="create_reminder",
                        arguments=json.dumps({"text": "Take BP tablet"}),
                    ),
                )
                return SimpleNamespace(
                    choices=[
                        SimpleNamespace(
                            message=SimpleNamespace(content="", tool_calls=[tool_call])
                        )
                    ]
                )
            return SimpleNamespace(
                choices=[
                    SimpleNamespace(
                        message=SimpleNamespace(
                            content="जी अम्मा, मैंने आपका BP tablet reminder set कर दिया है।",
                            tool_calls=None,
                        )
                    )
                ]
            )

    router = RecordingRouter()
    data = main_module.parent_turn(
        body=main_module.ParentTurnRequest(
            message="BP tablet yaad dila dena",
            history=[],
            source="watch",
            language_mode="hinglish",
            detected_language="hi",
        ),
        session=memory_session,
        router=router,
    )
    assert data["reply"] == "जी अम्मा, मैंने आपका BP tablet reminder set कर दिया है।"
    assert "Reminder Set" in data["tool_badges"]
    assert len(captured_chats) == 2

    first_msgs = captured_chats[0]
    assert "[REPLY LANGUAGE RULE]" in first_msgs[0]["content"]
    assert "[REPLY LANGUAGE RULE]" in first_msgs[-1]["content"]

    second_msgs = captured_chats[1]
    assert any(msg.get("role") == "tool" for msg in second_msgs)
    assert "[REPLY LANGUAGE RULE]" in second_msgs[-1]["content"]


def test_parent_turn_remains_compatible_with_legacy_two_arg_routers(
    memory_session: Session,
) -> None:
    class LegacyRouter:
        def parent_chat_turn(
            self, message: str, history: list[dict[str, str]] | None = None
        ) -> dict[str, Any]:
            return {
                "status": "ok",
                "reply": "Ji Amma, main aapke saath hoon.",
                "tool_calls": [],
            }

    data = main_module.parent_turn(
        body=main_module.ParentTurnRequest(
            message="Hello",
            history=[],
            source="watch",
            language_mode="hindi",
            detected_language="hi",
        ),
        session=memory_session,
        router=LegacyRouter(),  # type: ignore[arg-type]
    )
    assert data["reply"] == "Ji Amma, main aapke saath hoon."


def test_sos_fast_path_skips_llm_and_replies_in_active_language(
    memory_session: Session,
) -> None:
    class NeverCalledRouter:
        def parent_chat_turn(self, *_args: Any, **_kwargs: Any) -> dict[str, Any]:
            raise AssertionError("LLM must not be called on deterministic SOS fast-path")

    # Hinglish fast-path
    res_hinglish = main_module.parent_turn(
        body=main_module.ParentTurnRequest(
            message="Main gir gayi, chakkar aa raha hai",
            history=[],
            source="watch",
            language_mode="auto",
        ),
        session=memory_session,
        router=NeverCalledRouter(),  # type: ignore[arg-type]
    )
    assert "Family Escalated" in res_hinglish["tool_badges"]
    assert res_hinglish["reply"] == main_module._SOS_REASSURANCE_REPLIES["hinglish"]

    # Hindi fast-path
    res_hindi = main_module.parent_turn(
        body=main_module.ParentTurnRequest(
            message="मुझे बहुत दर्द है, उठ नहीं पा रही",
            history=[],
            source="watch",
            language_mode="hindi",
        ),
        session=memory_session,
        router=NeverCalledRouter(),  # type: ignore[arg-type]
    )
    assert res_hindi["reply"] == main_module._SOS_REASSURANCE_REPLIES["hindi"]

    # English fast-path
    res_en = main_module.parent_turn(
        body=main_module.ParentTurnRequest(
            message="Help, I fell!",
            history=[],
            source="watch",
            language_mode="auto",
        ),
        session=memory_session,
        router=NeverCalledRouter(),  # type: ignore[arg-type]
    )
    assert res_en["reply"] == main_module._SOS_REASSURANCE_REPLIES["english"]


def test_negated_distress_does_not_trigger_sos_fast_path(
    memory_session: Session,
) -> None:
    called = False

    class NormalRouter:
        def parent_chat_turn(
            self, message: str, history: list[dict[str, str]] | None = None
        ) -> dict[str, Any]:
            nonlocal called
            called = True
            return {"status": "ok", "reply": "Bahut accha Amma.", "tool_calls": []}

    res = main_module.parent_turn(
        body=main_module.ParentTurnRequest(
            message="No pain, I am fine",
            history=[],
            source="watch",
        ),
        session=memory_session,
        router=NormalRouter(),  # type: ignore[arg-type]
    )
    assert called is True
    assert res["tool_badges"] == []


def test_fast_llm_voice_settings_and_extra_body_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("FAST_MODEL", "nvidia/nemotron-3-ultra-550b-a55b")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    recorded_kwargs: list[dict[str, Any]] = []

    class FallbackRouter(llm_router_module.LLMRouter):
        def _chat(self, **kwargs: Any) -> Any:
            recorded_kwargs.append(kwargs)
            if "extra_body" in kwargs:
                raise llm_router_module.LLMUnavailableError(
                    "LLM request failed: 400 extra_body chat_template_kwargs unsupported"
                )
            return SimpleNamespace(
                choices=[
                    SimpleNamespace(
                        message=SimpleNamespace(content="Ji Amma, noted.", tool_calls=None)
                    )
                ]
            )

    router = FallbackRouter()
    router.gemini_api_key = ""
    assert router.fast_model == "nvidia/nemotron-3.5-lightning-30b-a3b"
    out = router.parent_chat_turn("Set a reminder", language_mode="auto")
    assert out["reply"] == "Ji Amma, noted."
    assert out["provider_used"] == "nvidia"
    assert len(recorded_kwargs) == 2
    assert recorded_kwargs[0]["model"] == "nvidia/nemotron-3.5-lightning-30b-a3b"
    assert recorded_kwargs[0]["max_tokens"] == 110
    assert recorded_kwargs[0]["extra_body"] == {
        "chat_template_kwargs": {"enable_thinking": False}
    }
    assert "extra_body" not in recorded_kwargs[1]
    assert recorded_kwargs[1]["max_tokens"] == 110


def test_voice_speak_lru_cache_and_prewarm(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    main_module._tts_audio_cache.clear()
    synth_calls: list[tuple[str, str]] = []

    class FakeCommunicate:
        def __init__(self, text: str, voice: str, rate: str = "+0%") -> None:
            synth_calls.append((voice, text))
            self.voice = voice
            self.text = text

        async def stream(self):
            yield {"type": "audio", "data": f"MP3:{self.voice}:{self.text}".encode("utf-8")}

    monkeypatch.setattr(main_module.edge_tts, "Communicate", FakeCommunicate)

    _run_coro_sync(main_module._prewarm_tts_cache())
    assert len(synth_calls) == len(main_module._PREWARM_TTS_PHRASES)

    # Pre-warmed SOS reassurance line should return cached MP3 with 0 edge-tts calls
    before = len(synth_calls)
    cached_resp = _run_coro_sync(
        main_module.voice_speak(
            main_module.VoiceSpeakRequest(
                text=main_module._SOS_REASSURANCE_REPLIES["hinglish"],
                language="hi",
            )
        )
    )
    assert cached_resp.status_code == 200
    assert cached_resp.headers.get("X-TTS-Cache") == "HIT"
    assert len(synth_calls) == before


def test_gemini_audio_transcription_and_silence_guard() -> None:
    recorded_calls: list[dict[str, Any]] = []

    class FakeGeminiCompletions:
        def __init__(self, reply_text: str) -> None:
            self.reply_text = reply_text

        def create(self, **kwargs: Any) -> Any:
            recorded_calls.append(kwargs)
            return SimpleNamespace(
                choices=[SimpleNamespace(message=SimpleNamespace(content=self.reply_text))]
            )

    router = llm_router_module.LLMRouter()
    router.gemini_api_key = "test-gemini-key"
    router._gemini_client = SimpleNamespace(  # type: ignore[assignment]
        chat=SimpleNamespace(
            completions=FakeGeminiCompletions("आज मुझे थोड़ा चक्कर आ रहा है")
        )
    )

    res_hi = router.transcribe_audio("UklGRg==", language_mode="hinglish")
    assert res_hi["transcript"] == "आज मुझे थोड़ा चक्कर आ रहा है"
    assert res_hi["detected_language"] == "hi"
    assert isinstance(res_hi["latency_ms"], int)
    assert recorded_calls[0]["max_tokens"] == 120
    assert recorded_calls[0]["reasoning_effort"] == "minimal"
    audio_part = recorded_calls[0]["messages"][1]["content"][1]
    assert audio_part["type"] == "input_audio"
    assert audio_part["input_audio"] == {"data": "UklGRg==", "format": "wav"}

    # Silence markers must return empty transcript cleanly
    router._gemini_client = SimpleNamespace(  # type: ignore[assignment]
        chat=SimpleNamespace(completions=FakeGeminiCompletions("[silence]"))
    )
    res_silent = router.transcribe_audio("UklGRg==", language_mode="auto")
    assert res_silent["transcript"] == ""
    assert res_silent["detected_language"] == "en"


def test_voice_transcribe_endpoint_json_and_multipart() -> None:
    class StubSttRouter:
        def transcribe_audio(
            self, audio_base64: str, language_mode: str = "auto"
        ) -> dict[str, Any]:
            assert audio_base64
            return {
                "transcript": "Subah 8 baje dawai remind kar dena",
                "detected_language": "hi",
                "latency_ms": 42,
            }

    class FakeJsonRequest:
        headers = {"content-type": "application/json"}

        async def json(self) -> dict[str, Any]:
            return {"audio_base64": "data:audio/wav;base64,UklGRg==", "language_mode": "hinglish"}

    res = _run_coro_sync(
        main_module.voice_transcribe(
            request=FakeJsonRequest(),  # type: ignore[arg-type]
            router=StubSttRouter(),  # type: ignore[arg-type]
        )
    )
    assert res["transcript"] == "Subah 8 baje dawai remind kar dena"
    assert res["detected_language"] == "hi"
    assert res["latency_ms"] == 42

    class FakeUpload:
        async def read(self) -> bytes:
            return b"RIFFDATA"

    class FakeMultipartRequest:
        headers = {"content-type": "multipart/form-data; boundary=---abc"}

        async def form(self) -> dict[str, Any]:
            return {"file": FakeUpload(), "language_mode": "auto"}

    res_mp = _run_coro_sync(
        main_module.voice_transcribe(
            request=FakeMultipartRequest(),  # type: ignore[arg-type]
            router=StubSttRouter(),  # type: ignore[arg-type]
        )
    )
    assert res_mp["transcript"] == "Subah 8 baje dawai remind kar dena"
