"""3-Brain NVIDIA Nemotron LLM router for Guardio."""

import json
import os
import re
import time
from pathlib import Path
from typing import Any, Literal

from dotenv import load_dotenv
from openai import OpenAI, OpenAIError


DEVANAGARI_RE = re.compile(r"[\u0900-\u097F]")
RECORD_CITATION_RE = re.compile(r"\[Record\s*#(\d+)\]", re.IGNORECASE)
HINGLISH_WORDS_RE = re.compile(
    r"\b(kya|hai|hoon|nahi|dard|dawai|theek|mujhe|kaise|aaj|uth|gir|gayi|gaya|"
    r"paani|khana|beta|amma|bachao|madad|chakkar|chot|raha|rahi)\b",
    re.IGNORECASE,
)

FAST_VOICE_MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b"
GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai/"
DEFAULT_GEMINI_FAST_MODEL = "gemini-3.5-flash-lite"
DEFAULT_GEMINI_VISION_MODEL = DEFAULT_GEMINI_FAST_MODEL
DEFAULT_GEMINI_QA_MODEL = DEFAULT_GEMINI_FAST_MODEL
VOICE_MAX_TOKENS = 110
VISION_MAX_TOKENS = 750
HYDROGEN_VISION_MAX_TOKENS = 1024
QA_MAX_TOKENS = 180
STT_MAX_TOKENS = 120
DEMO_MODE_DISABLED_VALUES = frozenset({"false", "0", "no", "off"})


def is_demo_mode_enabled() -> bool:
    """Return True unless DEMO_MODE is explicitly disabled via environment variable."""
    return os.getenv("DEMO_MODE", "true").strip().lower() not in DEMO_MODE_DISABLED_VALUES

ReplyLanguage = Literal["hindi", "hinglish", "english"]


def resolve_reply_language(
    message: str,
    language_mode: str = "auto",
    detected_language: str | None = None,
) -> ReplyLanguage:
    """Deterministically resolve the target reply language for a parent turn."""
    mode = (language_mode or "auto").strip().lower()
    detected = (detected_language or "").strip().lower() or None

    if mode == "hindi":
        return "hindi"
    if mode == "hinglish":
        return "hinglish"

    if DEVANAGARI_RE.search(message) or detected in {"hi", "hi-in", "hindi"}:
        return "hindi"
    if HINGLISH_WORDS_RE.search(message):
        return "hinglish"
    return "english"


def build_reply_language_rule(target_lang: ReplyLanguage) -> str:
    """Build strict language matching instructions for Nemotron."""
    if target_lang == "hindi":
        return (
            "[REPLY LANGUAGE RULE] Reply ONLY in warm, simple, everyday Devanagari Hindi "
            "(keeping common English words like BP, tablet, doctor natural). "
            "Keep it gentle and brief (1-2 short sentences for voice). "
            "Never reply in pure English or Romanized Hindi."
        )
    if target_lang == "hinglish":
        return (
            "[REPLY LANGUAGE RULE] Reply ONLY in warm, conversational Hinglish written in "
            "natural Devanagari Hindi script with familiar English words "
            '(for example: "अम्मा, आपने सुबह की BP tablet ले ली?"). '
            "Keep it gentle and brief (1-2 short sentences for voice). "
            "Never reply in pure English or Romanized Hindi spellings."
        )
    return (
        "[REPLY LANGUAGE RULE] Reply ONLY in warm, gentle, concise Indian English "
        "suitable for an elderly parent (1-2 short sentences for voice). "
        "Do not switch to Hindi."
    )


def default_parent_reply(target_lang: ReplyLanguage) -> str:
    """Return a warm fallback reply matching the target language."""
    if target_lang == "hindi":
        return "जी अम्मा, मैंने ध्यान से नोट कर लिया है।"
    if target_lang == "hinglish":
        return "जी अम्मा, मैंने note कर लिया है।"
    return "Yes Amma, I have noted that down for you."


class LLMUnavailableError(RuntimeError):
    """Raised when the configured NVIDIA LLM endpoint cannot be reached or errors."""

    status = "llm_unavailable"


