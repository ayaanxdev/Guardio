"""SQLModel database schema and SQLite setup for Guardio."""

from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from sqlmodel import Field, Session, SQLModel, create_engine

DB_PATH = Path(__file__).resolve().parent / "guardio.db"
DATABASE_URL = f"sqlite:///{DB_PATH}"

engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False})


def utc_now() -> datetime:
    """Return the current UTC timestamp."""
    return datetime.now(timezone.utc)


class Memory(SQLModel, table=True):
    """Stored personal memory or health/daily note."""

    id: Optional[int] = Field(default=None, primary_key=True)
    category: str = Field(index=True)
    content: str
    created_at: datetime = Field(default_factory=utc_now)


class Reminder(SQLModel, table=True):
    """Scheduled or wake-triggered reminder."""

    id: Optional[int] = Field(default=None, primary_key=True)
    text: str
    due_at: Optional[datetime] = Field(default=None)
    after_wake_minutes: Optional[int] = Field(default=None)
    status: str = Field(default="pending", index=True)


class ConsentRule(SQLModel, table=True):
    """Explicit privacy rule restricting a person from accessing a topic."""

    id: Optional[int] = Field(default=None, primary_key=True)
    blocked_person: str = Field(index=True)
    topic: str = Field(index=True)
    effect: str = Field(default="forbid")
    created_at: datetime = Field(default_factory=utc_now)
    expires_at: Optional[datetime] = Field(default=None)


class AuditLog(SQLModel, table=True):
    """Immutable audit entry for every family data access check."""

    id: Optional[int] = Field(default=None, primary_key=True)
    actor: str = Field(index=True)
    action: str
    topic: str = Field(index=True)
    allowed: bool
    reason: str
    created_at: datetime = Field(default_factory=utc_now)


class Escalation(SQLModel, table=True):
    """Caregiver escalation state machine record."""

    id: Optional[int] = Field(default=None, primary_key=True)
    incident_type: str
    status: str = Field(default="open", index=True)
    current_contact_index: int = Field(default=0)
    next_timeout_at: Optional[datetime] = Field(default=None)
    severity: Optional[str] = Field(default=None)
    check_in_prompt: Optional[str] = Field(default=None)
    family_summary: Optional[str] = Field(default=None)
    responder: Optional[str] = Field(default=None)
    created_at: datetime = Field(default_factory=utc_now)


class WatchTurn(SQLModel, table=True):
    """Recent voice turn captured on Amma's watch for live family visibility."""

    id: Optional[int] = Field(default=None, primary_key=True)
    speaker: str = Field(index=True)
    text: str
    tool_badges: str = Field(default="[]")
    source: str = Field(default="watch", index=True)
    created_at: datetime = Field(default_factory=utc_now)


class TelemetryEvent(SQLModel, table=True):
    """Lightweight pipeline latency and provider routing telemetry event."""

    id: Optional[int] = Field(default=None, primary_key=True)
    created_at: datetime = Field(default_factory=utc_now)
    pipeline: str = Field(index=True)
    provider: str = Field(index=True)
    model: str
    latency_ms: int
    status: str = Field(default="ok", index=True)
    meta_json: Optional[str] = Field(default=None)


def init_db(target_engine=engine) -> None:
    """Create all database tables if they do not exist and apply additive column migrations."""
    SQLModel.metadata.create_all(target_engine)
    with target_engine.begin() as conn:
        cols = {
            row[1]
            for row in conn.exec_driver_sql("PRAGMA table_info(consentrule)").fetchall()
        }
        if "expires_at" not in cols:
            conn.exec_driver_sql(
                "ALTER TABLE consentrule ADD COLUMN expires_at TIMESTAMP"
            )


def get_session():
    """Yield a SQLModel session bound to the default engine."""
    with Session(engine) as session:
        yield session
