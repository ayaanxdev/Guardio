"""FastAPI application for Guardio elderly-care AI companion."""

import asyncio
import base64
import inspect
import io
import json
import os
import re
import secrets
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Literal

import edge_tts
from dotenv import load_dotenv
from fastapi import Body, Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field
from sqlmodel import Session, delete, select

from consent_guard import ConsentGuard
from llm_router import (
    DEVANAGARI_RE,
    LLMRouter,
    LLMUnavailableError,
    ReplyLanguage,
    default_parent_reply,
    is_demo_mode_enabled,
    resolve_reply_language,
)
from notifications import notify_telegram_caregivers
from models import (
    AuditLog,
    ConsentRule,
    Escalation,
    Memory,
    Reminder,
    TelemetryEvent,
    WatchTurn,
    get_session,
    init_db,
    utc_now,
)
from scheduler import (
    CONTACTS,
    ESCALATION_TIMEOUT_SECONDS,
    advance_escalations,
    as_utc,
    create_scheduler,
    respond_to_escalation,
    schedule_wake_reminders,
    sweep_due_reminders,
)

load_dotenv(dotenv_path=Path(__file__).resolve().parent / ".env")

_llm_router = LLMRouter()


def get_llm_router() -> LLMRouter:
    """Dependency returning the configured LLMRouter."""
    return _llm_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Initialize SQLite schema and manage APScheduler lifecycle."""
    init_db()
    sched = create_scheduler()
    sched.start()
    app.state.scheduler = sched
    prewarm_task = asyncio.create_task(_deferred_prewarm_tts_cache())
    app.state.tts_prewarm_task = prewarm_task
    try:
        yield
    finally:
        if not prewarm_task.done():
            prewarm_task.cancel()
            try:
                await prewarm_task
            except asyncio.CancelledError:
                pass
        if sched.running:
            sched.shutdown(wait=False)


app = FastAPI(title="Guardio API", version="1.0.1", lifespan=lifespan)

_DEFAULT_CORS_ORIGINS = "http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000"
_cors_origins = [
    origin.strip()
    for origin in os.getenv("CORS_ORIGINS", _DEFAULT_CORS_ORIGINS).split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(LLMUnavailableError)
async def llm_unavailable_handler(_request, exc: LLMUnavailableError):
    """Return explicit 503 status whenever the LLM backend fails."""
    return JSONResponse(
        status_code=503,
        content={"status": "llm_unavailable", "detail": str(exc)},
    )


class ParentTurnRequest(BaseModel):
    message: str
    history: list[dict[str, str]] = Field(default_factory=list)
    source: str = "watch"
    language_mode: str = "auto"
    detected_language: str | None = None


class VoiceSpeakRequest(BaseModel):
    text: str
    language: str | None = "auto"


class WatchTurnCreateRequest(BaseModel):
    speaker: Literal["Amma", "Guardio", "System"] = "Guardio"
    text: str
    tool_badges: list[str] = Field(default_factory=list)
    source: str = "watch"


class FamilyAskRequest(BaseModel):
    asker: str
    topic: str
    question: str
    provider: Literal["nvidia", "gemini"] | None = None


class DeviceEventRequest(BaseModel):
    event: Literal["wake", "fall", "vitals", "missed_wake"]
    payload: dict[str, Any] = Field(default_factory=dict)


class EscalationRespondRequest(BaseModel):
    responder: str
    action: Literal["accept", "decline"]


class FastForwardRequest(BaseModel):
    seconds: int = 60


def _parse_due_at(raw_due_at: str | None) -> datetime | None:
    if not raw_due_at:
        return None
    try:
        return datetime.fromisoformat(raw_due_at.replace("Z", "+00:00"))
    except ValueError:
        return None


_DISTRESS_PATTERN = re.compile(
    r"(?:\b(?:"
    r"gir\s+gayi|gir\s+gaya|giri|gir\s+pad|fall|fell(?:\s+down)?|slipped|"
    r"fisal\s+gayi|fisal\s+gaya|dard|pain|hurts?|ache|chot|injury|injured|"
    r"uth\s+nahi(?:\s+pa\s+rahi|\s+pa\s+raha|\s+sakti|\s+sakta)?|"
    r"can'?t\s+get\s+up|cannot\s+get\s+up|unable\s+to\s+get\s+up|"
    r"khada\s+nahi|khadi\s+nahi|help(?:\s+me)?|bachao|madad|sos|emergency|"
    r"chakkar|dizzy|dizziness|faint(?:ed|ing)?|behosh|"
    r"chest\s+pain|sa?ns\s+nahi|can'?t\s+breathe|"
    r"bidde|biddidini|novu|tale\s+suttu|sahaya|elalu\s+aguttilla|"
    r"vizhundhen|vilundhen|vali|thalai\s+suthal|udhavi|ezhundhirukka\s+mudiyala|"
    r"padipoyanu|noppi|tala\s+tirugutundi|sahayam|levalekapotunnanu"
    r")\b|"
    r"(?:गिर\s*गई|गिर\s*गया|फिसल\s*गई|फिसल\s*गया|दर्द|चोट|उठ\s*नहीं|बचाओ|मदद|चक्कर|बेहोश|"
    r"ಬಿದ್ದೆ|ಬಿದ್ದು|ನೋವು|ತಲೆ\s*ಸುತ್ತು|ಸಹಾಯ|ಏಳಲು\s*ಆಗುತ್ತಿಲ್ಲ|"
    r"விழுந்து|வலி|தலை\s*சுற்றல்|உதவி|எழுந்திருக்க\s*முடியல|"
    r"పడిపోయాను|నొప్పి|తల\s*తిరుగుతుంది|సహాయం|లేవలేకపోతున్నాను))",
    re.IGNORECASE,
)
_NEGATED_DISTRESS_PATTERN = re.compile(
    r"(?:\b(?:"
    r"didn'?t\s+fall|did\s+not\s+fall|not\s+fallen|giri\s+nahi|gira\s+nahi|"
    r"nahi\s+giri|nahi\s+gira|no\s+pain|dard\s+nahi|koi\s+dard\s+nahi|"
    r"chot\s+nahi|chakkar\s+nahi|no\s+dizziness|not\s+hurt|"
    r"no\s+help\s+needed|don'?t\s+need\s+help|madad\s+nahi|"
    r"i\s+am\s+fine|i'?m\s+fine|main\s+(?:bilkul\s+)?theek\s+(?:hoon|hu|hun)|"
    r"sab\s+theek|"
    r"novu\s+illa|chennagiddene|biddilla|"
    r"vali\s+illai|nalla\s+irukken|"
    r"noppi\s+ledu|bagunnanu"
    r")\b|"
    r"(?:नहीं\s*गिरी|नहीं\s*गिरा|दर्द\s*नहीं|मैं\s*(?:बिल्कुल\s*)?ठीक\s*हूँ|"
    r"ನೋವು\s*ಇಲ್ಲ|ಚೆನ್ನಾಗಿದ್ದೇನೆ|"
    r"வலி\s*இல்லை|நல்லா\s*இருக்கேன்|"
    r"నొప్పి\s*లేదు|బాగున్నాను))",
    re.IGNORECASE,
)

_SOS_REASSURANCE_REPLIES: dict[ReplyLanguage, str] = {
    "hindi": "अम्मा, घबराइए मत, मैं यहीं हूँ। मैंने अभी राहुल को अलर्ट भेज दिया है, मदद तुरंत आ रही है।",
    "hinglish": "अम्मा, घबराइए मत, मैं यहीं हूँ। मैंने राहुल को तुरंत alert भेज दिया है, help अभी आ रही है।",
    "english": "Don't worry Amma, I am right here with you. I have alerted Rahul immediately and help is on the way.",
}

_PREWARM_TTS_PHRASES: tuple[tuple[str, str], ...] = (
    ("नमस्ते अम्मा, आप कैसी हैं आज? आपने सुबह की दवाई ले ली?", "hi"),
    ("नमस्ते अम्मा, आप कैसी हैं आज? आपने सुबह की BP tablet ले ली?", "hi"),
    ("अम्मा, क्या आप ठीक हैं? क्या आप आराम से उठ सकती हैं?", "hi"),
    ("Amma, are you okay? Can you get up?", "en"),
    (_SOS_REASSURANCE_REPLIES["hindi"], "hi"),
    (_SOS_REASSURANCE_REPLIES["hinglish"], "hi"),
    (_SOS_REASSURANCE_REPLIES["english"], "en"),
)

_TTS_CACHE_MAX_SIZE = 128
_tts_audio_cache: dict[tuple[str, str], bytes] = {}


def _is_sos_emergency(message: str) -> bool:
    return bool(_DISTRESS_PATTERN.search(message)) and not bool(
        _NEGATED_DISTRESS_PATTERN.search(message)
    )


def _escalate_to_family(
    session: Session,
    reason: str,
    severity: str = "high",
    incident_type: str = "sos",
) -> Escalation:
    """Immediately advance an active check-in or open a waiting_contact escalation."""
    clean_reason = reason.strip() or "Amma reported pain or inability to get up via watch."
    active = session.exec(
        select(Escalation)
        .where(Escalation.status != "resolved")
        .order_by(Escalation.id.desc())
    ).first()

    if active is not None:
        if active.status == "checking_parent":
            active.status = "waiting_contact"
            active.current_contact_index = 0
            active.next_timeout_at = utc_now() + timedelta(seconds=ESCALATION_TIMEOUT_SECONDS)
        active.severity = severity
        active.family_summary = clean_reason
        esc = active
    else:
        esc = Escalation(
            incident_type=incident_type,
            status="waiting_contact",
            current_contact_index=0,
            next_timeout_at=utc_now() + timedelta(seconds=ESCALATION_TIMEOUT_SECONDS),
            severity=severity,
            check_in_prompt="Are you okay? Can you get up?",
            family_summary=clean_reason,
        )

    session.add(esc)
    session.add(Memory(category="health", content=f"SOS Escalation: {clean_reason}"))
    session.commit()
    session.refresh(esc)
    if esc.status in {"waiting_contact", "failsafe_notify_all"}:
        target_label = (
            CONTACTS[esc.current_contact_index]
            if esc.status == "waiting_contact" and 0 <= esc.current_contact_index < len(CONTACTS)
            else "All Family (Failsafe)"
        )
        notify_telegram_caregivers(esc, target_label)
    return esc


def trigger_sos(
    session: Session,
    reason: str,
    severity: str = "high",
    incident_type: str = "sos",
) -> dict[str, Any]:
    """Immediately persist an SOS escalation in SQLite and return the action payload."""
    if severity not in {"medium", "high"}:
        severity = "high"
    esc = _escalate_to_family(
        session,
        reason=reason,
        severity=severity,
        incident_type=incident_type,
    )
    return {
        "tool": "trigger_family_escalation",
        "escalation_id": esc.id,
        "status": esc.status,
        "severity": esc.severity,
        "notified_contact": (
            CONTACTS[esc.current_contact_index]
            if esc.status == "waiting_contact" and 0 <= esc.current_contact_index < len(CONTACTS)
            else "all"
        ),
    }


def _format_tool_badges(actions: list[dict[str, Any]]) -> list[str]:
    """Convert executed parent tool payloads into concise UI badge labels."""
    badges: list[str] = []
    for action in actions:
        if action.get("ignored"):
            continue
        tool = action.get("tool")
        if tool == "create_reminder":
            label = "Reminder Set"
        elif tool == "set_privacy_rule":
            label = "Privacy Rule Added"
        elif tool == "log_health_note":
            label = "Health Note Logged"
        elif tool == "trigger_family_escalation":
            label = "Family Escalated"
        elif tool == "confirm_wellbeing":
            label = "Family Escalated" if action.get("escalated") else "Wellbeing Confirmed"
        else:
            label = str(tool or "").replace("_", " ").strip()
        if label and label not in badges:
            badges.append(label)
    return badges


def _serialize_watch_turn(turn: WatchTurn) -> dict[str, Any]:
    try:
        badges = json.loads(turn.tool_badges or "[]")
        if not isinstance(badges, list):
            badges = []
    except json.JSONDecodeError:
        badges = []
    return {
        "id": turn.id,
        "speaker": turn.speaker,
        "text": turn.text,
        "tool_badges": [str(b) for b in badges],
        "source": turn.source,
        "created_at": turn.created_at.isoformat(),
    }


_HEALTH_RESTRICTED_SOURCES = frozenset({"watch_sos", "watch_checkin"})
_HEALTH_RESTRICTED_BADGES = frozenset(
    {"Health Note Logged", "Family Escalated", "Wellbeing Confirmed"}
)
_REMINDER_RESTRICTED_BADGES = frozenset({"Reminder Set"})
_HEALTH_KEYWORD_RE = re.compile(
    r"\b(?:bp|blood\s+pressure|sugar|dawai|medicine|tablet|goli|doctor|pain|dard|chakkar)\b",
    re.IGNORECASE,
)

_MAX_MEDICINE_UPLOAD_BYTES = 5 * 1024 * 1024  # 5 MB
_ALLOWED_MEDICINE_MIME_TYPES = frozenset({"image/jpeg", "image/png", "image/webp"})
_MAX_VOICE_UPLOAD_BYTES = 10 * 1024 * 1024  # 10 MB


def _require_demo_mode() -> None:
    """Block demo-only endpoints when DEMO_MODE is explicitly disabled."""
    if not is_demo_mode_enabled():
        raise HTTPException(
            status_code=403,
            detail="Demo endpoints are disabled (DEMO_MODE=false).",
        )


def _should_redact_watch_turn(
    turn: dict[str, Any], health_allowed: bool, reminders_allowed: bool
) -> bool:
    badges = set(turn.get("tool_badges") or [])
    if not health_allowed:
        source = str(turn.get("source") or "").strip().lower()
        text = str(turn.get("text") or "")
        if (
            source in _HEALTH_RESTRICTED_SOURCES
            or bool(badges & _HEALTH_RESTRICTED_BADGES)
            or _is_sos_emergency(text)
            or bool(_HEALTH_KEYWORD_RE.search(text))
        ):
            return True
    if not reminders_allowed and bool(badges & _REMINDER_RESTRICTED_BADGES):
        return True
    return False


def _get_recent_watch_turns(session: Session, limit: int = 30) -> list[dict[str, Any]]:
    rows = session.exec(
        select(WatchTurn).order_by(WatchTurn.id.desc()).limit(limit)
    ).all()
    rows.reverse()
    return [_serialize_watch_turn(t) for t in rows]


def _get_watch_transcript_for_actor(
    session: Session, limit: int = 30, actor: str | None = None
) -> tuple[list[dict[str, Any]], bool]:
    """Return recent watch turns, deterministically redacted when actor is provided."""
    turns = _get_recent_watch_turns(session, limit=limit)
    clean_actor = (actor or "").strip()
    if not clean_actor:
        return turns, False

    guard = ConsentGuard(session)
    health_allowed = guard.is_allowed(clean_actor, "health")
    reminders_allowed = guard.is_allowed(clean_actor, "reminders")
    if health_allowed and reminders_allowed:
        return turns, False

    filtered = [
        turn
        for turn in turns
        if not _should_redact_watch_turn(turn, health_allowed, reminders_allowed)
    ]
    return filtered, len(filtered) < len(turns)


def _execute_parent_tool(
    session: Session, name: str, args: dict[str, Any]
) -> dict[str, Any]:
    if name == "create_reminder":
        reminder = Reminder(
            text=str(args.get("text", "")).strip() or "Reminder",
            due_at=_parse_due_at(args.get("due_at")),
            after_wake_minutes=args.get("after_wake_minutes"),
            status="pending",
        )
        session.add(reminder)
        session.commit()
        session.refresh(reminder)
        return {"tool": name, "reminder_id": reminder.id, "text": reminder.text}

    if name == "log_health_note":
        memory = Memory(
            category=str(args.get("category", "health")).strip() or "health",
            content=str(args.get("content", "")).strip(),
        )
        session.add(memory)
        session.commit()
        session.refresh(memory)
        return {"tool": name, "memory_id": memory.id, "category": memory.category}

    if name == "set_privacy_rule":
        rule = ConsentRule(
            blocked_person=str(args.get("blocked_person", "")).strip(),
            topic=str(args.get("topic", "")).strip(),
            effect="forbid",
        )
        session.add(rule)
        session.commit()
        session.refresh(rule)
        return {
            "tool": name,
            "rule_id": rule.id,
            "blocked_person": rule.blocked_person,
            "topic": rule.topic,
        }

    if name == "confirm_wellbeing":
        status_val = str(args.get("status", "okay")).strip()
        note_val = str(args.get("note", "Amma confirmed wellbeing.")).strip()

        if status_val.lower() in {"needs_help", "not_okay", "emergency", "help", "injured", "pain"}:
            esc = _escalate_to_family(session, reason=note_val, severity="high")
            return {
                "tool": name,
                "status": status_val,
                "escalated": True,
                "escalation_id": esc.id,
                "notified_contact": (
                    CONTACTS[esc.current_contact_index]
                    if esc.status == "waiting_contact" and 0 <= esc.current_contact_index < len(CONTACTS)
                    else "all"
                ),
            }

        memory = Memory(category="wellbeing", content=f"{status_val}: {note_val}")
        session.add(memory)

        resolved_ids: list[int] = []
        active_checkins = session.exec(
            select(Escalation).where(Escalation.status == "checking_parent")
        ).all()
        for esc in active_checkins:
            esc.status = "resolved"
            esc.responder = "Amma"
            esc.next_timeout_at = None
            session.add(esc)
            if esc.id is not None:
                resolved_ids.append(esc.id)

        session.commit()
        return {
            "tool": name,
            "status": status_val,
            "escalated": False,
            "resolved_escalation_ids": resolved_ids,
        }

    if name == "trigger_family_escalation":
        reason_val = str(args.get("reason", "Amma needs help urgently.")).strip()
        severity_val = str(args.get("severity", "high")).strip()
        return trigger_sos(session, reason=reason_val, severity=severity_val)

    return {"tool": name, "ignored": True}


def _serialize_escalation(esc: Escalation) -> dict[str, Any]:
    current_contact = (
        CONTACTS[esc.current_contact_index]
        if esc.status == "waiting_contact" and 0 <= esc.current_contact_index < len(CONTACTS)
        else None
    )
    return {
        "id": esc.id,
        "incident_type": esc.incident_type,
        "status": esc.status,
        "current_contact_index": esc.current_contact_index,
        "current_contact": current_contact,
        "next_timeout_at": esc.next_timeout_at.isoformat() if esc.next_timeout_at else None,
        "severity": esc.severity,
        "check_in_prompt": esc.check_in_prompt,
        "family_summary": esc.family_summary,
        "responder": esc.responder,
        "created_at": esc.created_at.isoformat(),
    }


_EMOJI_RE = re.compile(
    "["
    "\U0001F1E6-\U0001F1FF"
    "\U0001F300-\U0001F5FF"
    "\U0001F600-\U0001F64F"
    "\U0001F680-\U0001F6FF"
    "\U0001F700-\U0001F77F"
    "\U0001F780-\U0001F7FF"
    "\U0001F800-\U0001F8FF"
    "\U0001F900-\U0001F9FF"
    "\U0001FA00-\U0001FAFF"
    "\u2600-\u27BF"
    "\u200D\uFE0E\uFE0F"
    "]+",
    flags=re.UNICODE,
)


def _clean_text_for_tts(text: str) -> str:
    """Strip markdown formatting characters and emojis before neural TTS synthesis."""
    cleaned = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    cleaned = _EMOJI_RE.sub(" ", cleaned)
    cleaned = re.sub(r"[*_`#~]", "", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def _normalize_telemetry_provider(provider: str | None) -> str:
    """Normalize provider label into telemetry categories (python | gemini | nvidia | edge_tts)."""
    raw = (provider or "").strip().lower()
    if raw in {"gemini", "nvidia", "edge_tts", "python", "demo"}:
        return raw
    if raw in {"deterministic", "consent_guard", "python_sos_fastpath"}:
        return "python"
    return raw or "python"


def log_telemetry(
    session: Any,
    pipeline: str,
    provider: str,
    model: str,
    latency_ms: int | float,
    status: str = "ok",
    meta: dict[str, Any] | None = None,
) -> None:
    """Safely persist a TelemetryEvent without ever breaking or slowing main endpoints."""
    if not isinstance(session, Session):
        return
    try:
        event = TelemetryEvent(
            pipeline=pipeline,
            provider=_normalize_telemetry_provider(provider),
            model=str(model or "unknown"),
            latency_ms=max(0, int(round(latency_ms))),
            status=status if status in {"ok", "fallback", "error"} else "ok",
            meta_json=json.dumps(meta, ensure_ascii=False) if meta is not None else None,
        )
        session.add(event)
        session.commit()
    except Exception:
        try:
            session.rollback()
        except Exception:
            pass


async def _synthesize_edge_tts(text: str, voice: str, rate: str = "-8%") -> bytes:
    """Stream neural MP3 audio from edge-tts entirely in memory."""
    communicate = edge_tts.Communicate(text, voice, rate=rate)
    buffer = io.BytesIO()
    async for chunk in communicate.stream():
        if chunk.get("type") == "audio" and chunk.get("data"):
            buffer.write(chunk["data"])
    audio_bytes = buffer.getvalue()
    if not audio_bytes:
        raise RuntimeError(f"Empty audio stream from edge-tts for voice '{voice}'.")
    return audio_bytes


def _candidate_voices_for(cleaned_text: str, lang_hint: str) -> tuple[str, ...]:
    use_hindi_voice = lang_hint in {"hi", "hi-in", "hindi"} or bool(
        DEVANAGARI_RE.search(cleaned_text)
    )
    return (
        ("hi-IN-SwaraNeural",)
        if use_hindi_voice
        else ("en-IN-NeerjaExpressiveNeural", "en-IN-NeerjaNeural")
    )


def _get_cached_tts_audio(voice: str, cleaned_text: str) -> bytes | None:
    key = (voice, cleaned_text)
    audio = _tts_audio_cache.pop(key, None)
    if audio is not None:
        _tts_audio_cache[key] = audio
    return audio


def _put_cached_tts_audio(voice: str, cleaned_text: str, audio_bytes: bytes) -> None:
    key = (voice, cleaned_text)
    _tts_audio_cache.pop(key, None)
    _tts_audio_cache[key] = audio_bytes
    while len(_tts_audio_cache) > _TTS_CACHE_MAX_SIZE:
        oldest_key = next(iter(_tts_audio_cache))
        _tts_audio_cache.pop(oldest_key, None)


async def _synthesize_or_get_cached(cleaned: str, lang_hint: str) -> tuple[bytes, bool]:
    candidate_voices = _candidate_voices_for(cleaned, lang_hint)
    for voice in candidate_voices:
        cached = _get_cached_tts_audio(voice, cleaned)
        if cached is not None:
            return cached, True

    last_error: Exception | None = None
    for voice in candidate_voices:
        try:
            audio_bytes = await _synthesize_edge_tts(cleaned, voice=voice, rate="-8%")
            _put_cached_tts_audio(voice, cleaned, audio_bytes)
            return audio_bytes, False
        except Exception as exc:
            last_error = exc

    raise HTTPException(
        status_code=503,
        detail=f"Neural voice synthesis unavailable: {last_error}",
    )


async def _prewarm_single_phrase(text: str, lang_hint: str) -> None:
    cleaned = _clean_text_for_tts(text)
    if not cleaned:
        return
    try:
        await _synthesize_or_get_cached(cleaned, lang_hint)
    except Exception:
        pass


async def _prewarm_tts_cache() -> None:
    for text, lang in _PREWARM_TTS_PHRASES:
        await _prewarm_single_phrase(text, lang)


async def _deferred_prewarm_tts_cache(delay_seconds: float = 1.5) -> None:
    await asyncio.sleep(delay_seconds)
    await _prewarm_tts_cache()


def _needs_language_correction(reply: str, target_lang: ReplyLanguage) -> bool:
    if not reply:
        return True
    has_devanagari = bool(DEVANAGARI_RE.search(reply))
    if target_lang in {"hindi", "hinglish"}:
        return not has_devanagari
    return has_devanagari


@app.get("/api/health")
def health_check(
    router: LLMRouter = Depends(get_llm_router),
) -> dict[str, Any]:
    """Liveness check including Zero-Key Demo Mode status."""
    return {
        "status": "ok",
        "service": "guardio",
        "demo_mode": is_demo_mode_enabled(),
        "offline_demo_active": router.is_offline_demo_active(),
    }


@app.post("/api/voice/transcribe")
async def voice_transcribe(
    request: Request,
    router: LLMRouter = Depends(get_llm_router),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    """Transcribe a WAV audio clip server-side via GEMINI_FAST_MODEL (multipart or JSON)."""
    started = time.perf_counter()
    content_type = (request.headers.get("content-type") or "").lower()
    language_mode = "auto"
    encoded_wav = ""

    if "multipart/form-data" in content_type:
        form = await request.form()
        language_mode = str(form.get("language_mode") or "auto")
        upload = form.get("file")
        if upload is None or not hasattr(upload, "read"):
            raise HTTPException(status_code=400, detail="Missing WAV audio file upload.")
        raw_bytes = await upload.read()
        if not raw_bytes:
            raise HTTPException(status_code=400, detail="Empty audio upload.")
        if len(raw_bytes) > _MAX_VOICE_UPLOAD_BYTES:
            raise HTTPException(
                status_code=413,
                detail="Audio upload exceeds the 10 MB limit.",
            )
        encoded_wav = base64.b64encode(raw_bytes).decode("ascii")
    else:
        try:
            payload = await request.json()
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Invalid request body.") from exc
        if not isinstance(payload, dict):
            raise HTTPException(status_code=400, detail="Expected JSON object.")
        language_mode = str(payload.get("language_mode") or "auto")
        raw_b64 = str(payload.get("audio_base64") or payload.get("wav_base64") or "").strip()
        if raw_b64.startswith("data:") and "," in raw_b64:
            raw_b64 = raw_b64.split(",", 1)[1]
        compact_b64 = re.sub(r"\s+", "", raw_b64)
        if not compact_b64:
            raise HTTPException(status_code=400, detail="Empty audio payload.")
        if len(compact_b64) > ((_MAX_VOICE_UPLOAD_BYTES * 4) // 3) + 64:
            raise HTTPException(
                status_code=413,
                detail="Audio upload exceeds the 10 MB limit.",
            )
        try:
            decoded_audio = base64.b64decode(compact_b64, validate=False)
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Invalid base64 audio payload.") from exc
        if not decoded_audio:
            raise HTTPException(status_code=400, detail="Empty audio payload.")
        if len(decoded_audio) > _MAX_VOICE_UPLOAD_BYTES:
            raise HTTPException(
                status_code=413,
                detail="Audio upload exceeds the 10 MB limit.",
            )
        encoded_wav = compact_b64

    stt_model = getattr(router, "gemini_fast_model", "gemini-3.5-flash-lite")
    try:
        result = router.transcribe_audio(audio_base64=encoded_wav, language_mode=language_mode)
    except Exception:
        log_telemetry(
            session,
            pipeline="voice_stt",
            provider="gemini",
            model=stt_model,
            latency_ms=(time.perf_counter() - started) * 1000,
            status="error",
            meta={"language_mode": language_mode},
        )
        raise

    log_telemetry(
        session,
        pipeline="voice_stt",
        provider="gemini",
        model=stt_model,
        latency_ms=result.get("latency_ms", (time.perf_counter() - started) * 1000),
        status="ok",
        meta={
            "language_mode": language_mode,
            "detected_language": result.get("detected_language"),
            "has_speech": bool(result.get("transcript")),
        },
    )
    return result


@app.post("/api/voice/speak")
async def voice_speak(
    body: VoiceSpeakRequest,
    session: Session = Depends(get_session),
) -> Response:
    """Synthesize calm, warm Indian neural speech (MP3) in memory using edge-tts with LRU cache."""
    started = time.perf_counter()
    cleaned = _clean_text_for_tts(body.text)
    if not cleaned:
        raise HTTPException(status_code=400, detail="Text cannot be empty.")

    lang_hint = (body.language or "auto").strip().lower()
    primary_voice = _candidate_voices_for(cleaned, lang_hint)[0]
    try:
        audio_bytes, cache_hit = await _synthesize_or_get_cached(cleaned, lang_hint)
    except HTTPException:
        log_telemetry(
            session,
            pipeline="tts_speak",
            provider="edge_tts",
            model=primary_voice,
            latency_ms=(time.perf_counter() - started) * 1000,
            status="error",
            meta={"lang_hint": lang_hint},
        )
        raise

    log_telemetry(
        session,
        pipeline="tts_speak",
        provider="edge_tts",
        model=primary_voice,
        latency_ms=(time.perf_counter() - started) * 1000,
        status="ok",
        meta={"cache_hit": cache_hit, "lang_hint": lang_hint},
    )
    return Response(
        content=audio_bytes,
        media_type="audio/mpeg",
        headers={
            "Cache-Control": "no-store",
            "X-TTS-Cache": "HIT" if cache_hit else "MISS",
        },
    )


@app.post("/api/parent/turn")
def parent_turn(
    body: ParentTurnRequest,
    session: Session = Depends(get_session),
    router: LLMRouter = Depends(get_llm_router),
) -> dict[str, Any]:
    """Process a conversational turn from Amma and execute any tool calls."""
    started = time.perf_counter()
    if _is_sos_emergency(body.message):
        target_lang = resolve_reply_language(
            body.message,
            language_mode=body.language_mode,
            detected_language=body.detected_language,
        )
        actions = [
            trigger_sos(
                session,
                reason=f"Amma SOS fast-path: {body.message.strip()}",
                severity="high",
            )
        ]
        reply = _SOS_REASSURANCE_REPLIES[target_lang]
        badges = _format_tool_badges(actions)

        if body.source != "tablet":
            session.add(
                WatchTurn(
                    speaker="Amma",
                    text=body.message.strip(),
                    tool_badges="[]",
                    source=body.source,
                )
            )
            session.add(
                WatchTurn(
                    speaker="Guardio",
                    text=reply,
                    tool_badges=json.dumps(badges),
                    source=body.source,
                )
            )
            session.commit()

        sos_latency_ms = round((time.perf_counter() - started) * 1000, 1)
        log_telemetry(
            session,
            pipeline="sos_fast_path",
            provider="python",
            model="python_sos_fastpath",
            latency_ms=sos_latency_ms,
            status="ok",
            meta={"language": target_lang, "source": body.source},
        )
        return {
            "status": "ok",
            "reply": reply,
            "actions": actions,
            "tool_badges": badges,
            "provider_used": "deterministic",
            "model_used": "python_sos_fastpath",
            "latency_ms": sos_latency_ms,
        }

    sig = inspect.signature(router.parent_chat_turn)
    turn_kwargs: dict[str, Any] = {"message": body.message, "history": body.history}
    accepts_kwargs = any(
        p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()
    )
    if accepts_kwargs or "language_mode" in sig.parameters:
        turn_kwargs["language_mode"] = body.language_mode
    if accepts_kwargs or "detected_language" in sig.parameters:
        turn_kwargs["detected_language"] = body.detected_language

    try:
        llm_result = router.parent_chat_turn(**turn_kwargs)
    except Exception:
        log_telemetry(
            session,
            pipeline="voice_turn",
            provider="gemini" if getattr(router, "gemini_api_key", "") else "nvidia",
            model=getattr(router, "gemini_fast_model", "gemini-3.5-flash-lite"),
            latency_ms=(time.perf_counter() - started) * 1000,
            status="error",
            meta={"source": body.source},
        )
        raise
    target_lang: ReplyLanguage = llm_result.get("target_language") or resolve_reply_language(
        body.message,
        language_mode=body.language_mode,
        detected_language=body.detected_language,
    )
    tool_calls = list(llm_result.get("tool_calls", []))
    actions = [
        _execute_parent_tool(session, call["name"], call.get("arguments", {}))
        for call in tool_calls
    ]

    # Deterministic safety net: if Amma explicitly reports a fall/pain/can't-get-up
    # and the model returned only reassuring text without emitting a tool call, escalate now.
    has_escalation_or_wellbeing = any(
        call.get("name") in {"trigger_family_escalation", "confirm_wellbeing"}
        for call in tool_calls
    )
    if (
        not has_escalation_or_wellbeing
        and _DISTRESS_PATTERN.search(body.message)
        and not _NEGATED_DISTRESS_PATTERN.search(body.message)
    ):
        actions.append(
            _execute_parent_tool(
                session,
                "trigger_family_escalation",
                {"reason": f"Amma reported distress: {body.message.strip()}", "severity": "high"},
            )
        )

    reply = (llm_result.get("reply") or "").strip()
    if (
        tool_calls
        and all("id" in call for call in tool_calls)
        and hasattr(router, "complete_parent_tool_turn")
        and _needs_language_correction(reply, target_lang)
    ):
        followup_reply = router.complete_parent_tool_turn(
            message=body.message,
            history=body.history,
            assistant_content=reply,
            tool_calls=tool_calls,
            tool_results=actions[: len(tool_calls)],
            target_lang=target_lang,
        )
        if followup_reply:
            reply = followup_reply

    if not reply:
        reply = default_parent_reply(target_lang)
    badges = _format_tool_badges(actions)

    if body.source != "tablet":
        session.add(
            WatchTurn(
                speaker="Amma",
                text=body.message.strip(),
                tool_badges="[]",
                source=body.source,
            )
        )
        session.add(
            WatchTurn(
                speaker="Guardio",
                text=reply,
                tool_badges=json.dumps(badges),
                source=body.source,
            )
        )
        session.commit()

    total_latency_ms = round((time.perf_counter() - started) * 1000, 1)
    provider_used = llm_result.get("provider_used", "nvidia")
    model_used = llm_result.get("model_used", "unknown")
    turn_status = (
        "fallback"
        if (provider_used == "nvidia" and bool(getattr(router, "gemini_api_key", "")))
        else "ok"
    )
    log_telemetry(
        session,
        pipeline="voice_turn",
        provider=provider_used,
        model=model_used,
        latency_ms=total_latency_ms,
        status=turn_status,
        meta={"language": target_lang, "source": body.source, "tools": len(tool_calls)},
    )
    return {
        "status": "ok",
        "reply": reply,
        "actions": actions,
        "tool_badges": badges,
        "provider_used": provider_used,
        "model_used": model_used,
        "latency_ms": total_latency_ms,
    }


@app.get("/api/watch/transcript")
def watch_transcript(
    limit: int = 30,
    actor: str | None = None,
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    """Return recent watch voice turns for the live Family Dashboard transcript."""
    clamped = max(1, min(limit, 100))
    turns, redacted = _get_watch_transcript_for_actor(
        session, limit=clamped, actor=actor
    )
    return {"turns": turns, "watch_transcript_redacted": redacted}


@app.post("/api/watch/transcript")
def add_watch_transcript_turn(
    body: WatchTurnCreateRequest,
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    """Record a standalone spoken watch prompt (e.g., Check-In or SOS prompt) to the live transcript."""
    clean_text = body.text.strip()
    if not clean_text:
        raise HTTPException(status_code=400, detail="Transcript text cannot be empty.")
    turn = WatchTurn(
        speaker=body.speaker,
        text=clean_text,
        tool_badges=json.dumps(body.tool_badges),
        source=body.source,
    )
    session.add(turn)
    session.commit()
    session.refresh(turn)
    return {"status": "ok", "turn": _serialize_watch_turn(turn)}


_VISION_DISCLAIMER = "Kripya sahi dosage apne doctor se zaroor confirm karein."
_DOSAGE_RE = re.compile(
    r"(?<!\w)"
    r"(\d+(?:\.\d+)?)\s*(mg|mcg|ml|g|iu)"
    r"(?:\s*/\s*(\d+(?:\.\d+)?)\s*(mg|mcg|ml|g|iu))?"
    r"(?!\w)",
    re.IGNORECASE,
)


def _normalize_dosage_unit(unit: str) -> str:
    lower = unit.lower()
    return "IU" if lower == "iu" else lower


def _extract_dosages(text: str) -> list[str]:
    """Extract normalized, deduplicated numeric dosages (e.g. '500 mg', '500 mg/5 ml')."""
    results: list[str] = []
    seen: set[str] = set()
    for match in _DOSAGE_RE.finditer(text or ""):
        num1, unit1, num2, unit2 = match.groups()
        u1 = _normalize_dosage_unit(unit1)
        if num2 and unit2:
            u2 = _normalize_dosage_unit(unit2)
            label = f"{num1} {u1}/{num2} {u2}"
        else:
            label = f"{num1} {u1}"
        key = label.lower()
        if key not in seen:
            seen.add(key)
            results.append(label)
    return results


@app.post("/api/vision/medicine")
@app.post("/api/parent/medicine-scan")
async def parent_medicine_scan(
    file: UploadFile = File(...),
    question: str = Form(default="Yeh dawai kya hai aur kab leni hai?"),
    log_note: bool = Form(default=False),
    session: Session = Depends(get_session),
    router: LLMRouter = Depends(get_llm_router),
) -> dict[str, Any]:
    """Read an uploaded medicine strip photo via GEMINI_FAST_MODEL with NVIDIA Vision fallback."""
    started = time.perf_counter()
    mime_type = (file.content_type or "").split(";", 1)[0].strip().lower()
    if mime_type not in _ALLOWED_MEDICINE_MIME_TYPES:
        raise HTTPException(
            status_code=415,
            detail="Unsupported image format. Please upload JPEG, PNG, or WebP.",
        )

    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Empty image upload.")
    if len(raw_bytes) > _MAX_MEDICINE_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail="Image upload exceeds the 5 MB limit.",
        )

    encoded = base64.b64encode(raw_bytes).decode("ascii")
    try:
        result = router.scan_medicine_strip(
            image_base64=encoded, mime_type=mime_type, question=question
        )
    except Exception:
        log_telemetry(
            session,
            pipeline="vision_medicine",
            provider="gemini" if getattr(router, "gemini_api_key", "") else "nvidia",
            model=getattr(router, "gemini_vision_model", "gemini-3.5-flash-lite"),
            latency_ms=(time.perf_counter() - started) * 1000,
            status="error",
        )
        raise

    answer = (result.get("answer") or "").strip()
    if not answer:
        log_telemetry(
            session,
            pipeline="vision_medicine",
            provider=result.get("provider_used", "nvidia"),
            model=result.get("model_used", "unknown"),
            latency_ms=(time.perf_counter() - started) * 1000,
            status="error",
            meta={"reason": "empty_response"},
        )
        raise HTTPException(
            status_code=503,
            detail="Medicine strip vision returned an empty response. Please try a clearer photo.",
        )

    if "doctor" not in answer.lower():
        answer = f"{answer}\n\n{_VISION_DISCLAIMER}"

    if log_note:
        session.add(Memory(category="medicine", content=answer))
        session.commit()

    vis_latency_ms = result.get("latency_ms", round((time.perf_counter() - started) * 1000, 1))
    vis_provider = result.get("provider_used", "nvidia")
    vis_model = result.get("model_used", "unknown")
    vis_status = (
        "fallback"
        if (vis_provider == "nvidia" and bool(getattr(router, "gemini_api_key", "")))
        else "ok"
    )
    log_telemetry(
        session,
        pipeline="vision_medicine",
        provider=vis_provider,
        model=vis_model,
        latency_ms=vis_latency_ms,
        status=vis_status,
        meta={"logged": log_note},
    )
    detected_dosages = _extract_dosages(answer)
    return {
        "status": "ok",
        "answer": answer,
        "logged": log_note,
        "detected_dosages": detected_dosages,
        "medical_disclaimer": _VISION_DISCLAIMER,
        "provider_used": vis_provider,
        "model_used": vis_model,
        "latency_ms": vis_latency_ms,
    }


@app.get("/api/parent/state")
def parent_state(session: Session = Depends(get_session)) -> dict[str, Any]:
    """Return active reminders, check-in prompt, privacy rules, and audit logs for Amma."""
    reminders = session.exec(
        select(Reminder)
        .where(Reminder.status.in_(["pending", "triggered"]))
        .order_by(Reminder.id)
    ).all()
    check_in = session.exec(
        select(Escalation)
        .where(Escalation.status == "checking_parent")
        .order_by(Escalation.id.desc())
    ).first()
    rules = session.exec(select(ConsentRule).order_by(ConsentRule.id)).all()
    logs = session.exec(
        select(AuditLog).order_by(AuditLog.id.desc()).limit(20)
    ).all()

    return {
        "reminders": [
            {
                "id": r.id,
                "text": r.text,
                "due_at": r.due_at.isoformat() if r.due_at else None,
                "after_wake_minutes": r.after_wake_minutes,
                "status": r.status,
            }
            for r in reminders
        ],
        "check_in": _serialize_escalation(check_in) if check_in else None,
        "privacy_rules": [
            {
                "id": rule.id,
                "blocked_person": rule.blocked_person,
                "topic": rule.topic,
                "effect": rule.effect,
                "expires_at": rule.expires_at.isoformat() if rule.expires_at else None,
            }
            for rule in rules
        ],
        "audit_logs": [
            {
                "id": log.id,
                "actor": log.actor,
                "action": log.action,
                "topic": log.topic,
                "allowed": log.allowed,
                "reason": log.reason,
                "created_at": log.created_at.isoformat(),
            }
            for log in logs
        ],
    }


@app.delete("/api/parent/privacy-rules/{rule_id}")
def delete_privacy_rule(
    rule_id: int,
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    """Revoke a ConsentRule by ID and record an AuditLog entry."""
    rule = session.get(ConsentRule, rule_id)
    if rule is None:
        raise HTTPException(
            status_code=404, detail=f"Privacy rule #{rule_id} not found."
        )

    audit = AuditLog(
        actor="Amma",
        action="revoke_privacy_rule",
        topic=rule.topic,
        allowed=True,
        reason=(
            f"Amma revoked ConsentRule #{rule.id} blocking "
            f"{rule.blocked_person} from '{rule.topic}'."
        ),
    )
    session.delete(rule)
    session.add(audit)
    session.commit()
    return {"status": "deleted", "rule_id": rule_id}


@app.post("/api/family/ask")
def family_ask(
    body: FamilyAskRequest,
    session: Session = Depends(get_session),
    router: LLMRouter = Depends(get_llm_router),
) -> dict[str, Any]:
    """Enforce ConsentGuard before calling JUDGE_MODEL (or optional provider override) for family evidence Q&A."""
    started = time.perf_counter()
    guard = ConsentGuard(session)
    if body.topic.strip().lower() == "reminders":
        guard_result = guard.get_reminders(actor=body.asker, topic=body.topic)
    else:
        guard_result = guard.get_memories(actor=body.asker, topic=body.topic)

    sig = inspect.signature(router.family_evidence_qa)
    qa_kwargs: dict[str, Any] = {
        "asker": body.asker,
        "question": body.question,
        "guard_result": guard_result,
    }
    accepts_kwargs = any(
        p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()
    )
    if accepts_kwargs or "provider" in sig.parameters:
        qa_kwargs["provider"] = body.provider

    try:
        qa_result = router.family_evidence_qa(**qa_kwargs)
    except Exception:
        log_telemetry(
            session,
            pipeline="family_qa",
            provider=body.provider or ("gemini" if getattr(router, "gemini_api_key", "") else "nvidia"),
            model=getattr(router, "gemini_qa_model", "gemini-3.5-flash-lite"),
            latency_ms=(time.perf_counter() - started) * 1000,
            status="error",
            meta={"asker": body.asker, "topic": body.topic},
        )
        raise

    qa_latency_ms = qa_result.get("latency_ms", round((time.perf_counter() - started) * 1000, 1))
    qa_provider = qa_result.get("provider_used", "nvidia")
    qa_model = qa_result.get("model_used", "unknown")
    qa_status = (
        "fallback"
        if (
            qa_provider == "nvidia"
            and body.provider != "nvidia"
            and bool(getattr(router, "gemini_api_key", ""))
        )
        else "ok"
    )
    log_telemetry(
        session,
        pipeline="family_qa",
        provider=qa_provider,
        model=qa_model,
        latency_ms=qa_latency_ms,
        status=qa_status,
        meta={
            "asker": body.asker,
            "topic": body.topic,
            "guard_status": guard_result["status"],
            "cited_count": len(qa_result.get("cited_record_ids", [])),
        },
    )
    return {
        "status": guard_result["status"],
        "answer": qa_result["answer"],
        "cited_record_ids": qa_result["cited_record_ids"],
        "provider_used": qa_provider,
        "model_used": qa_model,
        "latency_ms": qa_latency_ms,
    }


@app.get("/api/family/context")
def family_context(
    actor: str = "Rahul",
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    """Return ConsentGuard-filtered health context and reminder summary for a family member."""
    guard = ConsentGuard(session)
    health_result = guard.get_memories(actor=actor, topic="health")
    reminders_result = guard.get_reminders(actor=actor, topic="reminders")
    active_reminders = [
        r
        for r in reminders_result.get("records", [])
        if r.get("status") in {"pending", "triggered"}
    ]
    return {
        "actor": actor,
        "status": health_result["status"],
        "health_records": health_result["records"],
        "reminders_status": reminders_result["status"],
        "active_reminder_count": len(active_reminders),
        "reminders": active_reminders,
    }


@app.get("/api/family/status")
def family_status(
    actor: str | None = None,
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    """Quiet-by-default family view; shows active escalation, watch transcript, and 112 on alerts."""
    active = session.exec(
        select(Escalation)
        .where(Escalation.status != "resolved")
        .order_by(Escalation.id.desc())
    ).first()
    turns, redacted = _get_watch_transcript_for_actor(session, limit=30, actor=actor)
    if active is None:
        return {
            "mode": "quiet",
            "escalation": None,
            "emergency_number": "112",
            "watch_transcript": turns,
            "watch_transcript_redacted": redacted,
        }

    return {
        "mode": "alert",
        "escalation": _serialize_escalation(active),
        "contacts": CONTACTS,
        "emergency_number": "112",
        "watch_transcript": turns,
        "watch_transcript_redacted": redacted,
    }


@app.post("/api/device/event")
def device_event(
    body: DeviceEventRequest,
    x_device_key: str | None = Header(default=None, alias="X-Device-Key"),
    session: Session = Depends(get_session),
    router: LLMRouter = Depends(get_llm_router),
) -> dict[str, Any]:
    """Receive watch/sensor events authenticated with X-Device-Key."""
    expected_key = os.getenv("DEVICE_API_KEY", "")
    if not expected_key or not x_device_key or not secrets.compare_digest(x_device_key, expected_key):
        raise HTTPException(status_code=401, detail="Invalid or missing X-Device-Key.")

    if body.event == "wake":
        scheduled = schedule_wake_reminders(session)
        triggered = sweep_due_reminders(session)
        session.add(Memory(category="activity", content="Morning wake detected by watch."))
        session.commit()
        return {
            "status": "ok",
            "event": "wake",
            "scheduled_reminders": len(scheduled),
            "triggered_reminders": len(triggered),
        }

    if body.event == "vitals":
        summary = body.payload.get("summary") or f"Vitals reading: {body.payload}"
        mem = Memory(category="health", content=str(summary))
        session.add(mem)
        session.commit()
        session.refresh(mem)
        return {"status": "ok", "event": "vitals", "memory_id": mem.id}

    recent = session.exec(
        select(Memory).order_by(Memory.id.desc()).limit(5)
    ).all()
    recent_dicts = [
        {"id": m.id, "category": m.category, "content": m.content}
        for m in recent
    ]
    assessment = router.judge_incident(
        incident_type=body.event, recent_memories=recent_dicts
    )
    esc = Escalation(
        incident_type=body.event,
        status="checking_parent",
        current_contact_index=0,
        next_timeout_at=utc_now() + timedelta(seconds=ESCALATION_TIMEOUT_SECONDS),
        severity=assessment["severity"],
        check_in_prompt=assessment["check_in_prompt"],
        family_summary=assessment["family_summary"],
    )
    session.add(esc)
    session.commit()
    session.refresh(esc)
    return {"status": "ok", "event": body.event, "escalation": _serialize_escalation(esc)}


@app.post("/api/escalations/{escalation_id}/respond")
def escalation_respond(
    escalation_id: int,
    body: EscalationRespondRequest,
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    """Allow a caregiver to accept or decline an active escalation."""
    try:
        esc = respond_to_escalation(
            session=session,
            escalation_id=escalation_id,
            responder=body.responder,
            action=body.action,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return {"status": "ok", "escalation": _serialize_escalation(esc)}


@app.post("/api/demo/fast-forward")
def demo_fast_forward(
    body: FastForwardRequest | None = Body(default=None),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    """Advance active escalation timeouts immediately for demo walkthroughs."""
    _require_demo_mode()
    seconds = body.seconds if body is not None else 60
    active = session.exec(
        select(Escalation).where(
            Escalation.status.in_(["checking_parent", "waiting_contact"]),
            Escalation.next_timeout_at.is_not(None),
        )
    ).all()
    base_future = utc_now() + timedelta(seconds=seconds)
    if active:
        latest_due = max(as_utc(e.next_timeout_at) for e in active if e.next_timeout_at)
        target_now = max(base_future, latest_due + timedelta(seconds=1))
    else:
        target_now = base_future

    updated = advance_escalations(session, now=target_now)
    return {
        "status": "ok",
        "advanced_count": len(updated),
        "escalations": [_serialize_escalation(esc) for esc in updated],
    }


_PIPELINE_ORDER: tuple[str, ...] = (
    "sos_fast_path",
    "voice_stt",
    "voice_turn",
    "vision_medicine",
    "family_qa",
    "tts_speak",
)


def _percentile(sorted_vals: list[int], pct: float) -> float | None:
    if not sorted_vals:
        return None
    if len(sorted_vals) == 1:
        return round(float(sorted_vals[0]), 1)
    idx = (len(sorted_vals) - 1) * (pct / 100.0)
    lo = int(idx)
    hi = min(lo + 1, len(sorted_vals) - 1)
    frac = idx - lo
    return round(sorted_vals[lo] * (1 - frac) + sorted_vals[hi] * frac, 1)


@app.get("/api/eval/summary")
def eval_summary(session: Session = Depends(get_session)) -> dict[str, Any]:
    """Return aggregated telemetry percentiles, ConsentGuard audit stats, and eval report."""
    import eval_guardio

    events = session.exec(select(TelemetryEvent).order_by(TelemetryEvent.id)).all()
    by_pipeline: dict[str, list[TelemetryEvent]] = {name: [] for name in _PIPELINE_ORDER}
    for ev in events:
        by_pipeline.setdefault(ev.pipeline, []).append(ev)

    pipeline_rows: list[dict[str, Any]] = []
    for pipeline_name in list(_PIPELINE_ORDER) + [
        k for k in by_pipeline.keys() if k not in _PIPELINE_ORDER
    ]:
        rows = by_pipeline.get(pipeline_name, [])
        latencies = sorted(r.latency_ms for r in rows)
        model_groups: dict[tuple[str, str], list[int]] = {}
        for r in rows:
            model_groups.setdefault((r.provider, r.model), []).append(r.latency_ms)

        breakdown = []
        for (prov, mod), vals in sorted(
            model_groups.items(), key=lambda item: len(item[1]), reverse=True
        ):
            sorted_vals = sorted(vals)
            breakdown.append(
                {
                    "provider": prov,
                    "model": mod,
                    "count": len(sorted_vals),
                    "p50_ms": _percentile(sorted_vals, 50),
                    "p95_ms": _percentile(sorted_vals, 95),
                }
            )

        pipeline_rows.append(
            {
                "pipeline": pipeline_name,
                "count": len(rows),
                "p50_ms": _percentile(latencies, 50),
                "p95_ms": _percentile(latencies, 95),
                "error_count": sum(1 for r in rows if r.status == "error"),
                "fallback_count": sum(1 for r in rows if r.status == "fallback"),
                "models": breakdown,
            }
        )

    audit_rows = session.exec(select(AuditLog).order_by(AuditLog.id)).all()
    total_checks = len(audit_rows)
    allowed_count = sum(1 for a in audit_rows if a.allowed)
    blocked_count = total_checks - allowed_count
    block_rate_pct = round((blocked_count / total_checks) * 100, 1) if total_checks else 0.0

    person_acc: dict[str, dict[str, int]] = {}
    topic_acc: dict[str, dict[str, int]] = {}
    for a in audit_rows:
        actor_key = a.actor.strip() or "Unknown"
        topic_key = a.topic.strip().lower() or "unknown"
        p_bucket = person_acc.setdefault(actor_key, {"total": 0, "allowed": 0, "blocked": 0})
        t_bucket = topic_acc.setdefault(topic_key, {"total": 0, "allowed": 0, "blocked": 0})
        p_bucket["total"] += 1
        t_bucket["total"] += 1
        if a.allowed:
            p_bucket["allowed"] += 1
            t_bucket["allowed"] += 1
        else:
            p_bucket["blocked"] += 1
            t_bucket["blocked"] += 1

    report = eval_guardio.load_eval_report()
    if report is None:
        report = eval_guardio.run_offline_eval()
        try:
            eval_guardio.save_eval_report(report)
        except Exception:
            pass

    sos_row = next((p for p in pipeline_rows if p["pipeline"] == "sos_fast_path"), None)
    return {
        "telemetry": {
            "total_events": len(events),
            "sos_median_ms": sos_row["p50_ms"] if sos_row else None,
            "pipelines": pipeline_rows,
        },
        "audit_stats": {
            "total_checks": total_checks,
            "allowed_count": allowed_count,
            "blocked_count": blocked_count,
            "block_rate_pct": block_rate_pct,
            "by_person": [
                {"actor": k, **v}
                for k, v in sorted(person_acc.items(), key=lambda x: x[0])
            ],
            "by_topic": [
                {"topic": k, **v}
                for k, v in sorted(topic_acc.items(), key=lambda x: x[0])
            ],
        },
        "eval_report": report,
    }


@app.post("/api/eval/run-suite")
def eval_run_suite() -> dict[str, Any]:
    """Execute deterministic ConsentGuard + SOS + Grounding suites live and update eval_report.json."""
    import eval_guardio

    report = eval_guardio.run_offline_eval()
    try:
        eval_guardio.save_eval_report(report)
    except Exception:
        pass
    return report


@app.post("/api/demo/reset")
def demo_reset(session: Session = Depends(get_session)) -> dict[str, Any]:
    """Wipe operational tables and seed a clean demo day."""
    _require_demo_mode()
    for model in (AuditLog, ConsentRule, Escalation, Memory, Reminder, WatchTurn):
        session.exec(delete(model))
    session.commit()

    session.add(Memory(category="health", content="Morning BP was 126/80 mmHg and Amma felt fresh."))
    session.add(Memory(category="general", content="Had warm moong dal khichdi for lunch."))
    session.add(Reminder(text="Take morning BP medicine with water", after_wake_minutes=15, status="pending"))
    session.commit()

    return {"status": "reset", "memories": 2, "reminders": 1}
