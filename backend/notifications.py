"""Optional non-blocking Telegram caregiver alert delivery."""

from __future__ import annotations

import logging
import os
import threading
from typing import Any

import httpx

logger = logging.getLogger(__name__)


def _send_telegram_request(url: str, payload: dict[str, Any]) -> None:
    try:
        httpx.post(url, json=payload, timeout=5.0)
    except Exception as exc:
        logger.warning("Telegram caregiver alert failed: %s", exc)


def notify_telegram_caregivers(escalation: Any, target_label: str) -> bool:
    """Dispatch a non-blocking Telegram alert when bot token and chat ID are configured."""
    token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    chat_id = os.getenv("TELEGRAM_CHAT_ID", "").strip()
    if not token or not chat_id:
        return False

    incident_type = getattr(escalation, "incident_type", "sos")
    severity = getattr(escalation, "severity", None) or "high"
    family_summary = (
        getattr(escalation, "family_summary", None)
        or "Guardio escalation active; please check on Amma."
    )
    text = (
        "Guardio Caregiver Alert\n"
        f"Target: {target_label}\n"
        f"Incident: {incident_type}\n"
        f"Severity: {severity}\n"
        f"Summary: {family_summary}\n"
        "Emergency: 112"
    )
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    payload = {"chat_id": chat_id, "text": text}
    thread = threading.Thread(
        target=_send_telegram_request,
        args=(url, payload),
        daemon=True,
    )
    thread.start()
    return True
