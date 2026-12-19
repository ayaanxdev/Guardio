"""Deterministic privacy enforcement before any family query touches data."""

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func
from sqlmodel import Session, select

from models import AuditLog, ConsentRule, Memory, Reminder


class ConsentGuard:
    """Enforces ConsentRule checks and writes AuditLog entries before reading data."""

    def __init__(self, session: Session) -> None:
        self.session = session

    @staticmethod
    def _norm(value: str) -> str:
        return value.strip().lower()

    def _find_forbid_rule(self, actor: str, topic: str) -> ConsentRule | None:
        norm_actor = self._norm(actor)
        norm_topic = self._norm(topic)

        stmt = select(ConsentRule).where(
            func.lower(ConsentRule.effect) == "forbid",
            func.lower(ConsentRule.blocked_person).in_([norm_actor, "*", "all"]),
            func.lower(ConsentRule.topic).in_([norm_topic, "*", "all"]),
        )
        now = datetime.now(timezone.utc)
        for rule in self.session.exec(stmt).all():
            if rule.expires_at is not None:
                expires_utc = (
                    rule.expires_at.replace(tzinfo=timezone.utc)
                    if rule.expires_at.tzinfo is None
                    else rule.expires_at.astimezone(timezone.utc)
                )
                if expires_utc <= now:
                    continue
            return rule
        return None

    def is_allowed(self, actor: str, topic: str) -> bool:
        """Return whether actor may access topic without writing an AuditLog row."""
        return self._find_forbid_rule(actor=actor, topic=topic) is None

    def check_access(
        self, actor: str, topic: str, action: str = "read"
    ) -> tuple[bool, str]:
        """Evaluate consent rules for (actor, topic) and record an AuditLog entry."""
        rule = self._find_forbid_rule(actor=actor, topic=topic)

        if rule is not None:
            allowed = False
            reason = (
                f"Denied by ConsentRule #{rule.id}: "
                f"{rule.blocked_person} is forbidden from '{rule.topic}'."
            )
        else:
            allowed = True
            reason = f"Allowed: no forbidding ConsentRule for {actor} on '{topic}'."

        audit = AuditLog(
            actor=actor.strip(),
            action=action,
            topic=topic.strip(),
            allowed=allowed,
            reason=reason,
        )
        self.session.add(audit)
        self.session.commit()
        self.session.refresh(audit)

        return allowed, reason

    def get_memories(
        self, actor: str, topic: str, action: str = "read_memory"
    ) -> dict[str, Any]:
        """Return Memory records for topic only if ConsentRule permits the actor."""
        allowed, _ = self.check_access(actor=actor, topic=topic, action=action)
        if not allowed:
            return {"status": "private", "records": []}

        norm_topic = self._norm(topic)
        stmt = (
            select(Memory)
            .where(func.lower(Memory.category) == norm_topic)
            .order_by(Memory.created_at)
        )
        memories = self.session.exec(stmt).all()
        return {
            "status": "ok",
            "records": [
                {
                    "id": item.id,
                    "category": item.category,
                    "content": item.content,
                    "created_at": item.created_at.isoformat(),
                }
                for item in memories
            ],
        }

    def get_reminders(
        self, actor: str, topic: str = "reminders", action: str = "read_reminder"
    ) -> dict[str, Any]:
        """Return Reminder records only if ConsentRule permits the actor."""
        allowed, _ = self.check_access(actor=actor, topic=topic, action=action)
        if not allowed:
            return {"status": "private", "records": []}

        stmt = select(Reminder).order_by(Reminder.id)
        reminders = self.session.exec(stmt).all()
        return {
            "status": "ok",
            "records": [
                {
                    "id": item.id,
                    "text": item.text,
                    "due_at": item.due_at.isoformat() if item.due_at else None,
                    "after_wake_minutes": item.after_wake_minutes,
                    "status": item.status,
                }
                for item in reminders
            ],
        }