PARENT_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "create_reminder",
            "description": "Schedule a reminder for Amma either at a specific time or after waking up.",
            "parameters": {
                "type": "object",
                "properties": {
                    "text": {"type": "string", "description": "Reminder message in clear simple wording."},
                    "due_at": {
                        "type": "string",
                        "description": "Optional ISO-8601 timestamp when the reminder is due.",
                    },
                    "after_wake_minutes": {
                        "type": "integer",
                        "description": "Optional minutes after wake event to trigger this reminder.",
                    },
                },
                "required": ["text"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "log_health_note",
            "description": "Save a personal health, medication, or daily note into Memory.",
            "parameters": {
                "type": "object",
                "properties": {
                    "category": {
                        "type": "string",
                        "description": "Memory category such as 'health', 'medicine', or 'general'.",
                    },
                    "content": {"type": "string", "description": "Clear note content to store."},
                },
                "required": ["category", "content"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "set_privacy_rule",
            "description": "Forbid a specific family member or person from accessing a topic.",
            "parameters": {
                "type": "object",
                "properties": {
                    "blocked_person": {"type": "string", "description": "Person name to block."},
                    "topic": {"type": "string", "description": "Topic to keep private, e.g. 'health'."},
                },
                "required": ["blocked_person", "topic"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "confirm_wellbeing",
            "description": "Confirm that Amma is safe/okay or needs help during a check-in.",
            "parameters": {
                "type": "object",
                "properties": {
                    "status": {"type": "string", "description": "Wellbeing status such as 'okay' or 'needs_help'."},
                    "note": {"type": "string", "description": "Brief summary of what Amma reported."},
                },
                "required": ["status", "note"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "trigger_family_escalation",
            "description": (
                "Immediately escalate to family caregivers (starting with Rahul) whenever Amma "
                "mentions falling, pain, injury, dizziness, or being unable to get up."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "reason": {
                        "type": "string",
                        "description": "Brief factual summary of what Amma reported for family caregivers.",
                    },
                    "severity": {
                        "type": "string",
                        "enum": ["medium", "high"],
                        "description": "Severity level; use 'high' for falls, pain, or inability to get up.",
                    },
                },
                "required": ["reason", "severity"],
                "additionalProperties": False,
            },
        },
    },
]

INCIDENT_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "report_incident_assessment",
            "description": "Assess incident severity and return a calm Hinglish check-in prompt and family summary.",
            "parameters": {
                "type": "object",
                "properties": {
                    "severity": {
                        "type": "string",
                        "enum": ["low", "medium", "high"],
                        "description": "Assessed severity level.",
                    },
                    "check_in_prompt": {
                        "type": "string",
                        "description": "Calm 1-sentence Hinglish check-in question for Amma.",
                    },
                    "family_summary": {
                        "type": "string",
                        "description": "Short factual summary for family caregivers.",
                    },
                },
                "required": ["severity", "check_in_prompt", "family_summary"],
                "additionalProperties": False,
            },
        },
    }
]


class LLMRouter:
    """Tiered dual-provider (Gemini + NVIDIA Nemotron) LLM router for Guardio."""

    def __init__(self) -> None:
        env_path = Path(__file__).resolve().parent / ".env"
        load_dotenv(dotenv_path=env_path)

        self.api_key = os.getenv("NVIDIA_API_KEY", "").strip()
        self.base_url = (
            os.getenv("NVIDIA_BASE_URL", "https://integrate.api.nvidia.com/v1").strip()
            or "https://integrate.api.nvidia.com/v1"
        )
        configured_fast = os.getenv("FAST_MODEL", FAST_VOICE_MODEL).strip()
        self.fast_model = (
            FAST_VOICE_MODEL
            if not configured_fast or "550b" in configured_fast.lower() or "ultra" in configured_fast.lower()
            else configured_fast
        )
        self.judge_model = os.getenv("JUDGE_MODEL", "nvidia/nemotron-3-ultra-550b-a55b")
        self.vision_model = os.getenv("VISION_MODEL", "nvidia/nemotron-3.5-super-vl-120b-a12b")

        self.gemini_api_key = os.getenv("GEMINI_API_KEY", "").strip()
        self.gemini_base_url = (
            os.getenv("GEMINI_BASE_URL", GEMINI_BASE_URL).strip() or GEMINI_BASE_URL
        )
        self.gemini_fast_model = (
            os.getenv("GEMINI_FAST_MODEL", DEFAULT_GEMINI_FAST_MODEL).strip()
            or DEFAULT_GEMINI_FAST_MODEL
        )
        self.gemini_vision_model = (
            os.getenv("GEMINI_VISION_MODEL", self.gemini_fast_model).strip()
            or self.gemini_fast_model
        )
        self.gemini_qa_model = (
            os.getenv("GEMINI_QA_MODEL", self.gemini_fast_model).strip()
            or self.gemini_fast_model
        )

        self._client: OpenAI | None = None
        self._gemini_client: OpenAI | None = None

    def _get_client(self) -> OpenAI:
        if not self.api_key:
            raise LLMUnavailableError("NVIDIA_API_KEY is not configured.")
        if self._client is None:
            self._client = OpenAI(base_url=self.base_url, api_key=self.api_key)
        return self._client

    def _get_gemini_client(self) -> OpenAI:
        if not self.gemini_api_key:
            raise LLMUnavailableError("GEMINI_API_KEY is not configured.")
        if self._gemini_client is None:
            self._gemini_client = OpenAI(
                base_url=self.gemini_base_url, api_key=self.gemini_api_key
            )
        return self._gemini_client

    def _chat(self, **kwargs: Any) -> Any:
        try:
            return self._get_client().chat.completions.create(**kwargs)
        except OpenAIError as exc:
            raise LLMUnavailableError(f"LLM request failed: {exc}") from exc
        except Exception as exc:
            if isinstance(exc, LLMUnavailableError):
                raise
            raise LLMUnavailableError(f"Unexpected LLM error: {exc}") from exc

    def _chat_gemini(self, **kwargs: Any) -> Any:
        try:
            return self._get_gemini_client().chat.completions.create(**kwargs)
        except OpenAIError as exc:
            raise LLMUnavailableError(f"Gemini LLM request failed: {exc}") from exc
        except Exception as exc:
            if isinstance(exc, LLMUnavailableError):
                raise
            raise LLMUnavailableError(f"Unexpected Gemini LLM error: {exc}") from exc

    def _chat_gemini_with_reasoning(
        self, reasoning_effort: str | None = None, **kwargs: Any
    ) -> Any:
        if not reasoning_effort:
            return self._chat_gemini(**kwargs)
        try:
            return self._chat_gemini(reasoning_effort=reasoning_effort, **kwargs)
        except (LLMUnavailableError, TypeError) as exc:
            err_text = str(exc).lower()
            if isinstance(exc, TypeError) or any(
                token in err_text
                for token in (
                    "reasoning_effort",
                    "unknown",
                    "unexpected",
                    "unrecognized",
                    "unsupported",
                )
            ):
                return self._chat_gemini(**kwargs)
            raise

    def _chat_nvidia_fast(
        self, default_max_tokens: int = VOICE_MAX_TOKENS, **kwargs: Any
    ) -> Any:
        """Invoke NVIDIA _chat with thinking disabled, falling back cleanly if extra_body is unsupported."""
        base_kwargs = {"max_tokens": default_max_tokens, **kwargs}
        try:
            return self._chat(
                **base_kwargs,
                extra_body={"chat_template_kwargs": {"enable_thinking": False}},
            )
        except (LLMUnavailableError, TypeError) as exc:
            err_text = str(exc).lower()
            if isinstance(exc, TypeError) or any(
                token in err_text
                for token in (
                    "extra_body",
                    "chat_template_kwargs",
                    "enable_thinking",
                    "unknown",
                    "unexpected",
                    "unrecognized",
                    "unsupported",
                    "400",
                    "422",
                )
            ):
                return self._chat(**base_kwargs)
            raise

    def _has_custom_chat_override(self) -> bool:
        return (
            type(self)._chat is not LLMRouter._chat
            and type(self)._chat_gemini is LLMRouter._chat_gemini
        )

    def is_offline_demo_active(self) -> bool:
        """Return True when DEMO_MODE is enabled, no API keys exist, and _chat is not overridden."""
        return (
            is_demo_mode_enabled()
            and not self.gemini_api_key
            and not self.api_key
            and type(self)._chat is LLMRouter._chat
            and "_chat" not in self.__dict__
            and type(self)._chat_gemini is LLMRouter._chat_gemini
        )

    def _offline_demo_parent_turn(
        self, message: str, target_lang: ReplyLanguage, started: float
    ) -> dict[str, Any]:
        msg_lower = message.lower()
        tool_calls: list[dict[str, Any]] = []

        if any(
            kw in msg_lower
            for kw in (
                "mat batana",
                "mat batao",
                "hide",
                "private",
                "don't tell",
                "do not tell",
                "priya",
            )
        ):
            blocked = "Rahul" if ("rahul" in msg_lower and "priya" not in msg_lower) else "Priya"
            topic = (
                "reminders"
                if any(w in msg_lower for w in ("remind", "yaad"))
                else "mood"
                if "mood" in msg_lower
                else "health"
            )
            args = {"blocked_person": blocked, "topic": topic}
            tool_calls.append(
                {
                    "id": "demo-call-1",
                    "name": "set_privacy_rule",
                    "arguments": args,
                    "raw_arguments": json.dumps(args, ensure_ascii=False),
                }
            )
            reply = (
                f"Ji Amma, maine {blocked} ke liye '{topic}' privacy rule set kar diya hai."
                if target_lang == "english"
                else f"जी अम्मा, मैंने {blocked} के लिए {topic} privacy rule लगा दिया है।"
            )
        elif any(kw in msg_lower for kw in ("remind", "yaad dila", "dawai", "tablet", "goli")):
            args = {"text": message.strip()}
            tool_calls.append(
                {
                    "id": "demo-call-1",
                    "name": "create_reminder",
                    "arguments": args,
                    "raw_arguments": json.dumps(args, ensure_ascii=False),
                }
            )
            reply = (
                "Okay Amma, I have saved that reminder for you."
                if target_lang == "english"
                else "जी अम्मा, मैंने आपका reminder save कर लिया है।"
            )
        elif any(
            kw in msg_lower
            for kw in ("theek hoon", "theek hu", "okay", "fine", "ठीक हूँ", "सब ठीक")
        ):
            args = {"status": "okay", "note": message.strip()}
            tool_calls.append(
                {
                    "id": "demo-call-1",
                    "name": "confirm_wellbeing",
                    "arguments": args,
                    "raw_arguments": json.dumps(args, ensure_ascii=False),
                }
            )
            reply = (
                "Glad you are feeling okay, Amma. I am right here if you need me."
                if target_lang == "english"
                else "यह सुनकर अच्छा लगा अम्मा कि आप ठीक हैं। मैं यहीं हूँ।"
            )
        elif any(
            kw in msg_lower
            for kw in ("bp", "sugar", "thakaan", "thakan", "tired", "fatigue")
        ):
            args = {"category": "health", "content": message.strip()}
            tool_calls.append(
                {
                    "id": "demo-call-1",
                    "name": "log_health_note",
                    "arguments": args,
                    "raw_arguments": json.dumps(args, ensure_ascii=False),
                }
            )
            reply = (
                "Noted, Amma. I have logged this health note safely."
                if target_lang == "english"
                else "जी अम्मा, मैंने आपकी यह health note सुरक्षित रख ली है।"
            )
        else:
            reply = default_parent_reply(target_lang)

        return {
            "status": "ok",
            "reply": reply,
            "tool_calls": tool_calls,
            "target_language": target_lang,
            "provider_used": "demo",
            "model_used": "offline_demo_responder",
            "latency_ms": round((time.perf_counter() - started) * 1000, 1),
        }

    def _is_gemini_available(self) -> bool:
        return (
            bool(self.gemini_api_key)
            or (type(self)._get_gemini_client is not LLMRouter._get_gemini_client)
            or (type(self)._chat_gemini is not LLMRouter._chat_gemini)
        )

    def _chat_tiered(
        self,
        *,
        gemini_model: str,
        nvidia_model: str,
        messages: list[dict[str, Any]],
        prefer_provider: Literal["gemini", "nvidia"] = "gemini",
        use_nvidia_fast_flags: bool = False,
        nvidia_default_max_tokens: int = VOICE_MAX_TOKENS,
        gemini_reasoning_effort: str | None = None,
        **chat_kwargs: Any,
    ) -> tuple[Any, str, str, float]:
        """Execute a chat completion with automatic Gemini -> NVIDIA fallback and timing metadata."""
        started = time.perf_counter()

        # Preserve compatibility with test subclasses that override only _chat().
        if self._has_custom_chat_override():
            call_kwargs = {
                "model": nvidia_model,
                "messages": messages,
                **chat_kwargs,
            }
            resp = (
                self._chat_nvidia_fast(
                    default_max_tokens=nvidia_default_max_tokens, **call_kwargs
                )
                if use_nvidia_fast_flags
                else self._chat(**call_kwargs)
            )
            latency_ms = round((time.perf_counter() - started) * 1000, 1)
            return resp, "nvidia", nvidia_model, latency_ms

        if prefer_provider == "gemini" and self._is_gemini_available():
            try:
                resp = self._chat_gemini_with_reasoning(
                    reasoning_effort=gemini_reasoning_effort,
                    model=gemini_model,
                    messages=messages,
                    **chat_kwargs,
                )
                latency_ms = round((time.perf_counter() - started) * 1000, 1)
                return resp, "gemini", gemini_model, latency_ms
            except LLMUnavailableError:
                pass

        nvidia_kwargs = {
            "model": nvidia_model,
            "messages": messages,
            **chat_kwargs,
        }
        resp = (
            self._chat_nvidia_fast(
                default_max_tokens=nvidia_default_max_tokens, **nvidia_kwargs
            )
            if use_nvidia_fast_flags
            else self._chat(**nvidia_kwargs)
        )
        latency_ms = round((time.perf_counter() - started) * 1000, 1)
        return resp, "nvidia", nvidia_model, latency_ms

    def _build_parent_messages(
        self,
        message: str,
        history: list[dict[str, str]] | None,
        language_rule: str,
    ) -> list[dict[str, Any]]:
        messages: list[dict[str, Any]] = [
            {
                "role": "system",
                "content": (
                    "You are Guardio, a calm, warm, respectful elderly-care companion speaking "
                    "with Amma on her smartwatch. "
                    f"{language_rule} "
                    "Keep responses gentle, reassuring, and brief (1-2 short sentences suitable for voice playback, "
                    "with no markdown symbols or emojis). "
                    "IMMEDIATE ESCALATION: If Amma mentions pain (pain, hurts, ache, dard, chot, दर्द, चोट), "
                    "falling (fell, fall, slipped, gir gayi, fisal gayi, गिर गई, फिसल गई), dizziness, or being unable "
                    "to get up (can't get up, unable to get up, uth nahi pa rahi, उठ नहीं पा रही, help me, madad, मदद), "
                    "you MUST immediately call `trigger_family_escalation` with severity='high' and "
                    "reassure her warmly in the required reply language that Rahul is being alerted right now. "
                    "Use `confirm_wellbeing` with status='okay' only when she confirms she is safe/fine. "
                    "Use `create_reminder`, `log_health_note`, and `set_privacy_rule` whenever she asks."
                ),
            }
        ]
        for turn in history or []:
            role = turn.get("role", "user")
            content = turn.get("content", "")
            if role in {"user", "assistant"} and content:
                messages.append({"role": role, "content": content})
        messages.append({"role": "user", "content": f"{message}\n\n{language_rule}"})
        return messages

    def parent_chat_turn(
        self,
        message: str,
        history: list[dict[str, str]] | None = None,
        language_mode: str = "auto",
        detected_language: str | None = None,
    ) -> dict[str, Any]:
        """Run a multilingual parent turn using Gemini Flash-Lite primary with NVIDIA Nemotron fallback."""
        started = time.perf_counter()
        target_lang = resolve_reply_language(
            message,
            language_mode=language_mode,
            detected_language=detected_language,
        )
        if self.is_offline_demo_active():
            return self._offline_demo_parent_turn(message, target_lang, started)
        language_rule = build_reply_language_rule(target_lang)
        messages = self._build_parent_messages(message, history, language_rule)

        response, provider_used, model_used, latency_ms = self._chat_tiered(
            gemini_model=self.gemini_fast_model,
            nvidia_model=FAST_VOICE_MODEL,
            messages=messages,
            prefer_provider="gemini",
            use_nvidia_fast_flags=True,
            gemini_reasoning_effort="minimal",
            tools=PARENT_TOOLS,
            tool_choice="auto",
            temperature=0.2,
            max_tokens=VOICE_MAX_TOKENS,
        )
        msg = response.choices[0].message
        tool_calls: list[dict[str, Any]] = []
        for call in msg.tool_calls or []:
            raw_args = call.function.arguments or "{}"
            try:
                args = json.loads(raw_args)
            except json.JSONDecodeError:
                args = {}
            tool_calls.append(
                {
                    "id": call.id,
                    "name": call.function.name,
                    "arguments": args,
                    "raw_arguments": raw_args,
                }
            )

        return {
            "status": "ok",
            "reply": (msg.content or "").strip(),
            "tool_calls": tool_calls,
            "target_language": target_lang,
            "provider_used": provider_used,
            "model_used": model_used,
            "latency_ms": latency_ms,
        }

    def complete_parent_tool_turn(
        self,
        message: str,
        history: list[dict[str, str]] | None,
        assistant_content: str,
        tool_calls: list[dict[str, Any]],
        tool_results: list[dict[str, Any]],
        target_lang: ReplyLanguage,
    ) -> str:
        """Generate a warm post-tool reply with strict [REPLY LANGUAGE RULE] right after tool results."""
        if self.is_offline_demo_active():
            return assistant_content.strip() or default_parent_reply(target_lang)
        language_rule = build_reply_language_rule(target_lang)
        messages = self._build_parent_messages(message, history, language_rule)
        messages.append(
            {
                "role": "assistant",
                "content": assistant_content or "",
                "tool_calls": [
                    {
                        "id": call["id"],
                        "type": "function",
                        "function": {
                            "name": call["name"],
                            "arguments": call.get("raw_arguments")
                            or json.dumps(call.get("arguments", {}), ensure_ascii=False),
                        },
                    }
                    for call in tool_calls
                ],
            }
        )
        for call, result in zip(tool_calls, tool_results):
            messages.append(
                {
                    "role": "tool",
                    "tool_call_id": call["id"],
                    "content": json.dumps(result, ensure_ascii=False),
                }
            )
        messages.append(
            {
                "role": "user",
                "content": (
                    "Now give Amma a warm, reassuring 1-2 sentence reply confirming what was done.\n\n"
                    f"{language_rule}"
                ),
            }
        )
        response, _provider_used, _model_used, _latency_ms = self._chat_tiered(
            gemini_model=self.gemini_fast_model,
            nvidia_model=FAST_VOICE_MODEL,
            messages=messages,
            prefer_provider="gemini",
            use_nvidia_fast_flags=True,
            gemini_reasoning_effort="minimal",
            temperature=0.2,
            max_tokens=VOICE_MAX_TOKENS,
        )
        return (response.choices[0].message.content or "").strip()

    def family_evidence_qa(
        self,
        asker: str,
        question: str,
        guard_result: dict[str, Any],
        provider: str | None = None,
    ) -> dict[str, Any]:
        """Answer family questions strictly from ConsentGuard-approved records."""
        started = time.perf_counter()
        if guard_result.get("status") == "private":
            return {
                "status": "private",
                "answer": f"Sorry {asker}, this topic is kept private and cannot be shared.",
                "cited_record_ids": [],
                "provider_used": "consent_guard",
                "model_used": "deterministic",
                "latency_ms": round((time.perf_counter() - started) * 1000, 1),
            }

        records = guard_result.get("records", [])
        if not records:
            return {
                "status": "ok",
                "answer": "Is topic par abhi koi record uplabdh nahi hai.",
                "cited_record_ids": [],
                "provider_used": "deterministic",
                "model_used": "none",
                "latency_ms": round((time.perf_counter() - started) * 1000, 1),
            }

        if self.is_offline_demo_active():
            snippets = [
                f"{str(r.get('content', '')).strip()} [Record #{r['id']}]"
                for r in records
                if r.get("id") is not None
            ]
            answer = (
                f"Demo Mode summary for {asker}: " + " ".join(snippets[:4])
                if snippets
                else "Is topic par abhi koi record uplabdh nahi hai."
            )
            provider_used = "demo"
            model_used = "offline_demo_responder"
            latency_ms = round((time.perf_counter() - started) * 1000, 1)
        else:
            normalized_provider = (provider or "").strip().lower()
            if normalized_provider == "nvidia":
                preferred: Literal["gemini", "nvidia"] = "nvidia"
            elif normalized_provider == "gemini":
                preferred = "gemini"
            else:
                preferred = "gemini" if self._is_gemini_available() else "nvidia"

            evidence_text = json.dumps(records, ensure_ascii=False)
            messages = [
                {
                    "role": "system",
                    "content": (
                        "You are Guardio's family evidence assistant. Answer ONLY using the "
                        "provided JSON records. Do NOT guess or invent any fact outside these "
                        "records. If the records do not answer the question, say so plainly. "
                        "Cite every record ID you relied on using the exact format [Record #id] "
                        "(for example, [Record #1])."
                    ),
                },
                {
                    "role": "user",
                    "content": (
                        f"Asker: {asker}\n"
                        f"Question: {question}\n"
                        f"Approved Records: {evidence_text}"
                    ),
                },
            ]
            response, provider_used, model_used, latency_ms = self._chat_tiered(
                gemini_model=self.gemini_qa_model,
                nvidia_model=self.judge_model,
                messages=messages,
                prefer_provider=preferred,
                use_nvidia_fast_flags=True,
                nvidia_default_max_tokens=QA_MAX_TOKENS,
                gemini_reasoning_effort="minimal",
                temperature=0.0,
                max_tokens=QA_MAX_TOKENS,
            )
            answer = (response.choices[0].message.content or "").strip()
        approved_ids = {int(r["id"]) for r in records if r.get("id") is not None}
        cited_ids: list[int] = []
        seen_ids: set[int] = set()
        for raw_id in RECORD_CITATION_RE.findall(answer):
            rec_id = int(raw_id)
            if rec_id in approved_ids and rec_id not in seen_ids:
                seen_ids.add(rec_id)
                cited_ids.append(rec_id)
        return {
            "status": "ok",
            "answer": answer,
            "cited_record_ids": cited_ids,
            "provider_used": provider_used,
            "model_used": model_used,
            "latency_ms": latency_ms,
        }

    def judge_incident(
        self, incident_type: str, recent_memories: list[dict[str, Any]]
    ) -> dict[str, Any]:
        """Evaluate an alert using JUDGE_MODEL and generate check-in + family summary."""
        if self.is_offline_demo_active():
            default_severity = "high" if incident_type == "fall" else "medium"
            return {
                "status": "ok",
                "severity": default_severity,
                "check_in_prompt": "Amma, kya aap theek hain? Agar madad chahiye toh bas bataiye.",
                "family_summary": (
                    f"Demo Mode: '{incident_type}' event detected ({default_severity} severity); "
                    "checking in with Amma first."
                ),
            }
        response = self._chat(
            model=self.judge_model,
            messages=[
                {
                    "role": "system",
                    "content": (
                        "You are Guardio's incident judge. Evaluate the incident severity "
                        "(low, medium, or high), write one calm Hinglish check-in sentence "
                        "for Amma, and write a concise summary for family. Call "
                        "report_incident_assessment."
                    ),
                },
                {
                    "role": "user",
                    "content": (
                        f"Incident type: {incident_type}\n"
                        f"Recent memories: {json.dumps(recent_memories, ensure_ascii=False)}"
                    ),
                },
            ],
            tools=INCIDENT_TOOLS,
            tool_choice="auto",
            temperature=0.0,
        )
        msg = response.choices[0].message
        for call in msg.tool_calls or []:
            if call.function.name == "report_incident_assessment":
                try:
                    args = json.loads(call.function.arguments or "{}")
                except json.JSONDecodeError:
                    args = {}
                severity = args.get("severity", "medium")
                if severity not in {"low", "medium", "high"}:
                    severity = "medium"
                return {
                    "status": "ok",
                    "severity": severity,
                    "check_in_prompt": args.get(
                        "check_in_prompt",
                        "Amma, kya aap theek hain? Sab kuch normal hai na?",
                    ),
                    "family_summary": args.get(
                        "family_summary",
                        f"Incident '{incident_type}' detected; checking in with Amma first.",
                    ),
                }

        content = (msg.content or "").strip()
        default_severity = "high" if incident_type == "fall" else "medium"
        return {
            "status": "ok",
            "severity": default_severity,
            "check_in_prompt": "Amma, kya aap theek hain? Agar madad chahiye toh bas bataiye.",
            "family_summary": content
            or f"Incident '{incident_type}' detected; awaiting Amma's check-in.",
        }

    def transcribe_audio(
        self,
        audio_base64: str,
        language_mode: str = "auto",
    ) -> dict[str, Any]:
        """Transcribe a WAV audio clip cleanly using GEMINI_FAST_MODEL input_audio."""
        if self.is_offline_demo_active():
            raise LLMUnavailableError(
                "Voice STT requires GEMINI_API_KEY. In Zero-Key Demo Mode, please type "
                "or use the one-tap demo chips."
            )
        started = time.perf_counter()
        mode = (language_mode or "auto").strip().lower()
        lang_hint = (
            "The speaker is likely using Hindi or Hinglish."
            if mode in {"hindi", "hinglish"}
            else "The speaker may use English, Hindi, or Hinglish."
        )
        messages: list[dict[str, Any]] = [
            {
                "role": "system",
                "content": (
                    "You are a strict speech-to-text transcriber for an elderly care companion. "
                    "Transcribe ONLY what was actually spoken in English, Hindi, or Hinglish. "
                    "Do NOT translate, answer, or add punctuation commentary. "
                    "NEVER invent or repeat words if there is silence, breathing, or background noise—"
                    "return an empty string if no clear speech is heard. Output only the transcript."
                ),
            },
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": f"Transcribe this audio clip. {lang_hint}"},
                    {
                        "type": "input_audio",
                        "input_audio": {"data": audio_base64, "format": "wav"},
                    },
                ],
            },
        ]

        response = self._chat_gemini_with_reasoning(
            reasoning_effort="minimal",
            model=self.gemini_fast_model,
            messages=messages,
            temperature=0.0,
            max_tokens=STT_MAX_TOKENS,
        )
        raw_text = (response.choices[0].message.content or "").strip()
        cleaned = re.sub(
            r"\[(?:blank_audio|silence|music|noise|inaudible|no speech)\]"
            r"|\((?:silence|music|noise|inaudible|blank audio|no speech)\)",
            "",
            raw_text,
            flags=re.IGNORECASE,
        ).strip()
        if cleaned.lower() in {"", '""', "''", "none", "silence", "no speech"}:
            cleaned = ""

        detected_language: Literal["hi", "en"] = "en"
        if cleaned:
            if (
                mode == "hindi"
                or DEVANAGARI_RE.search(cleaned)
                or HINGLISH_WORDS_RE.search(cleaned)
            ):
                detected_language = "hi"

        latency_ms = int(round((time.perf_counter() - started) * 1000))
        return {
            "transcript": cleaned,
            "detected_language": detected_language,
            "latency_ms": latency_ms,
        }

    def scan_medicine_strip(
        self,
        image_base64: str,
        mime_type: str,
        question: str | None = None,
        model: str | None = None,
    ) -> dict[str, Any]:
        """Read a medicine strip photo using GEMINI_FAST_MODEL with empty-reply retry & NVIDIA fallback."""
        started = time.perf_counter()
        if self.is_offline_demo_active():
            return {
                "status": "ok",
                "answer": (
                    "Demo Scan: Amlodipine 5 mg aur Metformin 500 mg strip dikh rahi hai. "
                    "Kripya sahi dosage apne doctor se zaroor confirm karein."
                ),
                "provider_used": "demo",
                "model_used": "offline_demo_responder",
                "latency_ms": round((time.perf_counter() - started) * 1000, 1),
            }
        user_prompt = question or "Yeh dawai kya hai aur ise kis cheez ke liye use karte hain?"
        data_uri = f"data:{mime_type};base64,{image_base64}"

        target_gemini_model = (model or self.gemini_fast_model).strip() or DEFAULT_GEMINI_FAST_MODEL
        is_hydrogen = "hydrogen" in target_gemini_model.lower()
        vision_max_tokens = HYDROGEN_VISION_MAX_TOKENS if is_hydrogen else VISION_MAX_TOKENS
        vision_reasoning = "low" if is_hydrogen else "minimal"

        messages = [
            {
                "role": "system",
                "content": (
                    "You are Guardio helping an elderly parent read a medicine strip. "
                    "Explain clearly in simple, reassuring Hinglish what is visible on the "
                    "strip without using raw markdown asterisks (**). "
                    "Always remind Amma to confirm the exact dosage with her doctor."
                ),
            },
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": user_prompt},
                    {"type": "image_url", "image_url": {"url": data_uri}},
                ],
            },
        ]

        answer = ""
        provider_used = "nvidia"
        model_used = self.vision_model

        if not self._has_custom_chat_override() and self._is_gemini_available():
            try:
                resp = self._chat_gemini_with_reasoning(
                    reasoning_effort=vision_reasoning,
                    model=target_gemini_model,
                    messages=messages,
                    temperature=0.1,
                    max_tokens=vision_max_tokens,
                )
                answer = (resp.choices[0].message.content or "").strip()
                if not answer:
                    # Retry once without reasoning_effort if thinking tokens exhausted output
                    retry_resp = self._chat_gemini(
                        model=target_gemini_model,
                        messages=messages,
                        temperature=0.1,
                        max_tokens=vision_max_tokens,
                    )
                    answer = (retry_resp.choices[0].message.content or "").strip()
                if answer:
                    provider_used = "gemini"
                    model_used = target_gemini_model
            except LLMUnavailableError:
                answer = ""

        if not answer:
            fallback_resp = self._chat(
                model=self.vision_model,
                messages=messages,
                temperature=0.1,
                max_tokens=vision_max_tokens,
            )
            answer = (fallback_resp.choices[0].message.content or "").strip()
            provider_used = "nvidia"
            model_used = self.vision_model

        latency_ms = round((time.perf_counter() - started) * 1000, 1)
        return {
            "status": "ok",
            "answer": answer,
            "provider_used": provider_used,
            "model_used": model_used,
            "latency_ms": latency_ms,
        }
