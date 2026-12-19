"""APScheduler background worker and deterministic escalation/reminder logic."""

from datetime import datetime, timedelta, timezone

from apscheduler.schedulers.background import BackgroundScheduler
from sqlmodel import Session, select

from models import Escalation, Reminder, engine, utc_now
from notifications import notify_telegram_caregivers

CONTACTS: list[str] = ["Rahul", "Priya"]
ESCALATION_TIMEOUT_SECONDS = 45


def as_utc(dt: datetime) -> datetime:
    """Normalize naive SQLite datetimes to UTC-aware datetimes."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def advance_escalations(
    session: Session, now: datetime | None = None
) -> list[Escalation]:
    """Advance any active escalations whose timeout has expired."""
    current = as_utc(now or utc_now())
    stmt = select(Escalation).where(
        Escalation.status.in_(["checking_parent", "waiting_contact"]),
        Escalation.next_timeout_at.is_not(None),
    )
    escalations = session.exec(stmt).all()
    updated: list[Escalation] = []

    for esc in escalations:
        if esc.next_timeout_at is None or as_utc(esc.next_timeout_at) > current:
            continue

        if esc.status == "checking_parent":
            esc.status = "waiting_contact"
            esc.current_contact_index = 0
            esc.next_timeout_at = current + timedelta(seconds=ESCALATION_TIMEOUT_SECONDS)
        elif esc.status == "waiting_contact":
            if esc.current_contact_index + 1 < len(CONTACTS):
                esc.current_contact_index += 1
                esc.next_timeout_at = current + timedelta(
                    seconds=ESCALATION_TIMEOUT_SECONDS
                )
            else:
                esc.status = "failsafe_notify_all"
                esc.next_timeout_at = None

        session.add(esc)
        updated.append(esc)

    if updated:
        session.commit()
        for esc in updated:
            session.refresh(esc)
            if esc.status == "waiting_contact":
                target = (
                    CONTACTS[esc.current_contact_index]
                    if 0 <= esc.current_contact_index < len(CONTACTS)
                    else "Caregiver"
                )
                notify_telegram_caregivers(esc, target)
            elif esc.status == "failsafe_notify_all":
                notify_telegram_caregivers(esc, "All Family (Failsafe)")

    return updated


def respond_to_escalation(
    session: Session,
    escalation_id: int,
    responder: str,
    action: str,
    now: datetime | None = None,
) -> Escalation:
    """Handle caregiver accept/decline response for an escalation."""
    current = as_utc(now or utc_now())
    esc = session.get(Escalation, escalation_id)
    if esc is None:
        raise KeyError(f"Escalation {escalation_id} not found")

    if esc.status == "resolved":
        return esc

    if action == "accept":
        esc.status = "resolved"
        esc.responder = responder.strip()
        esc.next_timeout_at = None
    elif action == "decline":
        if esc.status == "waiting_contact":
            if esc.current_contact_index + 1 < len(CONTACTS):
                esc.current_contact_index += 1
                esc.next_timeout_at = current + timedelta(
                    seconds=ESCALATION_TIMEOUT_SECONDS
                )
            else:
                esc.status = "failsafe_notify_all"
                esc.next_timeout_at = None
        elif esc.status == "checking_parent":
            esc.status = "waiting_contact"
            esc.current_contact_index = 0
            esc.next_timeout_at = current + timedelta(seconds=ESCALATION_TIMEOUT_SECONDS)
    else:
        raise ValueError(f"Unsupported action: {action}")

    session.add(esc)
    session.commit()
    session.refresh(esc)
    if action == "decline" and esc.status in {"waiting_contact", "failsafe_notify_all"}:
        target = (
            CONTACTS[esc.current_contact_index]
            if esc.status == "waiting_contact" and 0 <= esc.current_contact_index < len(CONTACTS)
            else "All Family (Failsafe)"
        )
        notify_telegram_caregivers(esc, target)
    return esc


def sweep_due_reminders(
    session: Session, now: datetime | None = None
) -> list[Reminder]:
    """Mark overdue pending reminders as triggered."""
    current = as_utc(now or utc_now())
    stmt = select(Reminder).where(
        Reminder.status == "pending",
        Reminder.due_at.is_not(None),
    )
    reminders = session.exec(stmt).all()
    triggered: list[Reminder] = []

    for rem in reminders:
        if rem.due_at is not None and as_utc(rem.due_at) <= current:
            rem.status = "triggered"
            session.add(rem)
            triggered.append(rem)

    if triggered:
        session.commit()
        for rem in triggered:
            session.refresh(rem)

    return triggered


def schedule_wake_reminders(
    session: Session, now: datetime | None = None
) -> list[Reminder]:
    """Schedule due_at for pending reminders configured with after_wake_minutes."""
    current = as_utc(now or utc_now())
    stmt = select(Reminder).where(
        Reminder.status == "pending",
        Reminder.due_at.is_(None),
        Reminder.after_wake_minutes.is_not(None),
    )
    reminders = session.exec(stmt).all()
    scheduled: list[Reminder] = []

    for rem in reminders:
        rem.due_at = current + timedelta(minutes=rem.after_wake_minutes or 0)
        session.add(rem)
        scheduled.append(rem)

    if scheduled:
        session.commit()
        for rem in scheduled:
            session.refresh(rem)

    return scheduled


def scheduler_tick(target_engine=engine) -> None:
    """Periodic 15-second tick for escalations and due reminders."""
    with Session(target_engine) as session:
        advance_escalations(session)
        sweep_due_reminders(session)


def create_scheduler(target_engine=engine) -> BackgroundScheduler:
    """Create and configure the APScheduler BackgroundScheduler."""
    sched = BackgroundScheduler(timezone="UTC")
    sched.add_job(
        scheduler_tick,
        trigger="interval",
        seconds=15,
        kwargs={"target_engine": target_engine},
        id="guardio_tick",
        replace_existing=True,
    )
    return sched
